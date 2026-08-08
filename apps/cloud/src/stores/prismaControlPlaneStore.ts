import { ControlSessionStatus as PrismaControlSessionStatus, LogicalRepositoryStatus as PrismaLogicalRepositoryStatus, Prisma, PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import type {
  ControlPlaneStore,
  ControlSessionRecord,
  LogicalRepositoryRecord,
  ReadonlyCapabilityRecord,
} from "../controlPlaneService.js";
import { READONLY_CAPABILITY_SCOPE } from "@planloop/shared-contracts";

function toRepository(row: {
  id: string;
  organizationId: string;
  workspaceId: string;
  logicalKey: string;
  displayName: string;
  normalizedRemoteIdentity: string | null;
  status: PrismaLogicalRepositoryStatus;
}): LogicalRepositoryRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    logicalKey: row.logicalKey,
    displayName: row.displayName,
    normalizedRemoteIdentity: row.normalizedRemoteIdentity,
    status: row.status,
  };
}

function toSession(row: {
  id: string;
  organizationId: string;
  workspaceId: string;
  deviceId: string;
  membershipId: string | null;
  projectRef: string | null;
  repositoryId: string | null;
  activeGoalRef: string | null;
  authorityRevision: number;
  status: PrismaControlSessionStatus;
  createdByUserId: string | null;
  closedAt: Date | null;
}): ControlSessionRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    deviceId: row.deviceId,
    membershipId: row.membershipId,
    projectRef: row.projectRef,
    repositoryId: row.repositoryId,
    activeGoalRef: row.activeGoalRef,
    authorityRevision: row.authorityRevision,
    status: row.status,
    createdByUserId: row.createdByUserId,
    closedAt: row.closedAt?.getTime() ?? null,
  };
}

function toCapability(row: {
  id: string;
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  membershipId: string | null;
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  tokenHash: string;
  scope: string[];
  expiresAt: Date;
  revokedAt: Date | null;
}): ReadonlyCapabilityRecord {
  if (row.scope.length !== 1 || row.scope[0] !== READONLY_CAPABILITY_SCOPE) {
    throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 500);
  }
  return {
    id: row.id,
    sessionId: row.sessionId,
    workspaceId: row.workspaceId,
    deviceId: row.deviceId,
    membershipId: row.membershipId,
    repositoryId: row.repositoryId,
    activeGoalRef: row.activeGoalRef,
    authorityRevision: row.authorityRevision,
    tokenHash: row.tokenHash,
    scope: [READONLY_CAPABILITY_SCOPE],
    expiresAt: row.expiresAt.getTime(),
    revokedAt: row.revokedAt?.getTime() ?? null,
  };
}

function assertReadonlyCapabilityScope(scope: readonly string[]): void {
  if (scope.length !== 1 || scope[0] !== READONLY_CAPABILITY_SCOPE) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 400);
}

export class PrismaControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly prisma: PrismaClient) {}

  async getRepository(id: string): Promise<LogicalRepositoryRecord | null> {
    const row = await this.prisma.logicalRepository.findUnique({ where: { id } });
    return row ? toRepository(row) : null;
  }

  async isRepositoryAssignedToMembership(membershipId: string, repositoryId: string, workspaceId: string): Promise<boolean> {
    const assignment = await this.prisma.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId, repositoryId } }, select: { workspaceId: true, membership: { select: { status: true, workspaceId: true } }, repository: { select: { status: true, workspaceId: true } } } });
    return Boolean(assignment && assignment.workspaceId === workspaceId && assignment.membership.workspaceId === workspaceId && assignment.membership.status === "ACTIVE" && assignment.repository.workspaceId === workspaceId && assignment.repository.status === "ACTIVE");
  }

  async createSession(input: Omit<ControlSessionRecord, "id">): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      if (!input.membershipId) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is required", 403);
      await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${input.deviceId}::uuid FOR UPDATE`;
      const membership = await tx.membership.findUnique({ where: { id: input.membershipId }, select: { id: true, workspaceId: true, status: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } } });
      const device = await tx.device.findUnique({ where: { id: input.deviceId }, select: { organizationId: true, workspaceId: true, membershipId: true, status: true } });
      if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== input.workspaceId || !membership.workspace.active || !membership.workspace.organization.active || !device || device.organizationId !== input.organizationId || device.workspaceId !== input.workspaceId || device.membershipId !== input.membershipId || device.status !== "ACTIVE") throw new CloudDomainError("MEMBERSHIP_DEVICE_BINDING_INVALID", "session device is not actively bound to the membership", 403);
      const activeSessions = await tx.controlSession.findMany({ where: { deviceId: input.deviceId, workspaceId: input.workspaceId, status: PrismaControlSessionStatus.ACTIVE } });
      if (activeSessions.length > 1) throw new CloudDomainError("CONTROL_SESSION_AMBIGUOUS", "multiple active control sessions are bound to the device", 409);
      if (activeSessions.length === 1) {
        const existing = activeSessions[0];
        if (existing.organizationId === input.organizationId && existing.workspaceId === input.workspaceId && existing.deviceId === input.deviceId && existing.membershipId === input.membershipId && existing.projectRef === input.projectRef && existing.status === PrismaControlSessionStatus.ACTIVE && existing.closedAt === null) return toSession(existing);
        throw new CloudDomainError("CONTROL_SESSION_BINDING_INVALID", "an active control session has a different binding", 409);
      }
      const row = await tx.controlSession.create({ data: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        deviceId: input.deviceId,
        membershipId: input.membershipId,
        projectRef: input.projectRef,
        repositoryId: input.repositoryId,
        activeGoalRef: input.activeGoalRef,
        authorityRevision: input.authorityRevision,
        status: input.status,
        createdByUserId: input.createdByUserId,
        closedAt: input.closedAt === null ? null : new Date(input.closedAt),
      } });
      await tx.auditEvent.create({ data: {
        organizationId: row.organizationId,
        actorUserId: row.createdByUserId,
        action: "CONTROL_SESSION_CREATED",
        resourceType: "CONTROL_SESSION",
        resourceId: row.id,
        metadata: {
          authorityRevisionBefore: row.authorityRevision,
          authorityRevisionAfter: row.authorityRevision,
        },
      } });
      return toSession(row);
    });
  }

  async getSession(id: string): Promise<ControlSessionRecord | null> {
    const row = await this.prisma.controlSession.findUnique({ where: { id } });
    return row ? toSession(row) : null;
  }

  async findActiveSessionsByDeviceAndWorkspace(deviceId: string, workspaceId: string): Promise<readonly ControlSessionRecord[]> {
    const rows = await this.prisma.controlSession.findMany({
      where: { deviceId, workspaceId, status: PrismaControlSessionStatus.ACTIVE },
    });
    return rows.map(toSession);
  }

  async bindRepository(sessionId: string, repositoryId: string, now: number, actorUserId: string | null = null): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
      const current = await tx.controlSession.findUnique({ where: { id: sessionId } });
      if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      if (current.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
      if (!current.membershipId || !(await this.isRepositoryAssignedToMembership(current.membershipId, repositoryId, current.workspaceId))) throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "repository is not explicitly assigned to the session membership", 403);
      await tx.readonlyCapability.updateMany({ where: { sessionId, revokedAt: null }, data: { revokedAt: new Date(now) } });
      const updated = await tx.controlSession.update({ where: { id: sessionId }, data: { repositoryId, authorityRevision: { increment: 1 } } });
      await tx.auditEvent.create({ data: {
        organizationId: updated.organizationId,
        actorUserId,
        action: "CONTROL_SESSION_REPOSITORY_BOUND",
        resourceType: "CONTROL_SESSION",
        resourceId: updated.id,
        metadata: { authorityRevisionBefore: current.authorityRevision, authorityRevisionAfter: updated.authorityRevision },
      } });
      return toSession(updated);
    });
  }

  async setActiveGoal(sessionId: string, activeGoalRef: string, now: number, actorUserId: string | null = null): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
      const current = await tx.controlSession.findUnique({ where: { id: sessionId } });
      if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      if (current.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
      await tx.readonlyCapability.updateMany({ where: { sessionId, revokedAt: null }, data: { revokedAt: new Date(now) } });
      const updated = await tx.controlSession.update({ where: { id: sessionId }, data: { activeGoalRef, authorityRevision: { increment: 1 } } });
      await tx.auditEvent.create({ data: {
        organizationId: updated.organizationId,
        actorUserId,
        action: "CONTROL_SESSION_GOAL_SET",
        resourceType: "CONTROL_SESSION",
        resourceId: updated.id,
        metadata: { authorityRevisionBefore: current.authorityRevision, authorityRevisionAfter: updated.authorityRevision },
      } });
      return toSession(updated);
    });
  }

  async initializeProjectRef(sessionId: string, projectRef: string, actorUserId: string, now: number): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
      const current = await tx.controlSession.findUnique({ where: { id: sessionId } });
      if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      if (current.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
      if (current.projectRef !== null) throw new CloudDomainError("PROJECT_REF_IMMUTABLE", "projectRef is already initialized", 409);
      await tx.readonlyCapability.updateMany({ where: { sessionId, revokedAt: null }, data: { revokedAt: new Date(now) } });
      const updated = await tx.controlSession.update({ where: { id: sessionId }, data: { projectRef, authorityRevision: { increment: 1 } } });
      await tx.auditEvent.create({ data: {
        organizationId: updated.organizationId,
        actorUserId,
        action: "CONTROL_SESSION_PROJECT_INITIALIZED",
        resourceType: "CONTROL_SESSION",
        resourceId: updated.id,
        metadata: { authorityRevisionBefore: current.authorityRevision, authorityRevisionAfter: updated.authorityRevision },
      } });
      return toSession(updated);
    });
  }

  async createCapability(input: Omit<ReadonlyCapabilityRecord, "id" | "revokedAt">): Promise<ReadonlyCapabilityRecord> {
    assertReadonlyCapabilityScope(input.scope);
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
        const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
        if (!session || session.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
        if (!session.membershipId || input.membershipId !== session.membershipId || session.authorityRevision !== input.authorityRevision || session.repositoryId !== input.repositoryId || session.activeGoalRef !== input.activeGoalRef || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId) {
          throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 409);
        }
        const device = await tx.device.findUnique({ where: { id: input.deviceId }, select: { organizationId: true, workspaceId: true, membershipId: true, status: true } });
        const membership = await tx.membership.findUnique({ where: { id: session.membershipId }, select: { status: true, workspaceId: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } } });
        if (!device || device.organizationId !== session.organizationId || device.workspaceId !== input.workspaceId || device.membershipId !== session.membershipId || device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 409);
        if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== input.workspaceId || membership.workspace.organizationId !== session.organizationId || !membership.workspace.active || !membership.workspace.organization.active) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 409);
        const repository = await tx.logicalRepository.findUnique({ where: { id: input.repositoryId } });
        if (!repository || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 409);
        if (!(await this.isRepositoryAssignedToMembership(session.membershipId, input.repositoryId, session.workspaceId))) throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "repository is not explicitly assigned to the session membership", 409);
        const row = await tx.readonlyCapability.create({ data: {
          sessionId: input.sessionId,
          workspaceId: input.workspaceId,
          deviceId: input.deviceId,
          membershipId: input.membershipId,
          repositoryId: input.repositoryId,
          activeGoalRef: input.activeGoalRef,
          authorityRevision: input.authorityRevision,
          tokenHash: input.tokenHash,
          scope: [...input.scope],
          expiresAt: new Date(input.expiresAt),
        } });
        return toCapability(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new CloudDomainError("CAPABILITY_CONFLICT", "capability could not be created", 409);
      }
      throw error;
    }
  }

  async getCapabilityByTokenHash(hash: string): Promise<ReadonlyCapabilityRecord | null> {
    const row = await this.prisma.readonlyCapability.findUnique({ where: { tokenHash: hash } });
    return row ? toCapability(row) : null;
  }

  async getCapabilityById(id: string): Promise<ReadonlyCapabilityRecord | null> {
    const row = await this.prisma.readonlyCapability.findUnique({ where: { id } });
    return row ? toCapability(row) : null;
  }

  async introspectCapability(hash: string, now: number) {
    return this.prisma.$transaction(async tx => {
      const capability = await tx.readonlyCapability.findUnique({ where: { tokenHash: hash } });
      if (!capability) throw new CloudDomainError("CAPABILITY_INVALID", "capability is invalid", 401);
      const session = await tx.controlSession.findUnique({ where: { id: capability.sessionId } });
      if (!session || session.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 401);
      if (!session.membershipId || capability.membershipId !== session.membershipId || session.authorityRevision !== capability.authorityRevision || session.repositoryId !== capability.repositoryId || session.activeGoalRef !== capability.activeGoalRef || session.workspaceId !== capability.workspaceId || session.deviceId !== capability.deviceId) throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 401);
      if (capability.revokedAt !== null) throw new CloudDomainError("CAPABILITY_REVOKED", "capability has been revoked", 401);
      if (capability.expiresAt.getTime() <= now) throw new CloudDomainError("CAPABILITY_EXPIRED", "capability has expired", 401);
      const device = await tx.device.findUnique({ where: { id: session.deviceId }, select: { organizationId: true, workspaceId: true, membershipId: true, status: true } });
      const membership = await tx.membership.findUnique({ where: { id: session.membershipId }, select: { status: true, workspaceId: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } } });
      if (!device || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId || device.membershipId !== session.membershipId || device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 401);
      if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== session.workspaceId || membership.workspace.organizationId !== session.organizationId || !membership.workspace.active || !membership.workspace.organization.active) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 401);
      const repository = await tx.logicalRepository.findUnique({ where: { id: session.repositoryId! } });
      if (!repository || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 401);
      const assignment = await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: session.membershipId, repositoryId: repository.id } }, select: { workspaceId: true } });
      if (!assignment || assignment.workspaceId !== session.workspaceId) throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "repository is not explicitly assigned to the session membership", 401);
      if (capability.scope.length !== 1 || capability.scope[0] !== READONLY_CAPABILITY_SCOPE) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 401);
      return { snapshotVersion: 1 as const, sessionId: session.id, workspaceId: session.workspaceId, deviceId: session.deviceId, repositoryId: repository.id, activeGoalRef: session.activeGoalRef!, authorityRevision: session.authorityRevision, scope: [READONLY_CAPABILITY_SCOPE] as const, expiresAt: capability.expiresAt.toISOString() };
    });
  }

  async revokeCapability(capabilityId: string, now: number): Promise<void> {
    await this.prisma.readonlyCapability.updateMany({ where: { id: capabilityId, revokedAt: null }, data: { revokedAt: new Date(now) } });
  }

  async closeSession(sessionId: string, now: number, actorUserId: string | null = null): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
      const current = await tx.controlSession.findUnique({ where: { id: sessionId } });
      if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      if (current.status === PrismaControlSessionStatus.ACTIVE) {
        await tx.readonlyCapability.updateMany({ where: { sessionId, revokedAt: null }, data: { revokedAt: new Date(now) } });
        const updated = await tx.controlSession.update({ where: { id: sessionId }, data: { status: PrismaControlSessionStatus.CLOSED, closedAt: new Date(now), authorityRevision: { increment: 1 } } });
        await tx.auditEvent.create({ data: {
          organizationId: updated.organizationId,
          actorUserId,
          action: "CONTROL_SESSION_CLOSED",
          resourceType: "CONTROL_SESSION",
          resourceId: updated.id,
          metadata: { authorityRevisionBefore: current.authorityRevision, authorityRevisionAfter: updated.authorityRevision },
        } });
        return toSession(updated);
      }
      return toSession(current);
    });
  }
}
