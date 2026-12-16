import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  CAPABILITY_POLICY_DEFAULT_EFFECT,
  CONTROL_ACCESS_EXCHANGE_VERSION,
  CONTROL_AUTHORITY_SNAPSHOT_V2,
  REGISTERED_CAPABILITY_IDS,
  READONLY_CAPABILITY_SCOPE,
  type ControlAuthoritySnapshotV2,
  parseProjectRef,
  type ControlAuthoritySnapshot,
  type ReadonlyCapabilityScope,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { DeviceEndpointRegistrationRecord, DeviceReadStore, DeviceRecord } from "./deviceService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

export type LogicalRepositoryStatus = "ACTIVE" | "INACTIVE";
export type ControlSessionStatus = "ACTIVE" | "CLOSED";

export interface LogicalRepositoryRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  logicalKey: string;
  displayName: string;
  normalizedRemoteIdentity: string | null;
  status: LogicalRepositoryStatus;
}

export interface ControlSessionRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  deviceId: string;
  membershipId: string | null;
  projectRef: string | null;
  repositoryId: string | null;
  activeGoalRef: string | null;
  currentGoalRepoBindingId?: string | null;
  authorityRevision: number;
  status: ControlSessionStatus;
  createdByUserId: string | null;
  closedAt: number | null;
}

export interface ControlPlaneAuditEvent {
  id: string;
  organizationId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: Record<string, string | number | boolean | null>;
}

export interface ReadonlyCapabilityRecord {
  id: string;
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  membershipId: string | null;
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  tokenHash: string;
  scope: readonly [ReadonlyCapabilityScope];
  expiresAt: number;
  revokedAt: number | null;
}

export interface WorkspaceCapabilityPolicyProjection {
  revision: number;
  overrides: readonly { capabilityId: string; effect: string }[];
}

export interface WorkspaceCapabilityPolicyRecord extends WorkspaceCapabilityPolicyProjection {
  organizationId: string;
  workspaceId: string;
}

export interface WorkspaceCapabilityPolicyUpdateInput {
  organizationId: string;
  workspaceId: string;
  expectedRevision: number;
  overrides: readonly { capabilityId: string; effect: "ALLOW" | "RESTRICT" }[];
  actorUserId: string;
}

export interface ControlPlaneStore {
  getRepository(id: string): Promise<LogicalRepositoryRecord | null>;
  isRepositoryAssignedToMembership(membershipId: string, repositoryId: string, workspaceId: string): Promise<boolean>;
  /** Device-local declaration is the runtime authority for generic Repo read. */
  isRepositoryDeclaredForDevice(membershipId: string, repositoryId: string, workspaceId: string, deviceId: string): Promise<boolean>;
  findActiveSessionsByDeviceAndWorkspace(deviceId: string, workspaceId: string): Promise<readonly ControlSessionRecord[]>;
  createSession(input: Omit<ControlSessionRecord, "id">): Promise<ControlSessionRecord>;
  getSession(id: string): Promise<ControlSessionRecord | null>;
  bindRepository(sessionId: string, repositoryId: string, now: number, actorUserId?: string | null, expectedLocationRevision?: number): Promise<ControlSessionRecord>;
  setActiveGoal(sessionId: string, activeGoalRef: string, now: number, actorUserId?: string | null): Promise<ControlSessionRecord>;
  initializeProjectRef(sessionId: string, projectRef: string, actorUserId: string, now: number): Promise<ControlSessionRecord>;
  createCapability(input: Omit<ReadonlyCapabilityRecord, "id" | "revokedAt">, now: number): Promise<ReadonlyCapabilityRecord>;
  getCapabilityByTokenHash(tokenHash: string): Promise<ReadonlyCapabilityRecord | null>;
  getCapabilityById(id: string): Promise<ReadonlyCapabilityRecord | null>;
  introspectCapability(tokenHash: string, now: number): Promise<ControlAuthoritySnapshot>;
  /** Additive V2 projection over the same Cloud-owned session authority. */
  readCapabilityPolicyV2ForSession?(sessionId: string, now: number): Promise<ControlAuthoritySnapshotV2>;
  readWorkspaceCapabilityPolicy?(organizationId: string, workspaceId: string): Promise<WorkspaceCapabilityPolicyRecord>;
  replaceWorkspaceCapabilityPolicy?(input: WorkspaceCapabilityPolicyUpdateInput): Promise<WorkspaceCapabilityPolicyRecord>;
  isDeviceActive?(deviceId: string, workspaceId: string): Promise<boolean>;
  revokeCapability(capabilityId: string, now: number): Promise<void>;
  closeSession(sessionId: string, now: number, actorUserId?: string | null): Promise<ControlSessionRecord>;
}

export interface CreateControlSessionInput {
  workspaceId: string;
  deviceId: string;
  projectRef: string;
  membershipId: string;
  /** When supplied, resume this exact active Session; never create a replacement. */
  expectedSessionId?: string;
}

export interface IssueReadonlyCapabilityInput {
  ttlSeconds?: number;
}

export interface IssuedReadonlyCapability {
  capabilityId: string;
  token: string;
  scope: readonly [ReadonlyCapabilityScope];
  expiresAt: string;
}

export interface ControlAccessExchangeResult {
  exchangeVersion: typeof CONTROL_ACCESS_EXCHANGE_VERSION;
  capabilityToken: string;
  expiresAt: string;
}

export interface DeclaredRepositorySelection {
  repositoryId: string;
  locationRevision: number;
  registryRevision: number;
  canonicalAlias: string;
}

interface RepositoryLocationAuthority {
  canonicalAlias: string;
  canonicalRepoPathHash: string;
  locationRevision: number;
  registryRevision: number;
}

interface FormalGoalFilesystemAuthority {
  bindingId: string;
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  attestationExpiresAt: number;
  active: boolean;
}

export type ResolveDeclaredRepositoryAlias = (input: {
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  alias: string;
}) => Promise<DeclaredRepositorySelection>;

function tokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

function assertActiveSession(session: ControlSessionRecord): void {
  if (session.status !== "ACTIVE") {
    throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
  }
}

function assertValidGoal(goalRef: string): string {
  const normalized = goalRef.trim();
  if (normalized.length === 0 || normalized.length > 256) {
    throw new CloudDomainError("INVALID_ACTIVE_GOAL", "active goal reference is invalid", 400);
  }
  return normalized;
}

function assertTtl(ttlSeconds: number | undefined): number {
  const value = ttlSeconds ?? 300;
  if (!Number.isInteger(value) || value < 1 || value > 900) {
    throw new CloudDomainError("INVALID_CAPABILITY_TTL", "capability lifetime is outside the allowed bound", 400);
  }
  return value;
}

async function hasRepositoryAuthorityForSession(session: ControlSessionRecord, store: ControlPlaneStore): Promise<boolean> {
  if (!session.membershipId || !session.repositoryId) return false;
  return store.isRepositoryDeclaredForDevice(session.membershipId, session.repositoryId, session.workspaceId, session.deviceId);
}

function assertProjectRef(projectRef: string): string {
  try {
    return parseProjectRef(projectRef);
  } catch {
    throw new CloudDomainError("INVALID_PROJECT_REF", "projectRef is invalid", 400);
  }
}

export async function createControlSession(
  human: ValidatedCloudIdentity & { userId?: string | null; membershipId?: string | null; membershipActive?: boolean },
  input: CreateControlSessionInput,
  store: ControlPlaneStore,
  devices: DeviceReadStore,
  now = Date.now(),
): Promise<ControlSessionRecord> {
  const device = await devices.getDevice(input.deviceId);
  if (!device || device.status !== "ACTIVE") {
    throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
  }
  if (device.organizationId !== human.organizationId || device.workspaceId !== input.workspaceId) {
    throw new CloudDomainError("DEVICE_BINDING_MISMATCH", "device is not bound to the requested workspace", 403);
  }
  if (!human.membershipActive || !human.membershipId || human.membershipId !== input.membershipId || device.membershipId !== input.membershipId) {
    throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "device is not actively bound to the requesting membership", 403);
  }

  const projectRef = assertProjectRef(input.projectRef);

  const activeSessions = await store.findActiveSessionsByDeviceAndWorkspace(input.deviceId, input.workspaceId);
  if (activeSessions.length > 1) {
    throw new CloudDomainError("CONTROL_SESSION_AMBIGUOUS", "multiple active control sessions are bound to the device", 409);
  }
  const expectedSessionId = input.expectedSessionId?.toLowerCase();
  if (expectedSessionId !== undefined && !activeSessions.some(session => session.id.toLowerCase() === expectedSessionId)) {
    throw new CloudDomainError("CONTROL_SESSION_EXPECTED_MISMATCH", "the expected active control session is unavailable", 409);
  }
  if (activeSessions.length === 1) {
    const existing = activeSessions[0];
    if (
      existing.organizationId === human.organizationId &&
      existing.workspaceId === input.workspaceId &&
      existing.deviceId === input.deviceId &&
      existing.membershipId === input.membershipId &&
      existing.projectRef === projectRef &&
      existing.status === "ACTIVE" &&
      existing.closedAt === null
    ) {
      return existing;
    }
    throw new CloudDomainError("CONTROL_SESSION_BINDING_INVALID", "an active control session has a different binding", 409);
  }

  return store.createSession({
    organizationId: human.organizationId,
    workspaceId: input.workspaceId,
    deviceId: input.deviceId,
    membershipId: input.membershipId,
    projectRef,
    repositoryId: null,
    activeGoalRef: null,
    authorityRevision: 1,
    status: "ACTIVE",
    createdByUserId: human.userId ?? null,
    closedAt: null,
  });
}

export async function bindRepository(
  sessionId: string,
  repositoryId: string,
  store: ControlPlaneStore,
  now = Date.now(),
  actorUserId: string | null = null,
): Promise<ControlSessionRecord> {
  const session = await store.getSession(sessionId);
  if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
  assertActiveSession(session);
  if (session.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
  const repository = await store.getRepository(repositoryId);
  if (!repository || repository.status !== "ACTIVE") {
    throw new CloudDomainError("REPOSITORY_NOT_FOUND", "logical repository was not found", 404);
  }
  if (repository.organizationId !== session.organizationId || repository.workspaceId !== session.workspaceId) {
    throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "repository is not in the session workspace", 403);
  }
  if (!(await hasRepositoryAuthorityForSession({ ...session, repositoryId }, store))) {
    throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on this device", 403);
  }
  return store.bindRepository(sessionId, repositoryId, now, actorUserId);
}

export async function setActiveGoal(
  sessionId: string,
  goalRef: string,
  store: ControlPlaneStore,
  now = Date.now(),
  actorUserId: string | null = null,
): Promise<ControlSessionRecord> {
  const session = await store.getSession(sessionId);
  if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
  assertActiveSession(session);
  if (session.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
  return store.setActiveGoal(sessionId, assertValidGoal(goalRef), now, actorUserId);
}

export async function initializeProjectRef(
  sessionId: string,
  projectRef: string,
  actorUserId: string,
  store: ControlPlaneStore,
  now = Date.now(),
): Promise<ControlSessionRecord> {
  if (!actorUserId.trim()) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "a human actor is required", 403);
  const session = await store.getSession(sessionId);
  if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
  assertActiveSession(session);
  if (session.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
  return store.initializeProjectRef(sessionId, assertProjectRef(projectRef), actorUserId, now);
}

export async function issueReadonlyCapability(
  sessionId: string,
  input: IssueReadonlyCapabilityInput,
  store: ControlPlaneStore,
  now = Date.now(),
): Promise<IssuedReadonlyCapability> {
  const session = await store.getSession(sessionId);
  if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
  assertActiveSession(session);
  if (!session.repositoryId) throw new CloudDomainError("REPOSITORY_SELECTION_REQUIRED", "a repository must be bound before issuing a capability", 409);
  if (!session.activeGoalRef) throw new CloudDomainError("ACTIVE_GOAL_REQUIRED", "an active goal must be set before issuing a capability", 409);
  if (!session.membershipId) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "legacy session membership authority is invalid", 409);
  if (!(await hasRepositoryAuthorityForSession(session, store))) {
    throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on this device", 403);
  }

  const ttlSeconds = assertTtl(input.ttlSeconds);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = now + ttlSeconds * 1000;
  const capability = await store.createCapability({
    sessionId: session.id,
    workspaceId: session.workspaceId,
    deviceId: session.deviceId,
    membershipId: session.membershipId,
    repositoryId: session.repositoryId,
    activeGoalRef: session.activeGoalRef,
    authorityRevision: session.authorityRevision,
    tokenHash: tokenHash(token),
    scope: [READONLY_CAPABILITY_SCOPE],
    expiresAt,
  }, now);
  return {
    capabilityId: capability.id,
    token,
    scope: [READONLY_CAPABILITY_SCOPE],
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/**
 * Resolve an endpoint-bound human identity into the existing short-lived
 * readonly capability. This accepts an already validated Cloud identity;
 * callers own authentication while this helper owns endpoint/device/session,
 * repository, Goal, and capability authority checks.
 */
export async function exchangeValidatedHumanIdentityForCapability(
  human: ValidatedCloudIdentity,
  endpointIdentity: string,
  devices: DeviceReadStore & { findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]> },
  store: ControlPlaneStore,
  resolveMembership: (workspaceId: string) => Promise<{ membershipActive: boolean; membershipId?: string | null }>,
  now = Date.now(),
  repositoryAlias?: string,
  resolveRepositoryAlias?: ResolveDeclaredRepositoryAlias,
): Promise<ControlAccessExchangeResult> {
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(endpointIdentity)) {
    throw new CloudDomainError("INVALID_ENDPOINT_IDENTITY", "endpoint identity is invalid", 400);
  }

  const endpoints = await devices.findEndpointRegistrationsByIdentity(endpointIdentity);
  if (endpoints.length === 0) {
    throw new CloudDomainError("ENDPOINT_NOT_FOUND", "endpoint identity is not registered", 403);
  }
  if (endpoints.length !== 1) {
    throw new CloudDomainError("ENDPOINT_AMBIGUOUS", "endpoint identity does not resolve uniquely", 403);
  }
  const endpoint = endpoints[0];
  if (endpoint.status !== "ACTIVE") {
    throw new CloudDomainError("ENDPOINT_REVOKED", "endpoint identity is not active", 403);
  }

  const device = await devices.getDevice(endpoint.deviceId);
  if (!device || device.status !== "ACTIVE") {
    throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
  }
  if (device.organizationId !== human.organizationId) {
    throw new CloudDomainError("DEVICE_BINDING_MISMATCH", "device is not bound to the authenticated organization", 403);
  }

  const membership = await resolveMembership(device.workspaceId);
  if (!membership.membershipActive || !membership.membershipId || device.membershipId !== membership.membershipId) {
    throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "device is not actively bound to the authenticated membership", 403);
  }

  const sessions = await store.findActiveSessionsByDeviceAndWorkspace(device.id, device.workspaceId);
  if (sessions.length === 0) {
    throw new CloudDomainError("CONTROL_SESSION_NOT_FOUND", "no active control session is bound to the endpoint", 403);
  }
  if (sessions.length !== 1) {
    throw new CloudDomainError("CONTROL_SESSION_AMBIGUOUS", "endpoint resolves to multiple active control sessions", 403);
  }
  const session = sessions[0];
  if (session.organizationId !== human.organizationId || session.workspaceId !== device.workspaceId || session.deviceId !== device.id || session.membershipId !== membership.membershipId || session.status !== "ACTIVE") {
    throw new CloudDomainError("CONTROL_SESSION_BINDING_INVALID", "control session authority does not match the endpoint", 403);
  }
  if (repositoryAlias === undefined) {
    throw new CloudDomainError("REPOSITORY_SELECTION_REQUIRED", "an explicit repository selection is required", 403);
  }
  if (!session.activeGoalRef) {
    throw new CloudDomainError("ACTIVE_GOAL_REQUIRED", "control session authority is incomplete", 403);
  }
  if (!resolveRepositoryAlias) throw new CloudDomainError("REPOSITORY_SELECTION_UNAVAILABLE", "repository selection is unavailable", 503);
  const selection = await resolveRepositoryAlias({
    workspaceId: session.workspaceId,
    membershipId: membership.membershipId,
    deviceId: device.id,
    alias: repositoryAlias,
  });
  if (session.currentGoalRepoBindingId) {
    // A formal GoalRepoBinding is immutable authority. Explicit selection may
    // name only that already-bound repository; public read access must never
    // rebind a formally attested Goal to another alias.
    if (!session.repositoryId || selection.repositoryId !== session.repositoryId) {
      throw new CloudDomainError("REPOSITORY_ALIAS_MISMATCH", "the selected alias does not match the formal Goal repository binding", 409);
    }
  } else {
    // Legacy/pre-Goal sessions retain request-scoped rebinding. The store
    // revalidates the declaration and location revision transactionally.
    const rebound = await store.bindRepository(session.id, selection.repositoryId, now, null, selection.locationRevision);
    session.repositoryId = rebound.repositoryId;
    session.authorityRevision = rebound.authorityRevision;
    session.activeGoalRef = rebound.activeGoalRef;
  }
  if (!(await hasRepositoryAuthorityForSession(session, store))) {
    throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on this device", 403);
  }

  const reboundRepositoryId = session.repositoryId;
  if (!reboundRepositoryId) {
    throw new CloudDomainError("REPOSITORY_SELECTION_REQUIRED", "the selected repository was not bound", 409);
  }
  const repository = await store.getRepository(reboundRepositoryId);
  if (!repository || repository.status !== "ACTIVE" || repository.organizationId !== session.organizationId || repository.workspaceId !== session.workspaceId) {
    throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "control session repository is not active", 403);
  }
  if (!session.repositoryId || !session.activeGoalRef) {
    throw new CloudDomainError("CONTROL_SESSION_INCOMPLETE", "control session authority is incomplete", 403);
  }

  const declaredForDevice = await store.isRepositoryDeclaredForDevice(
    membership.membershipId,
    repository.id,
    session.workspaceId,
    session.deviceId,
  );
  if (!declaredForDevice && !(await store.isRepositoryAssignedToMembership(membership.membershipId, repository.id, session.workspaceId))) {
    throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "repository is not assigned to the authenticated membership", 403);
  }

  const issued = await issueReadonlyCapability(session.id, { ttlSeconds: 300 }, store, now);
  return {
    exchangeVersion: CONTROL_ACCESS_EXCHANGE_VERSION,
    capabilityToken: issued.token,
    expiresAt: issued.expiresAt,
  };
}

/** Backwards-compatible Cloudflare assertion exchange entry point. */
export async function exchangeCloudflareAccessAssertion(
  human: ValidatedCloudIdentity,
  endpointIdentity: string,
  devices: DeviceReadStore & { findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]> },
  store: ControlPlaneStore,
  resolveMembership: (workspaceId: string) => Promise<{ membershipActive: boolean; membershipId?: string | null }>,
  now = Date.now(),
  repositoryAlias?: string,
  resolveRepositoryAlias?: ResolveDeclaredRepositoryAlias,
): Promise<ControlAccessExchangeResult> {
  return exchangeValidatedHumanIdentityForCapability(
    human,
    endpointIdentity,
    devices,
    store,
    resolveMembership,
    now,
    repositoryAlias,
    resolveRepositoryAlias,
  );
}

export async function introspectReadonlyCapability(
  token: string,
  store: ControlPlaneStore,
  now = Date.now(),
): Promise<ControlAuthoritySnapshot> {
  if (typeof token !== "string" || token.length < 20) {
    throw new CloudDomainError("CAPABILITY_INVALID", "capability is invalid", 401);
  }
  return store.introspectCapability(tokenHash(token), now);
}

export function projectCapabilityPolicyV2(
  base: ControlAuthoritySnapshot,
  policy: WorkspaceCapabilityPolicyProjection,
  now: number,
): ControlAuthoritySnapshotV2 {
  if (!Number.isInteger(policy.revision) || policy.revision < 1) {
    throw new CloudDomainError("CAPABILITY_POLICY_INVALID", "capability policy revision is invalid", 401);
  }
  const expiresAtMs = Date.parse(base.expiresAt);
  const issuedAtMs = Math.min(now, expiresAtMs - 1);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0 || issuedAtMs <= 0) {
    throw new CloudDomainError("CAPABILITY_POLICY_INVALID", "capability policy expiry is invalid", 401);
  }
  const issuedAt = new Date(issuedAtMs).toISOString();
  const capabilities = normalizeWorkspaceCapabilityOverrides(policy.overrides).map(override => {
    return {
      capabilityId: override.capabilityId as typeof REGISTERED_CAPABILITY_IDS[number],
      effect: override.effect === "ALLOW" ? "ALLOW" as const : "DENY" as const,
      binding: {
        workspaceId: base.workspaceId,
        sessionId: base.sessionId,
        deviceId: base.deviceId,
        repositoryId: base.repositoryId,
        goalRef: base.activeGoalRef,
      },
      authorityRevision: base.authorityRevision,
      issuedAt,
      expiresAt: base.expiresAt,
    };
  });
  return {
    snapshotVersion: CONTROL_AUTHORITY_SNAPSHOT_V2,
    sessionId: base.sessionId,
    workspaceId: base.workspaceId,
    deviceId: base.deviceId,
    repositoryId: base.repositoryId,
    canonicalAlias: base.canonicalAlias,
    canonicalRepoPathHash: base.canonicalRepoPathHash,
    locationRevision: base.locationRevision,
    registryRevision: base.registryRevision,
    activeGoalRef: base.activeGoalRef,
    authorityRevision: base.authorityRevision,
    defaultEffect: CAPABILITY_POLICY_DEFAULT_EFFECT,
    capabilities,
    issuedAt,
    expiresAt: base.expiresAt,
  };
}

export function normalizeWorkspaceCapabilityOverrides(
  overrides: readonly { capabilityId: string; effect: string }[],
): readonly { capabilityId: string; effect: "ALLOW" | "RESTRICT" }[] {
  const known = new Set<string>(REGISTERED_CAPABILITY_IDS);
  const seen = new Set<string>();
  return overrides.map(override => {
    if (!known.has(override.capabilityId) || seen.has(override.capabilityId)) {
      throw new CloudDomainError("CAPABILITY_POLICY_INVALID", "capability policy contains an unknown or duplicate capability", 400);
    }
    if (override.effect !== "ALLOW" && override.effect !== "RESTRICT") {
      throw new CloudDomainError("CAPABILITY_POLICY_INVALID", "capability policy effect is invalid", 400);
    }
    seen.add(override.capabilityId);
    return { capabilityId: override.capabilityId, effect: override.effect };
  });
}

export function workspaceCapabilityPolicyDigest(
  overrides: readonly { capabilityId: string; effect: string }[],
): string {
  const normalized = normalizeWorkspaceCapabilityOverrides(overrides)
    .map(override => ({ ...override }))
    .sort((left, right) => left.capabilityId.localeCompare(right.capabilityId));
  return createHash("sha256").update(JSON.stringify(normalized), "utf8").digest("hex");
}

export async function revokeReadonlyCapability(
  capabilityId: string,
  store: ControlPlaneStore,
  now = Date.now(),
): Promise<void> {
  await store.revokeCapability(capabilityId, now);
}

export async function closeControlSession(
  sessionId: string,
  store: ControlPlaneStore,
  now = Date.now(),
  actorUserId: string | null = null,
): Promise<ControlSessionRecord> {
  const session = await store.getSession(sessionId);
  if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
  return store.closeSession(sessionId, now, actorUserId);
}

export class InMemoryControlPlaneStore implements ControlPlaneStore {
  private readonly repositories = new Map<string, LogicalRepositoryRecord>();
  private readonly sessions = new Map<string, ControlSessionRecord>();
  private readonly capabilities = new Map<string, ReadonlyCapabilityRecord>();
  private readonly auditEvents: ControlPlaneAuditEvent[] = [];
  private readonly assignments = new Set<string>();
  private readonly deviceDeclarations = new Set<string>();
  private readonly deviceDeclarationAuthorities = new Map<string, RepositoryLocationAuthority>();
  private readonly membershipStatuses = new Map<string, "ACTIVE" | "SUSPENDED" | "REVOKED">();
  private readonly formalGoalAuthorities = new Map<string, FormalGoalFilesystemAuthority>();
  private readonly deviceStatuses = new Map<string, "ACTIVE" | "INACTIVE">();
  private readonly workspaceStatuses = new Map<string, boolean>();
  private readonly organizationStatuses = new Map<string, boolean>();
  private readonly capabilityPolicies = new Map<string, WorkspaceCapabilityPolicyProjection>();

  private async hasRepositoryAuthority(session: ControlSessionRecord, repositoryId: string): Promise<boolean> {
    return this.isRepositoryDeclaredForDevice(session.membershipId!, repositoryId, session.workspaceId, session.deviceId);
  }

  addRepository(repository: LogicalRepositoryRecord): void { this.repositories.set(repository.id, { ...repository }); }

  addMembership(membershipId: string, status: "ACTIVE" | "SUSPENDED" | "REVOKED" = "ACTIVE"): void { this.membershipStatuses.set(membershipId, status); }

  setDeviceStatus(deviceId: string, status: "ACTIVE" | "INACTIVE"): void { this.deviceStatuses.set(deviceId, status); }
  setWorkspaceStatus(workspaceId: string, active: boolean): void { this.workspaceStatuses.set(workspaceId, active); }
  setOrganizationStatus(organizationId: string, active: boolean): void { this.organizationStatuses.set(organizationId, active); }

  setWorkspaceCapabilityPolicy(workspaceId: string, policy: WorkspaceCapabilityPolicyProjection): void {
    this.capabilityPolicies.set(workspaceId, {
      revision: policy.revision,
      overrides: policy.overrides.map(override => ({ ...override })),
    });
  }

  async readWorkspaceCapabilityPolicy(organizationId: string, workspaceId: string): Promise<WorkspaceCapabilityPolicyRecord> {
    const policy = this.capabilityPolicies.get(`${organizationId}\u0000${workspaceId}`) ?? this.capabilityPolicies.get(workspaceId);
    return {
      organizationId,
      workspaceId,
      revision: policy?.revision ?? 0,
      overrides: policy?.overrides.map(override => ({ ...override })) ?? [],
    };
  }

  async replaceWorkspaceCapabilityPolicy(input: WorkspaceCapabilityPolicyUpdateInput): Promise<WorkspaceCapabilityPolicyRecord> {
    const overrides = normalizeWorkspaceCapabilityOverrides(input.overrides);
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) {
      throw new CloudDomainError("CAPABILITY_POLICY_REVISION_INVALID", "expected capability policy revision is invalid", 400);
    }
    const key = `${input.organizationId}\u0000${input.workspaceId}`;
    const current = this.capabilityPolicies.get(key);
    const currentRevision = current?.revision ?? 0;
    if (input.expectedRevision !== currentRevision) {
      throw new CloudDomainError("CAPABILITY_POLICY_REVISION_CONFLICT", "capability policy revision is stale", 409);
    }
    const next = { revision: currentRevision + 1, overrides };
    this.capabilityPolicies.set(key, next);
    this.auditEvents.push({
      id: randomUUID(),
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      action: "WORKSPACE_CAPABILITY_POLICY_UPDATED",
      resourceType: "WORKSPACE_CAPABILITY_POLICY",
      resourceId: input.workspaceId,
      metadata: { previousRevision: currentRevision, nextRevision: next.revision, overrideCount: overrides.length, policyDigest: workspaceCapabilityPolicyDigest(overrides) },
    });
    return { organizationId: input.organizationId, workspaceId: input.workspaceId, ...next, overrides: next.overrides.map(override => ({ ...override })) };
  }

  setMembershipStatus(membershipId: string, status: "ACTIVE" | "SUSPENDED" | "REVOKED"): void { this.membershipStatuses.set(membershipId, status); }

  addMembershipRepositoryAssignment(membershipId: string, repositoryId: string): void { this.assignments.add(`${membershipId}\u0000${repositoryId}`); }

  addDeviceRepositoryDeclaration(
    membershipId: string,
    repositoryId: string,
    workspaceId: string,
    deviceId: string,
    authority?: Partial<RepositoryLocationAuthority>,
  ): void {
    const key = `${membershipId}\u0000${repositoryId}\u0000${workspaceId}\u0000${deviceId}`;
    const repository = this.repositories.get(repositoryId);
    const canonicalAlias = (authority?.canonicalAlias ?? repository?.logicalKey ?? repositoryId).trim().toLowerCase();
    const canonicalRepoPathHash = (authority?.canonicalRepoPathHash ?? createHash("sha256").update(key, "utf8").digest("hex")).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(canonicalAlias) || !/^[a-f0-9]{64}$/.test(canonicalRepoPathHash)) {
      throw new Error("invalid in-memory repository declaration authority");
    }
    this.deviceDeclarations.add(key);
    this.deviceDeclarationAuthorities.set(key, {
      canonicalAlias,
      canonicalRepoPathHash,
      locationRevision: authority?.locationRevision ?? 1,
      registryRevision: authority?.registryRevision ?? 1,
    });
  }

  private repositoryLocationAuthority(session: ControlSessionRecord, repository: LogicalRepositoryRecord): RepositoryLocationAuthority {
    const key = `${session.membershipId!}\u0000${repository.id}\u0000${session.workspaceId}\u0000${session.deviceId}`;
    const declared = this.deviceDeclarationAuthorities.get(key);
    if (declared) return { ...declared };
    throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "device repository declaration is required", 409);
  }

  addLegacySession(session: ControlSessionRecord): void { this.sessions.set(session.id, { ...session, projectRef: null }); }

  addFormalGoalFilesystemAuthority(
    sessionId: string,
    input: Partial<FormalGoalFilesystemAuthority> = {},
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session?.currentGoalRepoBindingId || !session.repositoryId || !session.activeGoalRef) {
      throw new Error("formal Goal filesystem authority requires a formally bound session");
    }
    this.formalGoalAuthorities.set(sessionId, {
      bindingId: input.bindingId ?? session.currentGoalRepoBindingId,
      repositoryId: input.repositoryId ?? session.repositoryId,
      activeGoalRef: input.activeGoalRef ?? session.activeGoalRef,
      authorityRevision: input.authorityRevision ?? session.authorityRevision,
      attestationExpiresAt: input.attestationExpiresAt ?? Number.MAX_SAFE_INTEGER,
      active: input.active ?? true,
    });
  }

  private assertFormalGoalFilesystemAuthority(session: ControlSessionRecord, now: number, status: number): void {
    if (!session.currentGoalRepoBindingId) return;
    const authority = this.formalGoalAuthorities.get(session.id);
    if (!authority) {
      throw new CloudDomainError("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "a current provider Goal binding attestation is required", status);
    }
    if (!authority.active) {
      throw new CloudDomainError("GOAL_TERMINAL", "the formally bound Goal is not active", status);
    }
    if (
      authority.bindingId !== session.currentGoalRepoBindingId ||
      authority.repositoryId !== session.repositoryId ||
      authority.activeGoalRef !== session.activeGoalRef ||
      authority.authorityRevision !== session.authorityRevision
    ) {
      throw new CloudDomainError("ATTESTATION_STALE", "formal Goal filesystem authority is stale", status);
    }
    if (authority.attestationExpiresAt <= now) {
      throw new CloudDomainError("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "a fresh provider ACTIVE readback is required", status);
    }
  }

  getAuditEvents(): ControlPlaneAuditEvent[] { return this.auditEvents.map(event => ({ ...event, metadata: { ...event.metadata } })); }

  private audit(session: ControlSessionRecord, actorUserId: string | null, action: string, before: number, after: number): void {
    this.auditEvents.push({
      id: randomUUID(),
      organizationId: session.organizationId,
      actorUserId,
      action,
      resourceType: "CONTROL_SESSION",
      resourceId: session.id,
      metadata: { authorityRevisionBefore: before, authorityRevisionAfter: after },
    });
  }

  async getRepository(id: string): Promise<LogicalRepositoryRecord | null> {
    const repository = this.repositories.get(id);
    return repository ? { ...repository } : null;
  }

  async findActiveSessionsByDeviceAndWorkspace(deviceId: string, workspaceId: string): Promise<readonly ControlSessionRecord[]> {
    return [...this.sessions.values()]
      .filter((session) => session.status === "ACTIVE" && session.deviceId === deviceId && session.workspaceId === workspaceId)
      .map((session) => ({ ...session }));
  }

  async isRepositoryAssignedToMembership(membershipId: string, repositoryId: string, _workspaceId: string): Promise<boolean> {
    return this.membershipStatuses.get(membershipId) === "ACTIVE" && this.assignments.has(`${membershipId}\u0000${repositoryId}`);
  }

  async isRepositoryDeclaredForDevice(membershipId: string, repositoryId: string, workspaceId: string, deviceId: string): Promise<boolean> {
    return this.membershipStatuses.get(membershipId) === "ACTIVE" &&
      this.deviceDeclarations.has(`${membershipId}\u0000${repositoryId}\u0000${workspaceId}\u0000${deviceId}`);
  }

  async createSession(input: Omit<ControlSessionRecord, "id">): Promise<ControlSessionRecord> {
    if (!input.membershipId || this.membershipStatuses.get(input.membershipId) !== "ACTIVE") throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 403);
    const activeSessions = [...this.sessions.values()].filter(session => session.status === "ACTIVE" && session.deviceId === input.deviceId && session.workspaceId === input.workspaceId);
    if (activeSessions.length > 1) throw new CloudDomainError("CONTROL_SESSION_AMBIGUOUS", "multiple active control sessions are bound to the device", 409);
    if (activeSessions.length === 1) {
      const existing = activeSessions[0];
      if (existing.organizationId === input.organizationId && existing.membershipId === input.membershipId && existing.projectRef === input.projectRef && existing.closedAt === null) return { ...existing };
      throw new CloudDomainError("CONTROL_SESSION_BINDING_INVALID", "an active control session has a different binding", 409);
    }
    const session = { id: randomUUID(), ...input };
    this.sessions.set(session.id, { ...session });
    this.audit(session, session.createdByUserId, "CONTROL_SESSION_CREATED", session.authorityRevision, session.authorityRevision);
    return { ...session };
  }

  async getSession(id: string): Promise<ControlSessionRecord | null> {
    const session = this.sessions.get(id);
    return session ? { ...session } : null;
  }

  private revokeSessionCapabilities(sessionId: string, now: number): void {
    for (const [hash, capability] of this.capabilities.entries()) {
      if (capability.sessionId === sessionId && capability.revokedAt === null) {
        this.capabilities.set(hash, { ...capability, revokedAt: now });
      }
    }
  }

  async bindRepository(sessionId: string, repositoryId: string, now: number, actorUserId: string | null = null, _expectedLocationRevision?: number): Promise<ControlSessionRecord> {
    const current = this.sessions.get(sessionId);
    if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
    if (current.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
    if (!current.membershipId || !(await this.hasRepositoryAuthority(current, repositoryId))) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository is not explicitly declared on the device", 403);
    this.revokeSessionCapabilities(sessionId, now);
    const next = { ...current, repositoryId, authorityRevision: current.authorityRevision + 1 };
    this.sessions.set(sessionId, next);
    this.audit(next, actorUserId, "CONTROL_SESSION_REPOSITORY_BOUND", current.authorityRevision, next.authorityRevision);
    return { ...next };
  }

  async setActiveGoal(sessionId: string, activeGoalRef: string, now: number, actorUserId: string | null = null): Promise<ControlSessionRecord> {
    const current = this.sessions.get(sessionId);
    if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
    if (current.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
    this.revokeSessionCapabilities(sessionId, now);
    const next = { ...current, activeGoalRef, authorityRevision: current.authorityRevision + 1 };
    this.sessions.set(sessionId, next);
    this.audit(next, actorUserId, "CONTROL_SESSION_GOAL_SET", current.authorityRevision, next.authorityRevision);
    return { ...next };
  }

  async initializeProjectRef(sessionId: string, projectRef: string, actorUserId: string, now: number): Promise<ControlSessionRecord> {
    const current = this.sessions.get(sessionId);
    if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
    if (current.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
    if (current.status !== "ACTIVE") throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
    if (current.projectRef !== null) throw new CloudDomainError("PROJECT_REF_IMMUTABLE", "projectRef is already initialized", 409);
    this.revokeSessionCapabilities(sessionId, now);
    const next = { ...current, projectRef, authorityRevision: current.authorityRevision + 1 };
    this.sessions.set(sessionId, next);
    this.audit(next, actorUserId, "CONTROL_SESSION_PROJECT_INITIALIZED", current.authorityRevision, next.authorityRevision);
    return { ...next };
  }

  async createCapability(input: Omit<ReadonlyCapabilityRecord, "id" | "revokedAt">, now: number): Promise<ReadonlyCapabilityRecord> {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.status !== "ACTIVE") throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
    this.assertFormalGoalFilesystemAuthority(session, now, 409);
    if (!session.membershipId || input.membershipId !== session.membershipId || this.membershipStatuses.get(session.membershipId) !== "ACTIVE") throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 409);
    if (session.authorityRevision !== input.authorityRevision || session.repositoryId !== input.repositoryId || session.activeGoalRef !== input.activeGoalRef || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId) {
      throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 409);
    }
    const repository = this.repositories.get(input.repositoryId);
    if (!repository || repository.status !== "ACTIVE") throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 409);
    if (!(await this.hasRepositoryAuthority(session, input.repositoryId))) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository is not explicitly declared on the device", 409);
    const capability = { id: randomUUID(), ...input, revokedAt: null };
    this.capabilities.set(capability.tokenHash, { ...capability });
    return { ...capability };
  }

  async getCapabilityByTokenHash(hash: string): Promise<ReadonlyCapabilityRecord | null> {
    const capability = this.capabilities.get(hash);
    return capability ? { ...capability } : null;
  }

  async getCapabilityById(id: string): Promise<ReadonlyCapabilityRecord | null> {
    for (const capability of this.capabilities.values()) {
      if (capability.id === id) return { ...capability };
    }
    return null;
  }

  async introspectCapability(hash: string, now: number): Promise<ControlAuthoritySnapshot> {
    const capability = this.capabilities.get(hash);
    if (!capability) throw new CloudDomainError("CAPABILITY_INVALID", "capability is invalid", 401);
    const session = this.sessions.get(capability.sessionId);
    if (!session || session.status !== "ACTIVE") throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 401);
    this.assertFormalGoalFilesystemAuthority(session, now, 401);
    if (!session.membershipId || capability.membershipId !== session.membershipId || this.membershipStatuses.get(session.membershipId) !== "ACTIVE") throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 401);
    if (session.authorityRevision !== capability.authorityRevision || session.repositoryId !== capability.repositoryId || session.activeGoalRef !== capability.activeGoalRef || session.workspaceId !== capability.workspaceId || session.deviceId !== capability.deviceId) {
      throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 401);
    }
    if (capability.revokedAt !== null) throw new CloudDomainError("CAPABILITY_REVOKED", "capability has been revoked", 401);
    if (capability.expiresAt <= now) throw new CloudDomainError("CAPABILITY_EXPIRED", "capability has expired", 401);
    if (this.isDeviceActive && !(await this.isDeviceActive(session.deviceId, session.workspaceId))) throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 401);
    const repository = this.repositories.get(session.repositoryId!);
    if (!repository || repository.status !== "ACTIVE") throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 401);
    if (!(await this.hasRepositoryAuthority(session, repository.id))) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository is not explicitly declared on the device", 401);
    const locationAuthority = this.repositoryLocationAuthority(session, repository);
    return {
      snapshotVersion: 1,
      sessionId: session.id,
      workspaceId: session.workspaceId,
      deviceId: session.deviceId,
      repositoryId: repository.id,
      ...locationAuthority,
      activeGoalRef: session.activeGoalRef!,
      authorityRevision: session.authorityRevision,
      scope: [READONLY_CAPABILITY_SCOPE],
      expiresAt: new Date(capability.expiresAt).toISOString(),
    };
  }

  async readCapabilityPolicyV2ForSession(sessionId: string, now: number): Promise<ControlAuthoritySnapshotV2> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== "ACTIVE" || !session.repositoryId || !session.activeGoalRef) {
      throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 401);
    }
    const repository = this.repositories.get(session.repositoryId);
    if (!repository || repository.status !== "ACTIVE" || !(await this.hasRepositoryAuthority(session, repository.id))) {
      throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository authority is unavailable", 401);
    }
    const base: ControlAuthoritySnapshot = {
      snapshotVersion: 1,
      sessionId: session.id,
      workspaceId: session.workspaceId,
      deviceId: session.deviceId,
      repositoryId: repository.id,
      ...this.repositoryLocationAuthority(session, repository),
      activeGoalRef: session.activeGoalRef,
      authorityRevision: session.authorityRevision,
      scope: [READONLY_CAPABILITY_SCOPE],
      expiresAt: new Date(now + 60_000).toISOString(),
    };
    return projectCapabilityPolicyV2(
      base,
      this.capabilityPolicies.get(`${session.organizationId}\u0000${session.workspaceId}`)
        ?? this.capabilityPolicies.get(session.workspaceId)
        ?? { revision: 1, overrides: [] },
      now,
    );
  }

  async isDeviceActive(_deviceId: string, _workspaceId: string): Promise<boolean> {
    return true;
  }

  async revokeCapability(capabilityId: string, now: number): Promise<void> {
    for (const [hash, capability] of this.capabilities.entries()) {
      if (capability.id === capabilityId && capability.revokedAt === null) {
        this.capabilities.set(hash, { ...capability, revokedAt: now });
        return;
      }
    }
  }

  async closeSession(sessionId: string, now: number, actorUserId: string | null = null): Promise<ControlSessionRecord> {
    const current = this.sessions.get(sessionId);
    if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
    this.revokeSessionCapabilities(sessionId, now);
    const next = { ...current, status: "CLOSED" as const, authorityRevision: current.authorityRevision + 1, closedAt: now };
    this.sessions.set(sessionId, next);
    this.audit(next, actorUserId, "CONTROL_SESSION_CLOSED", current.authorityRevision, next.authorityRevision);
    return { ...next };
  }
}

export function hashReadonlyCapabilityToken(token: string): string {
  return tokenHash(token);
}

export function deviceMatchesSession(device: DeviceRecord, session: ControlSessionRecord): boolean {
  return device.id === session.deviceId && device.organizationId === session.organizationId && device.workspaceId === session.workspaceId;
}
