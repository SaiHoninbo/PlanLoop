import { canonicalContractBytes } from "./canonical.js";

export interface DeviceProofPayload {
  organizationId: string;
  workspaceId: string;
  deviceId: string;
  challengeId: string;
  nonce: string;
  issuedAt: string;
}

export function canonicalDeviceProofBytes(payload: DeviceProofPayload): Uint8Array {
  return canonicalContractBytes("DEVICE_PROOF", [
    ["organization_id", payload.organizationId],
    ["workspace_id", payload.workspaceId],
    ["device_id", payload.deviceId],
    ["challenge_id", payload.challengeId],
    ["nonce", payload.nonce],
    ["issued_at", payload.issuedAt],
  ]);
}
