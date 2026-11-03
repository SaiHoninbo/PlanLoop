import { computePayloadDigest, computeWriterLeaseDigest, isRelativePathWithinAllowedPath, type WriterLease } from "@planloop/shared-contracts";
import {
  readWriterLeaseCustody,
  recordWriterLeaseTerminal,
  releaseWriterLease,
  type WriterLeaseCustodyScope,
  type WriterLeaseCustodyStore,
  type WriterLeaseIntegrationProofRequest,
} from "./writerLeaseRecoveryService.js";
import { CloudDomainError } from "./errors.js";

export interface ManagedExecutionRepositoryReadback {
  head: string;
  changedPaths?: readonly string[];
}

export interface ManagedExecutionBinding {
  repositoryBindingId: string;
  executionRunId: string;
  expectedHead: string;
  leaseId: string;
  epoch: number;
  fencingToken: number;
  threadId?: string;
  activeTurnId?: string;
}

export interface ManagedExecutionTerminalProof {
  threadId: string;
  turnId: string;
  status: string;
  testSummary?: string;
  buildSummary?: string;
  terminalEvidence?: {
    canonicalHead: string;
    changedPaths: readonly string[];
    workspaceObservation: { currentHead: string };
  };
  candidateContentDigest?: string;
}

export interface ManagedExecutionAuthorityContext {
  scope: WriterLeaseCustodyScope;
  store: WriterLeaseCustodyStore;
  readRepository: () => Promise<ManagedExecutionRepositoryReadback>;
}

function leaseForCompanion(lease: WriterLease | null, authority: "ACTIVE" | "RELEASED" | "UNPROVEN") {
  if (!lease) return null;
  return { ...lease, status: authority === "ACTIVE" ? "ACTIVE" as const : "FENCED" as const };
}

function terminalProofDigest(binding: ManagedExecutionBinding, proof: ManagedExecutionTerminalProof): string {
  return computePayloadDigest({
    binding: {
      repositoryBindingId: binding.repositoryBindingId,
      executionRunId: binding.executionRunId,
      expectedHead: binding.expectedHead,
      leaseId: binding.leaseId,
      epoch: binding.epoch,
      fencingToken: binding.fencingToken,
      threadId: binding.threadId,
      activeTurnId: binding.activeTurnId ?? null,
    },
    proof: {
      threadId: proof.threadId,
      turnId: proof.turnId,
      status: proof.status,
      testSummary: proof.testSummary ?? null,
      buildSummary: proof.buildSummary ?? null,
      terminalEvidence: proof.terminalEvidence,
      candidateContentDigest: proof.candidateContentDigest ?? null,
    },
  });
}

/**
 * Cloud-owned authority port consumed by the Companion adapter. The port has
 * no credential surface: the caller supplies an already-authorized custody
 * store and repository readback, while Cloud remains the ledger authority.
 */
export function createManagedExecutionAuthority(context: ManagedExecutionAuthorityContext) {
  return {
    async read(binding: ManagedExecutionBinding) {
      if (binding.repositoryBindingId !== context.scope.repositoryBindingId) throw new Error("WRITER_ADMISSION_DENIED: repository binding scope mismatch.");
      const [repository, custody] = await Promise.all([
        context.readRepository(),
        readWriterLeaseCustody(context.store, context.scope),
      ]);
      return {
        repository,
        custody: {
          repositoryBindingId: custody.repositoryBindingId,
          resolutionStatus: custody.resolutionStatus,
          writerAuthority: custody.writerAuthority,
          lease: leaseForCompanion(custody.lease, custody.writerAuthority),
          currentEpoch: custody.currentEpoch,
          currentFencingToken: custody.currentFencingToken,
        },
      };
    },
    async recordTerminal(binding: ManagedExecutionBinding, proof: ManagedExecutionTerminalProof): Promise<void> {
      if (binding.repositoryBindingId !== context.scope.repositoryBindingId) throw new Error("WRITER_ADMISSION_DENIED: repository binding scope mismatch.");
      if (!binding.threadId || proof.threadId !== binding.threadId || !proof.turnId
        || (binding.activeTurnId !== undefined && proof.turnId !== binding.activeTurnId)) {
        throw new Error("WRITER_TERMINAL_BLOCKED: terminal proof does not match the bound thread and turn.");
      }
      if (!["completed", "interrupted", "failed", "cancelled"].includes(proof.status)) {
        throw new Error("WRITER_TERMINAL_BLOCKED: terminal proof has an invalid status.");
      }
      const evidence = proof.terminalEvidence;
      if (!evidence || !Array.isArray(evidence.changedPaths)
        || evidence.canonicalHead !== binding.expectedHead
        || evidence.workspaceObservation.currentHead !== binding.expectedHead) {
        throw new Error("WRITER_TERMINAL_BLOCKED: terminal proof is missing exact repository evidence.");
      }
      if (proof.candidateContentDigest !== undefined && !/^[a-f0-9]{64}$/u.test(proof.candidateContentDigest)) {
        throw new Error("WRITER_TERMINAL_BLOCKED: candidate content digest is invalid.");
      }
      if (proof.status !== "completed" && proof.candidateContentDigest !== undefined) {
        throw new Error("WRITER_TERMINAL_BLOCKED: candidate content digest is only valid for a completed terminal proof.");
      }

      const paths = [...evidence.changedPaths];
      if (paths.some(path => typeof path !== "string" || path.length === 0 || path.length > 512
        || path.normalize("NFC") !== path || /[\u0000-\u001f\u007f\\]/u.test(path)
        || path.startsWith("/") || path.includes("//")
        || path.split("/").some(part => part === "." || part === ".."))
        || new Set(paths).size !== paths.length) {
        throw new Error("WRITER_TERMINAL_BLOCKED: terminal changed paths are invalid or duplicated.");
      }

      const now = Date.now();
      const [repository, custody] = await Promise.all([
        context.readRepository(),
        readWriterLeaseCustody(context.store, context.scope, now),
      ]);
      const lease = custody.lease;
      if (custody.writerAuthority !== "ACTIVE" || custody.resolutionStatus !== "ACTIVE" || !lease
        || lease.leaseId !== binding.leaseId || lease.repositoryBindingId !== binding.repositoryBindingId
        || lease.executionRunId !== binding.executionRunId || lease.epoch !== binding.epoch
        || lease.fencingToken !== binding.fencingToken || lease.expectedHead !== binding.expectedHead
        || Date.parse(lease.expiresAt) <= now) {
        throw new Error("WRITER_TERMINAL_BLOCKED: exact active Cloud lease is missing, expired, or changed.");
      }
      if (repository.head !== binding.expectedHead) {
        throw new Error("WRITER_TERMINAL_BLOCKED: repository HEAD changed before terminal facts were recorded.");
      }
      const repositoryPaths = repository.changedPaths;
      if (!repositoryPaths || JSON.stringify([...repositoryPaths].sort()) !== JSON.stringify([...paths].sort())) {
        throw new Error("WRITER_TERMINAL_BLOCKED: terminal changed paths do not match fresh repository readback.");
      }
      for (const path of paths) {
        if (!lease.allowedRelativePaths.some(root => isRelativePathWithinAllowedPath(path, root))) {
          throw new Error("WRITER_SCOPE_VIOLATION: terminal changed path is outside the authoritative lease scope.");
        }
      }

      const proofDigest = terminalProofDigest(binding, proof);
      const changedPathsDigest = computePayloadDigest({ changedPaths: [...paths].sort() });
      const findRecordedTerminalAt = async (): Promise<string | undefined> => {
        const events = await context.store.listEvents(context.scope);
        return events.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED"
          && event.lease.leaseId === binding.leaseId && event.lease.executionRunId === binding.executionRunId
          && event.terminal?.terminalProofDigest === proofDigest)?.terminal?.terminalAt;
      };
      const recordedTerminalAt = await findRecordedTerminalAt();
      const writeNow = Date.now();
      const terminalAt = recordedTerminalAt ?? new Date(writeNow).toISOString();
      const writeTerminal = (at: string, writeNow: number) => recordWriterLeaseTerminal(context.store, {
        ...context.scope,
        leaseId: binding.leaseId,
        expectedEpoch: binding.epoch,
        expectedFencingToken: binding.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(lease),
        terminalProofDigest: proofDigest,
        canonicalHead: evidence.canonicalHead,
        changedPathsDigest,
        terminalAt: at,
        occurredAt: new Date(writeNow).toISOString(),
        executionStatus: proof.status as "completed" | "interrupted" | "failed" | "cancelled",
        testSummary: proof.testSummary,
        buildSummary: proof.buildSummary,
        candidateContentDigest: proof.candidateContentDigest,
        now: writeNow,
      });
      try {
        await writeTerminal(terminalAt, writeNow);
      } catch (error) {
        // Identical concurrent calls may race before either observes the first
        // immutable terminal timestamp. Retry once using the ledger timestamp;
        // the WriterLease service still checks identity and all terminal facts.
        if (!(error instanceof CloudDomainError) || error.code !== "WRITER_LEASE_TERMINAL_CONFLICT") throw error;
        const recordedAt = await findRecordedTerminalAt();
        if (!recordedAt || recordedAt === terminalAt) throw error;
        await writeTerminal(recordedAt, Date.now());
      }
    },
    /** Release is separate from terminal recording and requires Cloud integration custody. */
    async release(binding: ManagedExecutionBinding, proof: ManagedExecutionTerminalProof & {
      integrationProofRequest?: WriterLeaseIntegrationProofRequest;
    }): Promise<void> {
      if (binding.repositoryBindingId !== context.scope.repositoryBindingId) throw new Error("WRITER_ADMISSION_DENIED: repository binding scope mismatch.");
      if (!binding.threadId || proof.threadId !== binding.threadId || !proof.turnId
        || (binding.activeTurnId !== undefined && proof.turnId !== binding.activeTurnId)) {
        throw new Error("WRITER_RELEASE_BLOCKED: terminal proof does not match the bound thread and turn.");
      }
      const repository = await context.readRepository();
      const custody = await readWriterLeaseCustody(context.store, context.scope);
      if (!custody.lease || custody.lease.leaseId !== binding.leaseId) throw new Error("WRITER_RELEASE_BLOCKED: current Cloud lease is missing or changed.");
      if (repository.head !== binding.expectedHead) throw new Error("WRITER_RELEASE_BLOCKED: repository HEAD changed before release.");
      const evidence = proof.terminalEvidence;
      const paths = evidence?.changedPaths ?? repository.changedPaths ?? [];
      if (evidence && (evidence.canonicalHead !== binding.expectedHead
        || evidence.workspaceObservation.currentHead !== binding.expectedHead
        || !repository.changedPaths || JSON.stringify([...repository.changedPaths].sort()) !== JSON.stringify([...paths].sort()))) {
        throw new Error("WRITER_RELEASE_BLOCKED: terminal repository evidence no longer matches.");
      }
      await releaseWriterLease(context.store, {
        ...context.scope,
        leaseId: binding.leaseId,
        expectedEpoch: binding.epoch,
        expectedFencingToken: binding.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(custody.lease),
        terminalProofDigest: terminalProofDigest(binding, proof),
        canonicalHead: evidence?.canonicalHead ?? repository.head,
        changedPathsDigest: computePayloadDigest({ changedPaths: [...paths].sort() }),
        executionStatus: proof.status as "completed" | "interrupted" | "failed" | "cancelled",
        testSummary: proof.testSummary,
        buildSummary: proof.buildSummary,
        candidateContentDigest: proof.candidateContentDigest,
        integrationProofRequest: proof.integrationProofRequest,
      });
    },
  };
}
