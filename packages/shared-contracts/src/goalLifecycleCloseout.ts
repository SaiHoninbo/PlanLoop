import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";
import {
  GOAL_LIFECYCLE_CLOSEOUT_MODES,
  CANDIDATE_BYTE_CUSTODY_STATES,
  type CandidateByteCustodyState,
  type GoalLifecycleCloseoutMode,
} from "./goalLifecycle.js";

export const GOAL_LIFECYCLE_CLOSEOUT_CONTRACT_VERSION = "GOAL_LIFECYCLE_CLOSEOUT_V1" as const;
export const GOAL_LIFECYCLE_CLOSEOUT_METHOD = "POST" as const;
export const GOAL_LIFECYCLE_CLOSEOUT_PATH_PREFIX = "/v1/goals/" as const;
export const CUSTODY_VERIFICATION_METHODS = ["ENROLLED_DEVICE_ESCROW_ATTESTATION_V1"] as const;
export type CustodyVerificationMethod = typeof CUSTODY_VERIFICATION_METHODS[number];

export interface GoalLifecycleCloseoutAttestationRequest {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  codexGoalId: string;
  providerGoalId: string;
  providerThreadId: string;
  providerAttestationId: string;
  providerEvidenceDigest: string;
  finalObservedProviderState: "BLOCKED";
  rewritten: false;
  planloopClosed: true;
  closeoutMode: GoalLifecycleCloseoutMode;
  acceptedCandidateDiffSha256: string;
  acceptedCandidateEscrowDigest: string | null;
  candidateIdentityPreserved: true;
  candidateBytesPreserved: CandidateByteCustodyState;
  custodyVerificationMethod: CustodyVerificationMethod;
  baselineCommit: string;
  changedPathsDigest: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  goalRepoBindingId: string;
  goalVersionId: string;
  goalVersion: number;
  goalContractDigest: string;
  authorityRevision: number;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  deviceRepositoryLocationId: string;
  deviceRepositoryLocationRevision: number;
  deviceRepositoryPathDigest: string;
  deviceRepositoryObservedAt: string;
  proofRequestId: string;
  proofNonce: string;
  issuedAt: string;
  expiresAt: string;
  goalGitCustodyId?: string;
  goalGitCustodyRevision?: number;
  goalGitCustodyIdentityDigest?: string;
  idempotencyKey: string;
  deviceKeySignature: string;
}

export type UnsignedGoalLifecycleCloseoutAttestationRequest = Omit<GoalLifecycleCloseoutAttestationRequest, "deviceKeySignature">;

export interface CloudGoalLifecycleCloseoutReadback {
  id: string;
  workspaceId: string;
  organizationId: string;
  goalId: string;
  dispositionId: string;
  codexGoalId: string;
  providerGoalId: string;
  providerThreadId: string;
  providerAttestationId: string;
  providerEvidenceDigest: string;
  finalObservedProviderState: "BLOCKED";
  closeoutMode: GoalLifecycleCloseoutMode;
  acceptedCandidateDiffSha256: string;
  acceptedCandidateEscrowDigest: string | null;
  candidateIdentityPreserved: true;
  candidateBytesPreserved: CandidateByteCustodyState;
  custodyVerificationMethod: CustodyVerificationMethod;
  rewritten: false;
  planloopClosed: true;
  baselineCommit: string;
  changedPathsDigest: string;
  goalVersionId: string;
  goalVersion: number;
  goalContractDigest: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  goalRepoBindingId: string;
  authorityRevision: number;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  proofRequestId: string;
  proofIssuedAt: string;
  attestationExpiresAt: string;
  providerAttestationExpiresAt: string;
  deviceProofDigest: string;
  closeoutActorUserId: string;
  closeoutIdempotencyKey: string;
  closeoutRequestDigest: string;
  closeoutAttestationDigest: string;
  closedAt: string;
  goalGitCustodyId?: string | null;
  goalGitCustodyRevisionId?: string | null;
  goalGitCustodyRevision?: number | null;
  goalGitCustodyIdentityDigest?: string | null;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`${name} contains unknown field ${key}`);
}

function text(value: unknown, name: string, max = 2048): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > max) throw new Error(`${name} must be bounded and non-empty`);
  return normalized;
}

function uuid(value: unknown, name: string): string {
  const normalized = text(value, name, 64).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) throw new Error(`${name} must be a UUID`);
  return normalized;
}

function digest(value: unknown, name: string): string {
  const normalized = text(value, name, 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new Error(`${name} must be a SHA-256 digest`);
  return normalized;
}

function commit(value: unknown, name: string): string {
  const normalized = text(value, name, 64).toLowerCase();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(normalized)) throw new Error(`${name} must be a full Git commit`);
  return normalized;
}

function positiveInt(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${name} must be a positive integer`);
  return value as number;
}

function iso(value: unknown, name: string): string {
  const normalized = text(value, name, 64);
  if (!Number.isFinite(Date.parse(normalized))) throw new Error(`${name} must be an ISO timestamp`);
  return new Date(normalized).toISOString();
}

export function parseGoalLifecycleCloseoutAttestationRequest(input: unknown): GoalLifecycleCloseoutAttestationRequest {
  const root = record(input, "goalLifecycleCloseoutAttestationRequest");
  const keys = [
    "organizationId", "workspaceId", "goalId", "codexGoalId", "providerGoalId", "providerThreadId", "providerAttestationId", "providerEvidenceDigest",
    "finalObservedProviderState", "rewritten", "planloopClosed", "closeoutMode", "acceptedCandidateDiffSha256",
    "acceptedCandidateEscrowDigest", "candidateIdentityPreserved", "candidateBytesPreserved", "custodyVerificationMethod",
    "baselineCommit", "changedPathsDigest", "sessionId", "deviceId", "membershipId", "repositoryId", "goalRepoBindingId", "goalVersionId", "goalVersion", "goalContractDigest",
    "authorityRevision", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest",
    "deviceRepositoryLocationId", "deviceRepositoryLocationRevision", "deviceRepositoryPathDigest", "deviceRepositoryObservedAt",
    "proofRequestId", "proofNonce", "issuedAt", "expiresAt", "goalGitCustodyId", "goalGitCustodyRevision", "goalGitCustodyIdentityDigest", "idempotencyKey", "deviceKeySignature",
  ] as const;
  exact(root, keys, "goalLifecycleCloseoutAttestationRequest");
  if (root.finalObservedProviderState !== "BLOCKED") throw new Error("finalObservedProviderState must be BLOCKED");
  if (root.rewritten !== false) throw new Error("rewritten must be false");
  if (root.planloopClosed !== true) throw new Error("planloopClosed must be true");
  if (root.candidateIdentityPreserved !== true) throw new Error("candidateIdentityPreserved must be true");
  if (!GOAL_LIFECYCLE_CLOSEOUT_MODES.includes(root.closeoutMode as GoalLifecycleCloseoutMode)) throw new Error("unsupported closeoutMode");
  if (!CANDIDATE_BYTE_CUSTODY_STATES.includes(root.candidateBytesPreserved as CandidateByteCustodyState)) throw new Error("unsupported candidateBytesPreserved");
  if (!CUSTODY_VERIFICATION_METHODS.includes(root.custodyVerificationMethod as CustodyVerificationMethod)) throw new Error("unsupported custodyVerificationMethod");
  const escrow = root.acceptedCandidateEscrowDigest === null ? null : digest(root.acceptedCandidateEscrowDigest, "acceptedCandidateEscrowDigest");
  const custody = root.candidateBytesPreserved as CandidateByteCustodyState;
  if (custody === "VERIFIED" && escrow === null) throw new Error("VERIFIED custody requires acceptedCandidateEscrowDigest");
  if (custody === "NOT_PROVEN" && escrow !== null) throw new Error("NOT_PROVEN custody cannot include acceptedCandidateEscrowDigest");
  const signature = text(root.deviceKeySignature, "deviceKeySignature", 256);
  if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) throw new Error("deviceKeySignature must be an Ed25519 base64url signature");
  const custodyFields = [root.goalGitCustodyId, root.goalGitCustodyRevision, root.goalGitCustodyIdentityDigest];
  const custodyPresent = custodyFields.some((value) => value !== undefined);
  if (custodyPresent && custodyFields.some((value) => value === undefined)) throw new Error("Goal Git custody assertion must include id, revision, and identity digest");
  return {
    organizationId: uuid(root.organizationId, "organizationId"), workspaceId: uuid(root.workspaceId, "workspaceId"), goalId: uuid(root.goalId, "goalId"),
    codexGoalId: text(root.codexGoalId, "codexGoalId", 256), providerGoalId: text(root.providerGoalId, "providerGoalId", 256), providerThreadId: text(root.providerThreadId, "providerThreadId", 512), providerAttestationId: uuid(root.providerAttestationId, "providerAttestationId"), providerEvidenceDigest: digest(root.providerEvidenceDigest, "providerEvidenceDigest"),
    finalObservedProviderState: "BLOCKED", rewritten: false, planloopClosed: true,
    closeoutMode: root.closeoutMode as GoalLifecycleCloseoutMode,
    acceptedCandidateDiffSha256: digest(root.acceptedCandidateDiffSha256, "acceptedCandidateDiffSha256"), acceptedCandidateEscrowDigest: escrow,
    candidateIdentityPreserved: true, candidateBytesPreserved: custody, custodyVerificationMethod: root.custodyVerificationMethod as CustodyVerificationMethod,
    baselineCommit: commit(root.baselineCommit, "baselineCommit"), changedPathsDigest: digest(root.changedPathsDigest, "changedPathsDigest"),
    sessionId: uuid(root.sessionId, "sessionId"), deviceId: uuid(root.deviceId, "deviceId"), membershipId: uuid(root.membershipId, "membershipId"), repositoryId: uuid(root.repositoryId, "repositoryId"), goalRepoBindingId: uuid(root.goalRepoBindingId, "goalRepoBindingId"), goalVersionId: uuid(root.goalVersionId, "goalVersionId"), goalVersion: positiveInt(root.goalVersion, "goalVersion"), goalContractDigest: digest(root.goalContractDigest, "goalContractDigest"),
    authorityRevision: positiveInt(root.authorityRevision, "authorityRevision"), canonicalRemoteIdentity: text(root.canonicalRemoteIdentity, "canonicalRemoteIdentity", 2048), branch: text(root.branch, "branch", 255), inheritedHead: commit(root.inheritedHead, "inheritedHead"), inheritedStatusDigest: digest(root.inheritedStatusDigest, "inheritedStatusDigest"),
    deviceRepositoryLocationId: uuid(root.deviceRepositoryLocationId, "deviceRepositoryLocationId"), deviceRepositoryLocationRevision: positiveInt(root.deviceRepositoryLocationRevision, "deviceRepositoryLocationRevision"), deviceRepositoryPathDigest: digest(root.deviceRepositoryPathDigest, "deviceRepositoryPathDigest"), deviceRepositoryObservedAt: iso(root.deviceRepositoryObservedAt, "deviceRepositoryObservedAt"),
    proofRequestId: uuid(root.proofRequestId, "proofRequestId"), proofNonce: text(root.proofNonce, "proofNonce", 256), issuedAt: iso(root.issuedAt, "issuedAt"), expiresAt: iso(root.expiresAt, "expiresAt"),
    ...(custodyPresent ? { goalGitCustodyId: uuid(root.goalGitCustodyId, "goalGitCustodyId"), goalGitCustodyRevision: positiveInt(root.goalGitCustodyRevision, "goalGitCustodyRevision"), goalGitCustodyIdentityDigest: digest(root.goalGitCustodyIdentityDigest, "goalGitCustodyIdentityDigest") } : {}),
    idempotencyKey: text(root.idempotencyKey, "idempotencyKey", 256), deviceKeySignature: signature,
  };
}

export function canonicalGoalLifecycleCloseoutAttestationBytes(goalId: string, request: UnsignedGoalLifecycleCloseoutAttestationRequest): Uint8Array {
  const path = `${GOAL_LIFECYCLE_CLOSEOUT_PATH_PREFIX}${goalId}/lifecycle/closeout`;
  const fields: Array<readonly [string, string]> = [
    ["method", GOAL_LIFECYCLE_CLOSEOUT_METHOD], ["path", path], ["contract_version", GOAL_LIFECYCLE_CLOSEOUT_CONTRACT_VERSION],
    ["organization_id", request.organizationId], ["workspace_id", request.workspaceId], ["goal_id", request.goalId], ["codex_goal_id", request.codexGoalId],
    ["provider_goal_id", request.providerGoalId], ["provider_thread_id", request.providerThreadId], ["provider_attestation_id", request.providerAttestationId], ["provider_evidence_digest", request.providerEvidenceDigest], ["final_observed_provider_state", request.finalObservedProviderState], ["rewritten", String(request.rewritten)], ["planloop_closed", String(request.planloopClosed)], ["closeout_mode", request.closeoutMode],
    ["accepted_candidate_diff_sha256", request.acceptedCandidateDiffSha256], ["accepted_candidate_escrow_digest", request.acceptedCandidateEscrowDigest ?? ""], ["candidate_identity_preserved", String(request.candidateIdentityPreserved)], ["candidate_bytes_preserved", request.candidateBytesPreserved], ["custody_verification_method", request.custodyVerificationMethod],
    ["baseline_commit", request.baselineCommit], ["changed_paths_digest", request.changedPathsDigest], ["session_id", request.sessionId], ["device_id", request.deviceId], ["membership_id", request.membershipId], ["repository_id", request.repositoryId], ["goal_repo_binding_id", request.goalRepoBindingId], ["goal_version_id", request.goalVersionId], ["goal_version", String(request.goalVersion)], ["goal_contract_digest", request.goalContractDigest], ["authority_revision", String(request.authorityRevision)],
    ["canonical_remote_identity", request.canonicalRemoteIdentity], ["branch", request.branch], ["inherited_head", request.inheritedHead], ["inherited_status_digest", request.inheritedStatusDigest], ["device_repository_location_id", request.deviceRepositoryLocationId], ["device_repository_location_revision", String(request.deviceRepositoryLocationRevision)], ["device_repository_path_digest", request.deviceRepositoryPathDigest], ["device_repository_observed_at", request.deviceRepositoryObservedAt],
    ["proof_request_id", request.proofRequestId], ["proof_nonce", request.proofNonce], ["issued_at", request.issuedAt], ["expires_at", request.expiresAt],
  ];
  if (request.goalGitCustodyId !== undefined) {
    fields.push(
      ["goal_git_custody_id", request.goalGitCustodyId],
      ["goal_git_custody_revision", String(request.goalGitCustodyRevision)],
      ["goal_git_custody_identity_digest", request.goalGitCustodyIdentityDigest ?? ""],
    );
  }
  fields.push(["idempotency_key", request.idempotencyKey]);
  return canonicalContractBytes("GOAL_LIFECYCLE_CLOSEOUT", fields);
}

export function goalLifecycleCloseoutProofDigest(goalId: string, request: UnsignedGoalLifecycleCloseoutAttestationRequest): string {
  return createHash("sha256").update(canonicalGoalLifecycleCloseoutAttestationBytes(goalId, request)).digest("hex");
}
