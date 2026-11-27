import { verifyAcceptedCandidateEscrowBundle, type AcceptedCandidateEscrowBundle } from "./candidateEscrow.js";
import type { CloudGoalLifecycleCloseoutReadback } from "./goalLifecycleCloseout.js";
import { GOAL_CANONICAL_STATES, type GoalCanonicalState } from "./goalOperability.js";

export { GOAL_CANONICAL_STATES } from "./goalOperability.js";
export type { GoalCanonicalState } from "./goalOperability.js";

// A persisted lifecycle readback can also represent the runtime's terminal
// BLOCKED state, which is distinct from canonical closeout states.
export const GOAL_LIFECYCLE_STATUSES = [...GOAL_CANONICAL_STATES, "BLOCKED"] as const;
export type GoalLifecycleStatus = typeof GOAL_LIFECYCLE_STATUSES[number];

export function parseGoalLifecycleStatus(value: unknown): GoalLifecycleStatus {
  if (typeof value !== "string" || !(GOAL_LIFECYCLE_STATUSES as readonly string[]).includes(value)) {
    throw new Error("unsupported Goal lifecycle status");
  }
  return value as GoalLifecycleStatus;
}

export const GOAL_RUNTIME_DISPOSITIONS = ["BLOCKED_MATERIAL"] as const;
export type GoalRuntimeDisposition = typeof GOAL_RUNTIME_DISPOSITIONS[number];

export function parseGoalCanonicalState(value: unknown): GoalCanonicalState {
  if (typeof value !== "string" || !(GOAL_CANONICAL_STATES as readonly string[]).includes(value)) throw new Error("unsupported Goal canonical state");
  return value as GoalCanonicalState;
}

/**
 * Terminalization remains one lifecycle operation with an explicit mode. The
 * default bound mode preserves the historical repository-custody requirement;
 * the administrative pre-binding mode is only for an already-persisted Goal
 * that became blocked before a GoalRepoBinding could exist.
 */
export const GOAL_TERMINALIZATION_MODES = ["BOUND_GOAL", "ADMINISTRATIVE_PRE_BINDING_RECOVERY"] as const;
export type GoalTerminalizationMode = typeof GOAL_TERMINALIZATION_MODES[number];

export const PROVIDER_GOAL_STATES = ["ACTIVE", "BLOCKED", "COMPLETE"] as const;
export type ProviderGoalState = typeof PROVIDER_GOAL_STATES[number];

export const GOAL_LIFECYCLE_CLOSEOUT_MODES = [
  "NATIVE_CODEX_GOAL_CLOSEOUT",
  "ADMINISTRATIVE_EXTERNAL_LIFECYCLE_RECOVERY",
] as const;
export type GoalLifecycleCloseoutMode = typeof GOAL_LIFECYCLE_CLOSEOUT_MODES[number];

export const CANDIDATE_BYTE_CUSTODY_STATES = ["VERIFIED", "NOT_PROVEN"] as const;
export type CandidateByteCustodyState = typeof CANDIDATE_BYTE_CUSTODY_STATES[number];

export interface TerminalizeBlockedGoalRequest {
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  expectedAuthorityRevision: number;
  expectedHead: string;
  providerGoalId: string;
  providerThreadId: string;
  providerState: "BLOCKED";
  terminalizationMode?: GoalTerminalizationMode;
  reason: string;
  idempotencyKey: string;
}

export interface GoalSuccessorRequest {
  workspaceId: string;
  predecessorProviderGoalId: string;
  predecessorProviderThreadId: string;
  successorProviderGoalId: string;
  successorProviderThreadId: string;
  successorProviderState: "ACTIVE";
  goalGitCustodyId?: string;
  goalGitCustodyRevision?: number;
  goalGitCustodyIdentityDigest?: string;
  reason: string;
  idempotencyKey: string;
}

export interface GoalLifecycleReadback {
  goalId: string;
  goalStatus: GoalLifecycleStatus;
  workspaceId: string;
  organizationId: string;
  codexGoalId: string;
  planloopDisposition: GoalRuntimeDisposition | null;
  providerState: ProviderGoalState | null;
  providerGoalId: string | null;
  providerThreadId: string | null;
  providerThreadReusable: boolean | null;
  terminalActorUserId: string | null;
  terminalReason: string | null;
  terminalIdempotencyKey: string | null;
  terminalAt: string | null;
  successorGoalId: string | null;
  successorProviderGoalId: string | null;
  successorProviderThreadId: string | null;
  successorProviderState: "ACTIVE" | null;
  closeout?: CloudGoalLifecycleCloseoutReadback | null;
}

/**
 * Governance closeout records what was observed and never rewrites the
 * provider Goal. A blocked provider Goal therefore remains BLOCKED forever in
 * this readback, even when PlanLoop closes its administrative record.
 */
export interface GoalLifecycleCloseoutRequest {
  workspaceId: string;
  codexGoalId: string;
  providerGoalId: string;
  finalObservedProviderState: "BLOCKED";
  rewritten: false;
  planloopClosed: true;
  closeoutMode: GoalLifecycleCloseoutMode;
  acceptedCandidateDiffSha256: string;
  acceptedCandidateEscrowDigest: string | null;
  candidateIdentityPreserved: true;
  candidateBytesPreserved: CandidateByteCustodyState;
  goalGitCustodyId?: string;
  goalGitCustodyRevision?: number;
  goalGitCustodyIdentityDigest?: string;
  idempotencyKey: string;
}

/** Local escrow seam readback retained for MCP compatibility. */
export interface GoalLifecycleCloseoutReadback {
  workspaceId: string;
  codexGoalId: string;
  providerGoalId: string;
  finalObservedProviderState: "BLOCKED";
  rewritten: false;
  planloopClosed: true;
  closeoutMode: GoalLifecycleCloseoutMode;
  acceptedCandidateDiffSha256: string;
  acceptedCandidateEscrowDigest: string | null;
  candidateIdentityPreserved: true;
  candidateBytesPreserved: CandidateByteCustodyState;
  goalGitCustodyId?: string | null;
  goalGitCustodyRevision?: number | null;
  goalGitCustodyIdentityDigest?: string | null;
}

export interface PersistedCandidateEscrowResolver {
  read(rootDir: string, escrowDigest: string): Promise<AcceptedCandidateEscrowBundle>;
}

/**
 * Resolve and verify the persisted escrow record inside the lifecycle seam.
 * Callers provide only an artifact-root reference; they cannot supply a
 * precomputed `VERIFIED` object and cannot bypass byte/digest revalidation.
 */
export async function bindVerifiedCandidateEscrow(
  closeout: GoalLifecycleCloseoutRequest,
  input: { rootDir: string; escrowDigest: string },
  resolver: PersistedCandidateEscrowResolver,
): Promise<GoalLifecycleCloseoutRequest> {
  if (closeout.candidateBytesPreserved !== "VERIFIED") {
    throw new Error("candidate escrow binding requires VERIFIED candidate bytes");
  }
  if (closeout.acceptedCandidateEscrowDigest !== input.escrowDigest) throw new Error("candidate escrow digest does not match closeout");
  const bundle = await resolver.read(input.rootDir, input.escrowDigest);
  const escrow = verifyAcceptedCandidateEscrowBundle(bundle);
  if (!escrow.valid || !escrow.durableEscrowProven) throw new Error("candidate escrow must be durably verified");
  if (closeout.acceptedCandidateEscrowDigest !== escrow.escrowDigest) throw new Error("candidate escrow digest does not match persisted bundle");
  if (closeout.acceptedCandidateDiffSha256 !== escrow.acceptedDiffSha256) throw new Error("candidate diff digest does not match escrow");
  return closeout;
}

export function parseGoalRuntimeDisposition(value: unknown): GoalRuntimeDisposition {
  if (value !== "BLOCKED_MATERIAL") throw new Error("unsupported Goal runtime disposition");
  return value;
}

export function parseProviderGoalState(value: unknown): ProviderGoalState {
  if (value !== "ACTIVE" && value !== "BLOCKED" && value !== "COMPLETE") throw new Error("unsupported provider Goal state");
  return value;
}

export function parseGoalLifecycleCloseoutMode(value: unknown): GoalLifecycleCloseoutMode {
  if (!GOAL_LIFECYCLE_CLOSEOUT_MODES.includes(value as GoalLifecycleCloseoutMode)) {
    throw new Error("unsupported Goal lifecycle closeout mode");
  }
  return value as GoalLifecycleCloseoutMode;
}

export function parseCandidateByteCustodyState(value: unknown): CandidateByteCustodyState {
  if (!CANDIDATE_BYTE_CUSTODY_STATES.includes(value as CandidateByteCustodyState)) {
    throw new Error("unsupported candidate byte custody state");
  }
  return value as CandidateByteCustodyState;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`${name} contains unknown field ${key}`);
}

function nonEmpty(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${name} must be a non-empty string`);
  return value.trim();
}

function uuid(value: unknown, name: string): string {
  const parsed = nonEmpty(value, name);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed)) throw new Error(`${name} must be a UUID`);
  return parsed;
}

function positiveInt(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${name} must be a positive integer`);
  return value as number;
}

export function parseTerminalizeBlockedGoalRequest(input: unknown): TerminalizeBlockedGoalRequest {
  const root = record(input, "terminalizeBlockedGoalRequest");
  exact(root, ["workspaceId", "sessionId", "deviceId", "membershipId", "repositoryId", "expectedAuthorityRevision", "expectedHead", "providerGoalId", "providerThreadId", "providerState", "terminalizationMode", "reason", "idempotencyKey"], "terminalizeBlockedGoalRequest");
  if (root.providerState !== "BLOCKED") throw new Error("providerState must be BLOCKED");
  const terminalizationMode = root.terminalizationMode === undefined ? "BOUND_GOAL" : root.terminalizationMode;
  if (!GOAL_TERMINALIZATION_MODES.includes(terminalizationMode as GoalTerminalizationMode)) throw new Error("unsupported terminalization mode");
  return {
    workspaceId: uuid(root.workspaceId, "workspaceId"),
    sessionId: uuid(root.sessionId, "sessionId"),
    deviceId: uuid(root.deviceId, "deviceId"),
    membershipId: uuid(root.membershipId, "membershipId"),
    repositoryId: uuid(root.repositoryId, "repositoryId"),
    expectedAuthorityRevision: positiveInt(root.expectedAuthorityRevision, "expectedAuthorityRevision"),
    expectedHead: nonEmpty(root.expectedHead, "expectedHead"),
    providerGoalId: nonEmpty(root.providerGoalId, "providerGoalId"),
    providerThreadId: nonEmpty(root.providerThreadId, "providerThreadId"),
    providerState: "BLOCKED",
    terminalizationMode: terminalizationMode as GoalTerminalizationMode,
    reason: nonEmpty(root.reason, "reason"),
    idempotencyKey: nonEmpty(root.idempotencyKey, "idempotencyKey"),
  };
}

export function parseGoalSuccessorRequest(input: unknown): GoalSuccessorRequest {
  const root = record(input, "goalSuccessorRequest");
  exact(root, ["workspaceId", "predecessorProviderGoalId", "predecessorProviderThreadId", "successorProviderGoalId", "successorProviderThreadId", "successorProviderState", "goalGitCustodyId", "goalGitCustodyRevision", "goalGitCustodyIdentityDigest", "reason", "idempotencyKey"], "goalSuccessorRequest");
  if (root.successorProviderState !== "ACTIVE") throw new Error("successorProviderState must be ACTIVE");
  if (root.predecessorProviderGoalId === root.successorProviderGoalId || root.predecessorProviderThreadId === root.successorProviderThreadId) throw new Error("successor provider identities must be distinct");
  const custodyFields = [root.goalGitCustodyId, root.goalGitCustodyRevision, root.goalGitCustodyIdentityDigest];
  const custodyPresent = custodyFields.some((value) => value !== undefined);
  if (custodyPresent && custodyFields.some((value) => value === undefined)) throw new Error("Goal Git custody assertion must include id, revision, and identity digest");
  if (custodyPresent && (typeof root.goalGitCustodyId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(root.goalGitCustodyId) || typeof root.goalGitCustodyIdentityDigest !== "string" || !/^[a-f0-9]{64}$/i.test(root.goalGitCustodyIdentityDigest))) {
    throw new Error("Goal Git custody assertion identity is invalid");
  }
  return {
    workspaceId: uuid(root.workspaceId, "workspaceId"),
    predecessorProviderGoalId: nonEmpty(root.predecessorProviderGoalId, "predecessorProviderGoalId"),
    predecessorProviderThreadId: nonEmpty(root.predecessorProviderThreadId, "predecessorProviderThreadId"),
    successorProviderGoalId: nonEmpty(root.successorProviderGoalId, "successorProviderGoalId"),
    successorProviderThreadId: nonEmpty(root.successorProviderThreadId, "successorProviderThreadId"),
    successorProviderState: "ACTIVE",
    ...(custodyPresent ? { goalGitCustodyId: nonEmpty(root.goalGitCustodyId, "goalGitCustodyId"), goalGitCustodyRevision: positiveInt(root.goalGitCustodyRevision, "goalGitCustodyRevision"), goalGitCustodyIdentityDigest: nonEmpty(root.goalGitCustodyIdentityDigest, "goalGitCustodyIdentityDigest").toLowerCase() } : {}),
    reason: nonEmpty(root.reason, "reason"),
    idempotencyKey: nonEmpty(root.idempotencyKey, "idempotencyKey"),
  };
}

export function parseGoalLifecycleCloseoutRequest(input: unknown): GoalLifecycleCloseoutRequest {
  const root = record(input, "goalLifecycleCloseoutRequest");
  exact(root, [
    "workspaceId", "codexGoalId", "providerGoalId", "finalObservedProviderState", "rewritten", "planloopClosed",
    "closeoutMode", "acceptedCandidateDiffSha256", "acceptedCandidateEscrowDigest", "candidateIdentityPreserved",
    "candidateBytesPreserved", "goalGitCustodyId", "goalGitCustodyRevision", "goalGitCustodyIdentityDigest", "idempotencyKey",
  ], "goalLifecycleCloseoutRequest");
  if (root.finalObservedProviderState !== "BLOCKED") throw new Error("finalObservedProviderState must remain BLOCKED");
  if (root.rewritten !== false) throw new Error("rewritten must be false");
  if (root.planloopClosed !== true) throw new Error("planloopClosed must be true");
  if (root.candidateIdentityPreserved !== true) throw new Error("candidateIdentityPreserved must be true");
  const acceptedCandidateDiffSha256 = nonEmpty(root.acceptedCandidateDiffSha256, "acceptedCandidateDiffSha256").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(acceptedCandidateDiffSha256)) throw new Error("acceptedCandidateDiffSha256 must be a SHA-256 digest");
  const acceptedCandidateEscrowDigest = root.acceptedCandidateEscrowDigest === null
    ? null
    : nonEmpty(root.acceptedCandidateEscrowDigest, "acceptedCandidateEscrowDigest").toLowerCase();
  if (acceptedCandidateEscrowDigest !== null && !/^[a-f0-9]{64}$/.test(acceptedCandidateEscrowDigest)) {
    throw new Error("acceptedCandidateEscrowDigest must be a SHA-256 digest or null");
  }
  const candidateBytesPreserved = parseCandidateByteCustodyState(root.candidateBytesPreserved);
  if (candidateBytesPreserved === "VERIFIED" && acceptedCandidateEscrowDigest === null) {
    throw new Error("VERIFIED candidate bytes require an escrow digest");
  }
  if (candidateBytesPreserved === "NOT_PROVEN" && acceptedCandidateEscrowDigest !== null) {
    throw new Error("NOT_PROVEN candidate bytes cannot claim an escrow digest");
  }
  const custodyFields = [root.goalGitCustodyId, root.goalGitCustodyRevision, root.goalGitCustodyIdentityDigest];
  const custodyPresent = custodyFields.some((value) => value !== undefined);
  if (custodyPresent && custodyFields.some((value) => value === undefined)) throw new Error("Goal Git custody assertion must include id, revision, and identity digest");
  if (custodyPresent && (typeof root.goalGitCustodyId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(root.goalGitCustodyId) || !Number.isInteger(root.goalGitCustodyRevision) || (root.goalGitCustodyRevision as number) < 1 || typeof root.goalGitCustodyIdentityDigest !== "string" || !/^[a-f0-9]{64}$/i.test(root.goalGitCustodyIdentityDigest))) throw new Error("Goal Git custody assertion is invalid");
  return {
    workspaceId: uuid(root.workspaceId, "workspaceId"),
    codexGoalId: nonEmpty(root.codexGoalId, "codexGoalId"),
    providerGoalId: nonEmpty(root.providerGoalId, "providerGoalId"),
    finalObservedProviderState: "BLOCKED",
    rewritten: false,
    planloopClosed: true,
    closeoutMode: parseGoalLifecycleCloseoutMode(root.closeoutMode),
    acceptedCandidateDiffSha256,
    acceptedCandidateEscrowDigest,
    candidateIdentityPreserved: true,
    candidateBytesPreserved,
    ...(custodyPresent ? { goalGitCustodyId: uuid(root.goalGitCustodyId, "goalGitCustodyId"), goalGitCustodyRevision: positiveInt(root.goalGitCustodyRevision, "goalGitCustodyRevision"), goalGitCustodyIdentityDigest: nonEmpty(root.goalGitCustodyIdentityDigest, "goalGitCustodyIdentityDigest").toLowerCase() } : {}),
    idempotencyKey: nonEmpty(root.idempotencyKey, "idempotencyKey"),
  };
}
