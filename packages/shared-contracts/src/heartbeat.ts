import { canonicalContractBytes } from "./canonical.js";

export type HeartbeatStatus = "ONLINE" | "DEGRADED" | "OFFLINE";

export interface HeartbeatProofPayload {
  organizationId: string;
  deviceId: string;
  issuedAt: string;
  nonce: string;
  status: HeartbeatStatus;
  runtimeVersion: string;
}

export function canonicalHeartbeatBytes(payload: HeartbeatProofPayload): Uint8Array {
  return canonicalContractBytes("HEARTBEAT", [
    ["organization_id", payload.organizationId],
    ["device_id", payload.deviceId],
    ["issued_at", payload.issuedAt],
    ["nonce", payload.nonce],
    ["status", payload.status],
    ["runtime_version", payload.runtimeVersion],
  ]);
}
