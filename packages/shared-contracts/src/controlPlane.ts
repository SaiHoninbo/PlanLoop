export const CONTROL_PLANE_CONTRACT_VERSION = 1 as const;
export const READONLY_CAPABILITY_SCOPE = "readonly_filesystem" as const;

export type ControlSessionStatus = "ACTIVE" | "CLOSED";
export type LogicalRepositoryStatus = "ACTIVE" | "INACTIVE";
export type ReadonlyCapabilityScope = typeof READONLY_CAPABILITY_SCOPE;

export interface ControlAuthoritySnapshot {
  snapshotVersion: typeof CONTROL_PLANE_CONTRACT_VERSION;
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  scope: readonly [ReadonlyCapabilityScope];
  expiresAt: string;
}

const SNAPSHOT_KEYS = new Set([
  "snapshotVersion",
  "sessionId",
  "workspaceId",
  "deviceId",
  "repositoryId",
  "activeGoalRef",
  "authorityRevision",
  "scope",
  "expiresAt",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid control authority snapshot field: ${field}`);
  }
  return value;
}

export function parseControlAuthoritySnapshot(input: unknown): ControlAuthoritySnapshot {
  if (!isRecord(input)) throw new Error("Invalid control authority snapshot");
  for (const key of Object.keys(input)) {
    if (!SNAPSHOT_KEYS.has(key)) throw new Error("Invalid control authority snapshot shape");
  }
  if (input.snapshotVersion !== CONTROL_PLANE_CONTRACT_VERSION) {
    throw new Error("Unsupported control authority snapshot version");
  }
  if (!Array.isArray(input.scope) || input.scope.length !== 1 || input.scope[0] !== READONLY_CAPABILITY_SCOPE) {
    throw new Error("Invalid control authority snapshot scope");
  }
  if (typeof input.authorityRevision !== "number" || !Number.isInteger(input.authorityRevision) || input.authorityRevision < 1) {
    throw new Error("Invalid control authority snapshot revision");
  }
  const expiresAt = requiredString(input.expiresAt, "expiresAt");
  if (!Number.isFinite(Date.parse(expiresAt))) throw new Error("Invalid control authority snapshot expiry");

  return {
    snapshotVersion: CONTROL_PLANE_CONTRACT_VERSION,
    sessionId: requiredString(input.sessionId, "sessionId"),
    workspaceId: requiredString(input.workspaceId, "workspaceId"),
    deviceId: requiredString(input.deviceId, "deviceId"),
    repositoryId: requiredString(input.repositoryId, "repositoryId"),
    activeGoalRef: requiredString(input.activeGoalRef, "activeGoalRef"),
    authorityRevision: input.authorityRevision,
    scope: [READONLY_CAPABILITY_SCOPE],
    expiresAt,
  };
}
