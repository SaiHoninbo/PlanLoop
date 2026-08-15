import { createHash, timingSafeEqual } from "node:crypto";
import { PrismaClient, MembershipStatus } from "@prisma/client";
import { deriveSubjectHash } from "../subjectIdentity.js";
import type { ValidatedCloudIdentity } from "../providerBinding.js";
import { CloudDomainError } from "../errors.js";
import {
  OWNER_SUBJECT_READBACK_ORGANIZATION_SLUG,
  OWNER_SUBJECT_READBACK_WORKSPACE_SLUG,
  type OwnerSubjectReadbackPersistence,
  type OwnerSubjectRebindPersistence,
} from "../ownerSubjectRebindService.js";

export interface MembershipResolution {
  membershipActive: boolean;
  role: string;
  membershipId?: string | null;
  userId?: string | null;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sameDigest(actualDigest: string, expectedDigest: string): boolean {
  const actual = Buffer.from(actualDigest, "hex");
  const expected = Buffer.from(expectedDigest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export class PrismaMembershipStore implements OwnerSubjectRebindPersistence, OwnerSubjectReadbackPersistence {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly subjectHashSecret: string,
  ) {}

  async resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<MembershipResolution> {
    const subjectHash = deriveSubjectHash(identity.normalizedIssuer, identity.subject, this.subjectHashSecret);
    const user = await this.prisma.user.findUnique({ where: { subjectHash } });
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

  async readOwnerSubjectRebindTarget(input: { identity: ValidatedCloudIdentity }): Promise<{ targetUserId: string; currentSubjectHashDigest: string }> {
    return this.prisma.$transaction(async (tx) => {
      const memberships = await tx.membership.findMany({
        where: {
          role: "workspace_owner",
          status: MembershipStatus.ACTIVE,
          workspace: {
            slug: OWNER_SUBJECT_READBACK_WORKSPACE_SLUG,
            active: true,
            organization: { slug: OWNER_SUBJECT_READBACK_ORGANIZATION_SLUG, active: true },
          },
        },
        select: {
          userId: true,
          workspaceId: true,
          user: { select: { id: true, subjectHash: true } },
          workspace: { select: { id: true, organizationId: true } },
        },
      });
      if (memberships.length !== 1) {
        throw new CloudDomainError("OWNER_READBACK_PRECONDITION", "exactly one active workspace owner is required", 409);
      }
      const membership = memberships[0];
      if (!membership || membership.user.id !== membership.userId || membership.workspace.id !== membership.workspaceId) {
        throw new CloudDomainError("OWNER_READBACK_SCOPE_MISMATCH", "owner readback scope does not match", 409);
      }
      if (membership.workspace.organizationId !== input.identity.organizationId) {
        throw new CloudDomainError("OWNER_READBACK_ORGANIZATION_MISMATCH", "operator identity is outside the target organization", 403);
      }
      return {
        targetUserId: membership.user.id,
        currentSubjectHashDigest: sha256Hex(membership.user.subjectHash),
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
