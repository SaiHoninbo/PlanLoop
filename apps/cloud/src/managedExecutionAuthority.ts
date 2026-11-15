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
    async recordTerminal(
      binding: ManagedExecutionBinding,
      proof: { threadId: string; turnId: string; status: "completed" | "interrupted" | "failed" | "cancelled" },
    ) {
      const repository = await context.readRepository();
      const custody = await readWriterLeaseCustody(context.store, context.scope);
      if (!custody.lease || custody.lease.leaseId !== binding.leaseId) throw new Error("WRITER_RELEASE_BLOCKED: current Cloud lease is missing or changed.");
      if (repository.head !== binding.expectedHead) throw new Error("WRITER_RELEASE_BLOCKED: repository HEAD changed before release.");
      const changedPathsDigest = computePayloadDigest({ changedPaths: [...(repository.changedPaths ?? [])].sort() });
      const terminalProofDigest = computePayloadDigest({ threadId: proof.threadId, turnId: proof.turnId, status: proof.status });
      // A Companion turn only supplies terminal facts. It cannot release the
      // WriterLease: durable candidate custody/readback is a later boundary.
      return recordWriterLeaseTerminal(context.store, {
        ...context.scope,
        leaseId: binding.leaseId,
        expectedEpoch: binding.epoch,
        expectedFencingToken: binding.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(custody.lease),
        terminalProofDigest,
        canonicalHead: repository.head,
        changedPathsDigest,
        executionStatus: proof.status,
      });
    },
  };
}

