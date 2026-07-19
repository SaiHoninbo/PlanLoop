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
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  tokenHash: string;
  scope: string[];
  expiresAt: Date;
  revokedAt: Date | null;
}): ReadonlyCapabilityRecord {
  if (row.scope.length !== 1 || row.scope[0] !== "readonly_filesystem") {
    throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 500);
  }
  return {
    id: row.id,
    sessionId: row.sessionId,
    workspaceId: row.workspaceId,
    deviceId: row.deviceId,
    repositoryId: row.repositoryId,
    activeGoalRef: row.activeGoalRef,
    authorityRevision: row.authorityRevision,
    tokenHash: row.tokenHash,
    scope: ["readonly_filesystem"],
    expiresAt: row.expiresAt.getTime(),
    revokedAt: row.revokedAt?.getTime() ?? null,
  };
}

export class PrismaControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly prisma: PrismaClient) {}

  async getRepository(id: string): Promise<LogicalRepositoryRecord | null> {
    const row = await this.prisma.logicalRepository.findUnique({ where: { id } });
    return row ? toRepository(row) : null;
  }

  async createSession(input: Omit<ControlSessionRecord, "id">): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      const row = await tx.controlSession.create({ data: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        deviceId: input.deviceId,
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

  async bindRepository(sessionId: string, repositoryId: string, now: number, actorUserId: string | null = null): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
      const current = await tx.controlSession.findUnique({ where: { id: sessionId } });
      if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      if (current.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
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
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
        const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
        if (!session || session.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
        if (session.authorityRevision !== input.authorityRevision || session.repositoryId !== input.repositoryId || session.activeGoalRef !== input.activeGoalRef || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId) {
          throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 409);
        }
        const device = await tx.device.findUnique({ where: { id: input.deviceId }, select: { workspaceId: true, status: true } });
        if (!device || device.workspaceId !== input.workspaceId || device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 409);
        const repository = await tx.logicalRepository.findUnique({ where: { id: input.repositoryId } });
        if (!repository || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 409);
        const row = await tx.readonlyCapability.create({ data: {
          sessionId: input.sessionId,
          workspaceId: input.workspaceId,
          deviceId: input.deviceId,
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
      if (session.authorityRevision !== capability.authorityRevision || session.repositoryId !== capability.repositoryId || session.activeGoalRef !== capability.activeGoalRef || session.workspaceId !== capability.workspaceId || session.deviceId !== capability.deviceId) throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 401);
      if (capability.revokedAt !== null) throw new CloudDomainError("CAPABILITY_REVOKED", "capability has been revoked", 401);
      if (capability.expiresAt.getTime() <= now) throw new CloudDomainError("CAPABILITY_EXPIRED", "capability has expired", 401);
      const device = await tx.device.findUnique({ where: { id: session.deviceId }, select: { workspaceId: true, status: true } });
      if (!device || device.workspaceId !== session.workspaceId || device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 401);
      const repository = await tx.logicalRepository.findUnique({ where: { id: session.repositoryId! } });
      if (!repository || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 401);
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
