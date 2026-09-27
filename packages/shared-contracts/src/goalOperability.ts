export const GOAL_CANONICAL_STATES = [
  "ACTIVE",
  "CLOSED_PASS",
  "CLOSED_PASS_WITH_DECLARED_LIMITS",
  "CLOSED_NOT_ACHIEVED",
  "CANCELLED",
] as const;
export type GoalCanonicalState = typeof GOAL_CANONICAL_STATES[number];

export const GOAL_OPERABILITY_STATES = ["RUNNABLE", "AUTO_WAIT", "HUMAN_REQUIRED", "TERMINAL"] as const;
export type GoalOperability = typeof GOAL_OPERABILITY_STATES[number];
export type GoalOperabilityState = GoalOperability;
export const GOAL_OPERABILITY = GOAL_OPERABILITY_STATES;

export const HUMAN_GATE_REASONS = [
  "AUTHORITY_REQUIRED",
  "CUSTODY_MATERIAL_REQUIRED",
  "NORMATIVE_DECISION_REQUIRED",
  "IRREVERSIBLE_AMBIGUITY",
  "EXTERNAL_OWNERSHIP_REQUIRED",
] as const;
export type HumanGateReason = typeof HUMAN_GATE_REASONS[number];

export const AUTO_WAIT_REASONS = [
  "CI_PENDING",
  "PROVIDER_OUTAGE",
  "STALE_CONTEXT",
  "INSUFFICIENT_EVIDENCE",
  "DEPLOYMENT_PROPAGATION",
  "RECOVERABLE_WRITER_LOSS",
  "DISCOVERY_REQUIRED",
  "RECOVERY_REQUIRED",
  "PROVIDER_BLOCKED_NATIVE",
] as const;
export type AutoWaitReason = typeof AUTO_WAIT_REASONS[number];

/**
 * Provider `BLOCKED` is an observation, not an operability decision.  A
 * A known classification may project to a human gate or terminal state. An
 * unclassified observation is epistemic uncertainty, so it takes the safe
 * autonomous discovery/re-observe lane instead of inventing a policy gate.
 */
export const PROVIDER_BLOCK_CLASSIFICATIONS = [
  "CI_PENDING",
  "PROVIDER_OUTAGE",
  "OAUTH_CONSENT_REQUIRED",
  "CREDENTIAL_MATERIAL_REQUIRED",
  "EXTERNAL_OWNER_REQUIRED",
  "NORMATIVE_DECISION_REQUIRED",
  "DISCOVERY_REQUIRED",
  "RECOVERABLE_WRITER_LOSS",
  "RECOVERY_REQUIRED",
  "TERMINATED_NO_SUCCESSOR",
] as const;
export type ProviderBlockClassification = typeof PROVIDER_BLOCK_CLASSIFICATIONS[number];

export interface GoalOperabilityInput {
  goalState?: string | null;
  executable?: boolean;
  capabilityAvailable?: boolean;
  authorityValid?: boolean | "UNKNOWN";
  policyAllows?: boolean;
  freshRealityMatches?: boolean;
  preconditionsHold?: boolean;
  writerCustodyValid?: boolean;
  writerRequired?: boolean;
  resourceEnvelopePermits?: boolean;
  humanGateReason?: HumanGateReason | null;
  missingCredentialMaterial?: boolean;
  authorityUnknown?: boolean;
  providerState?: string | null;
  /** Required evidence/classification when providerState is BLOCKED. */
  providerBlockClassification?: ProviderBlockClassification | string | null;
  /** Optional aliases used by existing provider readback adapters. */
  providerBlockedReason?: ProviderBlockClassification | string | null;
  providerTerminationConfirmed?: boolean;
  providerSuccessorAvailable?: boolean;
  failureKind?: string | null;
  pendingKind?: string | null;
  discoveryRequired?: boolean;
  recoveryRequired?: boolean;
  missingPublicArtifact?: boolean;
  discoverableCapabilityMissing?: boolean;
  unknownIrreversibleEffect?: boolean;
}

export interface GoalOperabilityResult {
  operability: GoalOperability;
  reasonCode: string;
  humanGateReason: HumanGateReason | null;
  goalState: GoalCanonicalState | null;
  executionAuthorized: boolean;
}

function canonicalState(value: string | null | undefined): GoalCanonicalState | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase();
  return (GOAL_CANONICAL_STATES as readonly string[]).includes(normalized) ? normalized as GoalCanonicalState : null;
}

function humanReason(value: unknown): HumanGateReason | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toUpperCase() as HumanGateReason;
  return (HUMAN_GATE_REASONS as readonly string[]).includes(normalized) ? normalized : null;
}

function pendingReason(value: string | null | undefined): AutoWaitReason | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase();
  const aliases: Record<string, AutoWaitReason> = {
    CI: "CI_PENDING", CI_PENDING: "CI_PENDING", PROVIDER_OUTAGE: "PROVIDER_OUTAGE", OUTAGE: "PROVIDER_OUTAGE",
    STALE_CONTEXT: "STALE_CONTEXT", INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE", EVIDENCE: "INSUFFICIENT_EVIDENCE",
    TEST_FAILURE: "RECOVERY_REQUIRED", BUILD_FAILURE: "RECOVERY_REQUIRED",
    DEPLOYMENT_PROPAGATION: "DEPLOYMENT_PROPAGATION", DEPLOYMENT: "DEPLOYMENT_PROPAGATION",
    RECOVERABLE_WRITER_LOSS: "RECOVERABLE_WRITER_LOSS", WRITER_LOSS: "RECOVERABLE_WRITER_LOSS",
    DISCOVERY_REQUIRED: "DISCOVERY_REQUIRED", MISSING_PUBLIC_ARTIFACT: "DISCOVERY_REQUIRED", DISCOVERABLE_CAPABILITY_MISSING: "DISCOVERY_REQUIRED", RECOVERY_REQUIRED: "RECOVERY_REQUIRED",
  };
  return aliases[normalized] ?? null;
}

export function resolveProviderBlockedOperability(input: GoalOperabilityInput, state: GoalCanonicalState | null = canonicalState(input.goalState)): GoalOperabilityResult {
  const raw = input.providerBlockClassification ?? input.providerBlockedReason ?? input.pendingKind ?? input.failureKind;
  const classification = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (input.providerTerminationConfirmed === true && input.providerSuccessorAvailable === false) {
    return { operability: "TERMINAL", reasonCode: "PROVIDER_TERMINATED_NO_SUCCESSOR", humanGateReason: null, goalState: state, executionAuthorized: false };
  }
  if (["TERMINATED_NO_SUCCESSOR", "PROVIDER_TERMINATED_NO_SUCCESSOR", "TERMINATED", "PERMANENTLY_TERMINATED"].includes(classification)) {
    return { operability: "TERMINAL", reasonCode: "PROVIDER_TERMINATED_NO_SUCCESSOR", humanGateReason: null, goalState: state, executionAuthorized: false };
  }
  const autoWait: Record<string, AutoWaitReason> = {
    CI_PENDING: "CI_PENDING",
    CI: "CI_PENDING",
    PROVIDER_OUTAGE: "PROVIDER_OUTAGE",
    OUTAGE: "PROVIDER_OUTAGE",
    DISCOVERY_REQUIRED: "DISCOVERY_REQUIRED",
    RECOVERABLE_WRITER_LOSS: "RECOVERABLE_WRITER_LOSS",
    RECOVERY_REQUIRED: "RECOVERY_REQUIRED",
  };
  const autoReason = autoWait[classification];
  if (autoReason) return { operability: "AUTO_WAIT", reasonCode: autoReason, humanGateReason: null, goalState: state, executionAuthorized: false };
  const humanWait: Record<string, HumanGateReason> = {
    OAUTH_CONSENT_REQUIRED: "AUTHORITY_REQUIRED",
    AUTHORITY_REQUIRED: "AUTHORITY_REQUIRED",
    CREDENTIAL_MATERIAL_REQUIRED: "CUSTODY_MATERIAL_REQUIRED",
    CUSTODY_MATERIAL_REQUIRED: "CUSTODY_MATERIAL_REQUIRED",
    EXTERNAL_OWNER_REQUIRED: "EXTERNAL_OWNERSHIP_REQUIRED",
    EXTERNAL_OWNERSHIP_REQUIRED: "EXTERNAL_OWNERSHIP_REQUIRED",
    NORMATIVE_DECISION_REQUIRED: "NORMATIVE_DECISION_REQUIRED",
  };
  const human = humanWait[classification];
  if (human) return { operability: "HUMAN_REQUIRED", reasonCode: human, humanGateReason: human, goalState: state, executionAuthorized: false };
  return {
    operability: "AUTO_WAIT",
    reasonCode: "DISCOVERY_REQUIRED",
    humanGateReason: null,
    goalState: state,
    executionAuthorized: false,
  };
}

/**
 * Derive a runtime operability projection without turning it into a Goal
 * lifecycle state. Provider BLOCKED stays a native fact until a bounded
 * reason/evidence classification is supplied to the resolver.
 */
export function deriveGoalOperability(input: GoalOperabilityInput): GoalOperabilityResult {
  const state = canonicalState(input.goalState);
  if (state && state !== "ACTIVE") return { operability: "TERMINAL", reasonCode: "GOAL_TERMINAL", humanGateReason: null, goalState: state, executionAuthorized: false };
  const explicitHumanReason = humanReason(input.humanGateReason);
  if (explicitHumanReason) return { operability: "HUMAN_REQUIRED", reasonCode: explicitHumanReason, humanGateReason: explicitHumanReason, goalState: state, executionAuthorized: false };
  if (input.missingCredentialMaterial) return { operability: "HUMAN_REQUIRED", reasonCode: "CUSTODY_MATERIAL_REQUIRED", humanGateReason: "CUSTODY_MATERIAL_REQUIRED", goalState: state, executionAuthorized: false };
  if (input.authorityUnknown || input.authorityValid === "UNKNOWN") return { operability: "HUMAN_REQUIRED", reasonCode: "AUTHORITY_REQUIRED", humanGateReason: "AUTHORITY_REQUIRED", goalState: state, executionAuthorized: false };
  if (input.unknownIrreversibleEffect) return { operability: "HUMAN_REQUIRED", reasonCode: "IRREVERSIBLE_AMBIGUITY", humanGateReason: "IRREVERSIBLE_AMBIGUITY", goalState: state, executionAuthorized: false };
  if (input.discoveryRequired || input.missingPublicArtifact || input.discoverableCapabilityMissing) return { operability: "AUTO_WAIT", reasonCode: "DISCOVERY_REQUIRED", humanGateReason: null, goalState: state, executionAuthorized: false };
  if (input.recoveryRequired) return { operability: "AUTO_WAIT", reasonCode: "RECOVERY_REQUIRED", humanGateReason: null, goalState: state, executionAuthorized: false };
  if (input.providerState?.trim().toUpperCase() === "BLOCKED") return resolveProviderBlockedOperability(input, state);
  const pending = pendingReason(input.pendingKind) ?? pendingReason(input.failureKind);
  if (pending) return { operability: "AUTO_WAIT", reasonCode: pending, humanGateReason: null, goalState: state, executionAuthorized: false };
  if (input.capabilityAvailable === false || input.policyAllows === false || input.freshRealityMatches === false || input.preconditionsHold === false || input.resourceEnvelopePermits === false || (input.writerRequired === true && input.writerCustodyValid === false)) {
    return { operability: "AUTO_WAIT", reasonCode: "RECOVERY_REQUIRED", humanGateReason: null, goalState: state, executionAuthorized: false };
  }
  const executable = input.executable ?? (
    input.capabilityAvailable === true
    && input.authorityValid === true
    && input.policyAllows === true
    && input.freshRealityMatches === true
    && input.preconditionsHold === true
    && (input.writerRequired !== true || input.writerCustodyValid === true)
    && input.resourceEnvelopePermits === true
  );
  if (executable) return { operability: "RUNNABLE", reasonCode: "EXECUTABLE", humanGateReason: null, goalState: state ?? "ACTIVE", executionAuthorized: true };
  return { operability: "AUTO_WAIT", reasonCode: "PRECONDITIONS_UNPROVEN", humanGateReason: null, goalState: state ?? "ACTIVE", executionAuthorized: false };
}

export const projectGoalOperability = deriveGoalOperability;
export const deriveGoalOperabilityV1 = deriveGoalOperability;
