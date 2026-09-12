import { canonicalContractBytes } from "./canonical.js";

export const ENGINEERING_WORK_STATUS_OBSERVATION_REQUEST_VERSION = 1 as const;
export const ENGINEERING_WORK_STATUS_OBSERVATION_PATH = "/v1/engineering-work-status" as const;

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
  /** Optional repository-reality facts supplied by the local observer. */
  observationId?: string | null;
  observationObservedAt?: string | null;
  observationCoherence?: "COHERENT" | "PARTIAL" | "NOT_PROVEN" | null;
  worktreeIdentityDigest?: string | null;
  /** Observation-scoped physical worktree identity. Both fields are required together. */
  filesystemDeviceId?: string | null;
  filesystemInode?: string | null;
  requestId: string;
  nonce: string;
  issuedAt: string;
}

export function canonicalEngineeringWorkStatusObservationBytes(
  payload: EngineeringWorkStatusObservationProofPayload,
): Uint8Array {
  const hasFilesystemDevice = payload.filesystemDeviceId !== undefined;
  const hasFilesystemInode = payload.filesystemInode !== undefined;
  if (hasFilesystemDevice !== hasFilesystemInode || (hasFilesystemDevice && (!payload.filesystemDeviceId || !payload.filesystemInode))) {
    throw new Error("filesystemDeviceId and filesystemInode must be supplied together as non-empty values");
  }
  const fields: Array<[string, string]> = [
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
  ];
  // Keep the V1 proof bytes backward-compatible for existing Desktop builds:
  // the extended repository-reality fields are part of the signed statement
  // only when a caller actually supplies at least one of them. Once present,
  // all four slots are explicit so omission cannot be confused with null.
  if (payload.observationId !== undefined || payload.observationObservedAt !== undefined || payload.observationCoherence !== undefined || payload.worktreeIdentityDigest !== undefined) {
    fields.splice(9, 0,
      ["observation_id", payload.observationId ?? "null"],
      ["observation_observed_at", payload.observationObservedAt ?? "null"],
      ["observation_coherence", payload.observationCoherence ?? "null"],
      ["worktree_identity_digest", payload.worktreeIdentityDigest ?? "null"],
    );
  }
  if (hasFilesystemDevice && hasFilesystemInode) {
    fields.splice(9 + (payload.observationId !== undefined || payload.observationObservedAt !== undefined || payload.observationCoherence !== undefined || payload.worktreeIdentityDigest !== undefined ? 4 : 0), 0,
      ["filesystem_device_id", payload.filesystemDeviceId as string],
      ["filesystem_inode", payload.filesystemInode as string],
    );
  }
  return canonicalContractBytes("ENGINEERING_WORK_STATUS_OBSERVATION", fields);
}

/**
 * Compatibility verifier for the short-lived V1 Desktop layout that emitted
 * the four repository-reality slots as explicit nulls even when no such facts
 * were supplied. New callers must use the legacy layout above or the extended
 * physical-identity layout; this helper exists only to accept already-issued
 * signatures without weakening the signed request contract.
 */
export function canonicalEngineeringWorkStatusObservationBytesWithLegacyRealitySlots(
  payload: EngineeringWorkStatusObservationProofPayload,
): Uint8Array {
  if (payload.filesystemDeviceId !== undefined || payload.filesystemInode !== undefined) {
    throw new Error("legacy reality-slot layout cannot carry filesystem identity");
  }
  const fields: Array<[string, string]> = [
    ["request_version", String(ENGINEERING_WORK_STATUS_OBSERVATION_REQUEST_VERSION)],
    ["organization_id", payload.organizationId],
    ["workspace_id", payload.workspaceId],
    ["session_id", payload.sessionId],
    ["device_id", payload.deviceId],
    ["intent_id", payload.intentId],
    ["current_branch", payload.currentBranch ?? "null"],
    ["current_head", payload.currentHead ?? "null"],
    ["current_status_digest", payload.currentStatusDigest ?? "null"],
    ["observation_id", payload.observationId ?? "null"],
    ["observation_observed_at", payload.observationObservedAt ?? "null"],
    ["observation_coherence", payload.observationCoherence ?? "null"],
    ["worktree_identity_digest", payload.worktreeIdentityDigest ?? "null"],
    ["request_id", payload.requestId],
    ["nonce", payload.nonce],
    ["issued_at", payload.issuedAt],
    ["http_method", "GET"],
    ["request_path", ENGINEERING_WORK_STATUS_OBSERVATION_PATH],
  ];
  return canonicalContractBytes("ENGINEERING_WORK_STATUS_OBSERVATION", fields);
}
