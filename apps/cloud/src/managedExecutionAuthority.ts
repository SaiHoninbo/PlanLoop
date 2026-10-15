import { computePayloadDigest, computeWriterLeaseDigest, type WriterLease } from "@planloop/shared-contracts";
import {
  readWriterLeaseCustody,
  recordWriterLeaseTerminal,
  type WriterLeaseCustodyScope,
  type WriterLeaseCustodyStore,
} from "./writerLeaseRecoveryService.js";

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
      if (proof.status === "completed" && !/^[a-f0-9]{64}$/u.test(proof.candidateContentDigest ?? "")) {
        throw new Error("WRITER_TERMINAL_BLOCKED: completed terminal proof requires the exact candidate content digest.");
      }
      if (proof.status !== "completed" && proof.candidateContentDigest !== undefined) {
        throw new Error("WRITER_TERMINAL_BLOCKED: candidate content digest is only valid for a completed terminal proof.");
      }

      const paths = [...evidence.changedPaths];
      if (paths.some(path => typeof path !== "string" || path.length === 0 || path.startsWith("/")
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
        if (!lease.allowedRelativePaths.some(root => path === root || path.startsWith(`${root}/`))) {
          throw new Error("WRITER_SCOPE_VIOLATION: terminal changed path is outside the authoritative lease scope.");
        }
      }

      const terminalProofDigest = computePayloadDigest({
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
          terminalEvidence: evidence,
          candidateContentDigest: proof.candidateContentDigest ?? null,
        },
      });
      const changedPathsDigest = computePayloadDigest({ changedPaths: [...paths].sort() });
      const occurredAt = new Date(now).toISOString();
      await recordWriterLeaseTerminal(context.store, {
        ...context.scope,
        leaseId: binding.leaseId,
        expectedEpoch: binding.epoch,
        expectedFencingToken: binding.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(lease),
        terminalProofDigest,
        canonicalHead: evidence.canonicalHead,
        changedPathsDigest,
        terminalAt: occurredAt,
        occurredAt,
        executionStatus: proof.status as "completed" | "interrupted" | "failed" | "cancelled",
        testSummary: proof.testSummary,
        buildSummary: proof.buildSummary,
        candidateContentDigest: proof.candidateContentDigest,
        now,
      });
    },
  };
}
