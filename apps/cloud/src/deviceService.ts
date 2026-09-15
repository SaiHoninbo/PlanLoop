import { createHash, createPublicKey, randomBytes, randomUUID, verify as verifySignature } from "node:crypto";
import {
  canonicalDeviceProofBytes,
  canonicalHeartbeatBytes,
  type HeartbeatStatus,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

export type DeviceStatus = "PENDING" | "ACTIVE" | "INACTIVE" | "REVOKED";
export type EnrollmentRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "CANCELLED";
export type DeviceEndpointStatus = "ACTIVE" | "REVOKED";

export interface EnrollmentChallengeRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  deviceId?: string;
  createdByUserId?: string | null;
  nonce: string;
  expiresAt: number;
  consumedAt: number | null;
}

export interface DeviceRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  publicKeyPem: string;
  publicKeyHash?: string;
  status: DeviceStatus;
  membershipId?: string | null;
  lastHeartbeatAt: number | null;
  desktopLeaseExpiresAt?: number | null;
  revokedAt?: number | null;
  revokedByUserId?: string | null;
}

export interface EnrollmentChallengeRequest {
  deviceId: string;
  organizationId: string;
  workspaceId: string;
  createdByUserId: string | null;
  now?: number;
}

export interface EnrollmentChallengeResult {
  challengeId: string;
  deviceId: string;
  organizationId: string;
  workspaceId: string;
  nonce: string;
  expiresAt: number;
  reused: boolean;
}

export interface EnrollmentRequestRecord {
  id: string;
  idempotencyKey: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  status: EnrollmentRequestStatus;
  expiresAt: number | null;
  decidedAt: number | null;
  approvedByUserId: string | null;
}

export interface EnrollmentRequestCreate {
  idempotencyKey: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  publicKeyPem: string;
  publicKeyHash: string;
  challengeId: string;
  nonce: string;
  now: number;
}

export interface EnrollmentRequestResult {
  request: EnrollmentRequestRecord;
  device: DeviceRecord;
}

export interface EnrollmentApprovalRequest {
  requestId: string;
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
  now?: number;
}

export interface DeviceEndpointRegistrationRecord {
  deviceId: string;
  endpointIdentity: string;
  status: DeviceEndpointStatus;
  revokedAt: number | null;
}

export interface DeviceEndpointRegistrationRequest {
  deviceId: string;
  organizationId: string;
  workspaceId: string;
  endpointIdentity: string;
  now?: number;
}

export interface AtomicEnrollmentRequest {
  human: ValidatedCloudIdentity & { membershipActive: boolean; role: string; userId?: string | null };
  request: EnrollDeviceRequest;
  publicKeyHash: string;
  now: number;
}

export interface DeviceRevocationRequest {
  deviceId: string;
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
  reason: string | null;
  now?: number;
}

export interface DeviceRevocationResult {
  deviceId: string;
  status: DeviceStatus;
  revokedAt: number | null;
  stateChanged: boolean;
  /** Persisted endpoint identity, used only by the post-commit transport seam. */
  endpointIdentity: string | null;
}

export interface DeviceReadStore {
  getChallenge(id: string): Promise<EnrollmentChallengeRecord | null>;
  getDevice(id: string): Promise<DeviceRecord | null>;
}

export interface AtomicDeviceStore extends DeviceReadStore {
  createOrReturnEnrollmentChallenge(request: EnrollmentChallengeRequest): Promise<EnrollmentChallengeResult>;
  getEnrollmentRequestByIdempotencyKey(idempotencyKey: string): Promise<EnrollmentRequestRecord | null>;
  createEnrollmentRequestAtomically(request: EnrollmentRequestCreate): Promise<EnrollmentRequestResult>;
  getEnrollmentRequest(id: string): Promise<EnrollmentRequestRecord | null>;
  approveEnrollmentRequestAtomically(request: EnrollmentApprovalRequest): Promise<DeviceRecord>;
  enrollDeviceAtomically(request: AtomicEnrollmentRequest): Promise<DeviceRecord>;
  recordHeartbeatAtomically(request: HeartbeatRequest, now: number): Promise<{ deviceId: string; receivedAt: number }>;
  revokeDeviceAtomically(request: DeviceRevocationRequest): Promise<DeviceRevocationResult>;
  registerEndpointAtomically(request: DeviceEndpointRegistrationRequest): Promise<DeviceEndpointRegistrationRecord>;
  findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]>;
}

export interface LegacyInMemoryDeviceStore extends DeviceReadStore {
  consumeChallenge(id: string, consumedAt: number): Promise<void>;
  saveDevice(device: DeviceRecord): Promise<void>;
  recordHeartbeat(deviceId: string, nonce: string, receivedAt: number): Promise<void>;
}

export type DeviceStore = AtomicDeviceStore;

function isAtomicDeviceStore(store: DeviceReadStore): store is AtomicDeviceStore {
  const candidate = store as Partial<AtomicDeviceStore>;
  return typeof candidate.createOrReturnEnrollmentChallenge === "function" &&
    typeof candidate.getEnrollmentRequestByIdempotencyKey === "function" &&
    typeof candidate.createEnrollmentRequestAtomically === "function" &&
    typeof candidate.getEnrollmentRequest === "function" &&
    typeof candidate.approveEnrollmentRequestAtomically === "function" &&
    typeof candidate.enrollDeviceAtomically === "function" &&
    typeof candidate.recordHeartbeatAtomically === "function" &&
    typeof candidate.revokeDeviceAtomically === "function" &&
    typeof candidate.registerEndpointAtomically === "function" &&
    typeof candidate.findEndpointRegistrationsByIdentity === "function";
}

export function publicKeyHashFromPem(publicKeyPem: string): string {
  try {
    const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
    return createHash("sha256").update(der).digest("base64url");
  } catch {
    throw new CloudDomainError("INVALID_DEVICE_KEY", "device public key cannot be parsed", 401);
  }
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
  membershipId: string;
  idempotencyKey: string;
  challengeId: string;
  nonce: string;
  issuedAt: string;
  publicKeyPem: string;
  deviceKeySignature: string;
}

export async function enrollDevice(
  human: ValidatedCloudIdentity & { membershipActive: boolean; role: string; membershipId?: string | null; userId?: string | null },
  request: EnrollDeviceRequest,
  store: DeviceReadStore,
  now = Date.now(),
): Promise<DeviceRecord> {
  return (await requestDeviceEnrollment(human, request, store, now)).device;
}

async function validateEnrollmentProof(request: EnrollDeviceRequest, store: DeviceReadStore, now: number): Promise<void> {
  assertIssuedAt(request.issuedAt, now);
  const challenge = await store.getChallenge(request.challengeId);
  if (!challenge || challenge.consumedAt !== null || challenge.expiresAt <= now) {
    throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
  }
  if (challenge.organizationId !== request.organizationId || challenge.workspaceId !== request.workspaceId || (challenge.deviceId !== undefined && challenge.deviceId !== request.deviceId) || challenge.nonce !== request.nonce) {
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
}

export async function requestDeviceEnrollment(
  human: ValidatedCloudIdentity & { membershipActive: boolean; role: string; membershipId?: string | null; userId?: string | null },
  request: EnrollDeviceRequest,
  store: DeviceReadStore,
  now = Date.now(),
): Promise<EnrollmentRequestResult> {
  if (!isAtomicDeviceStore(store)) {
    throw new CloudDomainError("ATOMIC_DEVICE_STORE_REQUIRED", "atomic device persistence is required", 500);
  }
  if (!human.membershipActive || !human.membershipId) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active membership is required", 403);
  }
  if (human.organizationId !== request.organizationId) {
    throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
  }
  if (human.membershipId !== request.membershipId) {
    throw new CloudDomainError("MEMBERSHIP_BINDING_MISMATCH", "enrollment must target the requesting membership", 403);
  }
  const publicKeyHash = publicKeyHashFromPem(request.publicKeyPem);
  const existing = await store.getEnrollmentRequestByIdempotencyKey(request.idempotencyKey);
  if (existing) {
    if (
      existing.organizationId !== request.organizationId ||
      existing.workspaceId !== request.workspaceId ||
      existing.membershipId !== request.membershipId ||
      existing.deviceId !== request.deviceId
    ) {
      throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
    }
    const device = await store.getDevice(existing.deviceId);
    if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
    if (
      device.organizationId !== request.organizationId ||
      device.workspaceId !== request.workspaceId ||
      (device.membershipId !== null && device.membershipId !== request.membershipId) ||
      device.publicKeyHash !== publicKeyHash
    ) {
      throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
    }
    if (existing.status === "APPROVED") {
      return { request: existing, device };
    }
    if (existing.status !== "PENDING") {
      throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_RENEWABLE", "enrollment request is not renewable", 409);
    }
    if (existing.expiresAt === null || existing.expiresAt > now) {
      return { request: existing, device };
    }
    await validateEnrollmentProof(request, store, now);
    return store.createEnrollmentRequestAtomically({
      idempotencyKey: request.idempotencyKey,
      organizationId: request.organizationId,
      workspaceId: request.workspaceId,
      membershipId: request.membershipId,
      deviceId: request.deviceId,
      publicKeyPem: request.publicKeyPem,
      publicKeyHash,
      challengeId: request.challengeId,
      nonce: request.nonce,
      now,
    });
  }
  const existingDevice = await store.getDevice(request.deviceId);
  if (existingDevice && (existingDevice.organizationId !== request.organizationId || existingDevice.workspaceId !== request.workspaceId)) {
    throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is bound to another organization or workspace", 409);
  }
  if (existingDevice?.status === "ACTIVE") {
    throw new CloudDomainError("ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN", "an active device must be revoked before reenrollment", 409);
  }
  await validateEnrollmentProof(request, store, now);

  return store.createEnrollmentRequestAtomically({
    idempotencyKey: request.idempotencyKey,
    organizationId: request.organizationId,
    workspaceId: request.workspaceId,
    membershipId: request.membershipId,
    deviceId: request.deviceId,
    publicKeyPem: request.publicKeyPem,
    publicKeyHash,
    challengeId: request.challengeId,
    nonce: request.nonce,
    now,
  });
}

export async function approveEnrollmentRequest(
  human: ValidatedCloudIdentity & { membershipActive: boolean; role: string; userId?: string | null },
  request: Omit<EnrollmentApprovalRequest, "actorUserId">,
  store: DeviceReadStore,
  now = Date.now(),
): Promise<DeviceRecord> {
  if (!isAtomicDeviceStore(store)) {
    throw new CloudDomainError("ATOMIC_DEVICE_STORE_REQUIRED", "atomic device persistence is required", 500);
  }
  if (!human.membershipActive || !["workspace_owner", "workspace_admin"].includes(human.role) || !human.userId) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
  }
  if (human.organizationId !== request.organizationId) {
    throw new CloudDomainError("ORGANIZATION_MISMATCH", "human identity is not in the requested organization", 403);
  }
  return store.approveEnrollmentRequestAtomically({ ...request, actorUserId: human.userId, now });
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
  store: DeviceReadStore,
  now = Date.now(),
): Promise<{ deviceId: string; receivedAt: number }> {
  if (!isAtomicDeviceStore(store)) {
    throw new CloudDomainError("ATOMIC_DEVICE_STORE_REQUIRED", "atomic device persistence is required", 500);
  }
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
  return store.recordHeartbeatAtomically(request, now);
}

export class InMemoryDeviceStore implements AtomicDeviceStore, LegacyInMemoryDeviceStore {
  private readonly challenges = new Map<string, EnrollmentChallengeRecord>();
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly enrollmentRequests = new Map<string, EnrollmentRequestRecord>();
  private readonly enrollmentRequestsByIdempotency = new Map<string, string>();
  private readonly endpoints = new Map<string, DeviceEndpointRegistrationRecord>();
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

  async createOrReturnEnrollmentChallenge(request: EnrollmentChallengeRequest): Promise<EnrollmentChallengeResult> {
    const now = request.now ?? Date.now();
    const existingDevice = this.devices.get(request.deviceId);
    if (existingDevice && (existingDevice.organizationId !== request.organizationId || existingDevice.workspaceId !== request.workspaceId)) {
      throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is bound to another organization or workspace", 409);
    }
    if (existingDevice?.status === "REVOKED") {
      throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
    }
    if (existingDevice?.status === "ACTIVE") {
      throw new CloudDomainError("ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN", "an active device must be revoked before reenrollment", 409);
    }
    const existing = [...this.challenges.values()].find((challenge) =>
      challenge.deviceId === request.deviceId &&
      challenge.organizationId === request.organizationId &&
      challenge.workspaceId === request.workspaceId &&
      challenge.consumedAt === null &&
      challenge.expiresAt > now,
    );
    if (existing) {
      return {
        challengeId: existing.id,
        deviceId: request.deviceId,
        organizationId: request.organizationId,
        workspaceId: request.workspaceId,
        nonce: existing.nonce,
        expiresAt: existing.expiresAt,
        reused: true,
      };
    }
    const challenge: EnrollmentChallengeRecord = {
      id: randomUUID(),
      deviceId: request.deviceId,
      organizationId: request.organizationId,
      workspaceId: request.workspaceId,
      createdByUserId: request.createdByUserId,
      nonce: randomBytes(32).toString("base64url"),
      expiresAt: now + 5 * 60_000,
      consumedAt: null,
    };
    this.challenges.set(challenge.id, challenge);
    return {
      challengeId: challenge.id,
      deviceId: challenge.deviceId!,
      organizationId: challenge.organizationId,
      workspaceId: challenge.workspaceId,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      reused: false,
    };
  }

  async getEnrollmentRequest(id: string): Promise<EnrollmentRequestRecord | null> {
    const request = this.enrollmentRequests.get(id);
    return request ? { ...request } : null;
  }

  async getEnrollmentRequestByIdempotencyKey(idempotencyKey: string): Promise<EnrollmentRequestRecord | null> {
    const id = this.enrollmentRequestsByIdempotency.get(idempotencyKey);
    const request = id ? this.enrollmentRequests.get(id) : undefined;
    return request ? { ...request } : null;
  }

  async createEnrollmentRequestAtomically(request: EnrollmentRequestCreate): Promise<EnrollmentRequestResult> {
    const existingId = this.enrollmentRequestsByIdempotency.get(request.idempotencyKey);
    if (existingId) {
      const existing = this.enrollmentRequests.get(existingId)!;
      if (existing.organizationId !== request.organizationId || existing.workspaceId !== request.workspaceId || existing.membershipId !== request.membershipId || existing.deviceId !== request.deviceId) {
        throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
      }
      const device = this.devices.get(existing.deviceId);
      if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
    if (
      device.organizationId !== request.organizationId ||
      device.workspaceId !== request.workspaceId ||
      (device.membershipId !== null && device.membershipId !== request.membershipId) ||
      device.publicKeyHash !== request.publicKeyHash
      ) {
        throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
      }
    if (existing.status === "APPROVED") {
      return { request: { ...existing }, device: { ...device } };
    }
    if (existing.status !== "PENDING") {
      throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_RENEWABLE", "enrollment request is not renewable", 409);
    }
    if (existing.expiresAt === null || existing.expiresAt > request.now) {
      return { request: { ...existing }, device: { ...device } };
    }
    if (device.status !== "PENDING") {
      throw new CloudDomainError("DEVICE_NOT_PENDING", "device is not pending enrollment", 409);
    }
    const challenge = this.challenges.get(request.challengeId);
    if (!challenge || challenge.consumedAt !== null || challenge.expiresAt <= request.now || challenge.organizationId !== request.organizationId || challenge.workspaceId !== request.workspaceId || challenge.deviceId !== request.deviceId || challenge.nonce !== request.nonce) {
      throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
    }
    for (const candidate of this.challenges.values()) {
      if (candidate.id !== request.challengeId && candidate.deviceId === request.deviceId && candidate.organizationId === request.organizationId && candidate.workspaceId === request.workspaceId && candidate.consumedAt === null && candidate.expiresAt <= request.now) {
        candidate.consumedAt = request.now;
      }
    }
    const renewed = { ...existing, expiresAt: request.now + 10 * 60_000 };
    this.enrollmentRequests.set(existing.id, renewed);
    return { request: { ...renewed }, device: { ...device } };
    }
    const existingDevice = this.devices.get(request.deviceId);
    if (existingDevice && (existingDevice.organizationId !== request.organizationId || existingDevice.workspaceId !== request.workspaceId)) {
      throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is bound to another organization or workspace", 409);
    }
    if (existingDevice?.status === "REVOKED") throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
    if (existingDevice?.status === "ACTIVE") throw new CloudDomainError("ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN", "an active device must be revoked before reenrollment", 409);
    if (existingDevice?.publicKeyHash && existingDevice.publicKeyHash !== request.publicKeyHash) {
      throw new CloudDomainError("DEVICE_KEY_MISMATCH", "device key does not match the existing installation identity", 409);
    }
    const duplicateKey = [...this.devices.values()].find(device => device.id !== request.deviceId && device.publicKeyHash === request.publicKeyHash);
    if (duplicateKey) throw new CloudDomainError("PUBLIC_KEY_ALREADY_REGISTERED", "public key is already registered", 409);
    const device = existingDevice ?? {
      id: request.deviceId,
      organizationId: request.organizationId,
      workspaceId: request.workspaceId,
      publicKeyPem: request.publicKeyPem,
      publicKeyHash: request.publicKeyHash,
      status: "PENDING" as const,
      membershipId: null,
      lastHeartbeatAt: null,
      revokedAt: null,
      revokedByUserId: null,
    };
    this.devices.set(device.id, device);
    const enrollment: EnrollmentRequestRecord = {
      id: randomUUID(),
      idempotencyKey: request.idempotencyKey,
      organizationId: request.organizationId,
      workspaceId: request.workspaceId,
      membershipId: request.membershipId,
      deviceId: request.deviceId,
      status: "PENDING",
      expiresAt: request.now + 10 * 60_000,
      decidedAt: null,
      approvedByUserId: null,
    };
    this.enrollmentRequests.set(enrollment.id, enrollment);
    this.enrollmentRequestsByIdempotency.set(enrollment.idempotencyKey, enrollment.id);
    return { request: { ...enrollment }, device: { ...device } };
  }

  async approveEnrollmentRequestAtomically(request: EnrollmentApprovalRequest): Promise<DeviceRecord> {
    const enrollment = this.enrollmentRequests.get(request.requestId);
    if (!enrollment) throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_FOUND", "enrollment request was not found", 404);
    if (enrollment.organizationId !== request.organizationId || enrollment.workspaceId !== request.workspaceId) throw new CloudDomainError("ENROLLMENT_BINDING_MISMATCH", "enrollment request is outside the requested scope", 403);
    if (enrollment.status === "APPROVED") {
      const approved = this.devices.get(enrollment.deviceId);
      if (!approved) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
      return { ...approved };
    }
    if (enrollment.status !== "PENDING" || (enrollment.expiresAt !== null && enrollment.expiresAt <= (request.now ?? Date.now()))) throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_APPROVABLE", "enrollment request is not pending", 409);
    const device = this.devices.get(enrollment.deviceId);
    if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
    if (device.status === "REVOKED") throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
    const challenge = [...this.challenges.values()].reverse().find(candidate => candidate.deviceId === enrollment.deviceId && candidate.organizationId === enrollment.organizationId && candidate.workspaceId === enrollment.workspaceId && candidate.consumedAt === null);
    if (!challenge) throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
    challenge.consumedAt = request.now ?? Date.now();
    const next = { ...device, status: "ACTIVE" as const, membershipId: enrollment.membershipId };
    this.devices.set(next.id, next);
    const approvedAt = request.now ?? Date.now();
    this.enrollmentRequests.set(enrollment.id, { ...enrollment, status: "APPROVED", decidedAt: approvedAt, approvedByUserId: request.actorUserId });
    return { ...next };
  }

  async enrollDeviceAtomically(request: AtomicEnrollmentRequest): Promise<DeviceRecord> {
    const challenge = await this.getChallenge(request.request.challengeId);
    if (!challenge || challenge.consumedAt !== null || challenge.expiresAt <= request.now) {
      throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
    }
    if (
      challenge.organizationId !== request.request.organizationId ||
      challenge.workspaceId !== request.request.workspaceId ||
      challenge.nonce !== request.request.nonce ||
      (challenge.deviceId !== undefined && challenge.deviceId !== request.request.deviceId)
    ) {
      throw new CloudDomainError("ENROLLMENT_BINDING_MISMATCH", "enrollment challenge binding does not match", 403);
    }

    const existingDevice = this.devices.get(request.request.deviceId);
    if (existingDevice) {
      if (existingDevice.organizationId !== request.request.organizationId || existingDevice.workspaceId !== request.request.workspaceId) {
        throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is bound to another organization or workspace", 409);
      }
      if (existingDevice.status === "REVOKED") {
        throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
      }
      if (existingDevice.publicKeyHash && existingDevice.publicKeyHash !== request.publicKeyHash) {
        throw new CloudDomainError("DEVICE_KEY_MISMATCH", "device key does not match the existing installation identity", 409);
      }
      await this.consumeChallenge(challenge.id, request.now);
      return existingDevice;
    }

    const duplicateKey = [...this.devices.values()].find((device) => device.publicKeyHash === request.publicKeyHash);
    if (duplicateKey) {
      throw new CloudDomainError("PUBLIC_KEY_ALREADY_REGISTERED", "public key is already registered", 409);
    }
    const device: DeviceRecord = {
      id: request.request.deviceId,
      organizationId: request.request.organizationId,
      workspaceId: request.request.workspaceId,
      publicKeyPem: request.request.publicKeyPem,
      publicKeyHash: request.publicKeyHash,
      status: "PENDING",
      membershipId: null,
      lastHeartbeatAt: null,
      revokedAt: null,
      revokedByUserId: null,
    };
    this.devices.set(device.id, device);
    await this.consumeChallenge(challenge.id, request.now);
    return device;
  }

  async recordHeartbeatAtomically(request: HeartbeatRequest, now: number): Promise<{ deviceId: string; receivedAt: number }> {
    await this.recordHeartbeat(request.deviceId, request.nonce, now);
    return { deviceId: request.deviceId, receivedAt: now };
  }

  async revokeDeviceAtomically(request: DeviceRevocationRequest): Promise<DeviceRevocationResult> {
    const device = this.devices.get(request.deviceId);
    if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
    if (device.organizationId !== request.organizationId || device.workspaceId !== request.workspaceId) {
      throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
    }
    const endpoint = this.endpoints.get(device.id);
    const endpointIdentity = endpoint?.endpointIdentity ?? null;
    if (device.status === "REVOKED") {
      // Retries converge the endpoint state but never rewrite the original
      // device revocation timestamp or actor.
      const convergenceAt = device.revokedAt ?? request.now ?? Date.now();
      if (endpoint?.status === "ACTIVE") {
        this.endpoints.set(device.id, { ...endpoint, status: "REVOKED", revokedAt: endpoint.revokedAt ?? convergenceAt });
      }
      if (device.desktopLeaseExpiresAt !== null && device.desktopLeaseExpiresAt !== undefined) {
        this.devices.set(device.id, { ...device, desktopLeaseExpiresAt: null });
      }
      return { deviceId: device.id, status: device.status, revokedAt: device.revokedAt ?? null, stateChanged: false, endpointIdentity };
    }
    const revokedAt = request.now ?? Date.now();
    const next = { ...device, status: "REVOKED" as const, revokedAt, revokedByUserId: request.actorUserId, desktopLeaseExpiresAt: null };
    this.devices.set(device.id, next);
    if (endpoint) this.endpoints.set(device.id, { ...endpoint, status: "REVOKED", revokedAt: endpoint.revokedAt ?? revokedAt });
    return { deviceId: next.id, status: next.status, revokedAt, stateChanged: true, endpointIdentity };
  }

  async registerEndpointAtomically(request: DeviceEndpointRegistrationRequest): Promise<DeviceEndpointRegistrationRecord> {
    const device = this.devices.get(request.deviceId);
    if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
    if (device.organizationId !== request.organizationId || device.workspaceId !== request.workspaceId) throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is outside the requested scope", 403);
    if (device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 409);
    const existing = this.endpoints.get(device.id);
    if (existing) {
      if (existing.endpointIdentity !== request.endpointIdentity) throw new CloudDomainError("ENDPOINT_REASSIGNMENT_FORBIDDEN", "device endpoint identity cannot be reassigned", 409);
      if (existing.status !== "ACTIVE") throw new CloudDomainError("ENDPOINT_REVOKED", "device endpoint is revoked", 409);
      return { ...existing };
    }
    if ([...this.endpoints.values()].some(endpoint => endpoint.endpointIdentity === request.endpointIdentity)) throw new CloudDomainError("ENDPOINT_IDENTITY_CONFLICT", "endpoint identity is already registered", 409);
    const registration = { deviceId: device.id, endpointIdentity: request.endpointIdentity, status: "ACTIVE" as const, revokedAt: null };
    this.endpoints.set(device.id, registration);
    return { ...registration };
  }

  async findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]> {
    return [...this.endpoints.values()]
      .filter(endpoint => endpoint.endpointIdentity === endpointIdentity)
      .map(endpoint => ({ ...endpoint }));
  }
}
