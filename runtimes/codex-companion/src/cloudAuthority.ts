import {
  assertBindingIntegrity,
  type AuthorityLeaseSnapshot,
  type CodexExecutionBinding,
  type RepositoryReadback,
} from "./executionBinding.js";
import {
  FailClosedAdmission,
  type CodexExecutionAdmission,
  type InterruptAdmissionRequest,
  type ReplacementAdmissionRequest,
  type TerminalReleaseProof,
  type TurnAdmissionRequest,
} from "./admission.js";

export interface CloudWriterLeaseReadback {
  repositoryBindingId: string;
  resolutionStatus: "ACTIVE" | "EXPIRED" | "SUPERSEDED" | "FENCED" | "NOT_FOUND";
  writerAuthority: "ACTIVE" | "RELEASED" | "UNPROVEN";
  lease: (AuthorityLeaseSnapshot & {
    executionRunId: string;
    expectedHead: string;
    allowedRelativePaths: readonly string[];
  }) | null;
  currentEpoch: number | null;
  currentFencingToken: number | null;
}

export interface FreshCloudAuthorityReadback {
  repository: RepositoryReadback;
  custody: CloudWriterLeaseReadback;
}

export interface ManagedExecutionAuthority {
  /** Must perform a new Cloud custody readback and a new repository readback. */
  read(binding: CodexExecutionBinding): Promise<FreshCloudAuthorityReadback>;
  /** Must append immutable terminal facts while preserving the exact ACTIVE lease. */
  recordTerminal(binding: CodexExecutionBinding, proof: TerminalReleaseProof): Promise<void>;
}

function fail(message: string): never {
  throw new Error(`WRITER_ADMISSION_DENIED: ${message}`);
}

function assertTerminalProof(proof: { threadId: string; turnId: string; status: string }): void {
  if (!proof.threadId || !proof.turnId || !["completed", "interrupted", "failed", "cancelled"].includes(proof.status)) {
    fail("terminal proof is incomplete or has an invalid terminal status.");
  }
}

function snapshotStatus(readback: CloudWriterLeaseReadback, binding: CodexExecutionBinding, allowTerminal: boolean): AuthorityLeaseSnapshot {
  if (readback.repositoryBindingId !== binding.repositoryBindingId) fail("repository binding does not match the execution binding.");
  const lease = readback.lease;
  if (!lease) fail("Cloud custody readback has no lease.");
  if (lease.leaseId !== binding.leaseId || lease.epoch !== binding.epoch || lease.fencingToken !== binding.fencingToken) fail("Cloud lease identity does not exactly match the execution binding.");
  if (lease.executionRunId !== binding.executionRunId) fail("Cloud lease execution run does not match the execution binding.");
  if (lease.expectedHead !== binding.expectedHead) fail("Cloud lease expected HEAD does not match the execution binding.");
  if (readback.writerAuthority === "ACTIVE" && readback.resolutionStatus === "ACTIVE") return { leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken, expiresAt: lease.expiresAt, status: "ACTIVE" };
  if (allowTerminal && readback.writerAuthority === "RELEASED" && readback.resolutionStatus === "FENCED") return { leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken, expiresAt: lease.expiresAt, status: "FENCED" };
  fail("Cloud writer authority is not admissible for this operation.");
}

function assertChangedPathsWithinLease(paths: readonly string[] | undefined, allowed: readonly string[]): void {
  if (!paths) return;
  for (const path of paths) {
    if (typeof path !== "string" || path.length === 0 || !allowed.some((root) => path === root || path.startsWith(`${root}/`))) {
      throw new Error("WRITER_SCOPE_VIOLATION: observed source path is outside the authoritative lease scope.");
    }
  }
}

/**
 * Production Companion admission backed by the Cloud custody port. The
 * adapter deliberately receives a capability, not a bearer token or a Cloud
 * credential; the owning runtime supplies the authenticated authority read.
 */
export class CloudWriterAuthorityAdapter implements CodexExecutionAdmission {
  private readonly local = new FailClosedAdmission();

  constructor(private readonly authority: ManagedExecutionAuthority) {}

  async admitTurnStart(request: TurnAdmissionRequest): Promise<void> {
    assertBindingIntegrity(request.binding);
    const fresh = await this.authority.read(request.binding);
    if (fresh.repository.head !== request.binding.expectedHead) fail("fresh repository HEAD is stale or ambiguous.");
    const lease = snapshotStatus(fresh.custody, request.binding, false);
    assertChangedPathsWithinLease(fresh.repository.changedPaths, fresh.custody.lease?.allowedRelativePaths ?? []);
    await this.local.admitTurnStart({ binding: request.binding, repository: fresh.repository, lease });
  }

  async admitInterrupt(request: InterruptAdmissionRequest): Promise<void> {
    assertBindingIntegrity(request.binding);
    const fresh = await this.authority.read(request.binding);
    const lease = snapshotStatus(fresh.custody, request.binding, true);
    await this.local.admitInterrupt({ binding: request.binding, lease });
  }

  async admitReplacement(request: ReplacementAdmissionRequest): Promise<void> {
    assertBindingIntegrity(request.replacement);
    const fresh = await this.authority.read(request.replacement);
    if (fresh.repository.head !== request.replacement.expectedHead) fail("fresh repository HEAD is stale or ambiguous.");
    const lease = snapshotStatus(fresh.custody, request.replacement, false);
    assertChangedPathsWithinLease(fresh.repository.changedPaths, fresh.custody.lease?.allowedRelativePaths ?? []);
    await this.local.admitReplacement({ ...request, freshRepository: fresh.repository, replacementLease: lease });
  }

  async recordTerminalAfterTurn(binding: CodexExecutionBinding, proof: TerminalReleaseProof): Promise<void> {
    assertBindingIntegrity(binding);
    assertTerminalProof(proof);
    if (!binding.threadId || binding.threadId !== proof.threadId) fail("terminal proof thread does not match the bound thread.");
    const fresh = await this.authority.read(binding);
    if (fresh.repository.head !== binding.expectedHead) fail("terminal repository readback is stale or ambiguous.");
    snapshotStatus(fresh.custody, binding, false);
    assertChangedPathsWithinLease(fresh.repository.changedPaths, fresh.custody.lease?.allowedRelativePaths ?? []);
    await this.authority.recordTerminal(binding, proof);
  }

  fence(): void { this.local.fence(); }
  isFenced(): boolean { return this.local.isFenced(); }
}
