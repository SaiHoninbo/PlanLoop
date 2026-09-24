import { createHash, timingSafeEqual } from "node:crypto";
import { Prisma, PrismaClient, MembershipStatus } from "@prisma/client";
import { classifySubjectHashMatches, deriveSubjectHash, planSubjectHashRehash } from "../subjectIdentity.js";
import type { ValidatedCloudIdentity } from "../providerBinding.js";
import { CloudDomainError } from "../errors.js";
import {
  type OwnerSubjectReadbackPersistence,
  type OwnerSubjectRebindPersistence,
} from "../ownerSubjectRebindService.js";

export interface MembershipResolution {
  membershipActive: boolean;
  role: string;
  membershipId?: string | null;
  userId?: string | null;
}

export interface MembershipClaimRequest {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
}

/**
 * Exact preservation-first onboarding target.  Unlike the historical
 * internal-beta request above, every durable edge is fixed by the operation;
 * the transaction therefore cannot silently select a different User,
 * Membership, Workspace, or repository.
 */
export interface FirstUserMembershipClaimRequest {
  operationId: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  legacyUserId: string;
  repositoryId: string;
}

export type FirstUserClaimPreflightState = "PASS" | "FAIL" | "NOT_PROVEN";
export type FirstUserClaimPreflightFlag = "YES" | "NO" | "NOT_PROVEN";

/**
 * Redacted, write-free projection of the exact preservation-first claim
 * predicates.  The target ids are server-configured operation values; no
 * provider subject, subject hash, email, token, or secret crosses this
 * boundary.
 */
export interface FirstUserMembershipClaimPreflight {
  schemaVersion: 1;
  scope: "FIRST_USER_MEMBERSHIP_CLAIM_PREFLIGHT";
  target: {
    organizationId: string;
    workspaceId: string;
    membershipId: string;
    legacyUserId: string;
    repositoryId: string;
  };
  targetGraphPreconditions: FirstUserClaimPreflightState;
  providerBinding: FirstUserClaimPreflightState;
  membershipPrecondition: FirstUserClaimPreflightState;
  repositoryPrecondition: FirstUserClaimPreflightState;
  legacyUserPrecondition: FirstUserClaimPreflightState;
  currentIdentityConflict: FirstUserClaimPreflightFlag;
  claimAlreadyCompleted: FirstUserClaimPreflightFlag;
  claimPreflightResult: "ELIGIBLE" | "CONFLICT" | "INELIGIBLE" | "NOT_PROVEN";
  reasonCodes: readonly string[];
  writesPerformed: 0;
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
const PLANLOOP_NATIVE_HUMAN_PROVIDER_ID = "planloop-native-human";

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

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

interface FirstUserClaimPreconditionSnapshot {
  inputValid: boolean;
  subjectHash: string | null;
  targetGraphPreconditions: FirstUserClaimPreflightState;
  providerBinding: FirstUserClaimPreflightState;
  membershipPrecondition: FirstUserClaimPreflightState;
  repositoryPrecondition: FirstUserClaimPreflightState;
  legacyUserPrecondition: FirstUserClaimPreflightState;
  currentIdentityConflict: FirstUserClaimPreflightFlag;
  claimAlreadyCompleted: FirstUserClaimPreflightFlag;
  reasonCodes: string[];
  targetMembership: { id: string; userId: string; workspaceId: string; role: string; status: string } | null;
  existingUser: { id: string; active: boolean } | null;
}

/**
 * Native bearers are already signature-validated by nativeHumanAuthService,
 * but this resolver repeats the structural checks before bypassing the
 * legacy subject-hash compatibility path. This makes User + Membership the
 * exact durable authority for native identity.
 */
function nativePrincipalClaims(identity: ValidatedCloudIdentity): { userId: string; membershipId: string } | null {
  const userId = identity.claims.pl_user;
  const membershipId = identity.claims.pl_membership;
  if (
    identity.providerBindingId !== PLANLOOP_NATIVE_HUMAN_PROVIDER_ID
    || identity.claims.pl_identity_authority !== "PLANLOOP_NATIVE"
    || identity.claims.pl_org !== identity.organizationId
    || !isUuid(userId)
    || !isUuid(membershipId)
    || identity.subject !== `planloop-native-user:${userId}`
  ) return null;
  return { userId, membershipId };
}

export class PrismaMembershipStore implements OwnerSubjectRebindPersistence, OwnerSubjectReadbackPersistence {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly subjectHashSecret: string,
    private readonly previousSubjectHashSecret: string | null = null,
    private readonly rehashAuthorizer: SubjectHashRehashAuthorizer | null = null,
  ) {}

  async resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<MembershipResolution> {
    const native = nativePrincipalClaims(identity);
    if (native) {
      const membership = await (this.prisma as any).membership.findFirst({
        where: {
          id: native.membershipId,
          userId: native.userId,
          workspaceId,
          status: MembershipStatus.ACTIVE,
          user: { active: true },
          workspace: { active: true, organizationId: identity.organizationId, organization: { active: true } },
        },
        select: { id: true, role: true, userId: true },
      });
      if (!membership) return { membershipActive: false, role: "", membershipId: null, userId: native.userId };
      return { membershipActive: true, role: membership.role, membershipId: membership.id, userId: membership.userId };
    }
    const subjectHashIssuer = identity.subjectHashIssuer ?? identity.normalizedIssuer;
    const subjectHashSubject = identity.subjectHashSubject ?? identity.subject;
    const currentHash = deriveSubjectHash(subjectHashIssuer, subjectHashSubject, this.subjectHashSecret);
    const previousHash = this.previousSubjectHashSecret ? deriveSubjectHash(subjectHashIssuer, subjectHashSubject, this.previousSubjectHashSecret) : undefined;
    const users = await this.prisma.user.findMany({ where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] } }, select: { id: true, subjectHash: true } });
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
      const users = await tx.user.findMany({ where: { subjectHash: { in: previousHash ? [currentHash, previousHash] : [currentHash] } }, select: { id: true, subjectHash: true } });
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
      const users = await tx.user.findMany({ where: { subjectHash: { in: [currentHash, previousHash] } }, select: { id: true, subjectHash: true } });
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
      if (!user) throw new CloudDomainError("SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED", "subject hash target user is unresolved", 409);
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

  /**
   * Preservation-first first-user claim.  This intentionally does not reuse
   * the internal-beta header path: the exact operation and all target IDs are
   * checked in the same serializable transaction, and the repository
   * assignment is read as an invariant but never moved or rewritten.
   */
  private async readFirstUserClaimPreconditions(
    tx: any,
    identity: ValidatedCloudIdentity,
    request: FirstUserMembershipClaimRequest,
  ): Promise<FirstUserClaimPreconditionSnapshot> {
    const inputValid = identity.organizationId === request.organizationId
      && Boolean(identity.subject?.trim())
      && isUuid(identity.providerBindingId)
      && isUuid(request.operationId)
      && isUuid(request.organizationId)
      && isUuid(request.workspaceId)
      && isUuid(request.membershipId)
      && isUuid(request.legacyUserId)
      && isUuid(request.repositoryId);
    if (!inputValid) {
      return {
        inputValid: false,
        subjectHash: null,
        targetGraphPreconditions: "FAIL",
        providerBinding: "FAIL",
        membershipPrecondition: "FAIL",
        repositoryPrecondition: "FAIL",
        legacyUserPrecondition: "FAIL",
        currentIdentityConflict: "NOT_PROVEN",
        claimAlreadyCompleted: "NOT_PROVEN",
        reasonCodes: ["CLAIM_INPUT_INVALID"],
        targetMembership: null,
        existingUser: null,
      };
    }

    const subjectHash = deriveSubjectHash(
      identity.subjectHashIssuer ?? identity.normalizedIssuer,
      identity.subjectHashSubject ?? identity.subject,
      this.subjectHashSecret,
    );
    const [workspace, provider, targetMembership, repository, assignment, existingUser, legacyUser] = await Promise.all([
      tx.workspace.findUnique({
        where: { id: request.workspaceId },
        select: { id: true, organizationId: true, active: true, organization: { select: { active: true } } },
      }),
      tx.organizationIdentityProvider.findUnique({
        where: { id: identity.providerBindingId },
        select: { id: true, organizationId: true, normalizedIssuer: true, enabled: true },
      }),
      tx.membership.findUnique({
        where: { id_workspaceId: { id: request.membershipId, workspaceId: request.workspaceId } },
        select: { id: true, userId: true, workspaceId: true, role: true, status: true },
      }),
      tx.logicalRepository.findUnique({
        where: { id: request.repositoryId },
        select: { id: true, organizationId: true, workspaceId: true, status: true },
      }),
      tx.membershipRepositoryAssignment.findUnique({
        where: { membershipId_repositoryId: { membershipId: request.membershipId, repositoryId: request.repositoryId } },
        select: { organizationId: true, workspaceId: true, membershipId: true, repositoryId: true },
      }),
      tx.user.findUnique({ where: { subjectHash }, select: { id: true, active: true } }),
      tx.user.findUnique({ where: { id: request.legacyUserId }, select: { id: true, active: true } }),
    ]);
    const otherActiveMemberships = legacyUser
      ? await tx.membership.count({
        where: { userId: request.legacyUserId, status: MembershipStatus.ACTIVE, id: { not: request.membershipId } },
      })
      : null;

    const targetGraphPreconditions: FirstUserClaimPreflightState = workspace
      && workspace.active
      && workspace.organization.active
      && workspace.organizationId === request.organizationId
      ? "PASS"
      : "FAIL";
    const providerBinding: FirstUserClaimPreflightState = provider
      && provider.enabled
      && provider.organizationId === request.organizationId
      && provider.normalizedIssuer === identity.normalizedIssuer
      ? "PASS"
      : "FAIL";
    const membershipPrecondition: FirstUserClaimPreflightState = targetMembership
      && targetMembership.id === request.membershipId
      && targetMembership.workspaceId === request.workspaceId
      && targetMembership.role === "workspace_owner"
      && targetMembership.status === MembershipStatus.ACTIVE
      && targetMembership.userId === request.legacyUserId
      ? "PASS"
      : "FAIL";
    const repositoryPrecondition: FirstUserClaimPreflightState = repository
      && repository.id === request.repositoryId
      && repository.organizationId === request.organizationId
      && repository.workspaceId === request.workspaceId
      && repository.status === "ACTIVE"
      && assignment
      && assignment.organizationId === request.organizationId
      && assignment.workspaceId === request.workspaceId
      && assignment.membershipId === request.membershipId
      && assignment.repositoryId === request.repositoryId
      ? "PASS"
      : "FAIL";
    const legacyUserPrecondition: FirstUserClaimPreflightState = legacyUser
      && legacyUser.id === request.legacyUserId
      && legacyUser.active
      && membershipPrecondition === "PASS"
      && otherActiveMemberships === 0
      ? "PASS"
      : "FAIL";
    const claimAlreadyCompleted: FirstUserClaimPreflightFlag = existingUser
      && existingUser.active
      && targetMembership?.userId === existingUser.id
      && targetMembership.role === "workspace_owner"
      && targetMembership.status === MembershipStatus.ACTIVE
      ? "YES"
      : existingUser ? "NO" : "NO";
    const currentIdentityConflict: FirstUserClaimPreflightFlag = existingUser
      ? claimAlreadyCompleted === "YES" ? "NO" : "YES"
      : "NO";
    const reasonCodes: string[] = [];
    if (targetGraphPreconditions !== "PASS") reasonCodes.push("TARGET_GRAPH_PRECONDITION_FAILED");
    if (providerBinding !== "PASS") reasonCodes.push("PROVIDER_BINDING_PRECONDITION_FAILED");
    if (membershipPrecondition !== "PASS") reasonCodes.push("MEMBERSHIP_PRECONDITION_FAILED");
    if (repositoryPrecondition !== "PASS") reasonCodes.push("REPOSITORY_PRECONDITION_FAILED");
    if (legacyUserPrecondition !== "PASS") reasonCodes.push("LEGACY_USER_PRECONDITION_FAILED");
    if (currentIdentityConflict === "YES") reasonCodes.push("CURRENT_IDENTITY_SUBJECT_HASH_CONFLICT");
    if (claimAlreadyCompleted === "YES") reasonCodes.push("CLAIM_ALREADY_COMPLETED");
    return {
      inputValid: true,
      subjectHash,
      targetGraphPreconditions,
      providerBinding,
      membershipPrecondition,
      repositoryPrecondition,
      legacyUserPrecondition,
      currentIdentityConflict,
      claimAlreadyCompleted,
      reasonCodes,
      targetMembership,
      existingUser,
    };
  }

  /**
   * Read-only preservation-first claim preflight.  It uses the same exact
   * predicates as the writer, but never creates a User, updates Membership,
   * moves a Repository, or appends an AuditEvent.
   */
  async readFirstUserMembershipClaimPreflight(
    identity: ValidatedCloudIdentity,
    request: FirstUserMembershipClaimRequest,
  ): Promise<FirstUserMembershipClaimPreflight> {
    const snapshot = await this.prisma.$transaction((tx) => this.readFirstUserClaimPreconditions(tx, identity, request));
    const allTargetPredicatesPass = [
      snapshot.targetGraphPreconditions,
      snapshot.providerBinding,
      snapshot.membershipPrecondition,
      snapshot.repositoryPrecondition,
      snapshot.legacyUserPrecondition,
    ].every((state) => state === "PASS");
    const claimPreflightResult: FirstUserMembershipClaimPreflight["claimPreflightResult"] = snapshot.currentIdentityConflict === "YES"
      ? "CONFLICT"
      : snapshot.claimAlreadyCompleted === "YES"
        ? "INELIGIBLE"
        : allTargetPredicatesPass
          ? "ELIGIBLE"
          : "INELIGIBLE";
    return {
      schemaVersion: 1,
      scope: "FIRST_USER_MEMBERSHIP_CLAIM_PREFLIGHT",
      target: {
        organizationId: request.organizationId,
        workspaceId: request.workspaceId,
        membershipId: request.membershipId,
        legacyUserId: request.legacyUserId,
        repositoryId: request.repositoryId,
      },
      targetGraphPreconditions: snapshot.targetGraphPreconditions,
      providerBinding: snapshot.providerBinding,
      membershipPrecondition: snapshot.membershipPrecondition,
      repositoryPrecondition: snapshot.repositoryPrecondition,
      legacyUserPrecondition: snapshot.legacyUserPrecondition,
      currentIdentityConflict: snapshot.currentIdentityConflict,
      claimAlreadyCompleted: snapshot.claimAlreadyCompleted,
      claimPreflightResult,
      reasonCodes: [...new Set(snapshot.reasonCodes)],
      writesPerformed: 0,
    };
  }

  async claimExistingMembershipForFirstUser(
    identity: ValidatedCloudIdentity,
    request: FirstUserMembershipClaimRequest,
  ): Promise<MembershipResolution | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const snapshot = await this.readFirstUserClaimPreconditions(tx, identity, request);
        if (!snapshot.inputValid || snapshot.targetGraphPreconditions !== "PASS" || snapshot.providerBinding !== "PASS" || snapshot.membershipPrecondition !== "PASS" || snapshot.repositoryPrecondition !== "PASS" || snapshot.legacyUserPrecondition !== "PASS") return null;
        const targetMembership = snapshot.targetMembership;
        const existingUser = snapshot.existingUser;
        const subjectHash = snapshot.subjectHash;
        if (!targetMembership || !subjectHash) return null;
        if (existingUser) {
          // A retry after a committed claim is a safe no-op only when the
          // exact Membership already points at the same canonical User.
          if (existingUser.active && targetMembership.userId === existingUser.id && targetMembership.role === "workspace_owner" && targetMembership.status === MembershipStatus.ACTIVE) {
            return { membershipActive: true, role: targetMembership.role, membershipId: targetMembership.id, userId: targetMembership.userId };
          }
          return null;
        }

        const legacyUser = await tx.user.findUnique({ where: { id: request.legacyUserId }, select: { id: true, active: true } });
        if (!legacyUser?.active || targetMembership.userId !== request.legacyUserId) return null;

        const otherActiveMemberships = await tx.membership.count({
          where: { userId: request.legacyUserId, status: MembershipStatus.ACTIVE, id: { not: request.membershipId } },
        });
        if (otherActiveMemberships !== 0) return null;

        const claimedUser = await tx.user.create({ data: { subjectHash }, select: { id: true } });
        const updated = await tx.membership.updateMany({
          where: {
            id: request.membershipId,
            workspaceId: request.workspaceId,
            userId: request.legacyUserId,
            role: "workspace_owner",
            status: MembershipStatus.ACTIVE,
          },
          data: { userId: claimedUser.id },
        });
        if (updated.count !== 1) throw new RecoveryNotAppliedError("first-user claim target changed during transaction");

        await tx.auditEvent.create({
          data: {
            organizationId: request.organizationId,
            actorUserId: claimedUser.id,
            action: "FIRST_USER_MEMBERSHIP_CLAIMED",
            resourceType: "MEMBERSHIP",
            resourceId: request.membershipId,
            metadata: {
              source: "preservation-first-human-claim",
              operationId: request.operationId,
              organizationId: request.organizationId,
              workspaceId: request.workspaceId,
              membershipId: request.membershipId,
              legacyUserId: request.legacyUserId,
              repositoryId: request.repositoryId,
              legacyUserPreserved: true,
              membershipFieldsPreserved: true,
              repositoryPreserved: true,
              rowsDeleted: 0,
            },
          },
        });

        return { membershipActive: true, role: targetMembership.role, membershipId: targetMembership.id, userId: claimedUser.id };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof RecoveryNotAppliedError) return null;
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) return null;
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
      if (!user || user.id !== membership.userId) {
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
