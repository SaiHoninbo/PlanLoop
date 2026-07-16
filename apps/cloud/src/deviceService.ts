import { createPublicKey, verify as verifySignature } from "node:crypto";
import {
  canonicalDeviceProofBytes,
  canonicalHeartbeatBytes,
  type HeartbeatStatus,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

export type DeviceStatus = "PENDING" | "ACTIVE" | "INACTIVE" | "REVOKED";

export interface EnrollmentChallengeRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  nonce: string;
  expiresAt: number;
  consumedAt: number | null;
}

export interface DeviceRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  publicKeyPem: string;
  status: DeviceStatus;
  lastHeartbeatAt: number | null;
}

export interface DeviceStore {
  getChallenge(id: string): Promise<EnrollmentChallengeRecord | null>;
  consumeChallenge(id: string, consumedAt: number): Promise<void>;
  saveDevice(device: DeviceRecord): Promise<void>;
  getDevice(id: string): Promise<DeviceRecord | null>;
  recordHeartbeat(deviceId: string, nonce: string, receivedAt: number): Promise<void>;
}

function decodeSignature(value: string): Buffer {
  try {
    return Buffer.from(value, "base64url");
  } catch {
    throw new CloudDomainError("INVALID_SIGNATURE", "device signature is not valid base64url", 401);
  }
}

function assertIssuedAt(issuedAt: string, now: number): void {
  const parsed = Date.parse(issuedAt);
  if (!Number.isFinite(parsed) || Math.abs(now - parsed) > 5 * 60_000) {
    throw new CloudDomainError("STALE_DEVICE_PROOF", "device proof is outside the bounded clock window", 401);
  }
}

function verifyDeviceSignature(publicKeyPem: string, bytes: Uint8Array, signature: string): void {
  try {
    const publicKey = createPublicKey(publicKeyPem);
    if (!verifySignature(null, Buffer.from(bytes), publicKey, decodeSignature(signature))) {
      throw new CloudDomainError("INVALID_DEVICE_PROOF", "device proof signature is invalid", 401);
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    throw new CloudDomainError("INVALID_DEVICE_KEY", "device public key cannot verify the proof", 401);
  }
}

export interface EnrollDeviceRequest {
  deviceId: string;
  organizationId: string;
  workspaceId: string;
  challengeId: string;
  nonce: string;
  issuedAt: string;
  publicKeyPem: string;
  deviceKeySignature: string;
}

export async function enrollDevice(
  human: ValidatedCloudIdentity & { membershipActive: boolean; role: string },
  request: EnrollDeviceRequest,
  store: DeviceStore,
  now = Date.now(),
): Promise<DeviceRecord> {
  if (!human.membershipActive || !["workspace_owner", "workspace_admin"].includes(human.role)) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
  }
  if (human.organizationId !== request.organizationId) {
    throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
  }
  assertIssuedAt(request.issuedAt, now);
  const challenge = await store.getChallenge(request.challengeId);
  if (!challenge || challenge.consumedAt !== null || challenge.expiresAt <= now) {
    throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
  }
  if (challenge.organizationId !== request.organizationId || challenge.workspaceId !== request.workspaceId || challenge.nonce !== request.nonce) {
    throw new CloudDomainError("ENROLLMENT_BINDING_MISMATCH", "enrollment challenge binding does not match", 403);
  }

  verifyDeviceSignature(request.publicKeyPem, canonicalDeviceProofBytes({
    organizationId: request.organizationId,
    workspaceId: request.workspaceId,
    deviceId: request.deviceId,
    challengeId: request.challengeId,
    nonce: request.nonce,
    issuedAt: request.issuedAt,
  }), request.deviceKeySignature);

  const device: DeviceRecord = {
    id: request.deviceId,
    organizationId: request.organizationId,
    workspaceId: request.workspaceId,
    publicKeyPem: request.publicKeyPem,
    status: "ACTIVE",
    lastHeartbeatAt: null,
  };
  await store.saveDevice(device);
  await store.consumeChallenge(request.challengeId, now);
  return device;
}

export interface HeartbeatRequest {
  deviceId: string;
  organizationId: string;
  issuedAt: string;
  nonce: string;
  status: HeartbeatStatus;
  runtimeVersion: string;
  deviceKeySignature: string;
}

export async function recordHeartbeat(
  request: HeartbeatRequest,
  store: DeviceStore,
  now = Date.now(),
): Promise<{ deviceId: string; receivedAt: number }> {
  const device = await store.getDevice(request.deviceId);
  if (!device || device.status !== "ACTIVE") {
    throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
  }
  if (device.organizationId !== request.organizationId) {
    throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
  }
  assertIssuedAt(request.issuedAt, now);
  verifyDeviceSignature(device.publicKeyPem, canonicalHeartbeatBytes({
    organizationId: request.organizationId,
    deviceId: request.deviceId,
    issuedAt: request.issuedAt,
    nonce: request.nonce,
    status: request.status,
    runtimeVersion: request.runtimeVersion,
  }), request.deviceKeySignature);
  await store.recordHeartbeat(request.deviceId, request.nonce, now);
  return { deviceId: request.deviceId, receivedAt: now };
}

export class InMemoryDeviceStore implements DeviceStore {
  private readonly challenges = new Map<string, EnrollmentChallengeRecord>();
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly heartbeatNonces = new Map<string, Set<string>>();

  addChallenge(challenge: EnrollmentChallengeRecord): void { this.challenges.set(challenge.id, challenge); }
  async getChallenge(id: string): Promise<EnrollmentChallengeRecord | null> { return this.challenges.get(id) ?? null; }
  async consumeChallenge(id: string, consumedAt: number): Promise<void> {
    const challenge = this.challenges.get(id);
    if (challenge) this.challenges.set(id, { ...challenge, consumedAt });
  }
  async saveDevice(device: DeviceRecord): Promise<void> { this.devices.set(device.id, device); }
  async getDevice(id: string): Promise<DeviceRecord | null> { return this.devices.get(id) ?? null; }
  async recordHeartbeat(deviceId: string, nonce: string, receivedAt: number): Promise<void> {
    const nonces = this.heartbeatNonces.get(deviceId) ?? new Set<string>();
    if (nonces.has(nonce)) throw new CloudDomainError("HEARTBEAT_REPLAY", "heartbeat nonce was already used", 409);
    nonces.add(nonce);
    this.heartbeatNonces.set(deviceId, nonces);
    const device = this.devices.get(deviceId);
    if (device) this.devices.set(deviceId, { ...device, lastHeartbeatAt: receivedAt });
  }
}
