/**
 * Additive capability-list evolution for the control-plane authority
 * contract.  ControlAuthoritySnapshot V1 remains intentionally unchanged:
 * its `scope` is still the exact readonly_filesystem tuple.  This module is
 * the V2 seam for callers that need a registered, bound capability list.
 *
 * The policy is descriptive authority metadata.  It does not itself grant
 * execution, mutate a Goal, or replace the V1 parser.  Consumers must still
 * perform their own request-specific authorization checks.
 */

export const CONTROL_AUTHORITY_SNAPSHOT_V2 = 2 as const;
export const CAPABILITY_POLICY_DEFAULT_EFFECT = "DENY" as const;

/** Source-controlled capability registry.  Unknown identifiers fail closed. */
export const REGISTERED_CAPABILITY_IDS = [
  "LOCAL_REPO_READONLY",
  "LOCAL_SOURCE_WRITE",
  "TEST_BUILD",
  "AUTO_REPAIR",
  "INDEPENDENT_VERIFIER",
  "GIT_LIFECYCLE",
  "CLOUD_SYNC",
  "PLUGIN_SYNC",
  "MULTI_AGENT",
  "EXTERNAL_MCP_CONNECTORS",
] as const;

export type RegisteredCapabilityId = typeof REGISTERED_CAPABILITY_IDS[number];
export type CapabilityPolicyEffect = "ALLOW" | "DENY";

export interface CapabilityPolicyBindingV2 {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly goalRef: string;
}

export interface CapabilityPolicyEntryV2 {
  readonly capabilityId: RegisteredCapabilityId;
  readonly effect: CapabilityPolicyEffect;
  readonly binding: CapabilityPolicyBindingV2;
  readonly authorityRevision: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

/**
 * Request identity used when applying a V2 policy to a concrete operation.
 * The identity is deliberately repeated instead of being inferred from
 * presentation state so every capability decision is bound to the same
 * Goal/repository/session/device authority tuple.
 */
export interface CapabilityPolicyRequestV2 {
  readonly capabilityId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly goalRef: string;
  readonly authorityRevision: number;
}

export type CapabilityPolicyDecisionReasonV2 =
  | "ALLOWED"
  | "DEFAULT_DENY"
  | "CAPABILITY_UNKNOWN"
  | "CAPABILITY_EXPIRED"
  | "SNAPSHOT_EXPIRED"
  | "BINDING_MISMATCH"
  | "AUTHORITY_REVISION_MISMATCH"
  | "INVALID_SNAPSHOT"
  | "INVALID_REQUEST";

export interface CapabilityPolicyDecisionV2 {
  readonly allowed: boolean;
  readonly capabilityId: string | null;
  readonly reason: CapabilityPolicyDecisionReasonV2;
}

/**
 * V2 is additive and explicitly versioned.  The V1 `scope` field is not
 * widened in place; V1 consumers continue to parse the original shape.
 */
export interface ControlAuthoritySnapshotV2 {
  readonly snapshotVersion: typeof CONTROL_AUTHORITY_SNAPSHOT_V2;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly canonicalAlias: string;
  readonly canonicalRepoPathHash: string;
  readonly locationRevision: number;
  readonly registryRevision: number;
  readonly activeGoalRef: string;
  readonly authorityRevision: number;
  readonly defaultEffect: typeof CAPABILITY_POLICY_DEFAULT_EFFECT;
  readonly capabilities: readonly CapabilityPolicyEntryV2[];
  readonly issuedAt: string;
  readonly expiresAt: string;
}

const SNAPSHOT_KEYS = new Set([
  "snapshotVersion",
  "sessionId",
  "workspaceId",
  "deviceId",
  "repositoryId",
  "canonicalAlias",
  "canonicalRepoPathHash",
  "locationRevision",
  "registryRevision",
  "activeGoalRef",
  "authorityRevision",
  "defaultEffect",
  "capabilities",
  "issuedAt",
  "expiresAt",
]);

const ENTRY_KEYS = new Set([
  "capabilityId",
  "effect",
  "binding",
  "authorityRevision",
  "issuedAt",
  "expiresAt",
]);

const BINDING_KEYS = new Set(["workspaceId", "sessionId", "deviceId", "repositoryId", "goalRef"]);
const CAPABILITY_IDS = new Set<string>(REGISTERED_CAPABILITY_IDS);

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid capability policy ${name}`);
  return value as Record<string, unknown>;
}

function strictKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, name: string): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`Invalid capability policy ${name} shape`);
  for (const key of allowed) if (!(key in value)) throw new Error(`Invalid capability policy ${name}: missing ${key}`);
}

function text(value: unknown, name: string, max = 256): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max || value.trim() !== value) {
    throw new Error(`Invalid capability policy field: ${name}`);
  }
  return value;
}

function positiveRevision(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid capability policy field: ${name}`);
  }
  return value;
}

function timestamp(value: unknown, name: string): string {
  const result = text(value, name, 64);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`Invalid capability policy field: ${name}`);
  return result;
}

function sha256(value: unknown, name: string): string {
  const result = text(value, name, 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error(`Invalid capability policy field: ${name}`);
  return result;
}

function canonicalAlias(value: unknown): string {
  const result = text(value, "canonicalAlias", 64).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(result)) throw new Error("Invalid capability policy field: canonicalAlias");
  return result;
}

function parseBinding(input: unknown): CapabilityPolicyBindingV2 {
  const value = record(input, "binding");
  strictKeys(value, BINDING_KEYS, "binding");
  return {
    workspaceId: text(value.workspaceId, "binding.workspaceId"),
    sessionId: text(value.sessionId, "binding.sessionId"),
    deviceId: text(value.deviceId, "binding.deviceId"),
    repositoryId: text(value.repositoryId, "binding.repositoryId"),
    goalRef: text(value.goalRef, "binding.goalRef"),
  };
}

function parseEntry(input: unknown): CapabilityPolicyEntryV2 {
  const value = record(input, "capability entry");
  strictKeys(value, ENTRY_KEYS, "capability entry");
  const capabilityId = value.capabilityId;
  if (typeof capabilityId !== "string" || !CAPABILITY_IDS.has(capabilityId)) {
    throw new Error("Invalid capability policy field: capabilityId");
  }
  if (value.effect !== "ALLOW" && value.effect !== "DENY") {
    throw new Error("Invalid capability policy field: effect");
  }
  return {
    capabilityId: capabilityId as RegisteredCapabilityId,
    effect: value.effect,
    binding: parseBinding(value.binding),
    authorityRevision: positiveRevision(value.authorityRevision, "authorityRevision"),
    issuedAt: timestamp(value.issuedAt, "issuedAt"),
    expiresAt: timestamp(value.expiresAt, "expiresAt"),
  };
}

function assertBindingMatchesSnapshot(entry: CapabilityPolicyEntryV2, snapshot: Pick<ControlAuthoritySnapshotV2, "workspaceId" | "sessionId" | "deviceId" | "repositoryId" | "activeGoalRef" | "authorityRevision" | "issuedAt" | "expiresAt">): void {
  const { binding } = entry;
  if (
    binding.workspaceId !== snapshot.workspaceId
    || binding.sessionId !== snapshot.sessionId
    || binding.deviceId !== snapshot.deviceId
    || binding.repositoryId !== snapshot.repositoryId
    || binding.goalRef !== snapshot.activeGoalRef
  ) throw new Error("Capability policy binding does not match authority snapshot");
  if (entry.authorityRevision !== snapshot.authorityRevision) throw new Error("Capability policy authority revision does not match snapshot");
  if (Date.parse(entry.issuedAt) < Date.parse(snapshot.issuedAt)) throw new Error("Capability policy entry predates snapshot");
  if (Date.parse(entry.expiresAt) > Date.parse(snapshot.expiresAt) || Date.parse(entry.expiresAt) <= Date.parse(entry.issuedAt)) {
    throw new Error("Invalid capability policy entry expiry");
  }
}

export function parseControlAuthoritySnapshotV2(input: unknown): ControlAuthoritySnapshotV2 {
  const value = record(input, "authority snapshot");
  strictKeys(value, SNAPSHOT_KEYS, "authority snapshot");
  if (value.snapshotVersion !== CONTROL_AUTHORITY_SNAPSHOT_V2) throw new Error("Unsupported control authority snapshot version");
  if (value.defaultEffect !== CAPABILITY_POLICY_DEFAULT_EFFECT) throw new Error("Capability policy must default deny");

  const snapshot = {
    snapshotVersion: CONTROL_AUTHORITY_SNAPSHOT_V2,
    sessionId: text(value.sessionId, "sessionId"),
    workspaceId: text(value.workspaceId, "workspaceId"),
    deviceId: text(value.deviceId, "deviceId"),
    repositoryId: text(value.repositoryId, "repositoryId"),
    canonicalAlias: canonicalAlias(value.canonicalAlias),
    canonicalRepoPathHash: sha256(value.canonicalRepoPathHash, "canonicalRepoPathHash"),
    locationRevision: positiveRevision(value.locationRevision, "locationRevision"),
    registryRevision: positiveRevision(value.registryRevision, "registryRevision"),
    activeGoalRef: text(value.activeGoalRef, "activeGoalRef"),
    authorityRevision: positiveRevision(value.authorityRevision, "authorityRevision"),
    defaultEffect: CAPABILITY_POLICY_DEFAULT_EFFECT,
    capabilities: [] as CapabilityPolicyEntryV2[],
    issuedAt: timestamp(value.issuedAt, "issuedAt"),
    expiresAt: timestamp(value.expiresAt, "expiresAt"),
  };
  if (Date.parse(snapshot.expiresAt) <= Date.parse(snapshot.issuedAt)) throw new Error("Invalid capability policy snapshot expiry");
  if (!Array.isArray(value.capabilities)) throw new Error("Invalid capability policy field: capabilities");
  const capabilities = value.capabilities.map(parseEntry);
  const ids = capabilities.map(entry => entry.capabilityId);
  if (new Set(ids).size !== ids.length) throw new Error("Capability policy capabilities must not contain duplicates");
  for (const entry of capabilities) assertBindingMatchesSnapshot(entry, snapshot);
  snapshot.capabilities = capabilities;
  return snapshot;
}

/** Returns whether an explicitly allowed capability is currently effective. */
export function hasEffectiveCapabilityV2(
  snapshot: ControlAuthoritySnapshotV2,
  capabilityId: RegisteredCapabilityId,
  now = Date.now(),
): boolean {
  if (snapshot.snapshotVersion !== CONTROL_AUTHORITY_SNAPSHOT_V2 || snapshot.defaultEffect !== CAPABILITY_POLICY_DEFAULT_EFFECT) return false;
  if (typeof capabilityId !== "string" || !CAPABILITY_IDS.has(capabilityId)) return false;
  if (Date.parse(snapshot.expiresAt) <= now) return false;
  const entry = snapshot.capabilities.find(candidate => candidate.capabilityId === capabilityId);
  return entry?.effect === "ALLOW" && Date.parse(entry.expiresAt) > now;
}

function requestText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

/**
 * Apply the authoritative V2 policy to one request.  This is intentionally a
 * pure, request-scoped projection: it does not mutate authority, grant
 * execution, or widen the V1 readonly contract.  Any malformed snapshot or
 * request, identity drift, stale revision, denial, or expiry returns a
 * deterministic deny decision.
 */
export function evaluateCapabilityPolicyV2(
  snapshotInput: unknown,
  requestInput: unknown,
  now = Date.now(),
): CapabilityPolicyDecisionV2 {
  let capabilityId: string | null = null;
  if (requestInput && typeof requestInput === "object" && !Array.isArray(requestInput)) {
    const candidate = (requestInput as Record<string, unknown>).capabilityId;
    if (typeof candidate === "string") capabilityId = candidate;
  }

  let snapshot: ControlAuthoritySnapshotV2;
  try {
    snapshot = parseControlAuthoritySnapshotV2(snapshotInput);
  } catch {
    return { allowed: false, capabilityId, reason: "INVALID_SNAPSHOT" };
  }

  const requestRecord = requestInput && typeof requestInput === "object" && !Array.isArray(requestInput)
    ? requestInput as Record<string, unknown>
    : null;
  const authorityRevision = requestRecord?.authorityRevision;
  if (
    !Number.isFinite(now) ||
    !requestRecord ||
    !requestText(requestRecord.capabilityId) ||
    !requestText(requestRecord.workspaceId) ||
    !requestText(requestRecord.sessionId) ||
    !requestText(requestRecord.deviceId) ||
    !requestText(requestRecord.repositoryId) ||
    !requestText(requestRecord.goalRef) ||
    typeof authorityRevision !== "number" ||
    !Number.isInteger(authorityRevision) ||
    authorityRevision < 1
  ) {
    return { allowed: false, capabilityId, reason: "INVALID_REQUEST" };
  }

  const request = requestInput as CapabilityPolicyRequestV2;
  if (!CAPABILITY_IDS.has(request.capabilityId)) {
    return { allowed: false, capabilityId: request.capabilityId, reason: "CAPABILITY_UNKNOWN" };
  }
  if (
    request.workspaceId !== snapshot.workspaceId ||
    request.sessionId !== snapshot.sessionId ||
    request.deviceId !== snapshot.deviceId ||
    request.repositoryId !== snapshot.repositoryId ||
    request.goalRef !== snapshot.activeGoalRef
  ) {
    return { allowed: false, capabilityId: request.capabilityId, reason: "BINDING_MISMATCH" };
  }
  if (request.authorityRevision !== snapshot.authorityRevision) {
    return { allowed: false, capabilityId: request.capabilityId, reason: "AUTHORITY_REVISION_MISMATCH" };
  }
  if (Date.parse(snapshot.expiresAt) <= now) {
    return { allowed: false, capabilityId: request.capabilityId, reason: "SNAPSHOT_EXPIRED" };
  }
  const entry = snapshot.capabilities.find(candidate => candidate.capabilityId === request.capabilityId);
  if (!entry || entry.effect !== "ALLOW") {
    return { allowed: false, capabilityId: request.capabilityId, reason: "DEFAULT_DENY" };
  }
  if (Date.parse(entry.expiresAt) <= now) {
    return { allowed: false, capabilityId: request.capabilityId, reason: "CAPABILITY_EXPIRED" };
  }
  return { allowed: true, capabilityId: request.capabilityId, reason: "ALLOWED" };
}
