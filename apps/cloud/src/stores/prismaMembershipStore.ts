import { createHash, timingSafeEqual } from "node:crypto";
import { PrismaClient, MembershipStatus } from "@prisma/client";
import { classifySubjectHashMatches, deriveSubjectHash, planSubjectHashRehash } from "../subjectIdentity.js";
import type { ValidatedCloudIdentity } from "../providerBinding.js";
import { CloudDomainError } from "../errors.js";
import {
  type OwnerSubjectReadbackPersistence,
  type OwnerSubjectRebindPersistence,
} from "../ownerSubjectRebindService.js";
import type {
  FreshSessionDiscoveryIdentityStatus,
  FreshSessionDiscoveryRepositoryCandidate,
  FreshSessionDiscoveryWorkspaceCandidate,
} from "@planloop/shared-contracts";

export interface MembershipResolution {
  membershipActive: boolean;
  role: string;
  membershipId?: string | null;
  userId?: string | null;
}

export interface SubjectIdentityResolution {
  status: import("../subjectIdentity.js").SubjectHashMatchStatus;
  userId: string | null;
}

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

export interface MembershipClaimRequest {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
}

export interface SubjectHashRehashResult {
  status: "NO_MATCH" | "NEW_ONLY" | "SAME_USER_DUAL_MATCH" | "OLD_ONLY_REHASHED";
  userId?: string;
}
export interface SubjectHashRehashRequest { operationId: string; identity: ValidatedCloudIdentity; workspaceId: string; }
export interface SubjectHashRehashAuthorizer {
  authorize(request: SubjectHashRehashRequest, binding?: SubjectHashRehashExecutionBinding): Promise<void> | void;
}
export interface SubjectHashRehashExecutionBinding {
  targetUserId: string;
  expectedOldHashFingerprint: string;
  targetFingerprint: string;
  operationId?: string;
  organizationId?: string;
  workspaceId?: string;
  actorRef?: string;
  configRevision?: string;
  planDigest?: string;
  targetSetDigest?: string;
  targetRef?: string;
  targetBindingDigest?: string;
  capabilityRef?: string;
}
export type SubjectHashRehashTargetPreviewStatus = "OLD_ONLY_PENDING" | "NEW_ONLY" | "NO_MATCH" | "AMBIGUOUS" | "SAME_USER_DUAL_MATCH" | "COLLISION" | "AUTHORITY_UNRESOLVED";
export interface SubjectHashRehashActorContext {
  actorUserId: string;
  actorMembershipId: string;
  actorRef: string;
  organizationId: string;
  workspaceId: string;
}
export interface SubjectHashRehashTargetPreview {
  status: SubjectHashRehashTargetPreviewStatus;
  targetFingerprint: string;
}
/** Stable, non-secret binding captured by a governed preview. */
export interface SubjectHashRehashTargetBinding extends SubjectHashRehashTargetPreview {
  targetUserId?: string;
  expectedOldHashFingerprint?: string;
  nextHashFingerprint?: string;
}

const AUTHORITY_ROLES = ["workspace_owner", "workspace_admin"] as const;

class RecoveryNotAppliedError extends Error {}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sameDigest(actualDigest: string, expectedDigest: string): boolean {
  const actual = Buffer.from(actualDigest, "hex");
  const expected = Buffer.from(expectedDigest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function subjectHashFingerprint(subjectHash: string): string {
  return sha256Hex(subjectHash);
}

function isDigest(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

export class PrismaMembershipStore implements OwnerSubjectRebindPersistence, OwnerSubjectReadbackPersistence {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly subjectHashSecret: string,
    private readonly previousSubjectHashSecret: string | null = null,
    private readonly rehashAuthorizer: SubjectHashRehashAuthorizer | null = null,
  ) {}

  /** Read-only identity classification used by fresh-session discovery. */
  async resolveSubjectIdentity(identity: ValidatedCloudIdentity): Promise<SubjectIdentityResolution> {
    const currentHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const previousHash = this.previousSubjectHashSecret ? deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.previousSubjectHashSecret) : undefined;
    const users = (await this.prisma.user.findMany({ where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] } }, select: { id: true, subjectHash: true } })).filter((user): user is { id: string; subjectHash: string } => typeof user.subjectHash === "string");
    const match = classifySubjectHashMatches({ currentHash, previousHash, matches: users });
    return { status: match.status, userId: match.userId ?? null };
  }

  async resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<MembershipResolution> {
    const currentHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const previousHash = this.previousSubjectHashSecret ? deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.previousSubjectHashSecret) : undefined;
    const users = (await this.prisma.user.findMany({ where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] } }, select: { id: true, subjectHash: true } })).filter((user): user is { id: string; subjectHash: string } => typeof user.subjectHash === "string");
    const match = classifySubjectHashMatches({ currentHash, previousHash, matches: users });
    if (match.status === "NONE" || match.status === "AMBIGUOUS" || match.status === "SAME_USER_DUAL_MATCH" || !match.userId) {
      return { membershipActive: false, role: "", membershipId: null, userId: null };
    }
    const user = users.find((candidate) => candidate.id === match.userId);
    if (!user) return { membershipActive: false, role: "", membershipId: null, userId: null };

    const membership = await this.prisma.membership.findFirst({
      where: {
        userId: user.id,
        workspaceId,
        status: MembershipStatus.ACTIVE,
        workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } },
      },
      select: { id: true, role: true, userId: true },
    });
    if (!membership) return { membershipActive: false, role: "", membershipId: null, userId: user.id };
    return { membershipActive: true, role: membership.role, membershipId: membership.id, userId: membership.userId };
  }

  /**
   * Read-only discovery for a newly authenticated session. It deliberately
   * uses the same current/previous subject-hash classification as ordinary
   * membership checks, but never creates a session, capability, Intent, or
   * rebind operation.
   */
  async resolveFreshSessionWorkspaces(identity: ValidatedCloudIdentity): Promise<FreshSessionWorkspaceResolution> {
    const currentHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const previousHash = this.previousSubjectHashSecret ? deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.previousSubjectHashSecret) : undefined;
    const users = (await this.prisma.user.findMany({
      where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] } },
      select: { id: true, subjectHash: true },
    })).filter((user): user is { id: string; subjectHash: string } => typeof user.subjectHash === "string");
    const match = classifySubjectHashMatches({ currentHash, previousHash, matches: users });
    if (match.status === "NONE") return { identityResolution: "NONE", userId: null, workspaces: [], truncated: false };
    if (match.status === "AMBIGUOUS" || match.status === "SAME_USER_DUAL_MATCH" || !match.userId) {
      return { identityResolution: match.status, userId: null, workspaces: [], truncated: false };
    }
    const rows = await this.prisma.membership.findMany({
      where: {
        userId: match.userId,
        status: MembershipStatus.ACTIVE,
        workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } },
      },
      orderBy: [{ workspaceId: "asc" }, { id: "asc" }],
      take: 33,
      select: { id: true, role: true, workspaceId: true, workspace: { select: { organizationId: true, displayName: true, active: true } } },
    });
    const workspaceIds = new Set<string>();
    const workspaces = rows.slice(0, 32).map((row, index) => {
      if (
        !row || typeof row.workspaceId !== "string" || workspaceIds.has(row.workspaceId) ||
        typeof row.id !== "string" || typeof row.role !== "string" || row.role.length < 1 || row.role.length > 64 ||
        !row.workspace || row.workspace.organizationId !== identity.organizationId || row.workspace.active !== true ||
        typeof row.workspace.displayName !== "string" || row.workspace.displayName.length < 1 || row.workspace.displayName.length > 256
      ) {
        throw new CloudDomainError("FRESH_SESSION_WORKSPACE_CANDIDATE_INVALID", `fresh-session workspace candidate ${index + 1} is invalid`, 503);
      }
      workspaceIds.add(row.workspaceId);
      return {
        organizationId: row.workspace.organizationId,
        workspaceId: row.workspaceId,
        membershipId: row.id,
        role: row.role,
        status: "ACTIVE" as const,
        displayName: row.workspace.displayName,
      };
    });
    return { identityResolution: match.status, userId: match.userId, workspaces, truncated: rows.length > 32 };
  }

  /**
   * Read-only repository discovery for a selected workspace in a fresh
   * session. Repository assignments are membership-scoped, so this repeats
   * the same current/previous subject-hash resolution used by workspace
   * discovery and never trusts a caller-provided user or membership id.
   */
  async resolveFreshSessionRepositories(identity: ValidatedCloudIdentity, workspaceId: string): Promise<FreshSessionRepositoryResolution> {
    const currentHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const previousHash = this.previousSubjectHashSecret ? deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.previousSubjectHashSecret) : undefined;
    const users = (await this.prisma.user.findMany({
      where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] } },
      select: { id: true, subjectHash: true },
    })).filter((user): user is { id: string; subjectHash: string } => typeof user.subjectHash === "string");
    const match = classifySubjectHashMatches({ currentHash, previousHash, matches: users });
    if (match.status === "NONE" || match.status === "AMBIGUOUS" || match.status === "SAME_USER_DUAL_MATCH" || !match.userId) {
      return { repositories: [], truncated: false };
    }

    const membership = await this.prisma.membership.findFirst({
      where: {
        userId: match.userId,
        workspaceId,
        status: MembershipStatus.ACTIVE,
        workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } },
      },
      select: { id: true },
    });
    if (!membership) return { repositories: [], truncated: false };

    const db = this.prisma as any;
    if (!db.membershipRepositoryAssignment?.findMany) {
      throw new CloudDomainError("FRESH_SESSION_REPOSITORY_RESOLUTION_UNAVAILABLE", "fresh-session repository candidate readback is not configured", 503);
    }
    let rows: any[];
    try {
      rows = await db.membershipRepositoryAssignment.findMany({
        where: {
          organizationId: identity.organizationId,
          workspaceId,
          membershipId: membership.id,
          repository: { status: "ACTIVE" },
        },
        orderBy: [{ repositoryId: "asc" }],
        take: 33,
        select: {
          repositoryId: true,
          repository: {
            select: {
              id: true,
              organizationId: true,
              workspaceId: true,
              displayName: true,
              status: true,
              repositoryAliases: { where: { kind: "CANONICAL" }, orderBy: [{ normalizedAlias: "asc" }], take: 2, select: { alias: true, normalizedAlias: true } },
            },
          },
        },
      });
    } catch {
      throw new CloudDomainError("FRESH_SESSION_REPOSITORY_RESOLUTION_UNAVAILABLE", "fresh-session repository candidate readback is unavailable", 503);
    }
    if (!Array.isArray(rows)) throw new CloudDomainError("FRESH_SESSION_REPOSITORY_RESOLUTION_UNAVAILABLE", "fresh-session repository candidate readback is unavailable", 503);

    const repositories = rows.slice(0, 32).map((row, index) => {
      const repository = row?.repository;
      const canonicals = Array.isArray(repository?.repositoryAliases) ? repository.repositoryAliases : [];
      // A repository identity must have exactly one canonical alias. Never
      // silently select the first alias when corrupted data exposes two.
      const canonical = canonicals.length === 1 ? canonicals[0] : null;
      if (
        !row || typeof row.repositoryId !== "string" ||
        !repository || repository.id !== row.repositoryId || repository.organizationId !== identity.organizationId || repository.workspaceId !== workspaceId || repository.status !== "ACTIVE" ||
        !canonical || typeof canonical.alias !== "string" || typeof canonical.normalizedAlias !== "string" || canonical.alias !== canonical.normalizedAlias ||
        !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(canonical.normalizedAlias) || typeof repository.displayName !== "string" || repository.displayName.length < 1 || repository.displayName.length > 256
      ) {
        throw new CloudDomainError("FRESH_SESSION_REPOSITORY_CANDIDATE_INVALID", `fresh-session repository candidate ${index + 1} is invalid`, 503);
      }
      return {
        organizationId: identity.organizationId,
        workspaceId,
        repositoryId: row.repositoryId,
        canonicalAlias: canonical.normalizedAlias,
        displayName: repository.displayName,
        status: "ACTIVE" as const,
      };
    });
    return { repositories, truncated: rows.length > 32 };
  }

  /** Read-only actor authority check for the separately governed production adapter. */
  async assertSubjectHashRehashActor(actor: SubjectHashRehashActorContext): Promise<void> {
    if (!actor.actorRef.trim() || !actor.actorUserId.trim() || !actor.actorMembershipId.trim() || !actor.organizationId.trim() || !actor.workspaceId.trim()) {
      throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", "subject hash compatibility actor authority is unresolved", 409);
    }
    const membership = await this.prisma.membership.findFirst({
      where: {
        id: actor.actorMembershipId,
        userId: actor.actorUserId,
        workspaceId: actor.workspaceId,
        status: MembershipStatus.ACTIVE,
        role: { in: [...AUTHORITY_ROLES] },
        workspace: { active: true, organizationId: actor.organizationId, organization: { active: true } },
      },
      select: { id: true },
    });
    if (!membership) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", "subject hash compatibility actor authority is unresolved", 409);
  }

  /** Read-only target preview; no User, Membership, AuditEvent, or other writes. */
  async previewSubjectHashRehashTarget(request: SubjectHashRehashRequest, targetFingerprint: string): Promise<SubjectHashRehashTargetPreview> {
    const binding = await this.previewSubjectHashRehashTargetBinding(request, targetFingerprint);
    return { status: binding.status, targetFingerprint: binding.targetFingerprint };
  }

  /**
   * Read-only preview that also freezes the user/CAS binding used by EXECUTE.
   * The legacy preview method above intentionally keeps its old, minimal shape.
   */
  async previewSubjectHashRehashTargetBinding(request: SubjectHashRehashRequest, targetFingerprint: string): Promise<SubjectHashRehashTargetBinding> {
    if (!isDigest(targetFingerprint)) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_FINGERPRINT_INVALID", "subject hash target fingerprint is invalid", 400);
    const { identity, workspaceId } = request;
    const currentHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    if (!sameDigest(subjectHashFingerprint(currentHash), targetFingerprint)) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_FINGERPRINT_MISMATCH", "subject hash target fingerprint does not match identity", 409);
    const previousHash = this.previousSubjectHashSecret ? deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.previousSubjectHashSecret) : undefined;
    return this.prisma.$transaction(async (tx) => {
      const users = (await tx.user.findMany({ where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] } }, select: { id: true, subjectHash: true } })).filter((user): user is { id: string; subjectHash: string } => typeof user.subjectHash === "string");
      const plan = planSubjectHashRehash({ currentHash, previousHash, matches: users });
      if (plan.status === "AMBIGUOUS") return { status: "AMBIGUOUS", targetFingerprint };
      if (!plan.userId) return { status: "NO_MATCH", targetFingerprint };
      const membership = await tx.membership.findFirst({
        where: { userId: plan.userId, workspaceId, status: MembershipStatus.ACTIVE, role: { in: [...AUTHORITY_ROLES] }, workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } } },
        select: { id: true },
      });
      if (!membership) return { status: "AUTHORITY_UNRESOLVED", targetFingerprint };
      if (plan.status === "OLD_ONLY_PENDING") {
        return {
          status: "OLD_ONLY_PENDING",
          targetFingerprint,
          targetUserId: plan.userId,
          ...(plan.expectedOldHash ? { expectedOldHashFingerprint: subjectHashFingerprint(plan.expectedOldHash) } : {}),
          ...(plan.nextHash ? { nextHashFingerprint: subjectHashFingerprint(plan.nextHash) } : {}),
        };
      }
      return { status: "NEW_ONLY", targetFingerprint, targetUserId: plan.userId, nextHashFingerprint: subjectHashFingerprint(currentHash) };
    });
  }

  /** Explicit compatibility writer. Normal membership resolution never calls this method. */
  async rehashSubjectHashForMembership(request: SubjectHashRehashRequest): Promise<SubjectHashRehashResult> {
    if (!this.rehashAuthorizer) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_REHASH_DISABLED", "subject hash compatibility rehash is not enabled", 403);
    if (!request.operationId.trim()) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_OPERATION_REQUIRED", "subject hash compatibility operation is required", 400);
    await this.rehashAuthorizer.authorize(request);
    const { identity, workspaceId } = request;
    if (!this.previousSubjectHashSecret) {
      const resolution = await this.resolveMembership(identity, workspaceId);
      return resolution.membershipActive && resolution.userId ? { status: "NEW_ONLY", userId: resolution.userId } : { status: "NO_MATCH" };
    }
    const currentHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const previousHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.previousSubjectHashSecret);
    return this.prisma.$transaction(async (tx) => {
      const users = (await tx.user.findMany({ where: { subjectHash: { in: [currentHash, previousHash] } }, select: { id: true, subjectHash: true } })).filter((user): user is { id: string; subjectHash: string } => typeof user.subjectHash === "string");
      const plan = planSubjectHashRehash({ currentHash, previousHash, matches: users });
      if (plan.status === "AMBIGUOUS") throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AMBIGUOUS", "subject hash compatibility match is ambiguous", 409);
      if (plan.status === "NO_REHASH") return plan.userId ? { status: "NEW_ONLY", userId: plan.userId } : { status: "NO_MATCH" };
      if (!plan.userId) return { status: "NO_MATCH" };
      const membership = await tx.membership.findFirst({
        where: { userId: plan.userId, workspaceId, status: MembershipStatus.ACTIVE, role: { in: [...AUTHORITY_ROLES] }, workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } } },
        select: { id: true, userId: true, role: true },
      });
      if (!membership || membership.userId !== plan.userId || !AUTHORITY_ROLES.includes(membership.role as (typeof AUTHORITY_ROLES)[number])) {
        throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", "subject hash compatibility authority is unresolved", 409);
      }
      if (plan.status === "OLD_ONLY_PENDING" && plan.expectedOldHash && plan.nextHash) {
        const collision = await tx.user.findUnique({ where: { subjectHash: plan.nextHash }, select: { id: true } });
        if (collision && collision.id !== plan.userId) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_COLLISION", "subject hash compatibility collision", 409);
        const updated = await tx.user.updateMany({ where: { id: plan.userId, subjectHash: plan.expectedOldHash }, data: { subjectHash: plan.nextHash } });
        if (updated.count !== 1) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_CAS_FAILED", "subject hash compatibility compare-and-swap failed", 409);
        return { status: "OLD_ONLY_REHASHED", userId: plan.userId };
      }
      return { status: "NEW_ONLY", userId: plan.userId };
    });
  }

  /**
   * Governed writer variant bound to the exact user and old-hash fingerprint
   * captured by preview. This prevents a preview/execute TOCTOU from moving a
   * different account when the same identity is concurrently remapped.
   */
  async rehashSubjectHashForMembershipBound(request: SubjectHashRehashRequest, binding: SubjectHashRehashExecutionBinding): Promise<SubjectHashRehashResult> {
    if (!this.rehashAuthorizer) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_REHASH_DISABLED", "subject hash compatibility rehash is not enabled", 403);
    if (!request.operationId.trim()) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_OPERATION_REQUIRED", "subject hash compatibility operation is required", 400);
    const requiredRefs = [binding.operationId, binding.organizationId, binding.workspaceId, binding.actorRef, binding.configRevision, binding.planDigest, binding.targetSetDigest, binding.targetRef, binding.targetBindingDigest, binding.capabilityRef];
    if (requiredRefs.some((value) => typeof value !== "string" || value.length === 0 || value.length > 256 || /\s/.test(value)) || binding.operationId !== request.operationId || binding.organizationId !== request.identity.organizationId || binding.workspaceId !== request.workspaceId || !binding.targetUserId.trim() || !isDigest(binding.expectedOldHashFingerprint) || !isDigest(binding.targetFingerprint) || !isDigest(binding.planDigest!) || !isDigest(binding.targetSetDigest!) || !isDigest(binding.targetBindingDigest!)) {
      throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_BINDING_INVALID", "subject hash compatibility target binding is invalid", 400);
    }
    const bound = binding as SubjectHashRehashExecutionBinding & Required<Pick<SubjectHashRehashExecutionBinding, "operationId" | "organizationId" | "workspaceId" | "actorRef" | "configRevision" | "planDigest" | "targetSetDigest" | "targetRef" | "targetBindingDigest" | "capabilityRef">>;
    await this.rehashAuthorizer.authorize(request, bound);
    if (!this.previousSubjectHashSecret) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_REHASH_DISABLED", "a previous subject hash secret is required for bound rehash", 403);
    const { identity, workspaceId } = request;
    const currentHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const previousHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.previousSubjectHashSecret);
    if (!sameDigest(subjectHashFingerprint(currentHash), binding.targetFingerprint)) {
      throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_FINGERPRINT_MISMATCH", "subject hash target fingerprint does not match identity", 409);
    }
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: binding.targetUserId }, select: { id: true, subjectHash: true } });
      if (!user || typeof user.subjectHash !== "string") throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", "subject hash target user is unresolved", 409);
      const membership = await tx.membership.findFirst({
        where: { userId: user.id, workspaceId, status: MembershipStatus.ACTIVE, role: { in: [...AUTHORITY_ROLES] }, workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } } },
        select: { id: true },
      });
      if (!membership) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", "subject hash compatibility authority is unresolved", 409);
      if (!sameDigest(subjectHashFingerprint(user.subjectHash), binding.expectedOldHashFingerprint)) {
        if (sameDigest(subjectHashFingerprint(user.subjectHash), subjectHashFingerprint(currentHash))) return { status: "NEW_ONLY", userId: user.id };
        throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_CAS_FAILED", "subject hash target changed after preview", 409);
      }
      if (user.subjectHash !== previousHash) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_CAS_FAILED", "subject hash target old value does not match preview", 409);
      const collision = await tx.user.findUnique({ where: { subjectHash: currentHash }, select: { id: true } });
      if (collision && collision.id !== user.id) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_COLLISION", "subject hash compatibility collision", 409);
      const updated = await tx.user.updateMany({ where: { id: user.id, subjectHash: previousHash }, data: { subjectHash: currentHash } });
      if (updated.count !== 1) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_CAS_FAILED", "subject hash compatibility compare-and-swap failed", 409);
      return { status: "OLD_ONLY_REHASHED", userId: user.id };
    });
  }

  async claimExistingMembershipForPrincipal(
    identity: ValidatedCloudIdentity,
    request: MembershipClaimRequest,
  ): Promise<MembershipResolution | null> {
    if (identity.organizationId !== request.organizationId) return null;

    const subjectHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const workspace = await tx.workspace.findUnique({
          where: { id: request.workspaceId },
          select: { id: true, organizationId: true, active: true, organization: { select: { active: true } } },
        });
        if (!workspace || !workspace.active || !workspace.organization.active || workspace.organizationId !== request.organizationId) {
          return null;
        }

        const targetMembership = await tx.membership.findFirst({
          where: {
            id: request.membershipId,
            workspaceId: request.workspaceId,
            status: MembershipStatus.ACTIVE,
            role: { in: [...AUTHORITY_ROLES] },
            workspace: { active: true, organizationId: request.organizationId, organization: { active: true } },
          },
          select: { id: true, userId: true, workspaceId: true, role: true, status: true },
        });
        if (!targetMembership) return null;

        // Recovery is only for the proven missing-principal mapping. An existing
        // principal mapping is deliberately left to the normal resolver path.
        const currentUser = await tx.user.findUnique({ where: { subjectHash }, select: { id: true } });
        if (currentUser) return null;

        const otherActiveMemberships = await tx.membership.count({
          where: { userId: targetMembership.userId, status: MembershipStatus.ACTIVE, id: { not: targetMembership.id } },
        });
        if (otherActiveMemberships !== 0) return null;

        const claimedUser = await tx.user.create({ data: { subjectHash }, select: { id: true } });
        const updated = await tx.membership.updateMany({
          where: {
            id: targetMembership.id,
            workspaceId: targetMembership.workspaceId,
            userId: targetMembership.userId,
            status: MembershipStatus.ACTIVE,
          },
          data: { userId: claimedUser.id },
        });
        if (updated.count !== 1) throw new RecoveryNotAppliedError("membership changed during recovery");

        await tx.auditEvent.create({
          data: {
            organizationId: request.organizationId,
            actorUserId: claimedUser.id,
            action: "INTERNAL_BETA_MEMBERSHIP_REBOUND",
            resourceType: "MEMBERSHIP",
            resourceId: targetMembership.id,
            metadata: {
              source: "internal-beta-recovery",
              oldUserPreserved: true,
              membershipFieldsPreserved: true,
            },
          },
        });

        return {
          membershipActive: true,
          role: targetMembership.role,
          membershipId: targetMembership.id,
          userId: claimedUser.id,
        };
      });
    } catch (error) {
      if (error instanceof RecoveryNotAppliedError) return null;
      throw error;
    }
  }

  async readOwnerSubjectRebindTarget(input: {
    targetUserId: string;
    targetWorkspaceId: string;
    identity: ValidatedCloudIdentity;
  }): Promise<{
    targetUserId: string;
    currentSubjectHashDigest: string;
    currentIdentityMatchesStoredSubjectHash: boolean;
    currentIdentityHashAssignedToDifferentUser: boolean;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.findUnique({
        where: { id: input.targetWorkspaceId },
        select: { id: true, organizationId: true, active: true, organization: { select: { active: true } } },
      });
      if (!workspace || !workspace.active || !workspace.organization.active) {
        throw new CloudDomainError("OWNER_READBACK_PRECONDITION", "exact target workspace must be active", 409);
      }
      if (workspace.organizationId !== input.identity.organizationId) {
        throw new CloudDomainError("OWNER_READBACK_ORGANIZATION_MISMATCH", "operator identity is outside the target organization", 403);
      }

      const memberships = await tx.membership.findMany({
        where: {
          userId: input.targetUserId,
          workspaceId: input.targetWorkspaceId,
          role: "workspace_owner",
          status: MembershipStatus.ACTIVE,
          workspace: {
            active: true,
            organization: { id: input.identity.organizationId, active: true },
          },
        },
        select: {
          userId: true,
          workspaceId: true,
          user: { select: { id: true, subjectHash: true } },
        },
      });
      if (memberships.length !== 1) {
        throw new CloudDomainError("OWNER_READBACK_PRECONDITION", "exactly one active workspace owner is required", 409);
      }
      const membership = memberships[0];
      if (!membership || membership.user.id !== input.targetUserId || membership.userId !== input.targetUserId || membership.workspaceId !== input.targetWorkspaceId) {
        throw new CloudDomainError("OWNER_READBACK_SCOPE_MISMATCH", "owner readback scope does not match", 409);
      }
      if (typeof membership.user.subjectHash !== "string") {
        throw new CloudDomainError("OWNER_READBACK_PRECONDITION", "owner subject identity is unresolved", 409);
      }

      const derivedCurrentHash = deriveSubjectHash(input.identity.normalizedIssuer, input.identity.subject, this.subjectHashSecret);
      const currentIdentityUser = await tx.user.findUnique({ where: { subjectHash: derivedCurrentHash }, select: { id: true } });
      return {
        targetUserId: input.targetUserId,
        currentSubjectHashDigest: sha256Hex(membership.user.subjectHash),
        currentIdentityMatchesStoredSubjectHash: membership.user.subjectHash === derivedCurrentHash,
        currentIdentityHashAssignedToDifferentUser: currentIdentityUser !== null && currentIdentityUser.id !== input.targetUserId,
      };
    });
  }

  async rebindOwnerSubjectHash(input: {
    operationId: string;
    targetUserId: string;
    targetWorkspaceId: string;
    expectedHashDigest: string;
    identity: ValidatedCloudIdentity;
  }): Promise<{ updated: 1 }> {
    return this.prisma.$transaction(async (tx) => {
      const memberships = await tx.membership.findMany({
        where: {
          userId: input.targetUserId,
          workspaceId: input.targetWorkspaceId,
          role: "workspace_owner",
          status: MembershipStatus.ACTIVE,
          workspace: { active: true, organization: { active: true } },
        },
        select: { id: true, userId: true, workspaceId: true, workspace: { select: { organizationId: true } } },
      });
      if (memberships.length !== 1) {
        throw new CloudDomainError("OWNER_MEMBERSHIP_PRECONDITION", "exactly one active workspace owner membership is required", 409);
      }
      const membership = memberships[0];
      if (membership.userId !== input.targetUserId || membership.workspaceId !== input.targetWorkspaceId) {
        throw new CloudDomainError("OWNER_SCOPE_MISMATCH", "owner target scope does not match", 409);
      }
      if (membership.workspace.organizationId !== input.identity.organizationId) {
        throw new CloudDomainError("OWNER_ORGANIZATION_MISMATCH", "operator identity is outside the target organization", 403);
      }

      const user = await tx.user.findUnique({ where: { id: input.targetUserId }, select: { id: true, subjectHash: true } });
      if (!user || user.id !== membership.userId || typeof user.subjectHash !== "string") {
        throw new CloudDomainError("OWNER_TARGET_NOT_FOUND", "exact owner target was not found", 409);
      }
      if (!sameDigest(sha256Hex(user.subjectHash), input.expectedHashDigest)) {
        throw new CloudDomainError("OWNER_HASH_DIGEST_MISMATCH", "owner subject hash precondition does not match", 409);
      }

      const nextHash = deriveSubjectHash(input.identity.normalizedIssuer, input.identity.subject, this.subjectHashSecret);
      const collision = await tx.user.findUnique({ where: { subjectHash: nextHash }, select: { id: true } });
      if (collision && collision.id !== user.id) {
        throw new CloudDomainError("OWNER_HASH_COLLISION", "derived subject hash is already assigned", 409);
      }

      const updated = await tx.user.updateMany({ where: { id: user.id, subjectHash: user.subjectHash }, data: { subjectHash: nextHash } });
      if (updated.count !== 1) {
        throw new CloudDomainError("OWNER_HASH_COMPARE_AND_SWAP_FAILED", "owner subject hash was concurrently changed", 409);
      }

      await tx.auditEvent.create({
        data: {
          organizationId: membership.workspace.organizationId,
          actorUserId: null,
          action: "OWNER_SUBJECT_HASH_REBOUND",
          resourceType: "USER",
          resourceId: user.id,
          metadata: { operationId: input.operationId, workspaceId: input.targetWorkspaceId, updated: 1 },
        },
      });
      return { updated: 1 };
    });
  }
}
