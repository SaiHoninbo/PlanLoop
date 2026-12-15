import {
  assertBindingIntegrity,
  type AuthorityLeaseSnapshot,
  type CodexExecutionBinding,
  type RepositoryReadback,
} from "./executionBinding.js";
import {
  evaluateCanonicalAdmission,
  type CanonicalAdmissionInput,
  type CanonicalAdmissionResult,
  type GoalGitCustodyObservationV2CompanionInventory,
} from "@planloop/shared-contracts";

export interface TurnAdmissionRequest {
  binding: CodexExecutionBinding;
  repository: RepositoryReadback;
  lease: AuthorityLeaseSnapshot;
}

export interface InterruptAdmissionRequest {
  binding: CodexExecutionBinding;
  lease: AuthorityLeaseSnapshot;
}

export interface ReplacementAdmissionRequest {
  previousTerminal: boolean;
  freshRepository: RepositoryReadback;
  previousFencingToken: number;
  replacement: CodexExecutionBinding;
  replacementLease: AuthorityLeaseSnapshot;
}

export interface TerminalReleaseEvidence {
  readonly canonicalHead: string;
  readonly changedPaths: readonly string[];
  /** Sanitized, bounded V2 inventory; it contains no absolute filesystem paths. */
  readonly companionInventory?: GoalGitCustodyObservationV2CompanionInventory;
  /** Explicitly records when inventory capture/projection was incomplete or omitted. */
  readonly companionInventoryStatus?: "PASS" | "PARTIAL" | "FAIL_CLOSED";
  readonly workspaceObservation: {
    readonly branchRef: string | null;
    readonly worktreeStatusDigest: string | null;
    readonly worktreeState: "CLEAN" | "DIRTY";
    readonly indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
    readonly currentHead: string;
    readonly workspaceIdentity: { readonly pathDigest: string; readonly device: string; readonly inode: string } | null;
  };
}

export interface TerminalReleaseProof {
  readonly threadId: string;
  readonly turnId: string;
  readonly status: string;
  readonly testSummary?: string;
  readonly buildSummary?: string;
  readonly terminalEvidence?: TerminalReleaseEvidence;
  /** Present only after the exact candidate bytes were accepted by the local sink. */
  readonly candidateContentDigest?: string;
}

export interface CodexExecutionAdmission {
  admitTurnStart(request: TurnAdmissionRequest): Promise<void>;
  admitInterrupt(request: InterruptAdmissionRequest): Promise<void>;
  admitReplacement(request: ReplacementAdmissionRequest): Promise<void>;
  recordTerminalAfterTurn?(binding: CodexExecutionBinding, proof: TerminalReleaseProof): Promise<void>;
}

/**
 * Product-facing name for the existing execution admission seam. Keeping
 * this alias avoids introducing a second admission subsystem while allowing
 * governance binding callers to describe the request boundary explicitly.
 */
export type ExecutionRequestAdmission = CodexExecutionAdmission;

/**
 * Companion projection of the shared canonical admission decision. The
 * companion supplies fresh observations; it does not mint authority or keep a
 * second policy database.
 */
export function evaluateCompanionAdmission(input: CanonicalAdmissionInput): CanonicalAdmissionResult {
  return evaluateCanonicalAdmission(input);
}

function exactLease(binding: CodexExecutionBinding, lease: AuthorityLeaseSnapshot): void {
  if (lease.status !== "ACTIVE") throw new Error("WRITER_ADMISSION_DENIED: lease is not ACTIVE.");
  if (lease.leaseId !== binding.leaseId || lease.epoch !== binding.epoch || lease.fencingToken !== binding.fencingToken) {
    throw new Error("WRITER_ADMISSION_DENIED: lease identity does not exactly match the execution binding.");
  }
}

export class FailClosedAdmission implements CodexExecutionAdmission {
  private fenced = false;

  async admitTurnStart(request: TurnAdmissionRequest): Promise<void> {
    assertBindingIntegrity(request.binding);
    if (this.fenced) throw new Error("WRITER_ADMISSION_DENIED: execution has been fenced.");
    if (request.repository.head !== request.binding.expectedHead) throw new Error("WRITER_ADMISSION_DENIED: repository HEAD is stale or ambiguous.");
    exactLease(request.binding, request.lease);
  }

  async admitInterrupt(request: InterruptAdmissionRequest): Promise<void> {
    assertBindingIntegrity(request.binding);
    if (!request.binding.activeTurnId) throw new Error("INTERRUPT_DENIED: no exact active turn is bound.");
    if (request.lease.leaseId !== request.binding.leaseId || request.lease.epoch !== request.binding.epoch || request.lease.fencingToken !== request.binding.fencingToken) {
      throw new Error("INTERRUPT_DENIED: interrupt authority does not reference the bound lease.");
    }
    if (request.lease.status !== "ACTIVE" && request.lease.status !== "FENCED") throw new Error("INTERRUPT_DENIED: incompatible writer authority state.");
  }

  async admitReplacement(request: ReplacementAdmissionRequest): Promise<void> {
    assertBindingIntegrity(request.replacement);
    if (!request.previousTerminal) throw new Error("WRITER_REPLACEMENT_BLOCKED: prior runtime is not terminal.");
    if (!request.freshRepository.head) throw new Error("WRITER_REPLACEMENT_BLOCKED: fresh repository HEAD is missing.");
    if (request.freshRepository.head !== request.replacement.expectedHead) throw new Error("WRITER_REPLACEMENT_BLOCKED: fresh repository HEAD does not match the replacement baseline.");
    if (request.replacement.fencingToken <= request.previousFencingToken) throw new Error("WRITER_REPLACEMENT_BLOCKED: replacement fencing token must be strictly higher.");
    exactLease(request.replacement, request.replacementLease);
  }

  fence(): void {
    this.fenced = true;
  }

  isFenced(): boolean {
    return this.fenced;
  }
}
