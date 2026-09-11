import type { PrismaClient } from "@prisma/client";
import { MembershipStatus } from "@prisma/client";
import {
  createFreshSessionWorkContextReadback,
  type FreshSessionIdentityClassification,
  type FreshSessionIntentCandidate,
  type FreshSessionIntentScope,
  type FreshSessionWorkContextReadback,
  type FreshSessionWorkspaceCandidate,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

const MAX_SCOPE = 32;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const INTENT_STATES = new Set(["INTENT_DRAFT", "NEEDS_ENGINEERING_READBACK", "NEEDS_HUMAN_DECISION", "INTENT_READY"]);

export interface FreshSessionWorkContextResolutionInput {
  readonly organizationId: string;
  readonly sessionId: string | null;
  readonly repositoryId: string | null;
  readonly projectRef: string | null;
  readonly identityClassification: FreshSessionIdentityClassification;
  readonly workspaceScope: FreshSessionIntentScope;
  readonly workspaces: readonly FreshSessionWorkspaceCandidate[];
}

export interface FreshSessionIdentityResolution {
  readonly status: FreshSessionIdentityClassification;
  readonly userId: string | null;
}

function scope(completeness: "COMPLETE" | "PARTIAL", returnedCount: number, truncated: boolean): FreshSessionIntentScope {
  return { completeness, returnedCount, truncated };
}

function readback(input: Omit<FreshSessionWorkContextReadback, "contentDigest" | "projectRef"> & { projectRef?: string | null }): FreshSessionWorkContextReadback {
  return createFreshSessionWorkContextReadback({ ...input, projectRef: input.projectRef ?? null });
}

/**
 * Pure policy over already authoritative, scoped candidates.  This function
 * never creates or mutates a Workspace, Intent, Goal, session, or authority.
 */
export function evaluateFreshSessionWorkContext(input: FreshSessionWorkContextResolutionInput): FreshSessionWorkContextReadback {
  const observedAt = new Date().toISOString();
  const workspaces = [...input.workspaces];
  const allCandidates = workspaces.flatMap(workspace => workspace.candidates);
  const identityConflict = input.identityClassification === "SAME_USER_DUAL_MATCH" || input.identityClassification === "AMBIGUOUS";
  if (identityConflict) {
    return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "CONFLICT", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
  }
  if (input.identityClassification === "NOT_PROVEN") {
    return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "NOT_PROVEN", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
  }
  if (workspaces.length === 0 && input.workspaceScope.completeness === "COMPLETE") {
    return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "FIRST_USE_ZERO_WORKSPACE", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
  }
  if (input.projectRef !== null) {
    const matches = allCandidates.filter(candidate => candidate.intentId === input.projectRef);
    if (matches.length !== 1) {
      return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "SESSION_PROJECT_REF_UNRESOLVED", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
    }
    const workspace = workspaces.find(candidate => candidate.candidates.some(intent => intent.intentId === matches[0]!.intentId));
    if (!workspace || input.workspaceScope.completeness !== "COMPLETE" || workspace.intentScope.completeness !== "COMPLETE") {
      return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "NOT_PROVEN", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
    }
    return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "AUTO_BOUND", selected: { workspaceId: workspace.workspaceId, intentId: matches[0]!.intentId }, workspaceId: workspace.workspaceId, selectedIntentId: matches[0]!.intentId, executionAuthorized: false });
  }
  if (input.workspaceScope.completeness !== "COMPLETE" || workspaces.some(workspace => workspace.intentScope.completeness !== "COMPLETE")) {
    return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "NOT_PROVEN", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
  }
  if (allCandidates.length === 0) {
    if (workspaces.length === 1) {
      return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "FIRST_USE_ZERO_INTENT", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
    }
    return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "NOT_PROVEN", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
  }
  if (allCandidates.length !== 1) {
    return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "AMBIGUOUS", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false });
  }
  const workspace = workspaces.find(candidate => candidate.candidates.length === 1);
  const candidate = allCandidates[0]!;
  if (!workspace) throw new CloudDomainError("FRESH_SESSION_SCOPE_CONTRADICTION", "the authoritative WorkContext scope is contradictory", 503);
  return readback({ projectRef: input.projectRef, kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt, sessionId: input.sessionId, repositoryId: input.repositoryId, identityClassification: input.identityClassification, workspaceScope: input.workspaceScope, workspaces, resolution: "AUTO_BOUND", selected: { workspaceId: workspace.workspaceId, intentId: candidate.intentId }, workspaceId: workspace.workspaceId, selectedIntentId: candidate.intentId, executionAuthorized: false });
}

function assertUuid(value: string | null, name: string): void {
  if (value !== null && !UUID.test(value)) throw new CloudDomainError("INVALID_REQUEST", `${name} is invalid`, 400);
}

/** Resolve the fresh-session projection from existing Workspace/Membership/Intent authority. */
export async function resolveFreshSessionWorkContext(prisma: PrismaClient, input: {
  organizationId: string;
  userId: string | null;
  identityClassification: FreshSessionIdentityClassification;
  workspaceId?: string | null;
  sessionId: string | null;
  repositoryId: string | null;
  projectRef: string | null;
  observedAt?: string;
}): Promise<FreshSessionWorkContextReadback> {
  assertUuid(input.organizationId, "organizationId");
  assertUuid(input.workspaceId ?? null, "workspaceId");
  assertUuid(input.sessionId, "sessionId");
  assertUuid(input.repositoryId, "repositoryId");
  if (input.projectRef !== null && (!ID.test(input.projectRef) || input.projectRef.length > 256)) throw new CloudDomainError("INVALID_PROJECT_REF", "projectRef is invalid", 400);
  if (input.identityClassification === "SAME_USER_DUAL_MATCH" || input.identityClassification === "AMBIGUOUS" || input.identityClassification === "NOT_PROVEN") {
    return evaluateFreshSessionWorkContext({ organizationId: input.organizationId, sessionId: input.sessionId, repositoryId: input.repositoryId, projectRef: input.projectRef, identityClassification: input.identityClassification, workspaceScope: scope("COMPLETE", 0, false), workspaces: [] });
  }
  if (!input.userId) {
    return evaluateFreshSessionWorkContext({ organizationId: input.organizationId, sessionId: input.sessionId, repositoryId: input.repositoryId, projectRef: input.projectRef, identityClassification: input.identityClassification, workspaceScope: scope("COMPLETE", 0, false), workspaces: [] });
  }
  const client = prisma as PrismaClient & Record<string, any>;
  const workspaceRows = await client.workspace.findMany({ where: { organizationId: input.organizationId, ...(input.workspaceId ? { id: input.workspaceId } : {}), active: true, memberships: { some: { userId: input.userId, status: MembershipStatus.ACTIVE } } }, select: { id: true, displayName: true }, orderBy: { id: "asc" }, take: MAX_SCOPE + 1 });
  if (!Array.isArray(workspaceRows)) throw new CloudDomainError("FRESH_SESSION_SCOPE_UNAVAILABLE", "Workspace discovery is unavailable", 503);
  const workspaceTruncated = workspaceRows.length > MAX_SCOPE;
  const boundedWorkspaces: FreshSessionWorkspaceCandidate[] = [];
  for (const workspace of workspaceRows.slice(0, MAX_SCOPE)) {
    if (typeof workspace.id !== "string" || typeof workspace.displayName !== "string") throw new CloudDomainError("FRESH_SESSION_SCOPE_CONTRADICTION", "authoritative Workspace identity is invalid", 503);
    const intentRows = await client.engineeringIntent.findMany({ where: { organizationId: input.organizationId, workspaceId: workspace.id }, select: { id: true, currentRevision: true, currentState: true, goalId: true, updatedAt: true }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: MAX_SCOPE + 1 });
    if (!Array.isArray(intentRows)) throw new CloudDomainError("FRESH_SESSION_SCOPE_UNAVAILABLE", "Engineering Intent discovery is unavailable", 503);
    const intentTruncated = intentRows.length > MAX_SCOPE;
    const candidates: FreshSessionIntentCandidate[] = [];
    for (const intent of intentRows.slice(0, MAX_SCOPE)) {
      if (typeof intent.id !== "string" || !ID.test(intent.id) || typeof intent.currentRevision !== "number" || !Number.isSafeInteger(intent.currentRevision) || intent.currentRevision < 1 || typeof intent.currentState !== "string" || !INTENT_STATES.has(intent.currentState) || !(intent.updatedAt instanceof Date || typeof intent.updatedAt === "string")) {
        throw new CloudDomainError("FRESH_SESSION_SCOPE_CONTRADICTION", "authoritative Engineering Intent identity is invalid", 503);
      }
      candidates.push({ intentId: intent.id, revision: intent.currentRevision, state: intent.currentState as FreshSessionIntentCandidate["state"], goalLinked: intent.goalId !== null, updatedAt: new Date(intent.updatedAt).toISOString() });
    }
    boundedWorkspaces.push({ workspaceId: workspace.id, displayName: workspace.displayName, intentScope: scope(intentTruncated ? "PARTIAL" : "COMPLETE", candidates.length, intentTruncated), candidates });
  }
  return evaluateFreshSessionWorkContext({ organizationId: input.organizationId, sessionId: input.sessionId, repositoryId: input.repositoryId, projectRef: input.projectRef, identityClassification: input.identityClassification, workspaceScope: scope(workspaceTruncated ? "PARTIAL" : "COMPLETE", boundedWorkspaces.length, workspaceTruncated), workspaces: boundedWorkspaces });
}
