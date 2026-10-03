import { createHash } from "node:crypto";
import {
  type CodexExecutionAdmission,
  type InterruptAdmissionRequest,
  type ReplacementAdmissionRequest,
  type TerminalReleaseProof,
  type TurnAdmissionRequest,
} from "./admission.js";
import { assertBindingIntegrity, type CodexExecutionBinding } from "./executionBinding.js";

export type AuthoritativeWorkContextOperation = "TURN_START" | "INTERRUPT" | "REPLACEMENT" | "TERMINAL_RESULT" | "RELEASE";
export type AuthoritativeWorkContextStatus = "PROVEN" | "NOT_PROVEN" | "MISMATCH" | "UNAVAILABLE";

/** The reader is an injected capability; it owns authentication and Cloud transport. */
export interface AuthoritativeWorkContextReader {
  read(binding: CodexExecutionBinding): Promise<unknown>;
}

export interface AuthoritativeWorkContextIdentity {
  organizationId: string | null;
  workspaceId: string | null;
  sessionId: string | null;
  deviceId: string | null;
  authorityRevision: number | null;
}

export interface AuthoritativeWorkContextGoal {
  goalId: string | null;
  goalRef: string | null;
  goalVersionId: string | null;
  intentId: string | null;
  /** Fresh lifecycle state when the Cloud readback exposes it. */
  goalState: string | null;
  /** Legacy readbacks expose terminality as a boolean instead of a state. */
  terminal: boolean | null;
}

export interface AuthoritativeWorkContextRepository {
  repositoryId: string | null;
  repositoryBindingId: string | null;
  canonicalRemoteIdentity: string | null;
  branch: string | null;
  inheritedHead: string | null;
  inheritedStatusDigest: string | null;
  currentBranch: string | null;
  currentHead: string | null;
  currentStatusDigest: string | null;
}

export interface AuthoritativeWorkContextWorktree {
  identityDigest: string | null;
  identityStatus: string | null;
  goalBinding: string | null;
  coherence: string | null;
  observationId: string | null;
  observedAt: string | null;
}

export interface AuthoritativeWorkContextWriter {
  status: string | null;
  writerAuthority: string | null;
  leaseId: string | null;
  epoch: number | null;
  fencingToken: number | null;
  expiresAt: string | null;
}

export interface AuthoritativeWorkContextBinding {
  coherence: AuthoritativeWorkContextStatus;
  reason: string;
}

export interface AuthoritativeWorkContextProjection {
  status: AuthoritativeWorkContextStatus;
  operation: AuthoritativeWorkContextOperation;
  /** Authority provenance is exposed as metadata, never as an execution grant. */
  authority: string | null;
  source: string | null;
  contractVersion: number | null;
  observedAt: string | null;
  identity: AuthoritativeWorkContextIdentity | null;
  goal: AuthoritativeWorkContextGoal | null;
  repository: AuthoritativeWorkContextRepository | null;
  worktree: AuthoritativeWorkContextWorktree | null;
  writer: AuthoritativeWorkContextWriter | null;
  binding: AuthoritativeWorkContextBinding;
  goalVersionId: string | null;
  repositoryBindingId: string | null;
  currentHead: string | null;
  freshness: string | null;
  writerStatus: string | null;
  leaseId: string | null;
  epoch: number | null;
  fencingToken: number | null;
  /** The Cloud readback is observational and can never grant execution. */
  executionAuthorized: false;
  automaticContinuation: false;
  reason: string;
  provenance: readonly Record<string, unknown>[] | null;
  readback: Readonly<Record<string, unknown>> | null;
}

const SHA256 = /^[a-f0-9]{64}$/iu;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const TERMINAL_WRITER_STATES = new Set(["ACTIVE", "FENCED", "RELEASED"]);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return record(value);
}

function projectionMetadata(root: Record<string, unknown>): Pick<AuthoritativeWorkContextProjection, "authority" | "source" | "contractVersion" | "observedAt" | "identity" | "goal" | "repository" | "worktree" | "writer" | "provenance"> {
  const identity = objectOrNull(root.identity);
  const goal = objectOrNull(root.goal);
  const repository = objectOrNull(root.repository);
  // Accept both the canonical worktree spelling and the legacy
  // engineering-work-status localObservation spelling.
  const explicitWorktree = objectOrNull(root.worktree) ?? objectOrNull(root.localObservation);
  // Cloud's localObservationAttestation proves signed repository facts, not
  // an execution-worktree path or Goal/worktree binding. Keep that evidence
  // visible in the raw readback, but do not promote it into worktree proof.
  const worktree = explicitWorktree;
  const writer = objectOrNull(root.writer);
  const provenance = Array.isArray(root.provenance)
    ? root.provenance.filter((entry): entry is Record<string, unknown> => record(entry) !== null)
    : null;
  return {
    authority: stringOrNull(root.authority),
    source: stringOrNull(root.source),
    contractVersion: integer(root.contractVersion),
    observedAt: stringOrNull(root.observedAt),
    identity: identity ? {
      organizationId: nonEmpty(identity.organizationId),
      workspaceId: nonEmpty(identity.workspaceId),
      sessionId: nonEmpty(identity.sessionId),
      deviceId: nonEmpty(identity.deviceId),
      authorityRevision: integer(identity.authorityRevision),
    } : null,
    goal: goal ? {
      goalId: stringOrNull(goal.goalId),
      goalRef: stringOrNull(goal.goalRef),
      goalVersionId: stringOrNull(goal.goalVersionId),
      intentId: stringOrNull(goal.intentId),
      goalState: stringOrNull(goal.status) ?? stringOrNull(goal.goalState),
      terminal: typeof goal.terminal === "boolean" ? goal.terminal : null,
    } : null,
    repository: repository ? {
      repositoryId: stringOrNull(repository.repositoryId),
      repositoryBindingId: stringOrNull(repository.repositoryBindingId),
      canonicalRemoteIdentity: stringOrNull(repository.canonicalRemoteIdentity),
      branch: stringOrNull(repository.branch),
      inheritedHead: stringOrNull(repository.inheritedHead),
      inheritedStatusDigest: stringOrNull(repository.inheritedStatusDigest),
      currentBranch: stringOrNull(repository.currentBranch),
      currentHead: stringOrNull(repository.currentHead),
      currentStatusDigest: stringOrNull(repository.currentStatusDigest),
    } : null,
    worktree: worktree ? {
      identityDigest: stringOrNull(worktree.worktreeIdentityDigest) ?? stringOrNull(worktree.identityDigest),
      identityStatus: stringOrNull(worktree.worktreeIdentity) ?? stringOrNull(worktree.identityStatus),
      goalBinding: stringOrNull(worktree.goalWorktreeBinding) ?? stringOrNull(worktree.goalBinding),
      coherence: stringOrNull(worktree.coherence),
      observationId: stringOrNull(worktree.observationId),
      observedAt: stringOrNull(worktree.observedAt),
    } : null,
    writer: writer ? {
      status: stringOrNull(writer.status),
      writerAuthority: stringOrNull(writer.writerAuthority),
      leaseId: stringOrNull(writer.leaseId),
      epoch: integer(writer.epoch),
      fencingToken: integer(writer.fencingToken),
      expiresAt: stringOrNull(writer.expiresAt),
    } : null,
    provenance,
  };
}

function digestOf(value: Record<string, unknown>): string {
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return createHash("sha256").update(JSON.stringify(withoutDigest), "utf8").digest("hex");
}

function baseProjection(operation: AuthoritativeWorkContextOperation, status: AuthoritativeWorkContextStatus, reason: string, readback: Record<string, unknown> | null = null): AuthoritativeWorkContextProjection {
  return {
    status,
    operation,
    authority: null,
    source: null,
    contractVersion: null,
    observedAt: null,
    identity: null,
    goal: null,
    repository: null,
    worktree: null,
    writer: null,
    binding: { coherence: status, reason },
    goalVersionId: null,
    repositoryBindingId: null,
    currentHead: null,
    freshness: null,
    writerStatus: null,
    leaseId: null,
    epoch: null,
    fencingToken: null,
    executionAuthorized: false,
    automaticContinuation: false,
    reason,
    provenance: null,
    readback,
  };
}

/**
 * Project the existing Cloud engineering-work-status readback into the
 * Companion's admission boundary. This is deliberately observational: even
 * a matching projection does not grant authority and must still be paired
 * with the existing admission delegate.
 */
export function projectAuthoritativeWorkContext(
  input: unknown,
  binding: CodexExecutionBinding,
  operation: AuthoritativeWorkContextOperation = "TURN_START",
): AuthoritativeWorkContextProjection {
  try { assertBindingIntegrity(binding); } catch (error) {
    return baseProjection(operation, "NOT_PROVEN", `execution binding is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  const root = record(input);
  if (!root) return baseProjection(operation, "NOT_PROVEN", "authoritative work-context readback is unavailable or not an object.");
  const common = baseProjection(operation, "NOT_PROVEN", "authoritative work-context readback is incomplete.", root);
  Object.assign(common, projectionMetadata(root));
  const freshness = nonEmpty(root.freshness);
  common.freshness = freshness;
  const goal = record(root.goal);
  const repository = record(root.repository);
  const writer = record(root.writer);
  common.goalVersionId = nonEmpty(goal?.goalVersionId);
  common.repositoryBindingId = nonEmpty(repository?.repositoryBindingId);
  common.currentHead = nonEmpty(repository?.currentHead);
  common.writerStatus = nonEmpty(writer?.status);
  common.leaseId = nonEmpty(writer?.leaseId);
  common.epoch = integer(writer?.epoch);
  common.fencingToken = integer(writer?.fencingToken);

  if (root.authority !== "CLOUD_AUTHORITATIVE" || root.source !== "CLOUD_CONTROL_PLANE") {
    common.status = "NOT_PROVEN";
    common.reason = "authoritative work-context source is not the Cloud control plane.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (root.executionAuthority !== false || root.automaticContinuation !== false) {
    common.status = "MISMATCH";
    common.reason = "work-context readback has an unsafe execution or continuation flag.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  const contentDigest = nonEmpty(root.contentDigest);
  if (!contentDigest || !SHA256.test(contentDigest) || digestOf(root) !== contentDigest.toLowerCase()) {
    common.status = "NOT_PROVEN";
    common.reason = "authoritative work-context content digest is missing or invalid.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  // A fresh writer lease cannot revive a terminal Goal.  The Cloud
  // engineering-work-status path historically exposed `goal.terminal`, while
  // the canonical binding readback exposes `goal.status`; accept both and
  // fail closed whenever either explicitly proves the Goal is not ACTIVE.
  if (common.goal?.terminal === true || (common.goal?.goalState !== null && common.goal?.goalState !== "ACTIVE")) {
    common.status = "MISMATCH";
    common.reason = `authoritative Goal is terminal or non-ACTIVE (${common.goal?.goalState ?? "TERMINAL"}).`;
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (freshness !== "FRESH") {
    common.status = freshness === "STALE" || freshness === "AMBIGUOUS" ? "MISMATCH" : "NOT_PROVEN";
    common.reason = `authoritative work-context freshness is ${freshness ?? "NOT_PROVEN"}.`;
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (!common.goalVersionId || common.goalVersionId !== binding.goalVersionId) {
    common.status = "MISMATCH";
    common.reason = "authoritative GoalVersion does not match the execution binding.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (!common.repositoryBindingId || common.repositoryBindingId !== binding.repositoryBindingId) {
    common.status = "MISMATCH";
    common.reason = "authoritative repository binding does not match the execution binding.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (!common.currentHead || !HEAD.test(common.currentHead) || common.currentHead.toLowerCase() !== binding.expectedHead.toLowerCase()) {
    common.status = "MISMATCH";
    common.reason = "authoritative current repository HEAD does not match the execution binding.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (!common.goal || (common.goal.goalState === null && common.goal.terminal === null)) {
    common.status = "NOT_PROVEN";
    common.reason = "authoritative Goal lifecycle state is missing from the work-context readback.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (!writer || !TERMINAL_WRITER_STATES.has(String(writer.status)) || writer.writerAuthority !== "ACTIVE") {
    common.status = "NOT_PROVEN";
    common.reason = "authoritative writer custody is not ACTIVE.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if (common.leaseId !== binding.leaseId || common.epoch !== binding.epoch || common.fencingToken !== binding.fencingToken) {
    common.status = "MISMATCH";
    common.reason = "authoritative writer lease identity does not match the execution binding.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  if ((operation === "TURN_START" || operation === "TERMINAL_RESULT") && writer.status !== "ACTIVE") {
    common.status = "NOT_PROVEN";
    common.reason = "turn start requires ACTIVE writer custody.";
    common.binding = { coherence: common.status, reason: common.reason };
    return common;
  }
  common.status = "PROVEN";
  common.reason = "Goal, repository binding, fresh HEAD, and writer lease match; execution authority remains false.";
  common.binding = { coherence: common.status, reason: common.reason };
  return common;
}

export class AuthoritativeWorkContextAdmission implements CodexExecutionAdmission {
  private lastProjection?: AuthoritativeWorkContextProjection;

  constructor(private readonly reader: AuthoritativeWorkContextReader, private readonly delegate: CodexExecutionAdmission) {}

  get currentProjection(): AuthoritativeWorkContextProjection | undefined { return this.lastProjection; }

  /**
   * Read the current authoritative context without admitting an operation.
   * Unavailable or malformed data is returned as a bounded projection so a
   * caller can surface the reason while the admission boundary remains closed.
   */
  async read(binding: CodexExecutionBinding, operation: AuthoritativeWorkContextOperation = "TURN_START"): Promise<AuthoritativeWorkContextProjection> {
    let raw: unknown;
    try { raw = await this.reader.read(binding); } catch (error) {
      this.lastProjection = baseProjection(operation, "UNAVAILABLE", `authoritative work-context readback failed: ${error instanceof Error ? error.message : String(error)}`);
      return this.lastProjection;
    }
    this.lastProjection = projectAuthoritativeWorkContext(raw, binding, operation);
    return this.lastProjection;
  }

  async admitTurnStart(request: TurnAdmissionRequest): Promise<void> {
    await this.require(request.binding, "TURN_START");
    await this.delegate.admitTurnStart(request);
  }

  async admitInterrupt(request: InterruptAdmissionRequest): Promise<void> {
    await this.require(request.binding, "INTERRUPT");
    await this.delegate.admitInterrupt(request);
  }

  async admitReplacement(request: ReplacementAdmissionRequest): Promise<void> {
    await this.require(request.replacement, "REPLACEMENT");
    await this.delegate.admitReplacement(request);
  }

  async recordTerminalAfterTurn(binding: CodexExecutionBinding, proof: TerminalReleaseProof): Promise<void> {
    await this.require(binding, "TERMINAL_RESULT");
    await this.delegate.recordTerminalAfterTurn?.(binding, proof);
  }

  fence(): void { (this.delegate as unknown as { fence?: () => void }).fence?.(); }
  isFenced(): boolean { return (this.delegate as unknown as { isFenced?: () => boolean }).isFenced?.() ?? false; }

  private async require(binding: CodexExecutionBinding, operation: AuthoritativeWorkContextOperation): Promise<void> {
    this.lastProjection = await this.read(binding, operation);
    if (this.lastProjection.status !== "PROVEN") throw new Error(`AUTHORITATIVE_WORK_CONTEXT_NOT_PROVEN: ${this.lastProjection.reason}`);
  }
}
