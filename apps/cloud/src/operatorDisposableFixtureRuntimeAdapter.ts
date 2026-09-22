import { CloudDomainError } from "./errors.js";
import {
  type AuthenticatedOperatorPrincipal,
  type ExistingCloudFixtureServiceAdapter,
  type FixtureAuthoritativeReadback,
  type FixtureProvisionRequest,
  type DisposableFixtureManifest,
  type ProvisionedFixture,
} from "./operatorDisposableFixtureService.js";
import { normalizeDisposableFixtureNamespace } from "./operatorDisposableFixtureService.js";

const OPAQUE_ID_PATTERN = /^\S{1,256}$/u;
const SHA256_DIGEST_PATTERN = /^[a-f0-9]{64}$/iu;
const REPOSITORY_ALIAS_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

/**
 * The CLI deliberately does not discover credentials or construct Prisma
 * clients.  An operator-owned runtime module supplies this factory with an
 * already-authenticated principal and an adapter composed from the existing
 * Cloud services.  Keeping this seam explicit prevents an environment
 * variable or an arbitrary subject from becoming authority by accident.
 */
export interface OperatorFixtureRuntimeAdapterInput {
  authenticateOperator: () => Promise<AuthenticatedOperatorPrincipal>;
  existingCloudServices: ExistingCloudFixtureServiceAdapter | null | undefined;
}

export interface OperatorFixtureRuntimeAdapter {
  authenticateOperator(): Promise<AuthenticatedOperatorPrincipal>;
  services: ExistingCloudFixtureServiceAdapter;
}

/**
 * Narrow input for an operator-runtime module.  The module supplies the
 * already-authenticated principal callback and delegates backed by existing
 * Cloud services; this helper only composes the two bounded seams expected by
 * the CLI.
 */
export interface BoundOperatorFixtureRuntimeAdapterInput {
  authenticateOperator: () => Promise<AuthenticatedOperatorPrincipal>;
  provisioningDelegates: ExistingCloudFixtureProvisioningDelegates | null | undefined;
}

export interface DisposableFixtureWorkspaceResource {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  createdAt: string;
}

export interface DisposableFixtureDeviceResource {
  /** PlanLoop enrolled/signing identity; distinct from the worktree filesystem device. */
  deviceId: string;
  deviceSigningCapability: "AVAILABLE";
  deviceSigningReference: string;
}

export interface DisposableFixtureWorktreeResource {
  worktreeReference: string;
  pathDigest: string;
  /** Filesystem stat.dev identity; never interpreted as the enrolled signing device ID. */
  device: string;
  inode: string;
  locationRevision: number;
}

export interface DisposableFixtureRepositoryResource {
  repositoryId: string;
  repositoryAlias: string;
}

export interface DisposableFixtureSessionResource {
  sessionId: string;
}

export interface DisposableFixtureGoalBindingResource {
  intentId?: string | null;
  goalId: string;
  goalVersionId: string;
  goalRepoBindingId: string;
  authorityRevision: number;
}

export interface DisposableFixtureCapabilityResource {
  readonlyCapabilityId: string;
  readonlyCapability: "AVAILABLE";
}

/**
 * Existing-service delegates used by the concrete bounded composition. Each
 * delegate is expected to call the repository's existing Cloud service/API;
 * this adapter owns ordering and scope checks, not persistence or auth.
 */
export interface ExistingCloudFixtureProvisioningDelegates {
  provisionWorkspace(input: FixtureProvisionRequest): Promise<DisposableFixtureWorkspaceResource>;
  provisionDevice(input: {
    namespace: string;
    expiresAt: string;
    principal: AuthenticatedOperatorPrincipal;
    workspace: DisposableFixtureWorkspaceResource;
  }): Promise<DisposableFixtureDeviceResource>;
  provisionWorktree(input: {
    namespace: string;
    expiresAt: string;
    principal: AuthenticatedOperatorPrincipal;
    workspace: DisposableFixtureWorkspaceResource;
    device: DisposableFixtureDeviceResource;
  }): Promise<DisposableFixtureWorktreeResource>;
  provisionRepository(input: {
    namespace: string;
    expiresAt: string;
    principal: AuthenticatedOperatorPrincipal;
    workspace: DisposableFixtureWorkspaceResource;
    device: DisposableFixtureDeviceResource;
    worktree: DisposableFixtureWorktreeResource;
  }): Promise<DisposableFixtureRepositoryResource>;
  provisionSession(input: {
    namespace: string;
    expiresAt: string;
    principal: AuthenticatedOperatorPrincipal;
    workspace: DisposableFixtureWorkspaceResource;
    device: DisposableFixtureDeviceResource;
    repository: DisposableFixtureRepositoryResource;
  }): Promise<DisposableFixtureSessionResource>;
  provisionGoalBinding(input: {
    namespace: string;
    expiresAt: string;
    principal: AuthenticatedOperatorPrincipal;
    workspace: DisposableFixtureWorkspaceResource;
    device: DisposableFixtureDeviceResource;
    worktree: DisposableFixtureWorktreeResource;
    repository: DisposableFixtureRepositoryResource;
    session: DisposableFixtureSessionResource;
  }): Promise<DisposableFixtureGoalBindingResource>;
  provisionReadonlyCapability(input: {
    namespace: string;
    expiresAt: string;
    principal: AuthenticatedOperatorPrincipal;
    workspace: DisposableFixtureWorkspaceResource;
    device: DisposableFixtureDeviceResource;
    repository: DisposableFixtureRepositoryResource;
    session: DisposableFixtureSessionResource;
    goalBinding: DisposableFixtureGoalBindingResource;
  }): Promise<DisposableFixtureCapabilityResource>;
  inspect(input: { manifest: DisposableFixtureManifest; principal: AuthenticatedOperatorPrincipal }): Promise<FixtureAuthoritativeReadback>;
  revokeReadonlyCapability(input: { capabilityId: string; principal: AuthenticatedOperatorPrincipal }): Promise<void>;
  revokeDevice(input: { deviceId: string; organizationId: string; workspaceId: string; principal: AuthenticatedOperatorPrincipal }): Promise<void>;
  closeSession(input: { sessionId: string; principal: AuthenticatedOperatorPrincipal }): Promise<void>;
}

/**
 * Construct the complete runtime object an operator module exports to the
 * CLI.  Authentication remains an external operator concern and all resource
 * persistence remains in the supplied existing-service delegates.
 */
export function createBoundOperatorFixtureRuntimeAdapter(
  input: BoundOperatorFixtureRuntimeAdapterInput,
): OperatorFixtureRuntimeAdapter {
  if (!input || typeof input.authenticateOperator !== "function") {
    throw new CloudDomainError(
      "AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING",
      "an authenticated Cloud operator runtime is required",
      401,
    );
  }
  return createOperatorFixtureRuntimeAdapter({
    authenticateOperator: input.authenticateOperator,
    existingCloudServices: createBoundDisposableFixtureServiceAdapter(input.provisioningDelegates),
  });
}

/**
 * Compose a production-shaped fixture adapter from existing Cloud service
 * delegates. No delegate is optional: a missing workspace/device/repository/
 * session/GoalBinding/capability/worktree operation fails closed at startup.
 */
export function createBoundDisposableFixtureServiceAdapter(
  delegates: ExistingCloudFixtureProvisioningDelegates | null | undefined,
): ExistingCloudFixtureServiceAdapter {
  assertCompleteDelegates(delegates);
  const adapter: ExistingCloudFixtureServiceAdapter = {
    provision: async (input) => provisionFixture(delegates, input),
    // Keep the delegate object as the receiver. Existing Cloud service
    // implementations may be class methods whose authorization context lives
    // on `this`; extracting them would silently drop that context.
    inspect: (input) => {
      assertOperatorPrincipal(input.principal);
      return delegates.inspect(input);
    },
    revokeReadonlyCapability: (input) => {
      assertOperatorPrincipal(input.principal);
      return delegates.revokeReadonlyCapability(input);
    },
    revokeDevice: (input) => {
      assertOperatorPrincipal(input.principal);
      return delegates.revokeDevice(input);
    },
    closeSession: (input) => {
      assertOperatorPrincipal(input.principal);
      return delegates.closeSession(input);
    },
  };
  return Object.freeze(adapter);
}

const REQUIRED_OPERATIONS = [
  "provision",
  "inspect",
  "revokeReadonlyCapability",
  "revokeDevice",
  "closeSession",
] as const satisfies readonly (keyof ExistingCloudFixtureServiceAdapter)[];

/**
 * Build the runtime object expected by the bounded fixture CLI.  This is a
 * source-level adapter only: it never authenticates, creates a workspace, or
 * writes Cloud state itself.  Those operations remain owned by the supplied
 * existing-service adapter in the operator environment.
 */
export function createOperatorFixtureRuntimeAdapter(
  input: OperatorFixtureRuntimeAdapterInput,
): OperatorFixtureRuntimeAdapter {
  if (!input || typeof input.authenticateOperator !== "function") {
    throw new CloudDomainError(
      "AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING",
      "an authenticated Cloud operator runtime is required",
      401,
    );
  }
  const services = input.existingCloudServices;
  if (!services) {
    throw new CloudDomainError(
      "SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING",
      "a safe disposable workspace/service adapter has not been configured",
      503,
    );
  }
  for (const operation of REQUIRED_OPERATIONS) {
    if (typeof services[operation] !== "function") {
      throw new CloudDomainError(
        "FIXTURE_REQUIRED_SERVICE_MISSING",
        `the existing Cloud fixture service adapter is incomplete (${operation})`,
        503,
      );
    }
  }

  return Object.freeze({
    authenticateOperator: input.authenticateOperator,
    services,
  });
}

async function provisionFixture(
  delegates: ExistingCloudFixtureProvisioningDelegates,
  input: FixtureProvisionRequest,
): Promise<ProvisionedFixture> {
  assertOperatorPrincipal(input.principal);
  if (input.disposable !== true || input.targetScope !== "DISPOSABLE") {
    throw new CloudDomainError("NON_DISPOSABLE_FIXTURE_TARGET", "fixture adapter accepts disposable targets only", 403);
  }
  const namespace = normalizeDisposableFixtureNamespace(input.namespace);
  const workspace = await delegates.provisionWorkspace({ ...input, namespace });
  assertComponent(workspace, ["organizationId", "workspaceId", "membershipId", "createdAt"], "workspace");
  assertScope(workspace.organizationId, workspace.workspaceId, input.principal.organizationId);
  assertOpaque(workspace.membershipId, "workspace.membershipId");
  assertFixtureTimestamps(workspace.createdAt, input.expiresAt);

  const device = await delegates.provisionDevice({ namespace, expiresAt: input.expiresAt, principal: input.principal, workspace });
  assertComponent(device, ["deviceId", "deviceSigningCapability", "deviceSigningReference"], "device");
  assertOpaque(device.deviceId, "device.deviceId");
  assertAvailable(device.deviceSigningCapability, "device.deviceSigningCapability");
  assertOpaque(device.deviceSigningReference, "device.deviceSigningReference");

  const worktree = await delegates.provisionWorktree({ namespace, expiresAt: input.expiresAt, principal: input.principal, workspace, device });
  assertComponent(worktree, ["worktreeReference", "pathDigest", "device", "inode", "locationRevision"], "worktree");
  assertOpaque(worktree.worktreeReference, "worktree.worktreeReference");
  assertDigest(worktree.pathDigest, "worktree.pathDigest");
  assertOpaque(worktree.device, "worktree.device");
  assertOpaque(worktree.inode, "worktree.inode");
  if (!Number.isSafeInteger(worktree.locationRevision) || worktree.locationRevision < 1) {
    throw new CloudDomainError("FIXTURE_IDENTITY_INCOMPLETE", "worktree location revision is invalid", 409);
  }

  const repository = await delegates.provisionRepository({ namespace, expiresAt: input.expiresAt, principal: input.principal, workspace, device, worktree });
  assertComponent(repository, ["repositoryId", "repositoryAlias"], "repository");
  assertOpaque(repository.repositoryId, "repository.repositoryId");
  assertOpaque(repository.repositoryAlias, "repository.repositoryAlias");
  if (!REPOSITORY_ALIAS_PATTERN.test(repository.repositoryAlias)) {
    throw new CloudDomainError("INVALID_REPOSITORY_ALIAS", "fixture repository alias is invalid", 400);
  }

  const session = await delegates.provisionSession({ namespace, expiresAt: input.expiresAt, principal: input.principal, workspace, device, repository });
  assertComponent(session, ["sessionId"], "session");
  assertOpaque(session.sessionId, "session.sessionId");

  const goalBinding = await delegates.provisionGoalBinding({ namespace, expiresAt: input.expiresAt, principal: input.principal, workspace, device, worktree, repository, session });
  assertComponent(goalBinding, ["intentId", "goalId", "goalVersionId", "goalRepoBindingId", "authorityRevision"], "goalBinding", ["goalId", "goalVersionId", "goalRepoBindingId", "authorityRevision"]);
  assertOptionalOpaque(goalBinding.intentId, "goalBinding.intentId");
  assertOpaque(goalBinding.goalId, "goalBinding.goalId");
  assertOpaque(goalBinding.goalVersionId, "goalBinding.goalVersionId");
  assertOpaque(goalBinding.goalRepoBindingId, "goalBinding.goalRepoBindingId");
  if (!Number.isSafeInteger(goalBinding.authorityRevision) || goalBinding.authorityRevision < 1) {
    throw new CloudDomainError("FIXTURE_AUTHORITY_INVALID", "GoalRepoBinding authority revision is invalid", 409);
  }

  const capability = await delegates.provisionReadonlyCapability({ namespace, expiresAt: input.expiresAt, principal: input.principal, workspace, device, repository, session, goalBinding });
  assertComponent(capability, ["readonlyCapabilityId", "readonlyCapability"], "readonlyCapability");
  assertOpaque(capability.readonlyCapabilityId, "readonlyCapability.readonlyCapabilityId");
  assertAvailable(capability.readonlyCapability, "readonlyCapability.readonlyCapability");

  return {
    organizationId: workspace.organizationId,
    workspaceId: workspace.workspaceId,
    sessionId: session.sessionId,
    deviceId: device.deviceId,
    repositoryId: repository.repositoryId,
    intentId: goalBinding.intentId ?? null,
    goalId: goalBinding.goalId,
    goalVersionId: goalBinding.goalVersionId,
    goalRepoBindingId: goalBinding.goalRepoBindingId,
    repositoryAlias: repository.repositoryAlias,
    worktreeReference: worktree.worktreeReference,
    authorityRevision: goalBinding.authorityRevision,
    createdAt: workspace.createdAt,
    expiresAt: input.expiresAt,
    readonlyCapabilityId: capability.readonlyCapabilityId,
    readonlyCapability: capability.readonlyCapability,
    deviceSigningCapability: device.deviceSigningCapability,
    deviceSigningReference: device.deviceSigningReference,
    executionAuthority: false,
    automaticContinuation: false,
  };
}

function assertCompleteDelegates(delegates: ExistingCloudFixtureProvisioningDelegates | null | undefined): asserts delegates is ExistingCloudFixtureProvisioningDelegates {
  if (!delegates) {
    throw new CloudDomainError("SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING", "a safe disposable workspace provisioner is unavailable", 503);
  }
  const required = [
    "provisionWorkspace", "provisionDevice", "provisionWorktree", "provisionRepository", "provisionSession", "provisionGoalBinding", "provisionReadonlyCapability",
    "inspect", "revokeReadonlyCapability", "revokeDevice", "closeSession",
  ] as const;
  for (const operation of required) {
    if (typeof delegates[operation] !== "function") {
      throw new CloudDomainError("FIXTURE_REQUIRED_SERVICE_MISSING", `safe disposable fixture delegate is missing (${operation})`, 503);
    }
  }
}

function assertComponent(value: unknown, allowedKeys: readonly string[], label: string, requiredKeys: readonly string[] = allowedKeys): void {
  rejectSecretFields(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CloudDomainError("FIXTURE_IDENTITY_INCOMPLETE", `${label} result is invalid`, 409);
  }
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new CloudDomainError("FIXTURE_UNRECOGNIZED_FIELD", `unrecognized ${label} result field`, 403);
  }
  for (const key of requiredKeys) {
    if (!(key in (value as Record<string, unknown>))) throw new CloudDomainError("FIXTURE_IDENTITY_INCOMPLETE", `${label}.${key} is missing`, 409);
  }
}

function assertScope(organizationId: string, workspaceId: string, principalOrganizationId: string): void {
  assertOpaque(organizationId, "workspace.organizationId");
  assertOpaque(workspaceId, "workspace.workspaceId");
  if (organizationId !== principalOrganizationId) throw new CloudDomainError("FIXTURE_ORGANIZATION_MISMATCH", "workspace organization does not match the operator principal", 403);
}

function assertOperatorPrincipal(principal: unknown): asserts principal is AuthenticatedOperatorPrincipal {
  if (
    !principal ||
    typeof principal !== "object" ||
    (principal as Record<string, unknown>).authenticated !== true ||
    ((principal as Record<string, unknown>).source !== "CLOUD_OPERATOR_CHANNEL" && (principal as Record<string, unknown>).source !== "VALIDATED_HUMAN_BEARER") ||
    typeof (principal as Record<string, unknown>).subject !== "string" ||
    !OPAQUE_ID_PATTERN.test((principal as Record<string, unknown>).subject as string) ||
    typeof (principal as Record<string, unknown>).organizationId !== "string" ||
    !OPAQUE_ID_PATTERN.test((principal as Record<string, unknown>).organizationId as string) ||
    typeof (principal as Record<string, unknown>).userId !== "string" ||
    !OPAQUE_ID_PATTERN.test((principal as Record<string, unknown>).userId as string) ||
    !["platform_operator", "workspace_owner", "workspace_admin"].includes((principal as Record<string, unknown>).role as string)
  ) {
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "an authenticated Cloud operator principal is required", 401);
  }
}

function assertOpaque(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^\S{1,256}$/u.test(value)) throw new CloudDomainError("FIXTURE_IDENTITY_INCOMPLETE", `${label} is invalid`, 409);
}

function assertDigest(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !SHA256_DIGEST_PATTERN.test(value)) {
    throw new CloudDomainError("FIXTURE_IDENTITY_INCOMPLETE", `${label} must be a SHA-256 digest`, 409);
  }
}

function assertFixtureTimestamps(createdAt: unknown, expiresAt: unknown): void {
  const createdAtMs = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN;
  const expiresAtMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(expiresAtMs) || expiresAtMs <= createdAtMs) {
    throw new CloudDomainError("FIXTURE_TIME_INVALID", "fixture timestamps are incoherent", 409);
  }
}

function assertOptionalOpaque(value: unknown, label: string): void {
  if (value !== null && value !== undefined) assertOpaque(value, label);
}

function assertAvailable(value: unknown, label: string): asserts value is "AVAILABLE" {
  if (value !== "AVAILABLE") throw new CloudDomainError("FIXTURE_REQUIRED_CAPABILITY_MISSING", `${label} is not available`, 409);
}

function rejectSecretFields(value: unknown): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach(rejectSecretFields);
    return;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalized.includes("token") || normalized.includes("bearer") || normalized.includes("secret") || normalized.includes("privatekey") || normalized.includes("operatorkey")) {
      throw new CloudDomainError("FIXTURE_SECRET_MATERIAL_REJECTED", "secret-shaped fixture field is not permitted", 403);
    }
    rejectSecretFields(item);
  }
}

export function missingOperatorFixtureRuntimeAdapter(): never {
  throw new CloudDomainError(
    "SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING",
    "a safe disposable workspace provisioner is unavailable",
    503,
  );
}
