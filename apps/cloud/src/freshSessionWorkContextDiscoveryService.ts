import type { PrismaClient } from "@prisma/client";
import { MembershipStatus } from "@prisma/client";
import { classifySubjectHashMatches, deriveSubjectHash } from "./subjectIdentity.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";
import {
  createFreshSessionWorkContextDiscoveryReadback,
  ENGINEERING_INTENT_STATES,
  type FreshSessionDiscoveryConflict,
  type FreshSessionDiscoveryCompleteness,
  type FreshSessionDiscoveryIdentityStatus,
  type FreshSessionDiscoveryIntentCandidate,
  type FreshSessionDiscoveryIntentResolution,
  type FreshSessionDiscoveryRepositoryCandidate,
  type FreshSessionDiscoveryRepositoryResolution,
  type FreshSessionDiscoveryWorkspaceCandidate,
  type FreshSessionDiscoveryWorkspaceResolution,
  type FreshSessionWorkContextDiscoveryReadback,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const INTENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const MAX_CANDIDATES = 32;
const NATIVE_PROVIDER_ID = "planloop-native-human";

export interface FreshSessionWorkspaceResolution {
  identityResolution: FreshSessionDiscoveryIdentityStatus;
  userId: string | null;
  workspaces: readonly FreshSessionDiscoveryWorkspaceCandidate[];
  truncated: boolean;
}
export interface FreshSessionRepositoryResolution {
  repositories: readonly FreshSessionDiscoveryRepositoryCandidate[];
  truncated: boolean;
}

export interface FreshSessionWorkContextDiscoveryInput {
  organizationId: string;
  workspaceId?: string | null;
  repositoryId?: string | null;
  projectRef?: string | null;
  identityResolution: FreshSessionDiscoveryIdentityStatus;
  workspaceCandidates: readonly FreshSessionDiscoveryWorkspaceCandidate[];
  workspaceCandidatesTruncated?: boolean;
  repositoryCandidates?: readonly FreshSessionDiscoveryRepositoryCandidate[];
  repositoryCandidatesTruncated?: boolean;
}

function fail(code: string, message: string, status = 503): never { throw new CloudDomainError(code, message, status); }
function complete(truncated: boolean | undefined, proven: boolean): FreshSessionDiscoveryCompleteness { return truncated ? "PARTIAL" : proven ? "COMPLETE" : "NOT_PROVEN"; }

function chooseWorkspace(input: FreshSessionWorkContextDiscoveryInput): {
  resolution: FreshSessionDiscoveryWorkspaceResolution;
  selectedWorkspaceId: string | null;
  workspaceId: string | null;
  conflicts: FreshSessionDiscoveryConflict[];
} {
  const candidates = input.workspaceCandidates;
  if (input.identityResolution === "NONE" || input.identityResolution === "AMBIGUOUS" || input.identityResolution === "SAME_USER_DUAL_MATCH") {
    return { resolution: "WORKSPACE_SELECTION_UNRESOLVED", selectedWorkspaceId: null, workspaceId: null, conflicts: input.identityResolution === "NONE" ? [] : [input.identityResolution === "SAME_USER_DUAL_MATCH" ? "SAME_USER_DUAL_MATCH" : "IDENTITY_AMBIGUOUS"] };
  }
  if (input.workspaceId !== undefined && input.workspaceId !== null) {
    const selected = candidates.find(candidate => candidate.workspaceId === input.workspaceId);
    return selected
      ? { resolution: "EXPLICIT_WORKSPACE_SELECTED", selectedWorkspaceId: selected.workspaceId, workspaceId: selected.workspaceId, conflicts: [] }
      : { resolution: "WORKSPACE_SELECTION_UNRESOLVED", selectedWorkspaceId: null, workspaceId: null, conflicts: ["WORKSPACE_SELECTION_REQUIRED"] };
  }
  if (input.workspaceCandidatesTruncated) return { resolution: "WORKSPACE_SELECTION_UNRESOLVED", selectedWorkspaceId: null, workspaceId: null, conflicts: ["SCOPE_INCOMPLETE"] };
  if (candidates.length === 0) return { resolution: "FIRST_USE_ZERO_WORKSPACE", selectedWorkspaceId: null, workspaceId: null, conflicts: [] };
  if (candidates.length === 1) return { resolution: "AUTO_BOUND_SINGLE_WORKSPACE", selectedWorkspaceId: candidates[0]!.workspaceId, workspaceId: candidates[0]!.workspaceId, conflicts: [] };
  return { resolution: "AMBIGUOUS_WORKSPACES", selectedWorkspaceId: null, workspaceId: null, conflicts: ["WORKSPACE_AMBIGUOUS"] };
}

function chooseRepository(input: { workspaceId: string | null; repositoryId: string | null | undefined; candidates: readonly FreshSessionDiscoveryRepositoryCandidate[]; truncated?: boolean }): {
  resolution: FreshSessionDiscoveryRepositoryResolution;
  selectedRepositoryId: string | null;
  conflicts: FreshSessionDiscoveryConflict[];
} {
  if (input.workspaceId === null) return { resolution: "REPOSITORY_SELECTION_UNRESOLVED", selectedRepositoryId: null, conflicts: [] };
  if (input.repositoryId !== undefined && input.repositoryId !== null) {
    const selected = input.candidates.find(candidate => candidate.repositoryId === input.repositoryId);
    return selected
      ? { resolution: "EXPLICIT_REPOSITORY_SELECTED", selectedRepositoryId: selected.repositoryId, conflicts: [] }
      : { resolution: "REPOSITORY_SELECTION_UNRESOLVED", selectedRepositoryId: null, conflicts: ["REPOSITORY_SELECTION_REQUIRED"] };
  }
  if (input.truncated) return { resolution: "REPOSITORY_SELECTION_UNRESOLVED", selectedRepositoryId: null, conflicts: ["SCOPE_INCOMPLETE"] };
  if (input.candidates.length === 0) return { resolution: "FIRST_USE_ZERO_REPOSITORY", selectedRepositoryId: null, conflicts: [] };
  if (input.candidates.length === 1) return { resolution: "AUTO_BOUND_SINGLE_REPOSITORY", selectedRepositoryId: input.candidates[0]!.repositoryId, conflicts: [] };
  return { resolution: "AMBIGUOUS_REPOSITORIES", selectedRepositoryId: null, conflicts: ["REPOSITORY_AMBIGUOUS"] };
}

function assertIntentRow(row: any, index: number): FreshSessionDiscoveryIntentCandidate {
  if (!row || typeof row.id !== "string" || !INTENT_ID.test(row.id) || !Number.isSafeInteger(row.currentRevision) || row.currentRevision < 1 || !ENGINEERING_INTENT_STATES.includes(row.currentState) || (row.goalId !== null && !UUID.test(row.goalId)) || !(row.updatedAt instanceof Date) || !Number.isFinite(row.updatedAt.getTime())) {
    fail("FRESH_SESSION_INTENT_CANDIDATE_INVALID", `fresh-session Intent candidate ${index + 1} is invalid`);
  }
  return { intentId: row.id, revision: row.currentRevision, state: row.currentState, goalLinked: row.goalId !== null, goalId: row.goalId, updatedAt: row.updatedAt.toISOString() };
}

function nativeIdentityUser(identity: ValidatedCloudIdentity): { userId: string; membershipId: string } | null {
  const userId = identity.claims.pl_user;
  const membershipId = identity.claims.pl_membership;
  if (identity.providerBindingId !== NATIVE_PROVIDER_ID || identity.claims.pl_identity_authority !== "PLANLOOP_NATIVE" || identity.claims.pl_org !== identity.organizationId || typeof userId !== "string" || !UUID.test(userId) || typeof membershipId !== "string" || !UUID.test(membershipId) || identity.subject !== `planloop-native-user:${userId}`) return null;
  return { userId, membershipId };
}

function discoveryResolvers(options: { prisma: PrismaClient; subjectHashSecret: string; previousSubjectHashSecret?: string | null }): {
  resolveFreshSessionWorkspaces: (identity: ValidatedCloudIdentity) => Promise<FreshSessionWorkspaceResolution>;
  resolveFreshSessionRepositories: (identity: ValidatedCloudIdentity, workspaceId: string) => Promise<FreshSessionRepositoryResolution>;
} {
  const db = options.prisma as Db;
  const resolveUser = async (identity: ValidatedCloudIdentity): Promise<{ status: FreshSessionDiscoveryIdentityStatus; userId: string | null; nativeMembershipId?: string }> => {
    const native = identity.providerBindingId === NATIVE_PROVIDER_ID ? nativeIdentityUser(identity) : null;
    if (identity.providerBindingId === NATIVE_PROVIDER_ID) {
      if (!native) return { status: "NONE", userId: null };
      const user = await db.user.findUnique({ where: { id: native.userId }, select: { id: true, active: true } });
      return user?.active === true ? { status: "NEW_ONLY", userId: user.id, nativeMembershipId: native.membershipId } : { status: "NONE", userId: null };
    }
    const issuer = identity.subjectHashIssuer ?? identity.normalizedIssuer;
    const subject = identity.subjectHashSubject ?? identity.subject;
    const currentHash = deriveSubjectHash(issuer, subject, options.subjectHashSecret);
    const previousHash = options.previousSubjectHashSecret ? deriveSubjectHash(issuer, subject, options.previousSubjectHashSecret) : undefined;
    const users = (await db.user.findMany({ where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] }, active: true }, select: { id: true, subjectHash: true } }))
      .filter((user: any): user is { id: string; subjectHash: string } => typeof user.subjectHash === "string");
    const match = classifySubjectHashMatches({ currentHash, previousHash, matches: users });
    return { status: match.status === "NONE" ? "NONE" : match.status, userId: match.userId ?? null };
  };

  const resolveFreshSessionWorkspaces = async (identity: ValidatedCloudIdentity): Promise<FreshSessionWorkspaceResolution> => {
    const resolved = await resolveUser(identity);
    if (resolved.status === "NONE" || resolved.status === "AMBIGUOUS" || resolved.status === "SAME_USER_DUAL_MATCH" || !resolved.userId) return { identityResolution: resolved.status, userId: null, workspaces: [], truncated: false };
    const rows = await db.membership.findMany({ where: { ...(resolved.nativeMembershipId ? { id: resolved.nativeMembershipId } : {}), userId: resolved.userId, status: MembershipStatus.ACTIVE, workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } } }, orderBy: [{ workspaceId: "asc" }, { id: "asc" }], take: MAX_CANDIDATES + 1, select: { id: true, role: true, workspaceId: true, workspace: { select: { organizationId: true, displayName: true, active: true } } } });
    const seen = new Set<string>();
    const workspaces = rows.slice(0, MAX_CANDIDATES).map((row: any, index: number) => {
      if (!row || typeof row.id !== "string" || typeof row.workspaceId !== "string" || seen.has(row.workspaceId) || typeof row.role !== "string" || !/^.{1,64}$/u.test(row.role) || !row.workspace || row.workspace.organizationId !== identity.organizationId || row.workspace.active !== true || typeof row.workspace.displayName !== "string" || !/^.{1,256}$/u.test(row.workspace.displayName)) fail("FRESH_SESSION_WORKSPACE_CANDIDATE_INVALID", `fresh-session workspace candidate ${index + 1} is invalid`);
      seen.add(row.workspaceId);
      return { organizationId: row.workspace.organizationId, workspaceId: row.workspaceId, membershipId: row.id, role: row.role, status: "ACTIVE" as const, displayName: row.workspace.displayName };
    });
    return { identityResolution: resolved.status, userId: resolved.userId, workspaces, truncated: rows.length > MAX_CANDIDATES };
  };

  const resolveFreshSessionRepositories = async (identity: ValidatedCloudIdentity, workspaceId: string): Promise<FreshSessionRepositoryResolution> => {
    const resolved = await resolveUser(identity);
    if (resolved.status === "NONE" || resolved.status === "AMBIGUOUS" || resolved.status === "SAME_USER_DUAL_MATCH" || !resolved.userId) return { repositories: [], truncated: false };
    const membership = await db.membership.findFirst({ where: { ...(resolved.nativeMembershipId ? { id: resolved.nativeMembershipId } : {}), userId: resolved.userId, workspaceId, status: MembershipStatus.ACTIVE, workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } } }, select: { id: true } });
    if (!membership) return { repositories: [], truncated: false };
    if (!db.membershipRepositoryAssignment?.findMany) fail("FRESH_SESSION_REPOSITORY_RESOLUTION_UNAVAILABLE", "fresh-session repository candidate readback is not configured");
    let rows: any[];
    try {
      rows = await db.membershipRepositoryAssignment.findMany({ where: { organizationId: identity.organizationId, workspaceId, membershipId: membership.id, repository: { status: "ACTIVE" } }, orderBy: [{ repositoryId: "asc" }], take: MAX_CANDIDATES + 1, select: { repositoryId: true, repository: { select: { id: true, organizationId: true, workspaceId: true, displayName: true, status: true, repositoryAliases: { where: { kind: "CANONICAL" }, orderBy: [{ normalizedAlias: "asc" }], take: 2, select: { alias: true, normalizedAlias: true } } } } } });
    } catch {
      fail("FRESH_SESSION_REPOSITORY_RESOLUTION_UNAVAILABLE", "fresh-session repository candidate readback is unavailable");
    }
    const seen = new Set<string>();
    const repositories = rows.slice(0, MAX_CANDIDATES).map((row, index) => {
      const repository = row?.repository;
      const aliases = Array.isArray(repository?.repositoryAliases) ? repository.repositoryAliases : [];
      const canonical = aliases.length === 1 ? aliases[0] : null;
      if (!row || typeof row.repositoryId !== "string" || seen.has(row.repositoryId) || !repository || repository.id !== row.repositoryId || repository.organizationId !== identity.organizationId || repository.workspaceId !== workspaceId || repository.status !== "ACTIVE" || !canonical || canonical.alias !== canonical.normalizedAlias || typeof canonical.normalizedAlias !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(canonical.normalizedAlias) || typeof repository.displayName !== "string" || !/^.{1,256}$/u.test(repository.displayName)) fail("FRESH_SESSION_REPOSITORY_CANDIDATE_INVALID", `fresh-session repository candidate ${index + 1} is invalid`);
      seen.add(row.repositoryId);
      return { organizationId: identity.organizationId, workspaceId, repositoryId: row.repositoryId, canonicalAlias: canonical.normalizedAlias, displayName: repository.displayName, status: "ACTIVE" as const };
    });
    return { repositories, truncated: rows.length > MAX_CANDIDATES };
  };
  return { resolveFreshSessionWorkspaces, resolveFreshSessionRepositories };
}

export function createFreshSessionDiscoveryResolvers(options: { prisma: PrismaClient; subjectHashSecret: string; previousSubjectHashSecret?: string | null }): ReturnType<typeof discoveryResolvers> {
  return discoveryResolvers(options);
}

/**
 * Read-only pre-ControlSession discovery. It projects existing Cloud rows and
 * never creates a session, Goal, repository binding, capability, lease, or
 * material grant.
 */
export async function resolveFreshSessionWorkContextDiscovery(
  prisma: PrismaClient,
  input: FreshSessionWorkContextDiscoveryInput,
  now = new Date(),
): Promise<FreshSessionWorkContextDiscoveryReadback> {
  if (!UUID.test(input.organizationId)) fail("FRESH_SESSION_SCOPE_INVALID", "authenticated organization scope is invalid");
  if (input.workspaceId !== undefined && input.workspaceId !== null && !UUID.test(input.workspaceId)) fail("FRESH_SESSION_SCOPE_INVALID", "requested workspace scope is invalid", 400);
  if (input.repositoryId !== undefined && input.repositoryId !== null && !UUID.test(input.repositoryId)) fail("FRESH_SESSION_SCOPE_INVALID", "requested repository scope is invalid", 400);
  const workspace = chooseWorkspace(input);
  const conflicts = [...workspace.conflicts];
  if (input.workspaceCandidatesTruncated) conflicts.push("SCOPE_INCOMPLETE");
  const repositoryCandidates = (input.repositoryCandidates ?? []).slice(0, MAX_CANDIDATES);
  if (repositoryCandidates.some(candidate => candidate.organizationId !== input.organizationId || (workspace.workspaceId !== null && candidate.workspaceId !== workspace.workspaceId))) {
    fail("FRESH_SESSION_REPOSITORY_SCOPE_INVALID", "repository candidate is outside the authenticated workspace");
  }
  const repository = chooseRepository({ workspaceId: workspace.workspaceId, repositoryId: input.repositoryId, candidates: repositoryCandidates, truncated: input.repositoryCandidatesTruncated });
  conflicts.push(...repository.conflicts);
  if (input.repositoryCandidatesTruncated) conflicts.push("SCOPE_INCOMPLETE");

  let candidates: FreshSessionDiscoveryIntentCandidate[] = [];
  let intentResolution: FreshSessionDiscoveryIntentResolution = "FIRST_USE_ZERO_INTENT";
  let intentScopeCompleteness: FreshSessionDiscoveryCompleteness = "NOT_PROVEN";
  const repositoryUnresolved = repository.resolution === "REPOSITORY_SELECTION_UNRESOLVED" || repository.resolution === "AMBIGUOUS_REPOSITORIES";
  if (workspace.workspaceId !== null && !repositoryUnresolved && input.identityResolution !== "AMBIGUOUS" && input.identityResolution !== "SAME_USER_DUAL_MATCH" && input.identityResolution !== "NONE") {
    const client = prisma as Db;
    if (!client.engineeringIntent?.findMany) fail("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is not configured");
    let rows: any[];
    try {
      rows = await client.engineeringIntent.findMany({ where: { organizationId: input.organizationId, workspaceId: workspace.workspaceId }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: MAX_CANDIDATES + 1, select: { id: true, currentRevision: true, currentState: true, goalId: true, updatedAt: true } });
    } catch {
      fail("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is unavailable");
    }
    if (!Array.isArray(rows)) fail("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is unavailable");
    const truncated = rows.length > MAX_CANDIDATES;
    candidates = rows.slice(0, MAX_CANDIDATES).map(assertIntentRow);
    intentScopeCompleteness = complete(truncated, true);
    if (truncated) conflicts.push("SCOPE_INCOMPLETE");
    if (input.projectRef !== undefined && input.projectRef !== null) {
      const exact = candidates.find(candidate => candidate.intentId === input.projectRef);
      if (exact && !truncated) {
        intentResolution = "AUTO_BOUND_SINGLE_INTENT";
      } else {
        intentResolution = "SESSION_PROJECT_REF_UNRESOLVED";
        conflicts.push("PROJECT_REF_UNRESOLVED");
      }
    } else if (candidates.length === 0 && !truncated) {
      intentResolution = "FIRST_USE_ZERO_INTENT";
    } else if (candidates.length === 1 && !truncated) {
      intentResolution = "AUTO_BOUND_SINGLE_INTENT";
    } else if (!truncated) {
      intentResolution = "AMBIGUOUS_INTENTS";
      conflicts.push("INTENT_AMBIGUOUS");
    } else {
      intentResolution = "SESSION_PROJECT_REF_UNRESOLVED";
    }
  } else if (repositoryUnresolved) {
    intentResolution = "REPOSITORY_SELECTION_UNRESOLVED";
  } else if (workspace.workspaceId === null && input.workspaceCandidates.length === 0) {
    intentScopeCompleteness = "COMPLETE";
  }

  const selectedIntentId = intentResolution === "AUTO_BOUND_SINGLE_INTENT"
    ? input.projectRef ?? (candidates.length === 1 ? candidates[0]!.intentId : null)
    : null;
  if (intentResolution === "AUTO_BOUND_SINGLE_INTENT" && selectedIntentId === null) fail("INTENT_RESOLUTION_INVALID", "Intent selection was not deterministic");
  const readback = createFreshSessionWorkContextDiscoveryReadback({
    kind: "planloop.fresh-session-work-context-discovery",
    version: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: now.toISOString(),
    identityResolution: input.identityResolution,
    workspaceResolution: workspace.resolution,
    workspaceCandidates: input.workspaceCandidates,
    selectedWorkspaceId: workspace.selectedWorkspaceId,
    workspaceScopeCompleteness: complete(input.workspaceCandidatesTruncated, input.identityResolution !== "NONE" && input.identityResolution !== "AMBIGUOUS" && input.identityResolution !== "SAME_USER_DUAL_MATCH"),
    repositoryResolution: repository.resolution,
    repositoryCandidates,
    selectedRepositoryId: repository.selectedRepositoryId,
    repositoryScopeCompleteness: complete(input.repositoryCandidatesTruncated, workspace.workspaceId !== null),
    repositoryId: repository.selectedRepositoryId,
    intentResolution,
    candidates,
    selectedIntentId,
    intentScopeCompleteness,
    conflicts: [...new Set(conflicts)],
    executionAuthorized: false,
  });
  return readback;
}
