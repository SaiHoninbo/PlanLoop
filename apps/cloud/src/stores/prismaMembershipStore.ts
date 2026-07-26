import { createHash, timingSafeEqual } from "node:crypto";
import { PrismaClient, MembershipStatus } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { deriveSubjectHash } from "../subjectIdentity.js";
import type { ValidatedCloudIdentity } from "../providerBinding.js";
import { CloudDomainError } from "../errors.js";
import type { OwnerSubjectRebindPersistence } from "../ownerSubjectRebindService.js";

export interface MembershipResolution {
  membershipActive: boolean;
  role: string;
  membershipId?: string | null;
  userId?: string | null;
}

interface OwnerSubjectRebindReservationMetadata {
  status: "PREPARED" | "COMMITTED";
  workspaceId: string;
  membershipId: string;
  providerBindingId: string;
  currentSubjectHashDigest: string;
  proposedSubjectHashDigest: string;
  targetOrganizationSlug: string;
  targetWorkspaceSlug: string;
  expiresAt: string;
  consumedAt?: string;
}

const PREPARED_ACTION = "OWNER_SUBJECT_REBIND_PREPARED";
const COMMITTED_ACTION = "OWNER_SUBJECT_REBIND_COMMITTED";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sameDigest(actualDigest: string, expectedDigest: string): boolean {
  const actual = Buffer.from(actualDigest, "hex");
  const expected = Buffer.from(expectedDigest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function readReservationMetadata(value: unknown): OwnerSubjectRebindReservationMetadata | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const metadata = value as Record<string, unknown>;
  const fields = [
    "status",
    "workspaceId",
    "membershipId",
    "providerBindingId",
    "currentSubjectHashDigest",
    "proposedSubjectHashDigest",
    "targetOrganizationSlug",
    "targetWorkspaceSlug",
    "expiresAt",
  ];
  if (fields.some((field) => typeof metadata[field] !== "string")) return null;
  if (metadata.status !== "PREPARED" && metadata.status !== "COMMITTED") return null;
  return {
    status: metadata.status,
    workspaceId: metadata.workspaceId as string,
    membershipId: metadata.membershipId as string,
    providerBindingId: metadata.providerBindingId as string,
    currentSubjectHashDigest: metadata.currentSubjectHashDigest as string,
    proposedSubjectHashDigest: metadata.proposedSubjectHashDigest as string,
    targetOrganizationSlug: metadata.targetOrganizationSlug as string,
    targetWorkspaceSlug: metadata.targetWorkspaceSlug as string,
    expiresAt: metadata.expiresAt as string,
    ...(typeof metadata.consumedAt === "string" ? { consumedAt: metadata.consumedAt } : {}),
  };
}

export class PrismaMembershipStore implements OwnerSubjectRebindPersistence {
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

  private async resolveOwnerTarget(tx: Prisma.TransactionClient, input: {
    targetOrganizationSlug: string;
    targetWorkspaceSlug: string;
    identity: ValidatedCloudIdentity;
  }) {
    const organization = await tx.organization.findUnique({ where: { slug: input.targetOrganizationSlug } });
    if (!organization || !organization.active) {
      throw new CloudDomainError("OWNER_ORGANIZATION_NOT_FOUND", "target organization was not found", 409);
    }
    if (organization.id !== input.identity.organizationId) {
      throw new CloudDomainError("OWNER_ORGANIZATION_MISMATCH", "operator identity is outside the target organization", 403);
    }
    const workspace = await tx.workspace.findUnique({ where: { organizationId_slug: { organizationId: organization.id, slug: input.targetWorkspaceSlug } } });
    if (!workspace || !workspace.active) {
      throw new CloudDomainError("OWNER_WORKSPACE_NOT_FOUND", "target workspace was not found", 409);
    }
    const memberships = await tx.membership.findMany({
      where: {
        workspaceId: workspace.id,
        role: "workspace_owner",
        status: MembershipStatus.ACTIVE,
        workspace: { active: true, organizationId: organization.id, organization: { active: true } },
      },
      select: { id: true, userId: true, workspaceId: true, user: { select: { id: true, subjectHash: true } } },
    });
    if (memberships.length !== 1) {
      throw new CloudDomainError("OWNER_MEMBERSHIP_PRECONDITION", "exactly one active workspace owner membership is required", 409);
    }
    const membership = memberships[0];
    if (membership.userId !== membership.user.id || membership.workspaceId !== workspace.id) {
      throw new CloudDomainError("OWNER_TARGET_NOT_FOUND", "exact owner target was not found", 409);
    }
    return { organization, workspace, membership };
  }

  async prepareOwnerSubjectRebind(input: {
    operationId: string;
    targetOrganizationSlug: string;
    targetWorkspaceSlug: string;
    reservationTtlSeconds: number;
    identity: ValidatedCloudIdentity;
  }): Promise<{ prepared: 1 }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "AuditEvent" WHERE "id" = ${input.operationId}::uuid FOR UPDATE`;
      const existing = await tx.auditEvent.findUnique({ where: { id: input.operationId } });
      if (existing) throw new CloudDomainError("OPERATION_ALREADY_PREPARED", "operator operation has already been prepared", 409);

      const { organization, workspace, membership } = await this.resolveOwnerTarget(tx, input);
      const currentSubjectHashDigest = sha256Hex(membership.user.subjectHash);
      const proposedSubjectHash = deriveSubjectHash(input.identity.normalizedIssuer, input.identity.subject, this.subjectHashSecret);
      const proposedSubjectHashDigest = sha256Hex(proposedSubjectHash);
      const collision = await tx.user.findUnique({ where: { subjectHash: proposedSubjectHash }, select: { id: true } });
      if (collision && collision.id !== membership.user.id) {
        throw new CloudDomainError("OWNER_HASH_COLLISION", "derived subject hash is already assigned", 409);
      }

      const expiresAt = new Date(Date.now() + input.reservationTtlSeconds * 1_000).toISOString();
      const metadata: OwnerSubjectRebindReservationMetadata = {
        status: "PREPARED",
        workspaceId: workspace.id,
        membershipId: membership.id,
        providerBindingId: input.identity.providerBindingId,
        currentSubjectHashDigest,
        proposedSubjectHashDigest,
        targetOrganizationSlug: input.targetOrganizationSlug,
        targetWorkspaceSlug: input.targetWorkspaceSlug,
        expiresAt,
      };
      try {
        await tx.auditEvent.create({
          data: {
            id: input.operationId,
            organizationId: organization.id,
            actorUserId: null,
            action: PREPARED_ACTION,
            resourceType: "USER",
            resourceId: membership.user.id,
            metadata: metadata as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new CloudDomainError("OPERATION_ALREADY_PREPARED", "operator operation has already been prepared", 409);
        throw error;
      }
      return { prepared: 1 };
    });
  }

  async commitOwnerSubjectRebind(input: {
    operationId: string;
    targetOrganizationSlug: string;
    targetWorkspaceSlug: string;
    identity: ValidatedCloudIdentity;
  }): Promise<{ updated: 1 }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "AuditEvent" WHERE "id" = ${input.operationId}::uuid FOR UPDATE`;
      const reservation = await tx.auditEvent.findUnique({ where: { id: input.operationId } });
      if (!reservation || reservation.action !== PREPARED_ACTION || reservation.resourceType !== "USER" || !reservation.resourceId) {
        throw new CloudDomainError("OPERATION_NOT_PREPARED", "operator operation has not been prepared", 409);
      }
      const metadata = readReservationMetadata(reservation.metadata);
      if (!metadata) throw new CloudDomainError("OPERATION_RESERVATION_INVALID", "operator operation reservation is invalid", 409);
      if (metadata.status === "COMMITTED" || metadata.consumedAt) {
        throw new CloudDomainError("OPERATION_ALREADY_CONSUMED", "operator operation has already been consumed", 409);
      }
      if (metadata.targetOrganizationSlug !== input.targetOrganizationSlug || metadata.targetWorkspaceSlug !== input.targetWorkspaceSlug) {
        throw new CloudDomainError("OPERATION_TARGET_CHANGED", "operator operation target has changed", 409);
      }
      if (Date.parse(metadata.expiresAt) <= Date.now()) {
        throw new CloudDomainError("OPERATION_EXPIRED", "operator operation reservation has expired", 409);
      }

      const proposedSubjectHash = deriveSubjectHash(input.identity.normalizedIssuer, input.identity.subject, this.subjectHashSecret);
      if (input.identity.providerBindingId !== metadata.providerBindingId || !sameDigest(sha256Hex(proposedSubjectHash), metadata.proposedSubjectHashDigest)) {
        throw new CloudDomainError("OPERATION_IDENTITY_MISMATCH", "operator operation identity does not match the reservation", 403);
      }

      const { organization, workspace, membership } = await this.resolveOwnerTarget(tx, input);
      if (organization.id !== reservation.organizationId || workspace.id !== metadata.workspaceId || membership.id !== metadata.membershipId || membership.user.id !== reservation.resourceId) {
        throw new CloudDomainError("OPERATION_TARGET_CHANGED", "operator operation target has changed", 409);
      }

      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${reservation.resourceId}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: reservation.resourceId }, select: { id: true, subjectHash: true } });
      if (!user || user.id !== membership.user.id) throw new CloudDomainError("OWNER_TARGET_NOT_FOUND", "exact owner target was not found", 409);
      if (!sameDigest(sha256Hex(user.subjectHash), metadata.currentSubjectHashDigest)) {
        throw new CloudDomainError("OWNER_HASH_PRECONDITION_CHANGED", "owner subject hash precondition changed", 409);
      }
      const collision = await tx.user.findUnique({ where: { subjectHash: proposedSubjectHash }, select: { id: true } });
      if (collision && collision.id !== user.id) {
        throw new CloudDomainError("OWNER_HASH_COLLISION", "derived subject hash is already assigned", 409);
      }

      const updated = await tx.user.updateMany({ where: { id: user.id, subjectHash: user.subjectHash }, data: { subjectHash: proposedSubjectHash } });
      if (updated.count !== 1) {
        throw new CloudDomainError("OWNER_HASH_COMPARE_AND_SWAP_FAILED", "owner subject hash was concurrently changed", 409);
      }

      const committedAt = new Date().toISOString();
      await tx.auditEvent.update({ where: { id: input.operationId }, data: { metadata: { ...metadata, status: "COMMITTED", consumedAt: committedAt } as unknown as Prisma.InputJsonValue } });
      await tx.auditEvent.create({
        data: {
          organizationId: organization.id,
          actorUserId: null,
          action: COMMITTED_ACTION,
          resourceType: "USER",
          resourceId: user.id,
          metadata: { operationId: input.operationId, workspaceId: workspace.id, status: "COMMITTED" },
        },
      });
      return { updated: 1 };
    });
  }
}
