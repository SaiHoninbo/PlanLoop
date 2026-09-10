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
