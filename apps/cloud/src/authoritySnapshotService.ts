import { createPublicKey, verify as verifySignature } from "node:crypto";
import {
  canonicalAuthoritySnapshotRequestBytes,
  parseAuthoritySnapshotRequest,
  parseProjectRef,
  type AuthoritySnapshotClassificationReason,
  type AuthoritySnapshotRequest,
  type ClosureTombstoneSnapshot,
  type SessionAuthoritySnapshot,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type {
  ControlPlaneStore,
  ControlSessionRecord,
  LogicalRepositoryRecord,
} from "./controlPlaneService.js";
import type { DeviceReadStore, DeviceRecord } from "./deviceService.js";

const DEVICE_PROOF_CLOCK_WINDOW_MS = 5 * 60_000;
const AUTHORITY_SNAPSHOT_TTL_MS = 60_000;
const NONCE_RETENTION_MS = 15 * 60_000;

export interface AuthoritySnapshotNonceInput {
  deviceId: string;
  sessionId: string;
  requestId: string;
  runId: string;
  purpose: AuthoritySnapshotRequest["purpose"];
  expectedAuthorityRevision: number | null;
  issuedAt: number;
  nonce: string;
  retentionExpiresAt: number;
}

export interface RepositoryObservationNonceInput {
  deviceId: string;
  sessionId: string;
  requestId: string;
  nonce: string;
  purpose: string;
  issuedAt: number;
  retentionExpiresAt: number;
}

export type EngineeringWorkStatusObservationNonceInput = Omit<RepositoryObservationNonceInput, "purpose">;

export interface RepositoryObservationNonceStore {
  /** Reuses the append-only deviceId+nonce ledger for purpose-bound observations. */
  consumeRepositoryObservationNonce?(input: RepositoryObservationNonceInput): Promise<void>;
}

export interface AuthoritySnapshotState {
  device: DeviceRecord | null;
  session: ControlSessionRecord | null;
  repository: LogicalRepositoryRecord | null;
  authorityBindingValid: boolean;
}

export interface AuthoritySnapshotStore extends RepositoryObservationNonceStore {
  readDevice(deviceId: string): Promise<DeviceRecord | null>;
  consumeNonceAndReadAuthority(input: AuthoritySnapshotNonceInput): Promise<AuthoritySnapshotState>;
  /** Compatibility seam for existing Work Status V1 proofs. */
  consumeEngineeringWorkStatusObservationNonce?(input: EngineeringWorkStatusObservationNonceInput): Promise<void>;
}

export class InMemoryAuthoritySnapshotStore implements AuthoritySnapshotStore {
  private readonly consumedNonces = new Set<string>();

  constructor(
    private readonly controlPlane: ControlPlaneStore,
    private readonly devices: DeviceReadStore,
  ) {}

  async readDevice(deviceId: string): Promise<DeviceRecord | null> {
    return this.devices.getDevice(deviceId);
  }

  getConsumedNonces(): string[] {
    return [...this.consumedNonces];
  }

  async consumeNonceAndReadAuthority(input: AuthoritySnapshotNonceInput): Promise<AuthoritySnapshotState> {
    const nonceKey = `${input.deviceId}\u0000${input.nonce}`;
    if (this.consumedNonces.has(nonceKey)) {
      throw new CloudDomainError("AUTHORITY_SNAPSHOT_REPLAY", "authority snapshot nonce was already consumed", 409);
    }
    this.consumedNonces.add(nonceKey);
    try {
      const device = await this.devices.getDevice(input.deviceId);
      const session = await this.controlPlane.getSession(input.sessionId);
      const repository = session?.repositoryId
        ? await this.controlPlane.getRepository(session.repositoryId)
        : null;
      const authorityBindingValid = Boolean(
        session?.membershipId &&
        device?.membershipId === session.membershipId &&
        device?.status === "ACTIVE" &&
        (device.desktopLeaseExpiresAt === undefined || (device.desktopLeaseExpiresAt ?? 0) > Date.now()) &&
        session.repositoryId &&
        (this.controlPlane.isRepositoryDeclaredForDevice
          ? await this.controlPlane.isRepositoryDeclaredForDevice(session.membershipId, session.repositoryId, session.workspaceId, session.deviceId)
          : await this.controlPlane.isRepositoryAssignedToMembership(session.membershipId, session.repositoryId, session.workspaceId)),
      );
      return { device, session, repository, authorityBindingValid };
    } catch (error) {
      this.consumedNonces.delete(nonceKey);
      throw error;
    }
  }

  async consumeRepositoryObservationNonce(input: RepositoryObservationNonceInput): Promise<void> {
    const nonceKey = `${input.deviceId}\u0000${input.nonce}`;
    if (this.consumedNonces.has(nonceKey)) {
      throw new CloudDomainError("REPOSITORY_OBSERVATION_PROOF_REPLAY", "repository observation proof nonce was already consumed", 409);
    }
    this.consumedNonces.add(nonceKey);
  }

  async consumeEngineeringWorkStatusObservationNonce(input: EngineeringWorkStatusObservationNonceInput): Promise<void> {
    try {
      await this.consumeRepositoryObservationNonce({ ...input, purpose: "ENGINEERING_WORK_STATUS_OBSERVATION" });
    } catch (error) {
      if (error instanceof CloudDomainError && error.code === "REPOSITORY_OBSERVATION_PROOF_REPLAY") {
        throw new CloudDomainError("ENGINEERING_WORK_STATUS_PROOF_REPLAY", "engineering work status observation proof nonce was already consumed", 409);
      }
      throw error;
    }
  }
}

function invalidProof(message = "device proof is invalid"): CloudDomainError {
  return new CloudDomainError("INVALID_DEVICE_PROOF", message, 401);
}

function verifyDeviceProof(request: AuthoritySnapshotRequest, device: DeviceRecord): void {
  try {
    const signature = Buffer.from(request.deviceKeySignature, "base64url");
    if (signature.length !== 64) throw invalidProof("device proof signature length is invalid");
    const { deviceKeySignature: _deviceKeySignature, ...unsignedRequest } = request;
    const valid = verifySignature(
      null,
      Buffer.from(canonicalAuthoritySnapshotRequestBytes(unsignedRequest)),
      createPublicKey(device.publicKeyPem),
      signature,
    );
    if (!valid) throw invalidProof();
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    throw invalidProof();
  }
}

function parseRequest(input: unknown): AuthoritySnapshotRequest {
  try {
    return parseAuthoritySnapshotRequest(input);
  } catch {
    throw new CloudDomainError("INVALID_AUTHORITY_SNAPSHOT_REQUEST", "authority snapshot request is invalid", 400);
  }
}

function isIdentityComplete(session: ControlSessionRecord, repository: LogicalRepositoryRecord | null, authorityBindingValid: boolean): boolean {
  if (!session.membershipId || !session.projectRef || !session.activeGoalRef || !repository || repository.status !== "ACTIVE" || !authorityBindingValid) return false;
  try {
    parseProjectRef(session.projectRef);
    return true;
  } catch {
    return false;
  }
}

function classificationReasons(
  session: ControlSessionRecord,
  device: DeviceRecord,
  identityComplete: boolean,
  revisionMismatch: boolean,
): [AuthoritySnapshotClassificationReason, ...AuthoritySnapshotClassificationReason[]] {
  const reasons: AuthoritySnapshotClassificationReason[] = [];
  if (session.status === "CLOSED") reasons.push("SESSION_CLOSED");
  if (device.status === "REVOKED") reasons.push("DEVICE_REVOKED");
  else if (device.status !== "ACTIVE") reasons.push("DEVICE_INACTIVE");
  if (revisionMismatch) reasons.push("STALE_AUTHORITY_REVISION");
  if (!identityComplete) reasons.push("IDENTITY_INCOMPLETE");
  if (reasons.length === 0) reasons.push("IDENTITY_INCOMPLETE");
  return reasons as [AuthoritySnapshotClassificationReason, ...AuthoritySnapshotClassificationReason[]];
}

function buildTombstone(
  request: AuthoritySnapshotRequest,
  session: ControlSessionRecord,
  device: DeviceRecord,
  repository: LogicalRepositoryRecord | null,
  reasons: [AuthoritySnapshotClassificationReason, ...AuthoritySnapshotClassificationReason[]],
  now: number,
): ClosureTombstoneSnapshot {
  const observedAt = new Date(now).toISOString();
  return {
    snapshotVersion: 1,
    snapshotKind: "CLOSURE_TOMBSTONE",
    requestId: request.requestId,
    runId: request.runId,
    purpose: "CLOSURE_INTAKE",
    sessionId: session.id,
    workspaceId: session.workspaceId,
    deviceId: device.id,
    projectId: session.projectRef && (() => {
      try { return parseProjectRef(session.projectRef); } catch { return null; }
    })(),
    repositoryId: repository?.status === "ACTIVE" ? repository.id : null,
    activeGoalRef: session.activeGoalRef,
    authorityRevision: session.authorityRevision,
    expectedAuthorityRevision: request.expectedAuthorityRevision,
    sessionStatus: session.status,
    deviceStatus: device.status,
    observedAt,
    expiresAt: new Date(now + AUTHORITY_SNAPSHOT_TTL_MS).toISOString(),
    classificationReasons: reasons,
    authorityUsable: false,
    closureSuccessAuthorized: false,
    executionAuthorized: false,
  };
}

export async function issueAuthoritySnapshot(
  input: unknown,
  store: AuthoritySnapshotStore,
  now = Date.now(),
): Promise<SessionAuthoritySnapshot> {
  const request = parseRequest(input);
  const expectedPath = `/v1/control-sessions/${request.sessionId}/authority-snapshot`;
  if (request.requestPath !== expectedPath) throw new CloudDomainError("INVALID_DEVICE_PROOF", "device proof path is invalid", 401);

  const issuedAt = Date.parse(request.issuedAt);
  if (Math.abs(now - issuedAt) > DEVICE_PROOF_CLOCK_WINDOW_MS) {
    throw new CloudDomainError("STALE_DEVICE_PROOF", "device proof is outside the bounded clock window", 401);
  }

  const device = await store.readDevice(request.deviceId);
  if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 401);
  verifyDeviceProof(request, device);

  const state = await store.consumeNonceAndReadAuthority({
    deviceId: request.deviceId,
    sessionId: request.sessionId,
    requestId: request.requestId,
    runId: request.runId,
    purpose: request.purpose,
    expectedAuthorityRevision: request.expectedAuthorityRevision,
    issuedAt,
    nonce: request.nonce,
    retentionExpiresAt: now + NONCE_RETENTION_MS,
  });

  if (!state.session) throw new CloudDomainError("AUTHORITY_SESSION_NOT_FOUND", "authority session was not found", 401);
  if (!state.device || state.session.deviceId !== state.device.id || state.session.deviceId !== request.deviceId || state.session.organizationId !== state.device.organizationId || state.session.workspaceId !== state.device.workspaceId) {
    throw new CloudDomainError("DEVICE_SESSION_BINDING_MISMATCH", "device is not bound to the authority session", 401);
  }

  const identityComplete = isIdentityComplete(state.session, state.repository, state.authorityBindingValid);
  const revisionMismatch = request.expectedAuthorityRevision !== null && request.expectedAuthorityRevision !== state.session.authorityRevision;
  const active = state.session.status === "ACTIVE" && state.device.status === "ACTIVE" && identityComplete && !revisionMismatch;

  if (request.purpose === "CLOSURE_INTAKE" && !active) {
    return buildTombstone(request, state.session, state.device, state.repository, classificationReasons(state.session, state.device, identityComplete, revisionMismatch), now);
  }
  if (!active) {
    if (revisionMismatch) throw new CloudDomainError("STALE_AUTHORITY_REVISION", "authority revision assertion is stale", 409);
    if (state.device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
    if (!identityComplete) throw new CloudDomainError("IDENTITY_INCOMPLETE", "session authority identity is incomplete", 409);
    throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
  }

  const observedAt = new Date(now).toISOString();
  return {
    snapshotVersion: 1,
    snapshotKind: "ACTIVE_AUTHORITY",
    requestId: request.requestId,
    runId: request.runId,
    purpose: request.purpose,
    sessionId: state.session.id,
    workspaceId: state.session.workspaceId,
    deviceId: state.device.id,
    projectId: parseProjectRef(state.session.projectRef!),
    repositoryId: state.repository!.id,
    activeGoalRef: state.session.activeGoalRef!,
    authorityRevision: state.session.authorityRevision,
    expectedAuthorityRevision: request.expectedAuthorityRevision,
    sessionStatus: "ACTIVE",
    deviceStatus: "ACTIVE",
    observedAt,
    expiresAt: new Date(now + AUTHORITY_SNAPSHOT_TTL_MS).toISOString(),
    classificationReasons: [],
  };
}
