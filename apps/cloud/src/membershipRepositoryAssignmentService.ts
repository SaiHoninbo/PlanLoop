import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;

const AUTHORITY_ROLES = ["workspace_owner", "workspace_admin"] as const;

export interface AssignRepositoryToMembershipInput {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  repositoryId: string;
  actorUserId: string;
}

export interface MembershipRepositoryAssignmentReadback {
  assignmentId: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  repositoryId: string;
  createdAt: string;
  updatedAt: string;
  created: boolean;
}

function readback(row: any, created: boolean): MembershipRepositoryAssignmentReadback {
  if (!row || typeof row.id !== "string" || !(row.createdAt instanceof Date) || !(row.updatedAt instanceof Date)) {
    throw new CloudDomainError("REPOSITORY_ASSIGNMENT_READBACK_INVALID", "repository assignment authority readback is invalid", 503);
  }
  return {
    assignmentId: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    membershipId: row.membershipId,
    repositoryId: row.repositoryId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    created,
  };
}

function retryable(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
  return code === "P2002" || code === "P2034";
}

/**
 * Grants one existing active repository to one existing active membership.
 * The grant is intentionally separate from device-local declaration and never
 * creates execution authority. All scope and role checks happen in the same
 * serializable transaction as the idempotent assignment and audit event.
 */
export async function assignRepositoryToMembership(
  prisma: PrismaClient,
  input: AssignRepositoryToMembershipInput,
): Promise<MembershipRepositoryAssignmentReadback> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await (prisma as Db).$transaction(async (tx: any) => {
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${input.organizationId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${input.workspaceId}::uuid AND "organizationId" = ${input.organizationId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${input.membershipId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "LogicalRepository" WHERE "id" = ${input.repositoryId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;

        const organization = await tx.organization.findUnique({ where: { id: input.organizationId }, select: { id: true, active: true } });
        if (!organization || organization.id !== input.organizationId || !organization.active) {
          throw new CloudDomainError("ORGANIZATION_AUTHORITY_INVALID", "organization authority is not active", 403);
        }

        const workspace = await tx.workspace.findUnique({
          where: { id: input.workspaceId },
          select: { id: true, organizationId: true, active: true, organization: { select: { active: true } } },
        });
        if (!workspace || workspace.id !== input.workspaceId || workspace.organizationId !== input.organizationId || !workspace.active || !workspace.organization.active) {
          throw new CloudDomainError("WORKSPACE_AUTHORITY_INVALID", "workspace authority is outside the organization or inactive", 403);
        }

        const actor = await tx.membership.findFirst({
          where: {
            userId: input.actorUserId,
            workspaceId: input.workspaceId,
            status: "ACTIVE",
            role: { in: [...AUTHORITY_ROLES] },
            workspace: { active: true, organizationId: input.organizationId, organization: { active: true } },
          },
          select: { id: true, userId: true, workspaceId: true, role: true, status: true },
        });
        if (!actor || actor.userId !== input.actorUserId || actor.workspaceId !== input.workspaceId || !AUTHORITY_ROLES.includes(actor.role as (typeof AUTHORITY_ROLES)[number])) {
          throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
        }

        const targetMembership = await tx.membership.findUnique({
          where: { id_workspaceId: { id: input.membershipId, workspaceId: input.workspaceId } },
          select: { id: true, workspaceId: true, status: true, userId: true },
        });
        if (!targetMembership || targetMembership.workspaceId !== input.workspaceId || targetMembership.status !== "ACTIVE") {
          throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "target membership is not active in the requested workspace", 403);
        }

        const repository = await tx.logicalRepository.findUnique({
          where: { id: input.repositoryId },
          select: { id: true, organizationId: true, workspaceId: true, status: true },
        });
        if (!repository || repository.id !== input.repositoryId || repository.organizationId !== input.organizationId || repository.workspaceId !== input.workspaceId || repository.status !== "ACTIVE") {
          throw new CloudDomainError("REPOSITORY_AUTHORITY_INVALID", "repository is not active in the requested organization and workspace", 403);
        }

        const existing = await tx.membershipRepositoryAssignment.findUnique({
          where: { membershipId_repositoryId: { membershipId: input.membershipId, repositoryId: input.repositoryId } },
        });
        if (existing) {
          if (existing.organizationId !== input.organizationId || existing.workspaceId !== input.workspaceId || existing.membershipId !== input.membershipId || existing.repositoryId !== input.repositoryId) {
            throw new CloudDomainError("REPOSITORY_ASSIGNMENT_SCOPE_MISMATCH", "existing repository assignment is outside the requested scope", 409);
          }
          return readback(existing, false);
        }

        const assignment = await tx.membershipRepositoryAssignment.create({
          data: {
            id: randomUUID(),
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            membershipId: input.membershipId,
            repositoryId: input.repositoryId,
          },
        });
        await tx.auditEvent.create({
          data: {
            id: randomUUID(),
            organizationId: input.organizationId,
            actorUserId: actor.userId,
            action: "MEMBERSHIP_REPOSITORY_ASSIGNMENT_GRANTED",
            resourceType: "MEMBERSHIP_REPOSITORY_ASSIGNMENT",
            resourceId: assignment.id,
            metadata: {
              workspaceId: input.workspaceId,
              membershipId: input.membershipId,
              repositoryId: input.repositoryId,
              actorMembershipId: actor.id,
              actorRole: actor.role,
            },
          },
        });
        return readback(assignment, true);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (!retryable(error) || attempt === 2) throw error;
    }
  }
  throw new CloudDomainError("REPOSITORY_ASSIGNMENT_UNAVAILABLE", "repository assignment could not be persisted", 503);
}
