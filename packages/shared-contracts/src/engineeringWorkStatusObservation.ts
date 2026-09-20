import { canonicalContractBytes } from "./canonical.js";

export const ENGINEERING_WORK_STATUS_OBSERVATION_REQUEST_VERSION = 1 as const;
export const ENGINEERING_WORK_STATUS_OBSERVATION_PATH = "/v1/engineering-work-status" as const;

/**
 * Version discriminator for signed current observations.
 *
 * V1 intentionally remains a repository-only proof.  A caller must opt into
 * V2 explicitly; the Cloud validator must not infer this version from the
 * presence of worktree fields.
 */
export const ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROOF_VERSION = "V2" as const;
export const ENGINEERING_WORK_STATUS_OBSERVATION_V2_REQUEST_VERSION = 2 as const;

/** Filesystem identity, deliberately named `device` to distinguish it from
 * the enrolled PlanLoop signing `deviceId`. */
export interface EngineeringWorkStatusObservationWorktreeIdentityProjection {
  pathDigest: string | null;
  device: string | null;
  inode: string | null;
  /** Omitted is encoded as `null`; Cloud completeness validation rejects it. */
  locationRevision?: number | null;
}

/** Short alias for consumers that only need the signed V2 projection shape. */
export type SignedWorktreeIdentityProjection = EngineeringWorkStatusObservationWorktreeIdentityProjection;

/**
 * Device-attested local repository observation for the read-only work-status
 * projection. Nullable repository facts are encoded explicitly so a missing
 * fact cannot be silently omitted from the signed statement.
 */
export interface EngineeringWorkStatusObservationProofPayload {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  intentId: string;
  currentBranch: string | null;
  currentHead: string | null;
  currentStatusDigest: string | null;
  requestId: string;
  nonce: string;
  issuedAt: string;
}

/**
 * Explicitly discriminated V2 signed observation.
 *
 * Every identity component needed to establish a CURRENT worktree is part of
 * the signed preimage.  Nullable values are encoded as the literal `null`
 * (rather than omitted) so incomplete observations cannot be upgraded by
 * adding unsigned supplemental metadata.
 */
export interface EngineeringWorkStatusObservationV2ProofPayload {
  proofVersion: typeof ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROOF_VERSION;
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  /** Enrolled PlanLoop signing-device identity. */
  deviceId: string;
  intentId: string;
  repositoryId: string | null;
  goalId: string | null;
  goalVersionId: string | null;
  goalRepoBindingId: string | null;
  currentBranch: string | null;
  currentHead: string | null;
  currentStatusDigest: string | null;
  worktreeIdentity: EngineeringWorkStatusObservationWorktreeIdentityProjection;
  requestId: string;
  nonce: string;
  issuedAt: string;
}

export function canonicalEngineeringWorkStatusObservationBytes(
  payload: EngineeringWorkStatusObservationProofPayload,
): Uint8Array {
  return canonicalContractBytes("ENGINEERING_WORK_STATUS_OBSERVATION", [
    ["request_version", String(ENGINEERING_WORK_STATUS_OBSERVATION_REQUEST_VERSION)],
    ["organization_id", payload.organizationId],
    ["workspace_id", payload.workspaceId],
    ["session_id", payload.sessionId],
    ["device_id", payload.deviceId],
    ["intent_id", payload.intentId],
    ["current_branch", payload.currentBranch ?? "null"],
    ["current_head", payload.currentHead ?? "null"],
    ["current_status_digest", payload.currentStatusDigest ?? "null"],
    ["request_id", payload.requestId],
    ["nonce", payload.nonce],
    ["issued_at", payload.issuedAt],
    ["http_method", "GET"],
    ["request_path", ENGINEERING_WORK_STATUS_OBSERVATION_PATH],
  ]);
}

/**
 * Canonical bytes for the signed CURRENT worktree observation V2 contract.
 *
 * This intentionally uses a distinct canonical domain and explicit proof
 * discriminator.  Do not change the V1 function above: its byte layout is a
 * persisted compatibility contract for existing Desktop clients and proofs.
 */
export function canonicalEngineeringWorkStatusObservationV2Bytes(
  payload: EngineeringWorkStatusObservationV2ProofPayload,
): Uint8Array {
  if (payload.proofVersion !== ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROOF_VERSION) {
    throw new Error("ENGINEERING_WORK_STATUS_OBSERVATION_V2_DISCRIMINATOR_REQUIRED");
  }
  if (!payload.worktreeIdentity || typeof payload.worktreeIdentity !== "object") {
    throw new Error("ENGINEERING_WORK_STATUS_OBSERVATION_V2_WORKTREE_PROJECTION_REQUIRED");
  }
  const worktree = payload.worktreeIdentity;
  return canonicalContractBytes("ENGINEERING_WORK_STATUS_OBSERVATION_V2", [
    ["request_version", String(ENGINEERING_WORK_STATUS_OBSERVATION_V2_REQUEST_VERSION)],
    ["proof_version", payload.proofVersion],
    ["organization_id", payload.organizationId],
    ["workspace_id", payload.workspaceId],
    ["session_id", payload.sessionId],
    ["device_id", payload.deviceId],
    ["intent_id", payload.intentId],
    ["repository_id", payload.repositoryId ?? "null"],
    ["goal_id", payload.goalId ?? "null"],
    ["goal_version_id", payload.goalVersionId ?? "null"],
    ["goal_repo_binding_id", payload.goalRepoBindingId ?? "null"],
    ["current_branch", payload.currentBranch ?? "null"],
    ["current_head", payload.currentHead ?? "null"],
    ["current_status_digest", payload.currentStatusDigest ?? "null"],
    ["worktree_path_digest", worktree.pathDigest ?? "null"],
    ["worktree_device", worktree.device ?? "null"],
    ["worktree_inode", worktree.inode ?? "null"],
    ["worktree_location_revision", worktree.locationRevision === undefined || worktree.locationRevision === null ? "null" : String(worktree.locationRevision)],
    ["request_id", payload.requestId],
    ["nonce", payload.nonce],
    ["issued_at", payload.issuedAt],
    ["http_method", "GET"],
    ["request_path", ENGINEERING_WORK_STATUS_OBSERVATION_PATH],
  ]);
}
