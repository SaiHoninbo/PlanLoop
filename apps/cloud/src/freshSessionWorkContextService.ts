import type { PrismaClient } from "@prisma/client";
import {
  createFreshSessionWorkContextReadback,
  ENGINEERING_INTENT_STATES,
  FRESH_SESSION_WORK_CONTEXT_KIND,
  FRESH_SESSION_WORK_CONTEXT_VERSION,
  type EngineeringIntentState,
  type FreshSessionWorkContextReadback,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { ControlPlaneStore, ControlSessionRecord } from "./controlPlaneService.js";

const MAX_CANDIDATES = 32;

export interface FreshSessionWorkContextDependencies {
  controlPlaneStore: ControlPlaneStore;
  engineeringIntentPrisma: PrismaClient;
}

export interface FreshSessionWorkContextQuery {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId?: string;
}

function assertActiveSession(session: ControlSessionRecord | null, query: FreshSessionWorkContextQuery): ControlSessionRecord {
  if (!session || session.status !== "ACTIVE") throw new CloudDomainError("CAPABILITY_STALE", "control session is not active", 401);
  if (session.organizationId !== query.organizationId || session.workspaceId !== query.workspaceId || (query.deviceId !== undefined && session.deviceId !== query.deviceId)) {
    throw new CloudDomainError("CAPABILITY_STALE", "control session is outside the requested authority", 401);
  }
  return session;
}

function intentState(value: unknown): EngineeringIntentState {
  if (!(ENGINEERING_INTENT_STATES as readonly unknown[]).includes(value)) throw new CloudDomainError("WORK_CONTEXT_NOT_PROVEN", "engineering intent state is not canonical", 503);
  return value as EngineeringIntentState;
}

function intentIdentifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)) throw new CloudDomainError("WORK_CONTEXT_NOT_PROVEN", "engineering intent identity is not canonical", 503);
  return value;
}

function observedTimestamp(value: unknown): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw new CloudDomainError("WORK_CONTEXT_NOT_PROVEN", "engineering intent timestamp is not canonical", 503);
  return date.toISOString();
}

/**
 * Resolve the fresh Desktop/MCP context from Cloud-owned session and Intent
 * rows. This is intentionally readonly: it never creates a workspace, Intent,
 * Goal, binding, or execution capability.
 */
export async function readFreshSessionWorkContext(
  query: FreshSessionWorkContextQuery,
  dependencies: FreshSessionWorkContextDependencies,
  now = new Date(),
): Promise<FreshSessionWorkContextReadback> {
  const session = assertActiveSession(await dependencies.controlPlaneStore.getSession(query.sessionId), query);
  const workspace = await (dependencies.engineeringIntentPrisma as any).workspace.findUnique({
    where: { id_organizationId: { id: query.workspaceId, organizationId: query.organizationId } },
    select: { id: true, organizationId: true, displayName: true, active: true },
  });
  if (!workspace || workspace.id !== query.workspaceId || workspace.organizationId !== query.organizationId || workspace.active !== true) {
    throw new CloudDomainError("WORK_CONTEXT_NOT_PROVEN", "workspace authority is not active", 503);
  }

  const rows = await (dependencies.engineeringIntentPrisma as any).engineeringIntent.findMany({
    where: { organizationId: query.organizationId, workspaceId: query.workspaceId },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: MAX_CANDIDATES + 1,
    select: { id: true, currentRevision: true, currentState: true, goalId: true, updatedAt: true },
  });
  if (!Array.isArray(rows)) throw new CloudDomainError("WORK_CONTEXT_NOT_PROVEN", "engineering intent scope is not readable", 503);
  const truncated = rows.length > MAX_CANDIDATES;
  const candidates = rows.slice(0, MAX_CANDIDATES).map((row: any) => ({
    intentId: intentIdentifier(row.id),
    revision: Number(row.currentRevision),
    state: intentState(row.currentState),
    goalLinked: row.goalId !== null && row.goalId !== undefined,
    updatedAt: observedTimestamp(row.updatedAt),
  }));
  if (candidates.some(candidate => !Number.isSafeInteger(candidate.revision) || candidate.revision < 1)) {
    throw new CloudDomainError("WORK_CONTEXT_NOT_PROVEN", "engineering intent revision is not canonical", 503);
  }
  if (typeof workspace.displayName !== "string" || workspace.displayName.length < 1 || workspace.displayName.length > 256 || /[\u0000-\u001f\u007f]/u.test(workspace.displayName)) throw new CloudDomainError("WORK_CONTEXT_NOT_PROVEN", "workspace display name is not canonical", 503);

  const projectRef = session.projectRef;
  let resolution: "FIRST_USE_ZERO_INTENT" | "AUTO_BOUND" | "AMBIGUOUS" | "SESSION_PROJECT_REF_UNRESOLVED" | "NOT_PROVEN";
  let selected: { workspaceId: string; intentId: string } | null = null;
  if (truncated) {
    resolution = "NOT_PROVEN";
  } else if (candidates.length === 0) {
    resolution = "FIRST_USE_ZERO_INTENT";
  } else if (projectRef !== null) {
    const exact = candidates.find(candidate => candidate.intentId === projectRef);
    if (exact) {
      resolution = "AUTO_BOUND";
      selected = { workspaceId: query.workspaceId, intentId: exact.intentId };
    } else {
      resolution = "SESSION_PROJECT_REF_UNRESOLVED";
    }
  } else if (candidates.length === 1) {
    resolution = "AUTO_BOUND";
    selected = { workspaceId: query.workspaceId, intentId: candidates[0]!.intentId };
  } else {
    resolution = "AMBIGUOUS";
  }

  return createFreshSessionWorkContextReadback({
    kind: FRESH_SESSION_WORK_CONTEXT_KIND,
    version: FRESH_SESSION_WORK_CONTEXT_VERSION,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: now.toISOString(),
    sessionId: session.id,
    repositoryId: session.repositoryId,
    projectRef,
    identityClassification: "NOT_PROVEN",
    workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
    workspaces: [{
      workspaceId: query.workspaceId,
      displayName: workspace.displayName,
      intentScope: { completeness: truncated ? "PARTIAL" : "COMPLETE", returnedCount: candidates.length, truncated },
      candidates,
    }],
    resolution,
    selected,
    workspaceId: selected?.workspaceId ?? null,
    selectedIntentId: selected?.intentId ?? null,
    executionAuthorized: false,
  });
}
