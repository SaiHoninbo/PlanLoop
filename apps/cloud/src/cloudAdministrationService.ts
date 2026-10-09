import { Prisma, type PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;

const ADMIN_ROLES = new Set(["workspace_owner", "workspace_admin"]);
const ASSIGNABLE_ROLES = new Set(["workspace_owner", "workspace_admin", "workspace_member"]);
const ASSIGNABLE_STATUSES = new Set(["ACTIVE", "SUSPENDED", "REVOKED"]);
const READ_LIMIT = 101;

export interface CloudAdministrationActor {
  organizationId: string;
  userId: string;
  membershipId: string;
  role: string;
}

export interface CloudAdministrationOverview {
  account: { userId: string; email: string | null; active: boolean };
  workspace: { id: string; organizationId: string; organizationSlug: string; organizationName: string; slug: string; name: string };
  actor: { membershipId: string; role: string; status: string };
  members: readonly {
    membershipId: string;
    userId: string;
    email: string | null;
    userActive: boolean;
    status: string;
    role: string;
    createdAt: string;
  }[];
  repositories: readonly {
    id: string;
    name: string;
    logicalKey: string;
    status: string;
    remoteIdentity: string | null;
    defaultBranch: string | null;
    assignedMembershipIds: readonly string[];
  }[];
  devices: readonly {
    id: string;
    status: string;
    membershipId: string | null;
    memberEmail: string | null;
    lastHeartbeatAt: string | null;
    leaseExpiresAt: string | null;
    revokedAt: string | null;
  }[];
  sessions: readonly {
    id: string;
    status: string;
    deviceId: string;
    membershipId: string | null;
    repositoryId: string | null;
    repositoryName: string | null;
    activeGoalRef: string | null;
    authorityRevision: number;
    createdAt: string;
    closedAt: string | null;
  }[];
  truncated: { members: boolean; repositories: boolean; devices: boolean; sessions: boolean };
}

function asIso(value: unknown): string | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
}

export function assertAdminActor(actor: CloudAdministrationActor): void {
  if (!actor.organizationId || !actor.userId || !actor.membershipId || !ADMIN_ROLES.has(actor.role)) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
  }
}

export async function readCloudAdministrationOverview(
  prisma: PrismaClient,
  input: { actor: CloudAdministrationActor; workspaceId: string; identityEmail?: string | null },
): Promise<CloudAdministrationOverview> {
  assertAdminActor(input.actor);
  const db = prisma as Db;
  const workspace = await db.workspace.findFirst({
    where: { id: input.workspaceId, organizationId: input.actor.organizationId, active: true, organization: { active: true } },
    select: { id: true, organizationId: true, slug: true, displayName: true, organization: { select: { slug: true, displayName: true } } },
  });
  if (!workspace) throw new CloudDomainError("WORKSPACE_NOT_FOUND", "workspace was not found", 404);

  const actorMembership = await db.membership.findFirst({
    where: { id: input.actor.membershipId, userId: input.actor.userId, workspaceId: workspace.id, status: "ACTIVE", user: { active: true } },
    select: { id: true, role: true, status: true, user: { select: { id: true, active: true, emailNormalized: true } } },
  });
  if (!actorMembership || !ADMIN_ROLES.has(actorMembership.role)) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
  }

  const [members, repositories, devices, sessions] = await Promise.all([
    db.membership.findMany({
      where: { workspaceId: workspace.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: READ_LIMIT,
      select: { id: true, userId: true, role: true, status: true, createdAt: true, user: { select: { emailNormalized: true, active: true } } },
    }),
    db.logicalRepository.findMany({
      where: { organizationId: workspace.organizationId, workspaceId: workspace.id },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
      take: READ_LIMIT,
      select: { id: true, displayName: true, logicalKey: true, status: true, normalizedRemoteIdentity: true, defaultBranch: true, membershipAssignments: { select: { membershipId: true } } },
    }),
    db.device.findMany({
      where: { organizationId: workspace.organizationId, workspaceId: workspace.id },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: READ_LIMIT,
      select: { id: true, status: true, membershipId: true, lastHeartbeatAt: true, desktopLeaseExpiresAt: true, revokedAt: true, membership: { select: { user: { select: { emailNormalized: true } } } } },
    }),
    db.controlSession.findMany({
      where: { organizationId: workspace.organizationId, workspaceId: workspace.id },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: READ_LIMIT,
      select: { id: true, status: true, deviceId: true, membershipId: true, repositoryId: true, activeGoalRef: true, authorityRevision: true, createdAt: true, closedAt: true, repository: { select: { displayName: true } } },
    }),
  ]);

  const identityEmail = typeof input.identityEmail === "string" && input.identityEmail.includes("@") ? input.identityEmail : null;
  const accountEmail = actorMembership.user.emailNormalized ?? (actorMembership.user.id === input.actor.userId ? identityEmail : null);
  return {
    account: { userId: actorMembership.user.id, email: accountEmail, active: actorMembership.user.active },
    workspace: {
      id: workspace.id,
      organizationId: workspace.organizationId,
      organizationSlug: workspace.organization.slug,
      organizationName: workspace.organization.displayName,
      slug: workspace.slug,
      name: workspace.displayName,
    },
    actor: { membershipId: actorMembership.id, role: actorMembership.role, status: actorMembership.status },
    members: members.slice(0, READ_LIMIT - 1).map((row: any) => ({
      membershipId: row.id,
      userId: row.userId,
      email: row.user.emailNormalized ?? null,
      userActive: row.user.active,
      status: row.status,
      role: row.role,
      createdAt: asIso(row.createdAt) ?? "",
    })),
    repositories: repositories.slice(0, READ_LIMIT - 1).map((row: any) => ({
      id: row.id,
      name: row.displayName,
      logicalKey: row.logicalKey,
      status: row.status,
      remoteIdentity: row.normalizedRemoteIdentity,
      defaultBranch: row.defaultBranch,
      assignedMembershipIds: row.membershipAssignments.map((assignment: any) => assignment.membershipId),
    })),
    devices: devices.slice(0, READ_LIMIT - 1).map((row: any) => ({
      id: row.id,
      status: row.status,
      membershipId: row.membershipId,
      memberEmail: row.membership?.user?.emailNormalized ?? null,
      lastHeartbeatAt: asIso(row.lastHeartbeatAt),
      leaseExpiresAt: asIso(row.desktopLeaseExpiresAt),
      revokedAt: asIso(row.revokedAt),
    })),
    sessions: sessions.slice(0, READ_LIMIT - 1).map((row: any) => ({
      id: row.id,
      status: row.status,
      deviceId: row.deviceId,
      membershipId: row.membershipId,
      repositoryId: row.repositoryId,
      repositoryName: row.repository?.displayName ?? null,
      activeGoalRef: row.activeGoalRef,
      authorityRevision: row.authorityRevision,
      createdAt: asIso(row.createdAt) ?? "",
      closedAt: asIso(row.closedAt),
    })),
    truncated: { members: members.length === READ_LIMIT, repositories: repositories.length === READ_LIMIT, devices: devices.length === READ_LIMIT, sessions: sessions.length === READ_LIMIT },
  };
}

export async function updateCloudWorkspaceMembership(
  prisma: PrismaClient,
  input: CloudAdministrationActor & { workspaceId: string; targetMembershipId: string; requestedRole: string; status: string },
): Promise<{ membershipId: string; role: string; status: string }> {
  assertAdminActor(input);
  if (!ASSIGNABLE_ROLES.has(input.requestedRole) || !ASSIGNABLE_STATUSES.has(input.status)) {
    throw new CloudDomainError("MEMBERSHIP_ADMIN_REQUEST_INVALID", "membership role or status is invalid", 400);
  }
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    const [actor, target, workspace] = await Promise.all([
      tx.membership.findFirst({ where: { id: input.membershipId, userId: input.userId, workspaceId: input.workspaceId, status: "ACTIVE", user: { active: true } }, select: { id: true, role: true } }),
      tx.membership.findFirst({ where: { id: input.targetMembershipId, workspaceId: input.workspaceId }, select: { id: true, userId: true, role: true, status: true, user: { select: { active: true } } } }),
      tx.workspace.findFirst({ where: { id: input.workspaceId, organizationId: input.organizationId, active: true, organization: { active: true } }, select: { id: true } }),
    ]);
    if (!workspace) throw new CloudDomainError("WORKSPACE_NOT_FOUND", "workspace was not found", 404);
    if (!actor || !ADMIN_ROLES.has(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
    if (!target) throw new CloudDomainError("MEMBERSHIP_NOT_FOUND", "membership was not found", 404);
    if (input.status === "ACTIVE" && !target.user.active) {
      throw new CloudDomainError("USER_INACTIVE", "an inactive Cloud user cannot hold an active workspace membership", 409);
    }
    if (target.status === "REVOKED" && input.status === "ACTIVE") {
      throw new CloudDomainError("REVOKED_MEMBERSHIP_REACTIVATION_FORBIDDEN", "a revoked membership cannot be reactivated; use the approved membership recovery flow", 409);
    }
    if (target.id === actor.id) throw new CloudDomainError("SELF_MEMBERSHIP_CHANGE_FORBIDDEN", "an administrator cannot change their own membership", 403);
    if (actor.role === "workspace_admin" && (target.role === "workspace_owner" || input.requestedRole === "workspace_owner")) {
      throw new CloudDomainError("OWNER_ROLE_REQUIRES_OWNER", "only a workspace owner can grant or change owner authority", 403);
    }
    if (target.role === "workspace_owner" && (input.requestedRole !== "workspace_owner" || input.status !== "ACTIVE")) {
      const otherOwners = await tx.membership.count({ where: { workspaceId: input.workspaceId, role: "workspace_owner", status: "ACTIVE", id: { not: target.id } } });
      if (otherOwners === 0) throw new CloudDomainError("LAST_ACTIVE_OWNER_REQUIRED", "a workspace must retain at least one active owner", 409);
    }
    const updated = await tx.membership.update({ where: { id: target.id }, data: { role: input.requestedRole, status: input.status }, select: { id: true, role: true, status: true } });
    await tx.auditEvent.create({ data: {
      organizationId: input.organizationId,
      actorUserId: input.userId,
      action: "WORKSPACE_MEMBERSHIP_ADMIN_UPDATED",
      resourceType: "MEMBERSHIP",
      resourceId: target.id,
      metadata: { workspaceId: input.workspaceId, previousRole: target.role, nextRole: updated.role, previousStatus: target.status, nextStatus: updated.status },
    } });
    return { membershipId: updated.id, role: updated.role, status: updated.status };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function setCloudRepositoryMembershipAuthority(
  prisma: PrismaClient,
  input: CloudAdministrationActor & { workspaceId: string; targetMembershipId: string; repositoryId: string; assigned: boolean },
): Promise<{ membershipId: string; repositoryId: string; assigned: boolean }> {
  assertAdminActor(input);
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    const [actor, membership, repository, workspace] = await Promise.all([
      tx.membership.findFirst({ where: { id: input.membershipId, userId: input.userId, workspaceId: input.workspaceId, status: "ACTIVE", user: { active: true } }, select: { id: true, role: true } }),
      tx.membership.findFirst({ where: { id: input.targetMembershipId, workspaceId: input.workspaceId, status: "ACTIVE", user: { active: true } }, select: { id: true } }),
      tx.logicalRepository.findFirst({ where: { id: input.repositoryId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" }, select: { id: true } }),
      tx.workspace.findFirst({ where: { id: input.workspaceId, organizationId: input.organizationId, active: true, organization: { active: true } }, select: { id: true } }),
    ]);
    if (!workspace) throw new CloudDomainError("WORKSPACE_NOT_FOUND", "workspace was not found", 404);
    if (!actor || !ADMIN_ROLES.has(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
    if (!membership) throw new CloudDomainError("MEMBERSHIP_NOT_FOUND", "active membership was not found", 404);
    if (!repository) throw new CloudDomainError("REPOSITORY_NOT_FOUND", "active repository was not found", 404);
    const existing = await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: input.targetMembershipId, repositoryId: input.repositoryId } }, select: { id: true } });
    if (input.assigned && !existing) {
      await tx.membershipRepositoryAssignment.create({ data: { organizationId: input.organizationId, workspaceId: input.workspaceId, membershipId: input.targetMembershipId, repositoryId: input.repositoryId } });
    } else if (!input.assigned && existing) {
      await tx.membershipRepositoryAssignment.delete({ where: { membershipId_repositoryId: { membershipId: input.targetMembershipId, repositoryId: input.repositoryId } } });
    }
    if (Boolean(existing) !== input.assigned) {
      await tx.auditEvent.create({ data: {
        organizationId: input.organizationId,
        actorUserId: input.userId,
        action: input.assigned ? "WORKSPACE_REPOSITORY_AUTHORITY_ASSIGNED" : "WORKSPACE_REPOSITORY_AUTHORITY_REVOKED",
        resourceType: "MEMBERSHIP_REPOSITORY_ASSIGNMENT",
        resourceId: existing?.id ?? null,
        metadata: { workspaceId: input.workspaceId, membershipId: input.targetMembershipId, repositoryId: input.repositoryId, assigned: input.assigned },
      } });
    }
    return { membershipId: input.targetMembershipId, repositoryId: input.repositoryId, assigned: input.assigned };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
