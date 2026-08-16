export const VIDEO_AUTHORIZATION_CONTRACT_VERSION = 1 as const;
export const VIDEO_UNDERSTANDING_CAPABILITY_SCOPE = "video_understanding" as const;

export type VideoUnderstandingCapabilityScope = typeof VIDEO_UNDERSTANDING_CAPABILITY_SCOPE;

export interface VideoAuthoritySnapshot {
  snapshotVersion: typeof VIDEO_AUTHORIZATION_CONTRACT_VERSION;
  authorityId: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  sessionId: string;
  repositoryId: string;
  goalRepoBindingId: string;
  goalId: string;
  goalVersionId: string;
  activeGoalRef: string;
  authorityRevision: number;
  scope: readonly [VideoUnderstandingCapabilityScope];
  expiresAt: string;
}

const SNAPSHOT_KEYS = new Set([
  "snapshotVersion",
  "authorityId",
  "organizationId",
  "workspaceId",
  "membershipId",
  "deviceId",
  "sessionId",
  "repositoryId",
  "goalRepoBindingId",
  "goalId",
  "goalVersionId",
  "activeGoalRef",
  "authorityRevision",
  "scope",
  "expiresAt",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredIdentifier(value: unknown, field: string, maxLength = 256): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`Invalid video authority field: ${field}`);
  }
  return value;
}

function requiredGoalRef(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Invalid video authority field: activeGoalRef");
  }
  return value.trim();
}

export function parseVideoAuthoritySnapshot(input: unknown): VideoAuthoritySnapshot {
  if (!isRecord(input)) throw new Error("Invalid video authority snapshot");
  for (const key of Object.keys(input)) if (!SNAPSHOT_KEYS.has(key)) throw new Error("Invalid video authority snapshot shape");
  if (input.snapshotVersion !== VIDEO_AUTHORIZATION_CONTRACT_VERSION) throw new Error("Unsupported video authority snapshot version");
  if (!Array.isArray(input.scope) || input.scope.length !== 1 || input.scope[0] !== VIDEO_UNDERSTANDING_CAPABILITY_SCOPE) {
    throw new Error("Invalid video authority scope");
  }
  if (typeof input.authorityRevision !== "number" || !Number.isInteger(input.authorityRevision) || input.authorityRevision < 1) {
    throw new Error("Invalid video authority field: authorityRevision");
  }
  if (typeof input.expiresAt !== "string" || !Number.isFinite(Date.parse(input.expiresAt))) {
    throw new Error("Invalid video authority field: expiresAt");
  }
  return {
    snapshotVersion: VIDEO_AUTHORIZATION_CONTRACT_VERSION,
    authorityId: requiredIdentifier(input.authorityId, "authorityId"),
    organizationId: requiredIdentifier(input.organizationId, "organizationId"),
    workspaceId: requiredIdentifier(input.workspaceId, "workspaceId"),
    membershipId: requiredIdentifier(input.membershipId, "membershipId"),
    deviceId: requiredIdentifier(input.deviceId, "deviceId"),
    sessionId: requiredIdentifier(input.sessionId, "sessionId"),
    repositoryId: requiredIdentifier(input.repositoryId, "repositoryId"),
    goalRepoBindingId: requiredIdentifier(input.goalRepoBindingId, "goalRepoBindingId"),
    goalId: requiredIdentifier(input.goalId, "goalId"),
    goalVersionId: requiredIdentifier(input.goalVersionId, "goalVersionId"),
    activeGoalRef: requiredGoalRef(input.activeGoalRef),
    authorityRevision: input.authorityRevision,
    scope: [VIDEO_UNDERSTANDING_CAPABILITY_SCOPE],
    expiresAt: input.expiresAt,
  };
}
