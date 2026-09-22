import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CloudDomainError } from "./errors.js";

/**
 * This module is deliberately an orchestration seam, not another authority
 * implementation.  A Cloud operator lane supplies an adapter backed by the
 * existing device, control-plane, repository, Goal, and capability services.
 * The service below owns only the disposable-fixture policy, manifest
 * redaction, identity-coherence checks, and bounded retirement ordering.
 */

export const OPERATOR_DISPOSABLE_FIXTURE_MANIFEST_VERSION = 1 as const;
export const MIN_FIXTURE_TTL_SECONDS = 60;
export const MAX_FIXTURE_TTL_SECONDS = 86_400;

const NAMESPACE_PATTERN = /^(fixture|e2e|test|disposable)-[a-z0-9][a-z0-9._-]{1,55}$/u;
const ALIAS_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const OPAQUE_ID_PATTERN = /^\S{1,256}$/u;
const RESERVED_NAMESPACES = new Set([
  "prod",
  "production",
  "customer",
  "customers",
  "live",
  "main",
  "default",
]);

export type OperatorRole = "platform_operator" | "workspace_owner" | "workspace_admin";
export type FixtureState = "ACTIVE" | "RETIREMENT_PENDING" | "RETIRED";
export type SecretAvailability = "AVAILABLE" | "MISSING";

/**
 * The principal must be produced by an authenticated operator channel.  A
 * caller cannot turn an arbitrary subject or environment variable into this
 * type without first crossing that channel's validation boundary.
 */
export interface AuthenticatedOperatorPrincipal {
  authenticated: true;
  source: "CLOUD_OPERATOR_CHANNEL" | "VALIDATED_HUMAN_BEARER";
  subject: string;
  organizationId: string;
  userId: string;
  role: OperatorRole;
}

export interface FixtureCreateInput {
  namespace: string;
  disposable: true;
  ttlSeconds?: number;
  expiresAt?: string;
  /** Explicitly reject customer/production targets even if a caller passes a disposable marker. */
  targetScope?: "DISPOSABLE" | "CUSTOMER" | "PRODUCTION";
  now?: number;
}

export interface FixtureProvisionRequest {
  namespace: string;
  expiresAt: string;
  disposable: true;
  targetScope: "DISPOSABLE";
  principal: AuthenticatedOperatorPrincipal;
}

/**
 * Safe resource projection returned by an adapter.  Secret values are not
 * represented by this type.  The adapter reports only availability and safe
 * capability identifiers; the service rejects secret-shaped properties at
 * runtime as an additional boundary.
 */
export interface ProvisionedFixture {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  repositoryId: string;
  intentId?: string | null;
  goalId: string;
  goalVersionId: string;
  goalRepoBindingId: string;
  repositoryAlias: string;
  worktreeReference: string;
  authorityRevision: number;
  createdAt: string;
  expiresAt: string;
  readonlyCapabilityId: string;
  readonlyCapability: SecretAvailability;
  deviceSigningCapability: SecretAvailability;
  deviceSigningReference?: string | null;
  executionAuthority: false;
  automaticContinuation: false;
}

export interface FixtureAuthoritativeReadback extends ProvisionedFixture {
  fixtureState: FixtureState;
  identityLinks: {
    organizationWorkspace: { organizationId: string; workspaceOrganizationId: string };
    workspaceSession: { workspaceId: string; sessionWorkspaceId: string };
    sessionDevice: { sessionDeviceId: string; deviceId: string };
    sessionRepository: { sessionRepositoryId: string; repositoryId: string };
    deviceSigning: { deviceId: string; signingDeviceId: string; signingReference: string };
    goalVersion: { goalId: string; versionGoalId: string; goalVersionId: string };
    goalRepoBinding: {
      goalId: string;
      bindingGoalId: string;
      goalVersionId: string;
      bindingGoalVersionId: string;
      repositoryId: string;
      bindingRepositoryId: string;
    };
    sessionAuthority: { sessionAuthorityRevision: number; bindingAuthorityRevision: number };
    bindingIdentity: { bindingId: string };
  };
}

/**
 * Existing Cloud service adapter.  Implementations should delegate to the
 * existing services rather than creating a new authority subsystem.  The
 * adapter is intentionally explicit so a missing service fails closed rather
 * than being guessed from IDs or aliases.
 */
export interface ExistingCloudFixtureServiceAdapter {
  provision(input: FixtureProvisionRequest): Promise<ProvisionedFixture>;
  inspect(input: { manifest: DisposableFixtureManifest; principal: AuthenticatedOperatorPrincipal }): Promise<FixtureAuthoritativeReadback>;
  revokeReadonlyCapability(input: { capabilityId: string; principal: AuthenticatedOperatorPrincipal }): Promise<void>;
  revokeDevice(input: { deviceId: string; organizationId: string; workspaceId: string; principal: AuthenticatedOperatorPrincipal }): Promise<void>;
  closeSession(input: { sessionId: string; principal: AuthenticatedOperatorPrincipal }): Promise<void>;
}

/**
 * The persisted artifact contains only redacted identifiers and policy state.
 * It is deliberately local to the operator environment; it is not a Cloud
 * table and does not become a second source of authority.
 */
export interface DisposableFixtureManifest {
  manifestVersion: typeof OPERATOR_DISPOSABLE_FIXTURE_MANIFEST_VERSION;
  namespace: string;
  fixtureState: FixtureState;
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  repositoryId: string;
  intentId: string | null;
  goalId: string;
  goalVersionId: string;
  goalRepoBindingId: string;
  repositoryAlias: string;
  worktreeReference: string;
  authorityRevision: number;
  readonlyCapabilityId: string;
  readonlyCapability: SecretAvailability;
  deviceSigningCapability: SecretAvailability;
  deviceSigningReference: string | null;
  createdAt: string;
  expiresAt: string;
  cleanupRequirement: string;
  retirementProgress: {
    readonlyCapabilityRevoked: boolean;
    deviceRevoked: boolean;
    sessionClosed: boolean;
  };
  executionAuthority: false;
  automaticContinuation: false;
}

export interface FixtureManifestStore {
  get(namespace: string): Promise<DisposableFixtureManifest | null>;
  put(manifest: DisposableFixtureManifest): Promise<void>;
  update(manifest: DisposableFixtureManifest): Promise<void>;
}

export class InMemoryFixtureManifestStore implements FixtureManifestStore {
  private readonly manifests = new Map<string, DisposableFixtureManifest>();

  async get(namespace: string): Promise<DisposableFixtureManifest | null> {
    const manifest = this.manifests.get(namespace);
    return manifest ? cloneManifest(manifest) : null;
  }

  async put(manifest: DisposableFixtureManifest): Promise<void> {
    if (this.manifests.has(manifest.namespace)) {
      throw new CloudDomainError("FIXTURE_MANIFEST_EXISTS", "a fixture manifest already exists for this namespace", 409);
    }
    this.manifests.set(manifest.namespace, cloneManifest(manifest));
  }

  async update(manifest: DisposableFixtureManifest): Promise<void> {
    if (!this.manifests.has(manifest.namespace)) {
      throw new CloudDomainError("FIXTURE_MANIFEST_NOT_FOUND", "fixture manifest was not found", 404);
    }
    this.manifests.set(manifest.namespace, cloneManifest(manifest));
  }
}

/**
 * A single-file redacted manifest store for an operator workstation.  The
 * caller must supply an explicit path; no home-directory or repository path is
 * guessed implicitly.
 */
export class JsonFixtureManifestStore implements FixtureManifestStore {
  constructor(private readonly filePath: string) {
    if (!filePath.trim()) throw new CloudDomainError("FIXTURE_MANIFEST_PATH_REQUIRED", "an explicit manifest path is required", 400);
  }

  async get(namespace: string): Promise<DisposableFixtureManifest | null> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      const manifest = parseManifest(parsed);
      if (manifest.namespace !== namespace) {
        throw new CloudDomainError("FIXTURE_MANIFEST_NAMESPACE_MISMATCH", "manifest namespace does not match the requested fixture", 409);
      }
      return manifest;
    } catch (error) {
      if (isFileNotFound(error)) return null;
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture manifest is not valid redacted JSON", 409);
    }
  }

  async put(manifest: DisposableFixtureManifest): Promise<void> {
    await this.write(manifest, false);
  }

  async update(manifest: DisposableFixtureManifest): Promise<void> {
    await this.write(manifest, true);
  }

  private async write(manifest: DisposableFixtureManifest, allowExisting: boolean): Promise<void> {
    const existing = await this.readWithoutNamespaceCheck();
    if (existing && !allowExisting) throw new CloudDomainError("FIXTURE_MANIFEST_EXISTS", "a fixture manifest already exists", 409);
    if (existing && existing.namespace !== manifest.namespace) throw new CloudDomainError("FIXTURE_MANIFEST_NAMESPACE_MISMATCH", "manifest path is already assigned to another fixture", 409);
    validateManifest(manifest);
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    await writeFile(this.filePath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  }

  private async readWithoutNamespaceCheck(): Promise<DisposableFixtureManifest | null> {
    try {
      return parseManifest(JSON.parse(await readFile(this.filePath, "utf8")) as unknown);
    } catch (error) {
      if (isFileNotFound(error)) return null;
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture manifest is not valid redacted JSON", 409);
    }
  }
}

export interface FixtureCreateResult {
  manifest: DisposableFixtureManifest;
  idempotent: boolean;
}

export interface FixtureInspectResult {
  manifest: DisposableFixtureManifest;
  readback: FixtureAuthoritativeReadback;
}

export interface FixtureRetireResult {
  manifest: DisposableFixtureManifest;
  idempotent: boolean;
  revoked: {
    readonlyCapability: boolean;
    device: boolean;
    session: boolean;
  };
}

export class OperatorDisposableFixtureService {
  constructor(
    private readonly adapter: ExistingCloudFixtureServiceAdapter,
    private readonly manifests: FixtureManifestStore,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  async create(input: FixtureCreateInput, principal: AuthenticatedOperatorPrincipal): Promise<FixtureCreateResult> {
    assertAuthenticatedOperator(principal);
    assertAdapterOperations(this.adapter, ["provision", "inspect"]);
    const normalized = normalizeCreateInput(input, this.clock());
    const existing = await this.manifests.get(normalized.namespace);
    if (existing) {
      assertPrincipalCanAccessManifest(existing, principal);
      if (Date.parse(existing.expiresAt) <= this.clock()) {
        throw new CloudDomainError("FIXTURE_EXPIRED", "fixture has expired and must be inspected/retired before another create", 409);
      }
      if (existing.fixtureState === "RETIRED") {
        throw new CloudDomainError("FIXTURE_NAMESPACE_RETIRED", "a retired fixture namespace cannot be reused", 409);
      }
      if (existing.fixtureState === "RETIREMENT_PENDING") {
        throw new CloudDomainError("FIXTURE_RETIREMENT_PENDING", "fixture retirement is incomplete and must be inspected", 409);
      }
      const inspected = await this.inspect(normalized.namespace, principal);
      return { manifest: inspected.manifest, idempotent: true };
    }

    const provisioned = await this.adapter.provision({
      namespace: normalized.namespace,
      expiresAt: normalized.expiresAt,
      disposable: true,
      targetScope: "DISPOSABLE",
      principal,
    });
    assertProvisionedFixture(provisioned, principal, normalized.expiresAt);
    if (provisioned.readonlyCapability !== "AVAILABLE" || provisioned.deviceSigningCapability !== "AVAILABLE") {
      throw new CloudDomainError("FIXTURE_REQUIRED_CAPABILITY_MISSING", "required fixture capability material is unavailable", 409);
    }
    const manifest = toManifest(normalized.namespace, provisioned);
    await this.manifests.put(manifest);
    try {
      const readback = await this.adapter.inspect({ manifest, principal });
      assertReadbackMatchesManifest(readback, manifest);
    } catch (error) {
      const reason = error instanceof CloudDomainError ? error.code : "FIXTURE_IDENTITY_INCOHERENT";
      await this.manifests.update({
        ...manifest,
        fixtureState: "RETIREMENT_PENDING",
        cleanupRequirement: `Fixture was provisioned but authoritative coherence verification failed (${reason}); inspect and retire only this fixture namespace.`,
      });
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("FIXTURE_IDENTITY_INCOHERENT", "provisioned fixture failed authoritative coherence verification", 409);
    }
    return { manifest, idempotent: false };
  }

  async inspect(namespace: string, principal: AuthenticatedOperatorPrincipal): Promise<FixtureInspectResult> {
    assertAuthenticatedOperator(principal);
    assertAdapterOperations(this.adapter, ["inspect"]);
    const normalizedNamespace = normalizeNamespace(namespace);
    const manifest = await this.manifests.get(normalizedNamespace);
    if (!manifest) throw new CloudDomainError("FIXTURE_MANIFEST_NOT_FOUND", "fixture manifest was not found", 404);
    validateManifest(manifest);
    assertPrincipalCanAccessManifest(manifest, principal);
    const readback = await this.adapter.inspect({ manifest, principal });
    assertReadbackMatchesManifest(readback, manifest);
    return { manifest: cloneManifest(manifest), readback: cloneReadback(readback) };
  }

  async retire(namespace: string, principal: AuthenticatedOperatorPrincipal): Promise<FixtureRetireResult> {
    assertAuthenticatedOperator(principal);
    const normalizedNamespace = normalizeNamespace(namespace);
    const current = await this.manifests.get(normalizedNamespace);
    if (!current) throw new CloudDomainError("FIXTURE_MANIFEST_NOT_FOUND", "fixture manifest was not found", 404);
    validateManifest(current);
    assertPrincipalCanAccessManifest(current, principal);
    if (current.fixtureState === "RETIRED") {
      return {
        manifest: cloneManifest(current),
        idempotent: true,
        revoked: { readonlyCapability: true, device: true, session: true },
      };
    }
    assertAdapterOperations(this.adapter, ["revokeReadonlyCapability", "revokeDevice", "closeSession"]);

    const pending: DisposableFixtureManifest = {
      ...current,
      fixtureState: "RETIREMENT_PENDING",
      cleanupRequirement: "Capability/device/session retirement is in progress; inspect before retrying.",
    };
    await this.manifests.update(pending);
    let retirementProgress = { ...pending.retirementProgress };
    try {
      if (!retirementProgress.readonlyCapabilityRevoked) {
        await this.adapter.revokeReadonlyCapability({ capabilityId: current.readonlyCapabilityId, principal });
        retirementProgress = { ...retirementProgress, readonlyCapabilityRevoked: true };
        await this.manifests.update({ ...pending, retirementProgress });
      }
      if (!retirementProgress.deviceRevoked) {
        await this.adapter.revokeDevice({ deviceId: current.deviceId, organizationId: current.organizationId, workspaceId: current.workspaceId, principal });
        retirementProgress = { ...retirementProgress, deviceRevoked: true };
        await this.manifests.update({ ...pending, retirementProgress });
      }
      if (!retirementProgress.sessionClosed) {
        await this.adapter.closeSession({ sessionId: current.sessionId, principal });
        retirementProgress = { ...retirementProgress, sessionClosed: true };
        await this.manifests.update({ ...pending, retirementProgress });
      }
    } catch (error) {
      const code = error instanceof CloudDomainError ? error.code : "FIXTURE_RETIREMENT_FAILED";
      const message = error instanceof CloudDomainError ? error.message : "one or more fixture resources could not be retired";
      const cleanupRequirement = `Retirement incomplete (${code}); retry only for this fixture namespace. Workspace/repository/Goal cleanup remains operator-owned because no safe delete API is assumed.`;
      await this.manifests.update({ ...pending, retirementProgress, cleanupRequirement });
      throw new CloudDomainError("FIXTURE_RETIRE_PARTIAL", message, 409);
    }

    const retired: DisposableFixtureManifest = {
      ...current,
      fixtureState: "RETIRED",
      retirementProgress,
      cleanupRequirement: "Capability, device, and session retired. Workspace/repository/Goal resources require the existing Cloud cleanup lifecycle; no hard-delete was attempted.",
    };
    await this.manifests.update(retired);
    return {
      manifest: retired,
      idempotent: false,
      revoked: {
        readonlyCapability: retirementProgress.readonlyCapabilityRevoked,
        device: retirementProgress.deviceRevoked,
        session: retirementProgress.sessionClosed,
      },
    };
  }
}

export async function createDisposableFixture(
  adapter: ExistingCloudFixtureServiceAdapter,
  manifests: FixtureManifestStore,
  input: FixtureCreateInput,
  principal: AuthenticatedOperatorPrincipal,
  clock?: () => number,
): Promise<FixtureCreateResult> {
  return new OperatorDisposableFixtureService(adapter, manifests, clock).create(input, principal);
}

export async function inspectDisposableFixture(
  adapter: ExistingCloudFixtureServiceAdapter,
  manifests: FixtureManifestStore,
  namespace: string,
  principal: AuthenticatedOperatorPrincipal,
  clock?: () => number,
): Promise<FixtureInspectResult> {
  return new OperatorDisposableFixtureService(adapter, manifests, clock).inspect(namespace, principal);
}

export async function retireDisposableFixture(
  adapter: ExistingCloudFixtureServiceAdapter,
  manifests: FixtureManifestStore,
  namespace: string,
  principal: AuthenticatedOperatorPrincipal,
  clock?: () => number,
): Promise<FixtureRetireResult> {
  return new OperatorDisposableFixtureService(adapter, manifests, clock).retire(namespace, principal);
}

function assertAuthenticatedOperator(principal: AuthenticatedOperatorPrincipal | null | undefined): asserts principal is AuthenticatedOperatorPrincipal {
  if (
    !principal ||
    principal.authenticated !== true ||
    (principal.source !== "CLOUD_OPERATOR_CHANNEL" && principal.source !== "VALIDATED_HUMAN_BEARER") ||
    !OPAQUE_ID_PATTERN.test(principal.subject) ||
    !OPAQUE_ID_PATTERN.test(principal.organizationId) ||
    !OPAQUE_ID_PATTERN.test(principal.userId) ||
    !["platform_operator", "workspace_owner", "workspace_admin"].includes(principal.role)
  ) {
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "an authenticated Cloud operator principal is required", 401);
  }
}

function assertPrincipalCanAccessManifest(manifest: DisposableFixtureManifest, principal: AuthenticatedOperatorPrincipal): void {
  if (manifest.organizationId !== principal.organizationId) {
    throw new CloudDomainError("FIXTURE_ORGANIZATION_MISMATCH", "fixture organization does not match the operator principal", 403);
  }
}

function normalizeNamespace(namespace: string): string {
  if (typeof namespace !== "string") throw new CloudDomainError("INVALID_FIXTURE_NAMESPACE", "fixture namespace is invalid", 400);
  const normalized = namespace.trim().toLowerCase();
  if (!NAMESPACE_PATTERN.test(normalized) || RESERVED_NAMESPACES.has(normalized)) {
    throw new CloudDomainError("INVALID_FIXTURE_NAMESPACE", "fixture namespace must be bounded and non-production", 400);
  }
  return normalized;
}

export function normalizeDisposableFixtureNamespace(namespace: string): string {
  return normalizeNamespace(namespace);
}

function assertAdapterOperations(adapter: Partial<ExistingCloudFixtureServiceAdapter>, operations: readonly (keyof ExistingCloudFixtureServiceAdapter)[]): void {
  for (const operation of operations) {
    if (typeof adapter?.[operation] !== "function") {
      throw new CloudDomainError("FIXTURE_REQUIRED_SERVICE_MISSING", `required authenticated Cloud fixture service is unavailable (${operation})`, 503);
    }
  }
}

function normalizeCreateInput(input: FixtureCreateInput, now: number): { namespace: string; expiresAt: string } {
  if (!input || input.disposable !== true || input.targetScope === "CUSTOMER" || input.targetScope === "PRODUCTION") {
    throw new CloudDomainError("NON_DISPOSABLE_FIXTURE_TARGET", "fixture create requires an explicit disposable target", 403);
  }
  const namespace = normalizeNamespace(input.namespace);
  const suppliedTtl = input.ttlSeconds !== undefined;
  const suppliedExpiry = input.expiresAt !== undefined;
  if (suppliedTtl === suppliedExpiry) {
    throw new CloudDomainError("FIXTURE_TTL_REQUIRED", "provide exactly one of ttlSeconds or expiresAt", 400);
  }
  let expiresAtMs: number;
  if (suppliedTtl) {
    if (!Number.isSafeInteger(input.ttlSeconds) || input.ttlSeconds! < MIN_FIXTURE_TTL_SECONDS || input.ttlSeconds! > MAX_FIXTURE_TTL_SECONDS) {
      throw new CloudDomainError("INVALID_FIXTURE_TTL", "fixture TTL is outside the bounded range", 400);
    }
    expiresAtMs = now + input.ttlSeconds! * 1_000;
  } else {
    expiresAtMs = Date.parse(input.expiresAt!);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now) throw new CloudDomainError("INVALID_FIXTURE_EXPIRY", "fixture expiresAt must be a future timestamp", 400);
    const ttlSeconds = (expiresAtMs - now) / 1_000;
    if (ttlSeconds < MIN_FIXTURE_TTL_SECONDS || ttlSeconds > MAX_FIXTURE_TTL_SECONDS) throw new CloudDomainError("INVALID_FIXTURE_EXPIRY", "fixture expiry is outside the bounded range", 400);
  }
  return { namespace, expiresAt: new Date(expiresAtMs).toISOString() };
}

function assertProvisionedFixture(resource: ProvisionedFixture, principal: AuthenticatedOperatorPrincipal, expectedExpiresAt: string): void {
  rejectSecretFields(resource);
  assertExactKeys(resource, [
    "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "intentId", "goalId", "goalVersionId", "goalRepoBindingId",
    "repositoryAlias", "worktreeReference", "authorityRevision", "createdAt", "expiresAt", "readonlyCapabilityId", "readonlyCapability",
    "deviceSigningCapability", "deviceSigningReference", "executionAuthority", "automaticContinuation",
  ], "provisionedFixture");
  const requiredIds: Array<[string, unknown]> = [
    ["organizationId", resource.organizationId],
    ["workspaceId", resource.workspaceId],
    ["sessionId", resource.sessionId],
    ["deviceId", resource.deviceId],
    ["repositoryId", resource.repositoryId],
    ["goalId", resource.goalId],
    ["goalVersionId", resource.goalVersionId],
    ["goalRepoBindingId", resource.goalRepoBindingId],
    ["readonlyCapabilityId", resource.readonlyCapabilityId],
    ["repositoryAlias", resource.repositoryAlias],
    ["worktreeReference", resource.worktreeReference],
  ];
  for (const [name, value] of requiredIds) {
    if (typeof value !== "string" || !OPAQUE_ID_PATTERN.test(value)) throw new CloudDomainError("FIXTURE_IDENTITY_INCOMPLETE", `${name} is missing from the fixture tuple`, 409);
  }
  if (resource.organizationId !== principal.organizationId) throw new CloudDomainError("FIXTURE_ORGANIZATION_MISMATCH", "fixture organization does not match the operator principal", 403);
  if (!ALIAS_PATTERN.test(resource.repositoryAlias)) throw new CloudDomainError("INVALID_REPOSITORY_ALIAS", "fixture repository alias is invalid", 400);
  if (!Number.isSafeInteger(resource.authorityRevision) || resource.authorityRevision < 1) throw new CloudDomainError("FIXTURE_AUTHORITY_INVALID", "fixture authority revision is invalid", 409);
  if (!Number.isFinite(Date.parse(resource.createdAt)) || resource.expiresAt !== expectedExpiresAt || Date.parse(resource.expiresAt) <= Date.parse(resource.createdAt)) throw new CloudDomainError("FIXTURE_TIME_INVALID", "fixture timestamps are incoherent", 409);
  if (resource.readonlyCapability !== "AVAILABLE" || resource.deviceSigningCapability !== "AVAILABLE") throw new CloudDomainError("FIXTURE_REQUIRED_CAPABILITY_MISSING", "required fixture capability material is unavailable", 409);
  if (typeof resource.deviceSigningReference !== "string" || !OPAQUE_ID_PATTERN.test(resource.deviceSigningReference)) throw new CloudDomainError("FIXTURE_IDENTITY_INCOMPLETE", "device signing identity is missing from the fixture tuple", 409);
  if (resource.executionAuthority !== false || resource.automaticContinuation !== false) throw new CloudDomainError("FIXTURE_AUTHORITY_ESCALATION", "fixture provisioning cannot grant execution authority or automatic continuation", 403);
}

function toManifest(namespace: string, resource: ProvisionedFixture): DisposableFixtureManifest {
  return {
    manifestVersion: OPERATOR_DISPOSABLE_FIXTURE_MANIFEST_VERSION,
    namespace,
    fixtureState: "ACTIVE",
    organizationId: resource.organizationId,
    workspaceId: resource.workspaceId,
    sessionId: resource.sessionId,
    deviceId: resource.deviceId,
    repositoryId: resource.repositoryId,
    intentId: resource.intentId ?? null,
    goalId: resource.goalId,
    goalVersionId: resource.goalVersionId,
    goalRepoBindingId: resource.goalRepoBindingId,
    repositoryAlias: resource.repositoryAlias,
    worktreeReference: resource.worktreeReference,
    authorityRevision: resource.authorityRevision,
    readonlyCapabilityId: resource.readonlyCapabilityId,
    readonlyCapability: resource.readonlyCapability,
    deviceSigningCapability: resource.deviceSigningCapability,
    deviceSigningReference: resource.deviceSigningReference ?? null,
    createdAt: resource.createdAt,
    expiresAt: resource.expiresAt,
    cleanupRequirement: "Retire capability/device/session before any workspace/repository/Goal cleanup; no hard-delete is implied.",
    retirementProgress: {
      readonlyCapabilityRevoked: false,
      deviceRevoked: false,
      sessionClosed: false,
    },
    executionAuthority: false,
    automaticContinuation: false,
  };
}

function assertReadbackMatchesManifest(readback: FixtureAuthoritativeReadback, manifest: DisposableFixtureManifest): void {
  rejectSecretFields(readback);
  assertExactKeys(readback, [
    "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "intentId", "goalId", "goalVersionId", "goalRepoBindingId",
    "repositoryAlias", "worktreeReference", "authorityRevision", "createdAt", "expiresAt", "readonlyCapabilityId", "readonlyCapability",
    "deviceSigningCapability", "deviceSigningReference", "executionAuthority", "automaticContinuation", "fixtureState", "identityLinks",
  ], "authoritativeReadback");
  const rawLinks = readback.identityLinks as unknown as Record<string, unknown>;
  assertExactKeys(rawLinks, ["organizationWorkspace", "workspaceSession", "sessionDevice", "sessionRepository", "deviceSigning", "goalVersion", "goalRepoBinding", "sessionAuthority", "bindingIdentity"], "identityLinks");
  const linkKeys: Record<string, readonly string[]> = {
    organizationWorkspace: ["organizationId", "workspaceOrganizationId"],
    workspaceSession: ["workspaceId", "sessionWorkspaceId"],
    sessionDevice: ["sessionDeviceId", "deviceId"],
    sessionRepository: ["sessionRepositoryId", "repositoryId"],
    deviceSigning: ["deviceId", "signingDeviceId", "signingReference"],
    goalVersion: ["goalId", "versionGoalId", "goalVersionId"],
    goalRepoBinding: ["goalId", "bindingGoalId", "goalVersionId", "bindingGoalVersionId", "repositoryId", "bindingRepositoryId"],
    sessionAuthority: ["sessionAuthorityRevision", "bindingAuthorityRevision"],
    bindingIdentity: ["bindingId"],
  };
  for (const [linkName, allowedKeys] of Object.entries(linkKeys)) assertExactKeys(rawLinks[linkName], allowedKeys, `identityLinks.${linkName}`);
  const pairs: Array<[string, unknown, unknown]> = [
    ["organizationId", readback.organizationId, manifest.organizationId],
    ["workspaceId", readback.workspaceId, manifest.workspaceId],
    ["sessionId", readback.sessionId, manifest.sessionId],
    ["deviceId", readback.deviceId, manifest.deviceId],
    ["repositoryId", readback.repositoryId, manifest.repositoryId],
    ["goalId", readback.goalId, manifest.goalId],
    ["goalVersionId", readback.goalVersionId, manifest.goalVersionId],
    ["goalRepoBindingId", readback.goalRepoBindingId, manifest.goalRepoBindingId],
    ["intentId", readback.intentId ?? null, manifest.intentId],
    ["repositoryAlias", readback.repositoryAlias, manifest.repositoryAlias],
    ["worktreeReference", readback.worktreeReference, manifest.worktreeReference],
    ["authorityRevision", readback.authorityRevision, manifest.authorityRevision],
    ["readonlyCapabilityId", readback.readonlyCapabilityId, manifest.readonlyCapabilityId],
    ["readonlyCapability", readback.readonlyCapability, manifest.readonlyCapability],
    ["deviceSigningCapability", readback.deviceSigningCapability, manifest.deviceSigningCapability],
    ["deviceSigningReference", readback.deviceSigningReference ?? null, manifest.deviceSigningReference],
    ["createdAt", readback.createdAt, manifest.createdAt],
    ["expiresAt", readback.expiresAt, manifest.expiresAt],
  ];
  for (const [name, actual, expected] of pairs) {
    if (actual !== expected) throw new CloudDomainError("FIXTURE_IDENTITY_INCOHERENT", `authoritative fixture readback does not match manifest: ${name}`, 409);
  }
  const links = readback.identityLinks;
  const coherencePairs: Array<[string, unknown, unknown]> = [
    ["organization/workspace", links?.organizationWorkspace?.organizationId, readback.organizationId],
    ["workspace/organization", links?.organizationWorkspace?.workspaceOrganizationId, readback.organizationId],
    ["workspace/session", links?.workspaceSession?.workspaceId, readback.workspaceId],
    ["session/workspace", links?.workspaceSession?.sessionWorkspaceId, readback.workspaceId],
    ["session/device", links?.sessionDevice?.sessionDeviceId, readback.deviceId],
    ["device/session", links?.sessionDevice?.deviceId, readback.deviceId],
    ["session/repository", links?.sessionRepository?.sessionRepositoryId, readback.repositoryId],
    ["repository/session", links?.sessionRepository?.repositoryId, readback.repositoryId],
    ["device signing/device", links?.deviceSigning?.deviceId, readback.deviceId],
    ["device signing identity", links?.deviceSigning?.signingDeviceId, readback.deviceId],
    ["device signing reference", links?.deviceSigning?.signingReference, readback.deviceSigningReference],
    ["Goal/GoalVersion", links?.goalVersion?.goalId, readback.goalId],
    ["GoalVersion/Goal", links?.goalVersion?.versionGoalId, readback.goalId],
    ["GoalVersion identity", links?.goalVersion?.goalVersionId, readback.goalVersionId],
    ["Goal/GoalRepoBinding", links?.goalRepoBinding?.goalId, readback.goalId],
    ["GoalRepoBinding/Goal", links?.goalRepoBinding?.bindingGoalId, readback.goalId],
    ["GoalVersion/GoalRepoBinding", links?.goalRepoBinding?.goalVersionId, readback.goalVersionId],
    ["GoalRepoBinding/GoalVersion", links?.goalRepoBinding?.bindingGoalVersionId, readback.goalVersionId],
    ["repository/GoalRepoBinding", links?.goalRepoBinding?.repositoryId, readback.repositoryId],
    ["GoalRepoBinding/repository", links?.goalRepoBinding?.bindingRepositoryId, readback.repositoryId],
    ["GoalRepoBinding identity", links?.bindingIdentity?.bindingId, readback.goalRepoBindingId],
    ["session authority revision", links?.sessionAuthority?.sessionAuthorityRevision, readback.authorityRevision],
    ["binding authority revision", links?.sessionAuthority?.bindingAuthorityRevision, readback.authorityRevision],
  ];
  for (const [name, actual, expected] of coherencePairs) {
    if (actual === undefined || expected === undefined || actual !== expected) {
      throw new CloudDomainError("FIXTURE_IDENTITY_INCOHERENT", `authoritative fixture identity tuple is incoherent: ${name}`, 409);
    }
  }
  if (readback.executionAuthority !== false || readback.automaticContinuation !== false) throw new CloudDomainError("FIXTURE_AUTHORITY_ESCALATION", "fixture readback grants forbidden authority", 403);
  if (!["ACTIVE", "RETIREMENT_PENDING", "RETIRED"].includes(readback.fixtureState)) throw new CloudDomainError("FIXTURE_STATE_INVALID", "fixture state is invalid", 409);
  if (readback.fixtureState !== manifest.fixtureState) throw new CloudDomainError("FIXTURE_STATE_MISMATCH", "authoritative fixture state does not match its local manifest", 409);
}

function cloneReadback(readback: FixtureAuthoritativeReadback): FixtureAuthoritativeReadback {
  return {
    organizationId: readback.organizationId,
    workspaceId: readback.workspaceId,
    sessionId: readback.sessionId,
    deviceId: readback.deviceId,
    repositoryId: readback.repositoryId,
    intentId: readback.intentId ?? null,
    goalId: readback.goalId,
    goalVersionId: readback.goalVersionId,
    goalRepoBindingId: readback.goalRepoBindingId,
    repositoryAlias: readback.repositoryAlias,
    worktreeReference: readback.worktreeReference,
    authorityRevision: readback.authorityRevision,
    createdAt: readback.createdAt,
    expiresAt: readback.expiresAt,
    readonlyCapabilityId: readback.readonlyCapabilityId,
    readonlyCapability: readback.readonlyCapability,
    deviceSigningCapability: readback.deviceSigningCapability,
    deviceSigningReference: readback.deviceSigningReference ?? null,
    executionAuthority: false,
    automaticContinuation: false,
    fixtureState: readback.fixtureState,
    identityLinks: {
      organizationWorkspace: { ...readback.identityLinks.organizationWorkspace },
      workspaceSession: { ...readback.identityLinks.workspaceSession },
      sessionDevice: { ...readback.identityLinks.sessionDevice },
      sessionRepository: { ...readback.identityLinks.sessionRepository },
      deviceSigning: { ...readback.identityLinks.deviceSigning },
      goalVersion: { ...readback.identityLinks.goalVersion },
      goalRepoBinding: { ...readback.identityLinks.goalRepoBinding },
      sessionAuthority: { ...readback.identityLinks.sessionAuthority },
      bindingIdentity: { ...readback.identityLinks.bindingIdentity },
    },
  };
}

function cloneManifest(manifest: DisposableFixtureManifest): DisposableFixtureManifest {
  return { ...manifest, retirementProgress: { ...manifest.retirementProgress } };
}

function validateManifest(manifest: DisposableFixtureManifest): void {
  assertExactKeys(manifest, [
    "manifestVersion", "namespace", "fixtureState", "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "intentId",
    "goalId", "goalVersionId", "goalRepoBindingId", "repositoryAlias", "worktreeReference", "authorityRevision", "readonlyCapabilityId",
    "readonlyCapability", "deviceSigningCapability", "deviceSigningReference", "createdAt", "expiresAt", "cleanupRequirement",
    "retirementProgress", "executionAuthority", "automaticContinuation",
  ], "manifest");
  assertExactKeys(manifest.retirementProgress, ["readonlyCapabilityRevoked", "deviceRevoked", "sessionClosed"], "retirementProgress");
  if (manifest.manifestVersion !== OPERATOR_DISPOSABLE_FIXTURE_MANIFEST_VERSION) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture manifest version is unsupported", 409);
  normalizeNamespace(manifest.namespace);
  for (const [name, value] of [
    ["organizationId", manifest.organizationId],
    ["workspaceId", manifest.workspaceId],
    ["sessionId", manifest.sessionId],
    ["deviceId", manifest.deviceId],
    ["repositoryId", manifest.repositoryId],
    ["goalId", manifest.goalId],
    ["goalVersionId", manifest.goalVersionId],
    ["goalRepoBindingId", manifest.goalRepoBindingId],
    ["readonlyCapabilityId", manifest.readonlyCapabilityId],
    ["repositoryAlias", manifest.repositoryAlias],
    ["worktreeReference", manifest.worktreeReference],
  ] as const) {
    if (typeof value !== "string" || !OPAQUE_ID_PATTERN.test(value)) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", `${name} is missing from the fixture manifest`, 409);
  }
  if (!ALIAS_PATTERN.test(manifest.repositoryAlias)) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "repository alias is invalid", 409);
  if (manifest.intentId !== null && (typeof manifest.intentId !== "string" || !OPAQUE_ID_PATTERN.test(manifest.intentId))) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "intent identifier is invalid", 409);
  if (manifest.deviceSigningReference !== null && (typeof manifest.deviceSigningReference !== "string" || !OPAQUE_ID_PATTERN.test(manifest.deviceSigningReference))) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "device signing reference is invalid", 409);
  if (!Number.isSafeInteger(manifest.authorityRevision) || manifest.authorityRevision < 1) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "authority revision is invalid", 409);
  const createdAt = Date.parse(manifest.createdAt);
  const expiresAt = Date.parse(manifest.expiresAt);
  if (!Number.isFinite(createdAt) || !Number.isFinite(expiresAt) || expiresAt <= createdAt || expiresAt - createdAt > MAX_FIXTURE_TTL_SECONDS * 1_000) {
    throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture timestamps are invalid or exceed the TTL bound", 409);
  }
  if (typeof manifest.cleanupRequirement !== "string" || manifest.cleanupRequirement.length > 1_024) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "cleanup requirement is invalid", 409);
  if (!["ACTIVE", "RETIREMENT_PENDING", "RETIRED"].includes(manifest.fixtureState)) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture manifest state is invalid", 409);
  if (manifest.readonlyCapability !== "AVAILABLE" && manifest.readonlyCapability !== "MISSING") throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "readonly capability availability is invalid", 409);
  if (manifest.deviceSigningCapability !== "AVAILABLE" && manifest.deviceSigningCapability !== "MISSING") throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "device signing availability is invalid", 409);
  if (manifest.executionAuthority !== false || manifest.automaticContinuation !== false) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture manifest contains forbidden authority", 403);
  if (!manifest.retirementProgress || typeof manifest.retirementProgress !== "object" ||
    typeof manifest.retirementProgress.readonlyCapabilityRevoked !== "boolean" ||
    typeof manifest.retirementProgress.deviceRevoked !== "boolean" ||
    typeof manifest.retirementProgress.sessionClosed !== "boolean") {
    throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture retirement progress is invalid", 409);
  }
  const retirementComplete = manifest.retirementProgress.readonlyCapabilityRevoked && manifest.retirementProgress.deviceRevoked && manifest.retirementProgress.sessionClosed;
  const retirementStarted = manifest.retirementProgress.readonlyCapabilityRevoked || manifest.retirementProgress.deviceRevoked || manifest.retirementProgress.sessionClosed;
  if ((manifest.fixtureState === "ACTIVE" && retirementStarted) || (manifest.fixtureState === "RETIRED" && !retirementComplete)) {
    throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture state does not match bounded retirement progress", 409);
  }
  rejectSecretFields(manifest);
}

function parseManifest(value: unknown): DisposableFixtureManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", "fixture manifest must be an object", 409);
  const manifest = value as DisposableFixtureManifest;
  validateManifest(manifest);
  return cloneManifest(manifest);
}

function rejectSecretFields(value: unknown, path = "root"): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectSecretFields(item, `${path}[${index}]`));
    return;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalized.includes("token") || normalized.includes("bearer") || normalized.includes("secret") || normalized.includes("privatekey") || normalized.includes("operatorkey")) {
      throw new CloudDomainError("FIXTURE_SECRET_MATERIAL_REJECTED", `secret-shaped fixture field is not permitted (${path}.${key})`, 403);
    }
    rejectSecretFields(item, `${path}.${key}`);
  }
}

function assertExactKeys(value: unknown, allowedKeys: readonly string[], label: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CloudDomainError("FIXTURE_MANIFEST_INVALID", `${label} must be a plain object`, 409);
  }
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new CloudDomainError("FIXTURE_UNRECOGNIZED_FIELD", `unrecognized field is not permitted (${label}.${key})`, 403);
  }
}

function isFileNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "ENOENT");
}
