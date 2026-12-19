import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";
import {
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
  type GoalGitCustodyObservationV1Envelope,
  type GoalGitCustodyObservationV1Facts,
  type GoalGitCustodyObservationV2Envelope,
} from "./goalGitCustodyObservation.js";
import {
  GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION,
  goalGitLifecycleReconciliationV2MatchesObservation,
  parseGoalGitLifecycleReconciliation,
  parseGoalGitLifecycleReconciliationV2,
  type GoalGitLifecycleReconciliation,
  type GoalGitLifecycleReconciliationV2,
} from "./goalGitLifecycle.js";

type GoalGitCustodyLifecycleReconciliation = GoalGitLifecycleReconciliation | GoalGitLifecycleReconciliationV2;
type GoalGitCustodyDeviceAttestation = GoalGitCustodyObservationV1Envelope | GoalGitCustodyObservationV2Envelope;

export const GOAL_GIT_CUSTODY_CONTRACT_VERSION = "GOAL_GIT_CUSTODY_V1" as const;

export const GOAL_GIT_CUSTODY_STATES = [
  "WORKING",
  "CANDIDATE_ACCEPTED",
  "COMMIT_ELIGIBLE",
  "COMMITTED",
  "PUSH_ELIGIBLE",
  "PUSH_OBSERVED",
  "INTEGRATION_PROVEN",
  "SOURCE_CUSTODY_CLOSED",
  "RETIREMENT_ELIGIBLE",
  "RETIRED",
  "RECONCILIATION_REQUIRED",
  "CUSTODY_STALE",
] as const;
export type GoalGitCustodyState = typeof GOAL_GIT_CUSTODY_STATES[number];

export const GOAL_GIT_CUSTODY_SUCCESSOR_ADMISSIONS = ["ALLOWED", "BLOCKED"] as const;
export type GoalGitCustodySuccessorAdmission = typeof GOAL_GIT_CUSTODY_SUCCESSOR_ADMISSIONS[number];

export const GOAL_GIT_CUSTODY_WRITER_STATUSES = ["ACTIVE", "RELEASED", "FENCED", "SUPERSEDED", "UNPROVEN"] as const;
export type GoalGitCustodyWriterStatus = typeof GOAL_GIT_CUSTODY_WRITER_STATUSES[number];

export const GOAL_GIT_CUSTODY_REASON_CODES = [
  "NO_SOURCE_CHANGE_TERMINAL",
  "PM_ACCEPTANCE_MISSING",
  "PM_ACCEPTANCE_INVALID",
  "VERIFIER_NOT_PASS",
  "ESCROW_NOT_DURABLE",
  "CANDIDATE_BYTES_MISMATCH",
  "GOAL_DELTA_MISMATCH",
  "CURRENT_IDENTITY_UNAVAILABLE",
  "CUSTODY_IDENTITY_MISMATCH",
  "WRITER_LEASE_MISMATCH",
  "WRITER_TRANSITION_INVALID",
  "ACTIVE_WRITER_REQUIRED_FOR_COMMIT",
  "SUPERSEDING_WRITER_ACTIVE",
  "OVERLAPPING_WRITER",
  "OUT_OF_SCOPE_BYTES",
  "INDEX_NOT_EMPTY",
  "CANONICAL_ANCESTRY_NOT_ADMISSIBLE",
  "COMMIT_NOT_OBSERVED",
  "COMMIT_TREE_MISMATCH",
  "EXPECTED_PARENT_MISMATCH",
  "REMOTE_READBACK_NOT_FRESH",
  "REMOTE_COMMIT_NOT_OBSERVED",
  "EXTRA_LOCAL_COMMITS",
  "FORCE_PUSH_REQUIRED",
  "PUSH_AUTHORITY_MISSING",
  "LINEAGE_ADVANCED",
  "INTEGRATION_NOT_PROVEN",
  "WRITER_CUSTODY_NOT_TERMINAL",
  "AMBIGUOUS_SOURCE_BYTES",
  "DURABLE_ESCROW_NOT_EXTERNAL",
  "WORKTREE_NOT_CLEAN",
  "WORKTREE_STATE_UNKNOWN",
  "UNTRACKED_BYTES_PRESENT",
  "UNIQUE_COMMITS_PRESENT",
  "ACTIVE_WRITER",
  "CHILD_GOAL_REFERENCES_CUSTODY",
  "REMOTE_CONTAINMENT_NOT_PROVEN",
  "RETIRED_WITHOUT_CLOSED_CUSTODY",
  "RETIREMENT_OBSERVATION_INCOMPLETE",
  "GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED",
] as const;
export type GoalGitCustodyReasonCode = typeof GOAL_GIT_CUSTODY_REASON_CODES[number];

const SHA256 = /^[a-f0-9]{64}$/i;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface GoalGitCustodyIdentity {
  repositoryBindingId: string;
  goalId: string;
  goalVersionId: string;
  custodyRevision: number;
  writerLease: {
    leaseId: string;
    epoch: number;
    fencingToken: number;
    leaseDigest: string;
  };
  acceptedCandidate: {
    baselineCommit: string;
    escrowDigest: string;
    diffSha256: string;
    changedPathsDigest: string;
  };
}

/** Current custody identity deliberately excludes the historical writer lease anchor. */
export interface GoalGitCustodyCurrentIdentity {
  repositoryBindingId: string;
  goalId: string;
  goalVersionId: string;
  custodyRevision: number;
  acceptedCandidate: {
    baselineCommit: string;
    escrowDigest: string;
    diffSha256: string;
    changedPathsDigest: string;
  };
}

export interface GoalGitCustodyWriterAuthority {
  status: GoalGitCustodyWriterStatus;
  referencedLeaseId: string | null;
  referencedLeaseDigest: string | null;
  currentEpoch: number | null;
  currentFencingToken: number | null;
  transitionProof: {
    valid: boolean;
    transition: "NONE" | "RELEASE" | "FENCE" | "SUPERSEDE";
    referencesAcceptedLease: boolean;
    occurredAfterIntegration: boolean;
  };
  supersedingWriterActive: boolean;
}

export interface GoalGitCustodyObservation {
  branchRef: string | null;
  worktreeRealpath: string | null;
  worktreeStatusDigest: string | null;
  worktreeState: "CLEAN" | "DIRTY" | "UNKNOWN";
  indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
  currentHead: string | null;
  canonicalHead: string | null;
  remoteHead: string | null;
  committedSha: string | null;
  containment: "PROVEN" | "NOT_PROVEN" | "UNKNOWN";
  uniqueCommits: readonly string[];
  untrackedState: "NONE" | "PRESENT" | "UNKNOWN";
}

export interface GoalGitCustodyProofs {
  pmAcceptance: "VALID" | "INVALID" | "ABSENT";
  verifier: "PASS" | "FAIL" | "ABSENT";
  durableEscrowVerified: boolean;
  currentCandidateBytesMatchEscrow: boolean;
  observedGoalOwnedDeltaMatches: boolean;
  outOfScopeBytes: boolean;
  overlappingWriter: boolean;
  canonicalAncestryAdmissible: boolean;
  matchingCommitObserved: boolean;
  commitTreeMatchesAcceptedRevision: boolean;
  expectedParentMatches: boolean;
  extraLocalCommits: boolean;
  freshRemoteReadback: boolean;
  remoteContainsMatchingCommit: boolean;
  forcePushRequired: boolean;
  explicitPushAuthority: boolean;
  canonicalLineageAdvanced: boolean;
  remoteLineageAdvanced: boolean;
  integrationContainmentProven: boolean;
  remoteContainmentProven: boolean;
  ambiguousUniqueSourceBytes: boolean;
  childGoalReferencesCustody: boolean;
  durableEscrowOutsideDisposableWorkspace: boolean;
  retirementObserved: boolean;
}

export type GoalGitCustodyEvaluationInput =
  | {
      mode: "SOURCE_CHANGE";
      acceptedIdentity: GoalGitCustodyIdentity;
      currentAuthorityReadback: GoalGitCustodyCurrentIdentity;
      currentWriterAuthority: GoalGitCustodyWriterAuthority;
      observation: GoalGitCustodyObservation;
      proofs: GoalGitCustodyProofs;
      deviceAttestation?: GoalGitCustodyDeviceAttestation;
      lifecycleReconciliation?: GoalGitCustodyLifecycleReconciliation;
    }
  | {
      mode: "NO_SOURCE_CHANGE";
      repositoryBindingId: string;
      goalId: string;
      goalVersionId: string;
      explicitTerminalProof: true;
    }
  | {
      mode: "NO_SOURCE_CHANGE";
      schemaVersion: 2;
      repositoryBindingId: string;
      goalId: string;
      goalVersionId: string;
      explicitTerminalProof: true;
      closureEventId: string;
      closureDigest: string;
      terminalAuditEventId: string;
      terminalEventDigest: string;
      terminalProofDigest: string;
      observationDigest: string;
      requestId: string;
      requestDigest: string;
      writerLeaseId: string;
      writerEpoch: number;
      writerFencingToken: number;
      writerLeaseDigest: string;
      jobId: string;
      executionRunId: string;
      repositoryId: string;
      baselineHead: string;
    };

export interface GoalGitCustodyDecision {
  state: GoalGitCustodyState;
  commitEligible: boolean;
  pushEligible: boolean;
  sourceCustodyClosed: boolean;
  retirementEligible: boolean;
  successorAdmission: GoalGitCustodySuccessorAdmission;
  reasons: readonly GoalGitCustodyReasonCode[];
  /** Present only when strict lifecycle evidence was supplied with the evaluation. */
  lifecycleReconciliation?: GoalGitCustodyLifecycleReconciliation;
}

function fail(message: string): never {
  throw new Error("GOAL_GIT_CUSTODY_INVALID:" + message);
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(name + "_MUST_BE_OBJECT");
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(name + "_UNKNOWN_FIELD_" + key);
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(name + "_REQUIRED");
  return value.trim();
}

function uuid(value: unknown, name: string): string {
  const normalized = text(value, name).toLowerCase();
  if (!UUID.test(normalized)) fail(name + "_MUST_BE_UUID");
  return normalized;
}

function nullableText(value: unknown, name: string): string | null {
  if (value === null) return null;
  return text(value, name);
}

function digest(value: unknown, name: string): string {
  const normalized = text(value, name).toLowerCase();
  if (!SHA256.test(normalized)) fail(name + "_MUST_BE_SHA256");
  return normalized;
}

function commit(value: unknown, name: string): string {
  const normalized = text(value, name).toLowerCase();
  if (!COMMIT.test(normalized)) fail(name + "_MUST_BE_COMMIT");
  return normalized;
}

function nullableCommit(value: unknown, name: string): string | null {
  if (value === null) return null;
  return commit(value, name);
}

function positive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) fail(name + "_MUST_BE_POSITIVE_INTEGER");
  return value;
}

function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") fail(name + "_MUST_BE_BOOLEAN");
  return value;
}

function enumValue<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) fail(name + "_UNSUPPORTED");
  return value as T;
}

function parseCandidateIdentity(value: unknown, name: string): GoalGitCustodyIdentity["acceptedCandidate"] {
  const root = record(value, name);
  exact(root, ["baselineCommit", "escrowDigest", "diffSha256", "changedPathsDigest"], name);
  return {
    baselineCommit: commit(root.baselineCommit, name + ".baselineCommit"),
    escrowDigest: digest(root.escrowDigest, name + ".escrowDigest"),
    diffSha256: digest(root.diffSha256, name + ".diffSha256"),
    changedPathsDigest: digest(root.changedPathsDigest, name + ".changedPathsDigest"),
  };
}

export function parseGoalGitCustodyIdentity(value: unknown): GoalGitCustodyIdentity {
  const root = record(value, "acceptedIdentity");
  exact(root, ["repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "writerLease", "acceptedCandidate"], "acceptedIdentity");
  const writer = record(root.writerLease, "acceptedIdentity.writerLease");
  exact(writer, ["leaseId", "epoch", "fencingToken", "leaseDigest"], "acceptedIdentity.writerLease");
  return {
    repositoryBindingId: text(root.repositoryBindingId, "acceptedIdentity.repositoryBindingId"),
    goalId: text(root.goalId, "acceptedIdentity.goalId"),
    goalVersionId: text(root.goalVersionId, "acceptedIdentity.goalVersionId"),
    custodyRevision: positive(root.custodyRevision, "acceptedIdentity.custodyRevision"),
    writerLease: {
      leaseId: text(writer.leaseId, "acceptedIdentity.writerLease.leaseId"),
      epoch: positive(writer.epoch, "acceptedIdentity.writerLease.epoch"),
      fencingToken: positive(writer.fencingToken, "acceptedIdentity.writerLease.fencingToken"),
      leaseDigest: digest(writer.leaseDigest, "acceptedIdentity.writerLease.leaseDigest"),
    },
    acceptedCandidate: parseCandidateIdentity(root.acceptedCandidate, "acceptedIdentity.acceptedCandidate"),
  };
}

export function parseGoalGitCustodyCurrentIdentity(value: unknown): GoalGitCustodyCurrentIdentity {
  const root = record(value, "currentAuthorityReadback");
  exact(root, ["repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "acceptedCandidate"], "currentAuthorityReadback");
  return {
    repositoryBindingId: text(root.repositoryBindingId, "currentAuthorityReadback.repositoryBindingId"),
    goalId: text(root.goalId, "currentAuthorityReadback.goalId"),
    goalVersionId: text(root.goalVersionId, "currentAuthorityReadback.goalVersionId"),
    custodyRevision: positive(root.custodyRevision, "currentAuthorityReadback.custodyRevision"),
    acceptedCandidate: parseCandidateIdentity(root.acceptedCandidate, "currentAuthorityReadback.acceptedCandidate"),
  };
}

export function parseGoalGitCustodyWriterAuthority(value: unknown): GoalGitCustodyWriterAuthority {
  const root = record(value, "currentWriterAuthority");
  exact(root, ["status", "referencedLeaseId", "referencedLeaseDigest", "currentEpoch", "currentFencingToken", "transitionProof", "supersedingWriterActive"], "currentWriterAuthority");
  const proof = record(root.transitionProof, "currentWriterAuthority.transitionProof");
  exact(proof, ["valid", "transition", "referencesAcceptedLease", "occurredAfterIntegration"], "currentWriterAuthority.transitionProof");
  const currentEpoch = root.currentEpoch === null ? null : positive(root.currentEpoch, "currentWriterAuthority.currentEpoch");
  const currentFencingToken = root.currentFencingToken === null ? null : positive(root.currentFencingToken, "currentWriterAuthority.currentFencingToken");
  return {
    status: enumValue(root.status, GOAL_GIT_CUSTODY_WRITER_STATUSES, "currentWriterAuthority.status"),
    referencedLeaseId: nullableText(root.referencedLeaseId, "currentWriterAuthority.referencedLeaseId"),
    referencedLeaseDigest: root.referencedLeaseDigest === null ? null : digest(root.referencedLeaseDigest, "currentWriterAuthority.referencedLeaseDigest"),
    currentEpoch,
    currentFencingToken,
    transitionProof: {
      valid: boolean(proof.valid, "currentWriterAuthority.transitionProof.valid"),
      transition: enumValue(proof.transition, ["NONE", "RELEASE", "FENCE", "SUPERSEDE"] as const, "currentWriterAuthority.transitionProof.transition"),
      referencesAcceptedLease: boolean(proof.referencesAcceptedLease, "currentWriterAuthority.transitionProof.referencesAcceptedLease"),
      occurredAfterIntegration: boolean(proof.occurredAfterIntegration, "currentWriterAuthority.transitionProof.occurredAfterIntegration"),
    },
    supersedingWriterActive: boolean(root.supersedingWriterActive, "currentWriterAuthority.supersedingWriterActive"),
  };
}

function parseCommitList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length > 256) fail(name + "_MUST_BE_BOUNDED_ARRAY");
  const commits = value.map((item, index) => commit(item, name + "[" + index + "]"));
  if (new Set(commits).size !== commits.length) fail(name + "_MUST_BE_UNIQUE");
  return commits;
}

export function parseGoalGitCustodyObservation(value: unknown): GoalGitCustodyObservation {
  const root = record(value, "observation");
  exact(root, ["branchRef", "worktreeRealpath", "worktreeStatusDigest", "worktreeState", "indexState", "currentHead", "canonicalHead", "remoteHead", "committedSha", "containment", "uniqueCommits", "untrackedState"], "observation");
  return {
    branchRef: nullableText(root.branchRef, "observation.branchRef"),
    worktreeRealpath: nullableText(root.worktreeRealpath, "observation.worktreeRealpath"),
    worktreeStatusDigest: root.worktreeStatusDigest === null ? null : digest(root.worktreeStatusDigest, "observation.worktreeStatusDigest"),
    worktreeState: enumValue(root.worktreeState, ["CLEAN", "DIRTY", "UNKNOWN"] as const, "observation.worktreeState"),
    indexState: enumValue(root.indexState, ["EMPTY", "CONTAMINATED", "UNKNOWN"] as const, "observation.indexState"),
    currentHead: nullableCommit(root.currentHead, "observation.currentHead"),
    canonicalHead: nullableCommit(root.canonicalHead, "observation.canonicalHead"),
    remoteHead: nullableCommit(root.remoteHead, "observation.remoteHead"),
    committedSha: nullableCommit(root.committedSha, "observation.committedSha"),
    containment: enumValue(root.containment, ["PROVEN", "NOT_PROVEN", "UNKNOWN"] as const, "observation.containment"),
    uniqueCommits: parseCommitList(root.uniqueCommits, "observation.uniqueCommits"),
    untrackedState: enumValue(root.untrackedState, ["NONE", "PRESENT", "UNKNOWN"] as const, "observation.untrackedState"),
  };
}

function parseProofs(value: unknown): GoalGitCustodyProofs {
  const root = record(value, "proofs");
  const keys = [
    "pmAcceptance", "verifier", "durableEscrowVerified", "currentCandidateBytesMatchEscrow", "observedGoalOwnedDeltaMatches",
    "outOfScopeBytes", "overlappingWriter", "canonicalAncestryAdmissible", "matchingCommitObserved", "commitTreeMatchesAcceptedRevision",
    "expectedParentMatches", "freshRemoteReadback", "remoteContainsMatchingCommit", "forcePushRequired", "explicitPushAuthority",
    "extraLocalCommits",
    "canonicalLineageAdvanced", "remoteLineageAdvanced", "integrationContainmentProven", "remoteContainmentProven",
    "ambiguousUniqueSourceBytes", "childGoalReferencesCustody", "durableEscrowOutsideDisposableWorkspace", "retirementObserved",
  ] as const;
  exact(root, keys, "proofs");
  const bool = (key: (typeof keys)[number]): boolean => boolean(root[key], "proofs." + key);
  return {
    pmAcceptance: enumValue(root.pmAcceptance, ["VALID", "INVALID", "ABSENT"] as const, "proofs.pmAcceptance"),
    verifier: enumValue(root.verifier, ["PASS", "FAIL", "ABSENT"] as const, "proofs.verifier"),
    durableEscrowVerified: bool("durableEscrowVerified"),
    currentCandidateBytesMatchEscrow: bool("currentCandidateBytesMatchEscrow"),
    observedGoalOwnedDeltaMatches: bool("observedGoalOwnedDeltaMatches"),
    outOfScopeBytes: bool("outOfScopeBytes"),
    overlappingWriter: bool("overlappingWriter"),
    canonicalAncestryAdmissible: bool("canonicalAncestryAdmissible"),
    matchingCommitObserved: bool("matchingCommitObserved"),
    commitTreeMatchesAcceptedRevision: bool("commitTreeMatchesAcceptedRevision"),
    expectedParentMatches: bool("expectedParentMatches"),
    extraLocalCommits: bool("extraLocalCommits"),
    freshRemoteReadback: bool("freshRemoteReadback"),
    remoteContainsMatchingCommit: bool("remoteContainsMatchingCommit"),
    forcePushRequired: bool("forcePushRequired"),
    explicitPushAuthority: bool("explicitPushAuthority"),
    canonicalLineageAdvanced: bool("canonicalLineageAdvanced"),
    remoteLineageAdvanced: bool("remoteLineageAdvanced"),
    integrationContainmentProven: bool("integrationContainmentProven"),
    remoteContainmentProven: bool("remoteContainmentProven"),
    ambiguousUniqueSourceBytes: bool("ambiguousUniqueSourceBytes"),
    childGoalReferencesCustody: bool("childGoalReferencesCustody"),
    durableEscrowOutsideDisposableWorkspace: bool("durableEscrowOutsideDisposableWorkspace"),
    retirementObserved: bool("retirementObserved"),
  };
}

export function parseGoalGitCustodyEvaluationInput(value: unknown): GoalGitCustodyEvaluationInput {
  const root = record(value, "goalGitCustodyEvaluationInput");
  const mode = enumValue(root.mode, ["SOURCE_CHANGE", "NO_SOURCE_CHANGE"] as const, "mode");
  if (mode === "NO_SOURCE_CHANGE") {
    if (root.schemaVersion === 2) {
      exact(root, ["mode", "schemaVersion", "repositoryBindingId", "goalId", "goalVersionId", "explicitTerminalProof",
        "closureEventId", "closureDigest", "terminalAuditEventId", "terminalEventDigest", "terminalProofDigest", "observationDigest",
        "requestId", "requestDigest", "writerLeaseId", "writerEpoch", "writerFencingToken", "writerLeaseDigest", "jobId",
        "executionRunId", "repositoryId", "baselineHead"], "goalGitCustodyEvaluationInput");
      if (root.explicitTerminalProof !== true) fail("explicitTerminalProof_MUST_BE_TRUE");
      return {
        mode,
        schemaVersion: 2,
        repositoryBindingId: uuid(root.repositoryBindingId, "repositoryBindingId"),
        goalId: uuid(root.goalId, "goalId"),
        goalVersionId: uuid(root.goalVersionId, "goalVersionId"),
        explicitTerminalProof: true,
        closureEventId: uuid(root.closureEventId, "closureEventId"),
        closureDigest: digest(root.closureDigest, "closureDigest"),
        terminalAuditEventId: uuid(root.terminalAuditEventId, "terminalAuditEventId"),
        terminalEventDigest: digest(root.terminalEventDigest, "terminalEventDigest"),
        terminalProofDigest: digest(root.terminalProofDigest, "terminalProofDigest"),
        observationDigest: digest(root.observationDigest, "observationDigest"),
        requestId: text(root.requestId, "requestId"),
        requestDigest: digest(root.requestDigest, "requestDigest"),
        writerLeaseId: text(root.writerLeaseId, "writerLeaseId"),
        writerEpoch: positive(root.writerEpoch, "writerEpoch"),
        writerFencingToken: positive(root.writerFencingToken, "writerFencingToken"),
        writerLeaseDigest: digest(root.writerLeaseDigest, "writerLeaseDigest"),
        jobId: uuid(root.jobId, "jobId"),
        executionRunId: uuid(root.executionRunId, "executionRunId"),
        repositoryId: uuid(root.repositoryId, "repositoryId"),
        baselineHead: commit(root.baselineHead, "baselineHead"),
      };
    }
    exact(root, ["mode", "repositoryBindingId", "goalId", "goalVersionId", "explicitTerminalProof"], "goalGitCustodyEvaluationInput");
    if (root.explicitTerminalProof !== true) fail("explicitTerminalProof_MUST_BE_TRUE");
    return {
      mode,
      repositoryBindingId: text(root.repositoryBindingId, "repositoryBindingId"),
      goalId: text(root.goalId, "goalId"),
      goalVersionId: text(root.goalVersionId, "goalVersionId"),
      explicitTerminalProof: true,
    };
  }
  const evaluationKeys = ["mode", "acceptedIdentity", "currentAuthorityReadback", "currentWriterAuthority", "observation", "proofs"];
  if (Object.prototype.hasOwnProperty.call(root, "deviceAttestation")) evaluationKeys.push("deviceAttestation");
  if (Object.prototype.hasOwnProperty.call(root, "lifecycleReconciliation")) evaluationKeys.push("lifecycleReconciliation");
  exact(root, evaluationKeys, "goalGitCustodyEvaluationInput");
  const lifecycleReconciliation = root.lifecycleReconciliation === undefined
    ? undefined
    : (() => {
        const lifecycle = record(root.lifecycleReconciliation, "lifecycleReconciliation");
        return lifecycle.contractVersion === GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION
          ? parseGoalGitLifecycleReconciliationV2(lifecycle)
          : parseGoalGitLifecycleReconciliation(lifecycle);
      })();
  const deviceAttestation = Object.prototype.hasOwnProperty.call(root, "deviceAttestation")
    ? (() => {
        const attestation = record(root.deviceAttestation, "deviceAttestation");
        return attestation.requestVersion === 2
          ? parseGoalGitCustodyObservationV2(attestation)
          : parseGoalGitCustodyObservationV1(attestation);
      })()
    : undefined;
  return {
    mode,
    acceptedIdentity: parseGoalGitCustodyIdentity(root.acceptedIdentity),
    currentAuthorityReadback: parseGoalGitCustodyCurrentIdentity(root.currentAuthorityReadback),
    currentWriterAuthority: parseGoalGitCustodyWriterAuthority(root.currentWriterAuthority),
    observation: parseGoalGitCustodyObservation(root.observation),
    proofs: parseProofs(root.proofs),
    ...(deviceAttestation === undefined ? {} : { deviceAttestation }),
    ...(lifecycleReconciliation === undefined ? {} : { lifecycleReconciliation }),
  };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function goalGitCustodyIdentityDigest(identity: GoalGitCustodyIdentity): string {
  const value = parseGoalGitCustodyIdentity(identity);
  const bytes = canonicalContractBytes("GOAL_GIT_CUSTODY_IDENTITY", [
    ["repository_binding_id", value.repositoryBindingId],
    ["goal_id", value.goalId],
    ["goal_version_id", value.goalVersionId],
    ["custody_revision", String(value.custodyRevision)],
    ["lease_id", value.writerLease.leaseId],
    ["lease_epoch", String(value.writerLease.epoch)],
    ["lease_fencing_token", String(value.writerLease.fencingToken)],
    ["lease_digest", value.writerLease.leaseDigest],
    ["baseline_commit", value.acceptedCandidate.baselineCommit],
    ["escrow_digest", value.acceptedCandidate.escrowDigest],
    ["diff_sha256", value.acceptedCandidate.diffSha256],
    ["changed_paths_digest", value.acceptedCandidate.changedPathsDigest],
  ]);
  return sha256Hex(bytes);
}

function referenceIdentityMatches(accepted: GoalGitCustodyIdentity, current: GoalGitCustodyCurrentIdentity): boolean {
  return accepted.repositoryBindingId === current.repositoryBindingId
    && accepted.goalId === current.goalId
    && accepted.goalVersionId === current.goalVersionId
    && accepted.custodyRevision === current.custodyRevision
    && accepted.acceptedCandidate.baselineCommit === current.acceptedCandidate.baselineCommit
    && accepted.acceptedCandidate.escrowDigest === current.acceptedCandidate.escrowDigest
    && accepted.acceptedCandidate.diffSha256 === current.acceptedCandidate.diffSha256
    && accepted.acceptedCandidate.changedPathsDigest === current.acceptedCandidate.changedPathsDigest;
}

interface WriterAnalysis {
  stale: boolean;
  activeExact: boolean;
  terminalValid: boolean;
}

function analyzeWriterAuthority(
  accepted: GoalGitCustodyIdentity,
  authority: GoalGitCustodyWriterAuthority,
  terminalPrerequisiteProven: boolean,
): WriterAnalysis {
  const lease = accepted.writerLease;
  const referencesAccepted = authority.referencedLeaseId === lease.leaseId
    && authority.referencedLeaseDigest === lease.leaseDigest;
  const exactActive = authority.status === "ACTIVE"
    && referencesAccepted
    && authority.currentEpoch === lease.epoch
    && authority.currentFencingToken === lease.fencingToken
    && !authority.supersedingWriterActive;
  if (authority.status === "ACTIVE") return { stale: !exactActive, activeExact: exactActive, terminalValid: false };
  if (authority.status === "UNPROVEN") return { stale: authority.supersedingWriterActive, activeExact: false, terminalValid: false };
  const expectedTransition = authority.status === "RELEASED"
    ? "RELEASE"
    : authority.status === "FENCED"
      ? "FENCE"
      : "SUPERSEDE";
  const currentEpoch = authority.currentEpoch;
  const currentFencingToken = authority.currentFencingToken;
  const countersPresent = currentEpoch !== null && currentFencingToken !== null;
  const countersAdmissible = authority.status === "RELEASED"
    ? countersPresent && currentEpoch >= lease.epoch && currentFencingToken >= lease.fencingToken
    : countersPresent && currentEpoch > lease.epoch && currentFencingToken > lease.fencingToken;
  const terminalValid = referencesAccepted
    && authority.transitionProof.valid
    && authority.transitionProof.transition === expectedTransition
    && authority.transitionProof.referencesAcceptedLease
    && authority.transitionProof.occurredAfterIntegration
    && terminalPrerequisiteProven
    && countersAdmissible
    && !authority.supersedingWriterActive;
  return { stale: !terminalValid, activeExact: false, terminalValid };
}

function decision(
  state: GoalGitCustodyState,
  commitEligible: boolean,
  pushEligible: boolean,
  sourceCustodyClosed: boolean,
  retirementEligible: boolean,
  successorAdmission: GoalGitCustodySuccessorAdmission,
  flags: Partial<Record<GoalGitCustodyReasonCode, boolean>>,
  lifecycleReconciliation?: GoalGitCustodyLifecycleReconciliation,
): GoalGitCustodyDecision {
  const reasons = GOAL_GIT_CUSTODY_REASON_CODES.filter(reason => flags[reason] === true);
  return {
    state,
    commitEligible,
    pushEligible,
    sourceCustodyClosed,
    retirementEligible,
    successorAdmission,
    reasons,
    ...(lifecycleReconciliation === undefined ? {} : { lifecycleReconciliation }),
  };
}

/**
 * Closeout is admitted only when V2 lifecycle and device evidence are the same
 * fresh envelope and that envelope names this custody identity and terminal
 * HEAD.  V1 status digests are deliberately not compared here: their producers
 * use different command flags/timing from the V2 raw-status anchor.
 */
function lifecycleV2CloseoutMatchesCustody(
  lifecycle: GoalGitCustodyLifecycleReconciliation | undefined,
  attestation: GoalGitCustodyDeviceAttestation | undefined,
  accepted: GoalGitCustodyIdentity,
  observation: GoalGitCustodyObservation,
): boolean {
  if (!lifecycle || lifecycle.contractVersion !== GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION
    || !attestation || attestation.requestVersion !== 2) return false;
  if (!goalGitLifecycleReconciliationV2MatchesObservation(lifecycle, attestation)) return false;
  const facts = attestation.facts;
  const writer = facts.companionInventory.worktrees.find(item => item.canonicalPathDigest === facts.writerWorktreeIdentity.pathDigest
    && item.device === facts.writerWorktreeIdentity.device && item.inode === facts.writerWorktreeIdentity.inode);
  const binding = writer?.binding;
  return facts.repositoryBindingId === accepted.repositoryBindingId
    && facts.goalId === accepted.goalId
    && facts.goalVersionId === accepted.goalVersionId
    && facts.custodyRevision === accepted.custodyRevision
    && facts.writerLeaseId === accepted.writerLease.leaseId
    && facts.observation.currentHead !== null
    && facts.observation.currentHead === observation.currentHead
    && facts.observation.worktreeState === observation.worktreeState
    && facts.observation.indexState === observation.indexState
    && binding !== undefined
    && binding.repositoryBindingId === accepted.repositoryBindingId
    && binding.goalId === accepted.goalId
    && binding.goalVersionId === accepted.goalVersionId
    && binding.custodyRevision === accepted.custodyRevision
    && binding.writerLeaseId === accepted.writerLease.leaseId
    && binding.writerEpoch === accepted.writerLease.epoch
    && binding.writerFencingToken === accepted.writerLease.fencingToken;
}

export function remoteContainsGoalGitCustodyCommit(observation: GoalGitCustodyObservationV1Facts["observation"]): boolean {
  return observation.committedSha !== null && observation.remoteHead !== null
    && observation.remoteObservedAt !== null
    && observation.remoteAncestors[0] === observation.remoteHead
    && observation.remoteAncestors.includes(observation.committedSha);
}

/** Matches the candidate to its pre-commit Tree and accounts for its integration. */
export function isExactGoalGitCustodyCandidateCommit(
  facts: Pick<GoalGitCustodyObservationV1Facts, "baselineCommit" | "observation" | "expectedCommitTreeOid">,
  expectedCommitTreeOid: string | null,
): boolean {
  const { baselineCommit, observation } = facts;
  const { committedSha, canonicalHead, uniqueCommits } = observation;
  const exactTree = committedSha !== null && committedSha !== baselineCommit
    && expectedCommitTreeOid !== null && facts.expectedCommitTreeOid === expectedCommitTreeOid
    && observation.commitTree === expectedCommitTreeOid && observation.expectedParent === baselineCommit
    && canonicalHead !== null && observation.currentHead === canonicalHead
    && observation.canonicalAncestors[0] === canonicalHead
    && observation.canonicalAncestors.includes(committedSha) && observation.canonicalAncestors.includes(baselineCommit)
    && observation.worktreeState === "CLEAN" && observation.indexState === "EMPTY";
  if (!exactTree) return false;
  if (uniqueCommits.length === 1) return canonicalHead === committedSha && uniqueCommits[0] === committedSha;
  return uniqueCommits.length === 0 && observation.integrationContainment === "PROVEN"
    && observation.remoteContainment === "PROVEN" && remoteContainsGoalGitCustodyCommit(observation)
    && observation.remoteAncestors.includes(canonicalHead);
}

export function evaluateGoalGitCustody(input: GoalGitCustodyEvaluationInput): GoalGitCustodyDecision {
  const parsed = parseGoalGitCustodyEvaluationInput(input);
  if (parsed.mode === "NO_SOURCE_CHANGE") {
    if ("schemaVersion" in parsed && parsed.schemaVersion === 2) {
      return decision("SOURCE_CUSTODY_CLOSED", false, false, true, false, "ALLOWED", { NO_SOURCE_CHANGE_TERMINAL: true });
    }
    // Legacy pre-binding terminal records have no Writer Lease to close. Cloud
    // successor admission separately checks the current lease ledger so this
    // remains compatible without letting an active lease bypass V2 closure.
    return decision("WORKING", false, false, false, false, "ALLOWED", { NO_SOURCE_CHANGE_TERMINAL: true });
  }

  const { acceptedIdentity: accepted, currentAuthorityReadback: current, currentWriterAuthority: authority, observation, proofs, lifecycleReconciliation } = parsed;
  const identityMatches = referenceIdentityMatches(accepted, current);
  const writer = analyzeWriterAuthority(
    accepted,
    authority,
    proofs.matchingCommitObserved && proofs.remoteContainsMatchingCommit && proofs.integrationContainmentProven,
  );
  const candidateBytesStale = proofs.pmAcceptance === "VALID" && !proofs.currentCandidateBytesMatchEscrow;
  const prematureRetirement = proofs.retirementObserved && !proofs.integrationContainmentProven;
  const stale = !identityMatches || writer.stale || authority.supersedingWriterActive || candidateBytesStale || prematureRetirement;
  const staleFlags: Partial<Record<GoalGitCustodyReasonCode, boolean>> = {
    CUSTODY_IDENTITY_MISMATCH: !identityMatches,
    WRITER_LEASE_MISMATCH: authority.status === "ACTIVE" && writer.stale,
    WRITER_TRANSITION_INVALID: authority.status !== "ACTIVE" && authority.status !== "UNPROVEN" && writer.stale,
    SUPERSEDING_WRITER_ACTIVE: authority.supersedingWriterActive,
    CURRENT_IDENTITY_UNAVAILABLE: false,
    CANDIDATE_BYTES_MISMATCH: candidateBytesStale,
    RETIRED_WITHOUT_CLOSED_CUSTODY: prematureRetirement,
  };
  if (stale) {
    return decision("CUSTODY_STALE", false, false, false, false, "BLOCKED", staleFlags);
  }

  const acceptanceValid = proofs.pmAcceptance === "VALID";
  const candidateAccepted = acceptanceValid && proofs.durableEscrowVerified;
  if (!acceptanceValid || !candidateAccepted) {
    return decision(
      proofs.pmAcceptance === "ABSENT" ? "WORKING" : "CANDIDATE_ACCEPTED",
      false,
      false,
      false,
      false,
      "BLOCKED",
      {
        PM_ACCEPTANCE_MISSING: proofs.pmAcceptance === "ABSENT",
        PM_ACCEPTANCE_INVALID: proofs.pmAcceptance === "INVALID",
        ESCROW_NOT_DURABLE: !proofs.durableEscrowVerified,
      },
    );
  }

  const signedFacts = parsed.deviceAttestation?.facts;
  const expectedCandidateAdvance = Boolean(signedFacts
    && signedFacts.baselineCommit === accepted.acceptedCandidate.baselineCommit
    && signedFacts.observation.currentHead === observation.currentHead
    && signedFacts.observation.canonicalHead === observation.canonicalHead
    && signedFacts.observation.committedSha === observation.committedSha
    && signedFacts.observation.remoteHead === observation.remoteHead
    && signedFacts.observation.worktreeState === observation.worktreeState
    && signedFacts.observation.indexState === observation.indexState
    && signedFacts.observation.uniqueCommits.length === observation.uniqueCommits.length
    && signedFacts.observation.uniqueCommits.every((sha, index) => sha === observation.uniqueCommits[index])
    && proofs.matchingCommitObserved && proofs.commitTreeMatchesAcceptedRevision
    && proofs.expectedParentMatches && !proofs.extraLocalCommits
    && isExactGoalGitCustodyCandidateCommit(signedFacts, signedFacts.expectedCommitTreeOid));
  const reconciliation = ((proofs.canonicalLineageAdvanced && !expectedCandidateAdvance) || proofs.remoteLineageAdvanced)
    && !proofs.integrationContainmentProven;
  if (reconciliation) {
    return decision("RECONCILIATION_REQUIRED", false, false, false, false, "BLOCKED", { LINEAGE_ADVANCED: true });
  }

  const commitObserved = proofs.matchingCommitObserved && observation.committedSha !== null;
  const commitPrerequisites = proofs.verifier === "PASS"
    && proofs.currentCandidateBytesMatchEscrow
    && proofs.observedGoalOwnedDeltaMatches
    && !proofs.outOfScopeBytes
    && !proofs.overlappingWriter
    && observation.indexState === "EMPTY"
    && proofs.canonicalAncestryAdmissible
    && writer.activeExact;
  const commitEligible = commitPrerequisites && !commitObserved;
  if (commitEligible) {
    return decision("COMMIT_ELIGIBLE", true, false, false, false, "BLOCKED", {
      VERIFIER_NOT_PASS: false,
    });
  }

  if (!commitObserved) {
    return decision("CANDIDATE_ACCEPTED", false, false, false, false, "BLOCKED", {
      VERIFIER_NOT_PASS: proofs.verifier !== "PASS",
      CANDIDATE_BYTES_MISMATCH: !proofs.currentCandidateBytesMatchEscrow,
      GOAL_DELTA_MISMATCH: !proofs.observedGoalOwnedDeltaMatches,
      ACTIVE_WRITER_REQUIRED_FOR_COMMIT: !writer.activeExact,
      OVERLAPPING_WRITER: proofs.overlappingWriter,
      OUT_OF_SCOPE_BYTES: proofs.outOfScopeBytes,
      INDEX_NOT_EMPTY: observation.indexState !== "EMPTY",
      CANONICAL_ANCESTRY_NOT_ADMISSIBLE: !proofs.canonicalAncestryAdmissible,
      COMMIT_NOT_OBSERVED: true,
    });
  }

  const pushPrerequisites = proofs.commitTreeMatchesAcceptedRevision
    && proofs.expectedParentMatches
    && !proofs.extraLocalCommits
    && proofs.freshRemoteReadback
    && !proofs.forcePushRequired
    && proofs.explicitPushAuthority;
  const pushEligible = pushPrerequisites && !proofs.remoteContainsMatchingCommit;
  if (pushEligible) {
    return decision("PUSH_ELIGIBLE", false, true, false, false, "BLOCKED", {});
  }

  if (!proofs.remoteContainsMatchingCommit) {
    return decision("COMMITTED", false, false, false, false, "BLOCKED", {
      COMMIT_TREE_MISMATCH: !proofs.commitTreeMatchesAcceptedRevision,
      EXPECTED_PARENT_MISMATCH: !proofs.expectedParentMatches,
      EXTRA_LOCAL_COMMITS: proofs.extraLocalCommits,
      REMOTE_READBACK_NOT_FRESH: !proofs.freshRemoteReadback,
      FORCE_PUSH_REQUIRED: proofs.forcePushRequired,
      PUSH_AUTHORITY_MISSING: !proofs.explicitPushAuthority,
      REMOTE_COMMIT_NOT_OBSERVED: true,
    });
  }

  if (!proofs.integrationContainmentProven) {
    return decision("PUSH_OBSERVED", false, false, false, false, "BLOCKED", { INTEGRATION_NOT_PROVEN: true });
  }

  const lifecycleSatisfied = lifecycleV2CloseoutMatchesCustody(
    lifecycleReconciliation,
    parsed.deviceAttestation,
    accepted,
    observation,
  );
  const sourceCustodyClosed = writer.terminalValid
    && proofs.durableEscrowVerified
    && !proofs.ambiguousUniqueSourceBytes
    && lifecycleSatisfied;
  const lifecycleBlocked = !lifecycleSatisfied;
  if (proofs.retirementObserved && !sourceCustodyClosed) {
    return decision("CUSTODY_STALE", false, false, false, false, "BLOCKED", {
      RETIRED_WITHOUT_CLOSED_CUSTODY: true,
      GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED: lifecycleBlocked,
    }, lifecycleReconciliation);
  }
  if (!sourceCustodyClosed) {
    return decision("INTEGRATION_PROVEN", false, false, false, false, "BLOCKED", {
      WRITER_CUSTODY_NOT_TERMINAL: !writer.terminalValid,
      ESCROW_NOT_DURABLE: !proofs.durableEscrowVerified,
      AMBIGUOUS_SOURCE_BYTES: proofs.ambiguousUniqueSourceBytes,
      GOAL_GIT_LIFECYCLE_RECONCILIATION_BLOCKED: lifecycleBlocked,
    }, lifecycleReconciliation);
  }

  const retirementEligible = proofs.remoteContainmentProven
    && proofs.durableEscrowOutsideDisposableWorkspace
    && observation.worktreeState === "CLEAN"
    && observation.indexState === "EMPTY"
    && observation.untrackedState === "NONE"
    && observation.uniqueCommits.length === 0
    && !proofs.childGoalReferencesCustody
    && !authority.supersedingWriterActive;
  if (proofs.retirementObserved && !retirementEligible) {
    return decision("SOURCE_CUSTODY_CLOSED", false, false, true, false, "ALLOWED", {
      RETIREMENT_OBSERVATION_INCOMPLETE: true,
      DURABLE_ESCROW_NOT_EXTERNAL: !proofs.durableEscrowOutsideDisposableWorkspace,
    }, lifecycleReconciliation);
  }
  if (proofs.retirementObserved) {
    return decision("RETIRED", false, false, true, true, "ALLOWED", {}, lifecycleReconciliation);
  }
  if (retirementEligible) {
    return decision("RETIREMENT_ELIGIBLE", false, false, true, true, "ALLOWED", {}, lifecycleReconciliation);
  }
  return decision("SOURCE_CUSTODY_CLOSED", false, false, true, false, "ALLOWED", {
    REMOTE_CONTAINMENT_NOT_PROVEN: !proofs.remoteContainmentProven,
    WORKTREE_NOT_CLEAN: observation.worktreeState === "DIRTY",
    WORKTREE_STATE_UNKNOWN: observation.worktreeState === "UNKNOWN",
    INDEX_NOT_EMPTY: observation.indexState !== "EMPTY",
    UNTRACKED_BYTES_PRESENT: observation.untrackedState !== "NONE",
    UNIQUE_COMMITS_PRESENT: observation.uniqueCommits.length > 0,
    CHILD_GOAL_REFERENCES_CUSTODY: proofs.childGoalReferencesCustody,
    DURABLE_ESCROW_NOT_EXTERNAL: !proofs.durableEscrowOutsideDisposableWorkspace,
  }, lifecycleReconciliation);
}
