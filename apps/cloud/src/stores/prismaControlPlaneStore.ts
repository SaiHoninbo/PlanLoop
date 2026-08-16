import { ControlSessionStatus as PrismaControlSessionStatus, LogicalRepositoryStatus as PrismaLogicalRepositoryStatus, Prisma, PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import type {
  ControlPlaneStore,
  ControlSessionRecord,
  LogicalRepositoryRecord,
  ReadonlyCapabilityRecord,
  VideoCapabilityRecord,
} from "../controlPlaneService.js";
import { READONLY_CAPABILITY_SCOPE, VIDEO_UNDERSTANDING_CAPABILITY_SCOPE, type VideoAuthoritySnapshot } from "@planloop/shared-contracts";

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
  currentGoalRepoBindingId: string | null;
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
    currentGoalRepoBindingId: row.currentGoalRepoBindingId,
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
  if (row.scope.length !== 1 || row.scope[0] !== "readonly_filesystem") {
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
    scope: ["readonly_filesystem"],
    expiresAt: row.expiresAt.getTime(),
    revokedAt: row.revokedAt?.getTime() ?? null,
  };
}

function toVideoCapability(row: {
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
}, authority: { organizationId: string; bindingId: string; goalId: string; goalVersionId: string }): VideoCapabilityRecord {
  if (row.scope.length !== 1 || row.scope[0] !== VIDEO_UNDERSTANDING_CAPABILITY_SCOPE || !row.membershipId) {
    throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 500);
  }
  return {
    id: row.id,
    organizationId: authority.organizationId,
    sessionId: row.sessionId,
    workspaceId: row.workspaceId,
    deviceId: row.deviceId,
    membershipId: row.membershipId,
    repositoryId: row.repositoryId,
    goalRepoBindingId: authority.bindingId,
    goalId: authority.goalId,
    goalVersionId: authority.goalVersionId,
    activeGoalRef: row.activeGoalRef,
    authorityRevision: row.authorityRevision,
    tokenHash: row.tokenHash,
    scope: [VIDEO_UNDERSTANDING_CAPABILITY_SCOPE],
    expiresAt: row.expiresAt.getTime(),
    revokedAt: row.revokedAt?.getTime() ?? null,
  };
}

async function assertFormalGoalFilesystemAuthority(
  tx: any,
  session: any,
  now: number,
  status: number,
): Promise<void> {
  if (!session.currentGoalRepoBindingId) return;

  const binding = await tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } });
  if (
    !binding ||
    binding.organizationId !== session.organizationId ||
    binding.workspaceId !== session.workspaceId ||
    binding.sessionId !== session.id ||
    binding.repositoryId !== session.repositoryId ||
    binding.legacyActiveGoalRef !== session.activeGoalRef ||
    binding.authorityRevision !== session.authorityRevision
  ) {
    throw new CloudDomainError("ATTESTATION_STALE", "the formal Goal repository binding is stale", status);
  }

  const [goal, goalVersion, attestation] = await Promise.all([
    tx.goal.findUnique({ where: { id: binding.goalId }, include: { lifecycleDisposition: true } }),
    tx.goalVersion.findUnique({ where: { id: binding.goalVersionId } }),
    tx.providerGoalBindingAttestation.findFirst({
      where: { goalRepoBindingId: binding.id },
      orderBy: [{ expiresAt: "desc" }, { createdAt: "desc" }],
    }),
  ]);

  if (
    !goal ||
    goal.organizationId !== session.organizationId ||
    goal.workspaceId !== session.workspaceId ||
    goal.status !== "ACTIVE" ||
    goal.runtimeDisposition !== null ||
    goal.lifecycleDisposition !== null
  ) {
    throw new CloudDomainError("GOAL_TERMINAL", "the formally bound Goal is not active", status);
  }
  if (
    !goalVersion ||
    goalVersion.organizationId !== session.organizationId ||
    goalVersion.workspaceId !== session.workspaceId ||
    goalVersion.goalId !== goal.id ||
    goalVersion.status !== "ACTIVE" ||
    goalVersion.version !== binding.goalVersion
  ) {
    throw new CloudDomainError("ATTESTATION_STALE", "the formally bound GoalVersion is stale", status);
  }
  if (!attestation || attestation.expiresAt.getTime() <= now) {
    throw new CloudDomainError("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "a fresh provider ACTIVE readback is required", status);
  }

  const [thread, location] = await Promise.all([
    tx.providerThreadBinding.findUnique({ where: { id: attestation.providerThreadBindingId } }),
    tx.deviceRepositoryLocation.findUnique({ where: { id: attestation.deviceRepositoryLocationId } }),
  ]);
  if (
    !thread ||
    !thread.reusable ||
    thread.terminalDisposition !== null ||
    thread.terminalAt !== null ||
    thread.organizationId !== session.organizationId ||
    thread.workspaceId !== session.workspaceId ||
    thread.goalId !== goal.id ||
    thread.providerGoalId !== goal.codexGoalId ||
    !location ||
    location.organizationId !== session.organizationId ||
    location.workspaceId !== session.workspaceId ||
    location.membershipId !== session.membershipId ||
    location.deviceId !== session.deviceId ||
    location.repositoryId !== session.repositoryId ||
    location.locationRevision !== attestation.deviceRepositoryLocationRevision ||
    location.canonicalRepoPathHash !== attestation.deviceRepositoryPathDigest ||
    location.observedAt.getTime() !== attestation.deviceRepositoryObservedAt.getTime() ||
    attestation.organizationId !== session.organizationId ||
    attestation.workspaceId !== session.workspaceId ||
    attestation.goalId !== goal.id ||
    attestation.goalRepoBindingId !== binding.id ||
    attestation.sessionId !== session.id ||
    attestation.deviceId !== session.deviceId ||
    attestation.membershipId !== session.membershipId ||
    attestation.repositoryId !== session.repositoryId ||
    attestation.goalVersionId !== goalVersion.id ||
    attestation.goalVersion !== goalVersion.version ||
    attestation.goalContractDigest !== goalVersion.contractDigest ||
    attestation.providerGoalId !== goal.codexGoalId ||
    attestation.providerThreadId !== thread.providerThreadId ||
    attestation.observedState !== "ACTIVE" ||
    attestation.canonicalRemoteIdentity !== binding.canonicalRemoteIdentity ||
    attestation.branch !== binding.branch ||
    attestation.inheritedHead !== binding.inheritedHead ||
    attestation.inheritedStatusDigest !== binding.inheritedStatusDigest ||
    attestation.authorityRevision !== binding.authorityRevision ||
    attestation.provenanceKind !== "DEVICE_ATTESTED_PROVIDER_OBSERVATION"
  ) {
    throw new CloudDomainError("ATTESTATION_STALE", "the provider Goal binding attestation is stale", status);
  }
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

  async isRepositoryDeclaredForDevice(membershipId: string, repositoryId: string, workspaceId: string, deviceId: string): Promise<boolean> {
    const device = await this.prisma.device.findUnique({ where: { id: deviceId }, select: { membershipId: true, workspaceId: true, status: true, desktopLeaseExpiresAt: true } });
    if (!device || device.membershipId !== membershipId || device.workspaceId !== workspaceId || device.status !== "ACTIVE" || !device.desktopLeaseExpiresAt || device.desktopLeaseExpiresAt.getTime() <= Date.now()) return false;
    const location = await this.prisma.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId, repositoryId } }, select: { membershipId: true, workspaceId: true, repository: { select: { status: true, workspaceId: true } } } });
    return Boolean(location && location.membershipId === membershipId && location.workspaceId === workspaceId && location.repository.workspaceId === workspaceId && location.repository.status === PrismaLogicalRepositoryStatus.ACTIVE);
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
        if (existing.organizationId === input.organizationId && existing.workspaceId === input.workspaceId && existing.deviceId === input.deviceId && existing.membershipId === input.membershipId && existing.projectRef === input.projectRef && existing.status === PrismaControlSessionStatus.ACTIVE && existing.closedAt === null) {
          return toSession(existing);
        }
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

  async bindRepository(sessionId: string, repositoryId: string, now: number, actorUserId: string | null = null, expectedLocationRevision?: number): Promise<ControlSessionRecord> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
      const current = await tx.controlSession.findUnique({ where: { id: sessionId } });
      if (!current) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
      if (current.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
      if (current.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
      const device = await tx.device.findUnique({ where: { id: current.deviceId }, select: { membershipId: true, workspaceId: true, status: true, desktopLeaseExpiresAt: true } });
      const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: current.deviceId, repositoryId } }, select: { membershipId: true, workspaceId: true, organizationId: true, locationRevision: true } });
      const repository = await tx.logicalRepository.findUnique({ where: { id: repositoryId }, select: { organizationId: true, workspaceId: true, status: true } });
      const membership = current.membershipId ? await tx.membership.findUnique({ where: { id_workspaceId: { id: current.membershipId, workspaceId: current.workspaceId } }, select: { status: true, workspaceId: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } } }) : null;
      if (!current.membershipId || !device || device.membershipId !== current.membershipId || device.workspaceId !== current.workspaceId || device.status !== "ACTIVE" || !device.desktopLeaseExpiresAt || device.desktopLeaseExpiresAt.getTime() <= now || !membership || membership.status !== "ACTIVE" || membership.workspaceId !== current.workspaceId || !membership.workspace.active || !membership.workspace.organization.active || !location || location.membershipId !== current.membershipId || location.workspaceId !== current.workspaceId || location.organizationId !== current.organizationId || !repository || repository.organizationId !== current.organizationId || repository.workspaceId !== current.workspaceId || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE || (expectedLocationRevision !== undefined && location.locationRevision !== expectedLocationRevision)) throw new CloudDomainError(expectedLocationRevision !== undefined ? "STALE_LOCATION_REVISION" : "REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on this device", 403);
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
      if (current.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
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
      if (current.currentGoalRepoBindingId) throw new CloudDomainError("G2_GOAL_BINDING_REQUIRED", "formal GoalRepoBinding owns this session", 409);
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

  async createCapability(input: Omit<ReadonlyCapabilityRecord, "id" | "revokedAt">, now: number): Promise<ReadonlyCapabilityRecord> {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
        const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
        if (!session || session.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
        await assertFormalGoalFilesystemAuthority(tx, session, now, 409);
        if (!session.membershipId || input.membershipId !== session.membershipId || session.authorityRevision !== input.authorityRevision || session.repositoryId !== input.repositoryId || session.activeGoalRef !== input.activeGoalRef || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId) {
          throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 409);
        }
        const device = await tx.device.findUnique({ where: { id: input.deviceId }, select: { organizationId: true, workspaceId: true, membershipId: true, status: true, desktopLeaseExpiresAt: true } });
        const membership = await tx.membership.findUnique({ where: { id: session.membershipId }, select: { status: true, workspaceId: true, workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } } } });
        if (!device || device.organizationId !== session.organizationId || device.workspaceId !== input.workspaceId || device.membershipId !== session.membershipId || device.status !== "ACTIVE" || !device.desktopLeaseExpiresAt || device.desktopLeaseExpiresAt.getTime() <= now) throw new CloudDomainError("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required", 409);
        if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== input.workspaceId || membership.workspace.organizationId !== session.organizationId || !membership.workspace.active || !membership.workspace.organization.active) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 409);
        const repository = await tx.logicalRepository.findUnique({ where: { id: input.repositoryId } });
        if (!repository || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 409);
        const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: session.deviceId, repositoryId: input.repositoryId } }, select: { membershipId: true, workspaceId: true } });
        if (!location || location.membershipId !== session.membershipId || location.workspaceId !== session.workspaceId) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on this device", 409);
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

  async createVideoCapability(input: Omit<VideoCapabilityRecord, "id" | "revokedAt">, now: number): Promise<VideoCapabilityRecord> {
    if (input.scope.length !== 1 || input.scope[0] !== VIDEO_UNDERSTANDING_CAPABILITY_SCOPE) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 400);
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
        const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
        if (!session || session.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
        const activeSessions = await tx.controlSession.findMany({ where: { deviceId: session.deviceId, workspaceId: session.workspaceId, status: PrismaControlSessionStatus.ACTIVE }, select: { id: true } });
        if (activeSessions.length !== 1 || activeSessions[0]!.id !== session.id) throw new CloudDomainError("CONTROL_SESSION_AMBIGUOUS", "video authority does not resolve to one active control session", 409);
        if (!session.currentGoalRepoBindingId || session.currentGoalRepoBindingId !== input.goalRepoBindingId || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId || session.membershipId !== input.membershipId || session.repositoryId !== input.repositoryId || session.activeGoalRef !== input.activeGoalRef || session.authorityRevision !== input.authorityRevision) throw new CloudDomainError("VIDEO_AUTHORITY_BINDING_INVALID", "video capability binding is invalid", 409);
        const [binding, goal, goalVersion, device, membership, workspace, organization, repository, location] = await Promise.all([
          tx.goalRepoBinding.findUnique({ where: { id: input.goalRepoBindingId } }),
          tx.goal.findUnique({ where: { id: input.goalId } }),
          tx.goalVersion.findUnique({ where: { id: input.goalVersionId } }),
          tx.device.findUnique({ where: { id: input.deviceId }, select: { organizationId: true, workspaceId: true, membershipId: true, status: true } }),
          tx.membership.findUnique({ where: { id_workspaceId: { id: input.membershipId, workspaceId: input.workspaceId } }, select: { status: true, workspaceId: true } }),
          tx.workspace.findUnique({ where: { id: input.workspaceId }, select: { organizationId: true, active: true } }),
          tx.organization.findUnique({ where: { id: input.organizationId }, select: { active: true } }),
          tx.logicalRepository.findUnique({ where: { id: input.repositoryId }, select: { organizationId: true, workspaceId: true, status: true } }),
          tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: input.repositoryId } }, select: { organizationId: true, workspaceId: true, membershipId: true, canonicalRepoPathHash: true, locationRevision: true } }),
        ]);
        if (!binding || binding.organizationId !== session.organizationId || binding.workspaceId !== session.workspaceId || binding.sessionId !== session.id || binding.repositoryId !== session.repositoryId || binding.legacyActiveGoalRef !== session.activeGoalRef || binding.goalId !== input.goalId || binding.goalVersionId !== input.goalVersionId || binding.authorityRevision !== session.authorityRevision) throw new CloudDomainError("VIDEO_GOAL_AUTHORITY_INVALID", "formal video Goal authority is invalid", 409);
        if (!goal || goal.organizationId !== session.organizationId || goal.workspaceId !== session.workspaceId || goal.codexGoalId !== binding.legacyActiveGoalRef || goal.status !== "ACTIVE" || goal.runtimeDisposition !== null) throw new CloudDomainError("GOAL_NOT_ACTIVE", "bound Goal is not active", 409);
        if (!goalVersion || goalVersion.organizationId !== session.organizationId || goalVersion.workspaceId !== session.workspaceId || goalVersion.goalId !== goal.id || goalVersion.version !== binding.goalVersion || goalVersion.status !== "ACTIVE") throw new CloudDomainError("GOAL_VERSION_NOT_ACTIVE", "bound Goal version is not active", 409);
        if (!device || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId || device.membershipId !== session.membershipId || device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 409);
        if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== session.workspaceId || !workspace?.active || workspace.organizationId !== session.organizationId || !organization?.active) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 409);
        if (!repository || repository.organizationId !== session.organizationId || repository.workspaceId !== session.workspaceId || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 409);
        if (!location || location.organizationId !== session.organizationId || location.workspaceId !== session.workspaceId || location.membershipId !== session.membershipId || !/^[a-f0-9]{64}$/i.test(location.canonicalRepoPathHash) || location.locationRevision < 1) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on the device", 409);
        const row = await tx.readonlyCapability.create({ data: {
          sessionId: input.sessionId,
          workspaceId: input.workspaceId,
          deviceId: input.deviceId,
          membershipId: input.membershipId,
          repositoryId: input.repositoryId,
          activeGoalRef: input.activeGoalRef,
          authorityRevision: input.authorityRevision,
          tokenHash: input.tokenHash,
          scope: [VIDEO_UNDERSTANDING_CAPABILITY_SCOPE],
          expiresAt: new Date(input.expiresAt),
        } });
        return toVideoCapability(row, { organizationId: session.organizationId, bindingId: binding.id, goalId: goal.id, goalVersionId: goalVersion.id });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new CloudDomainError("CAPABILITY_CONFLICT", "capability could not be created", 409);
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
      if (capability.scope.length !== 1 || capability.scope[0] !== READONLY_CAPABILITY_SCOPE) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 401);
      const session = await tx.controlSession.findUnique({ where: { id: capability.sessionId } });
      if (!session || session.status !== PrismaControlSessionStatus.ACTIVE) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 401);
      await assertFormalGoalFilesystemAuthority(tx, session, now, 401);
      if (!session.membershipId || capability.membershipId !== session.membershipId || session.authorityRevision !== capability.authorityRevision || session.repositoryId !== capability.repositoryId || session.activeGoalRef !== capability.activeGoalRef || session.workspaceId !== capability.workspaceId || session.deviceId !== capability.deviceId) throw new CloudDomainError("CAPABILITY_STALE", "capability authority is stale", 401);
      if (capability.revokedAt !== null) throw new CloudDomainError("CAPABILITY_REVOKED", "capability has been revoked", 401);
      if (capability.expiresAt.getTime() <= now) throw new CloudDomainError("CAPABILITY_EXPIRED", "capability has expired", 401);
      const device = await tx.device.findUnique({ where: { id: session.deviceId }, select: { organizationId: true, workspaceId: true, membershipId: true, status: true, desktopLeaseExpiresAt: true } });
      const membership = await tx.membership.findUnique({ where: { id: session.membershipId }, select: { status: true, workspaceId: true, workspace: { select: { organizationId: true, active: true, registryRevision: true, organization: { select: { active: true } } } } } });
      if (!device || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId || device.membershipId !== session.membershipId || device.status !== "ACTIVE" || !device.desktopLeaseExpiresAt || device.desktopLeaseExpiresAt.getTime() <= now) throw new CloudDomainError("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required", 401);
      if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== session.workspaceId || membership.workspace.organizationId !== session.organizationId || !membership.workspace.active || !membership.workspace.organization.active) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 401);
      const repository = await tx.logicalRepository.findUnique({ where: { id: session.repositoryId! } });
      if (!repository || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 401);
      const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: session.deviceId, repositoryId: repository.id } }, select: { membershipId: true, workspaceId: true, canonicalRepoPathHash: true, locationRevision: true } });
      if (!location || location.membershipId !== session.membershipId || location.workspaceId !== session.workspaceId) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on this device", 401);
      if (!/^[a-f0-9]{64}$/.test(location.canonicalRepoPathHash) || location.locationRevision < 1 || membership.workspace.registryRevision < 1) throw new CloudDomainError("REPOSITORY_AUTHORITY_INVALID", "repository location authority is invalid", 401);
      const canonicalAliases = await tx.repositoryAlias.findMany({ where: { workspaceId: session.workspaceId, repositoryId: repository.id, kind: "CANONICAL" }, select: { alias: true, normalizedAlias: true } });
      if (canonicalAliases.length !== 1 || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(canonicalAliases[0]!.normalizedAlias) || canonicalAliases[0]!.alias.trim().toLowerCase() !== canonicalAliases[0]!.normalizedAlias) {
        throw new CloudDomainError("REPOSITORY_ALIAS_AMBIGUOUS", "repository canonical alias is not uniquely valid", 401);
      }
      if (capability.scope.length !== 1 || capability.scope[0] !== READONLY_CAPABILITY_SCOPE) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 401);
      return {
        snapshotVersion: 1 as const,
        sessionId: session.id,
        workspaceId: session.workspaceId,
        deviceId: session.deviceId,
        repositoryId: repository.id,
        canonicalAlias: canonicalAliases[0]!.normalizedAlias,
        canonicalRepoPathHash: location.canonicalRepoPathHash,
        locationRevision: location.locationRevision,
        registryRevision: membership.workspace.registryRevision,
        activeGoalRef: session.activeGoalRef!,
        authorityRevision: session.authorityRevision,
        scope: [READONLY_CAPABILITY_SCOPE] as const,
        expiresAt: capability.expiresAt.toISOString(),
      };
    });
  }

  async introspectVideoCapability(hash: string, now: number): Promise<VideoAuthoritySnapshot> {
    return this.prisma.$transaction(async tx => {
      const capability = await tx.readonlyCapability.findUnique({ where: { tokenHash: hash } });
      if (!capability || capability.scope.length !== 1 || capability.scope[0] !== VIDEO_UNDERSTANDING_CAPABILITY_SCOPE) throw new CloudDomainError("CAPABILITY_INVALID", "capability is invalid", 401);
      if (capability.revokedAt !== null) throw new CloudDomainError("CAPABILITY_REVOKED", "capability has been revoked", 401);
      if (capability.expiresAt.getTime() <= now) throw new CloudDomainError("CAPABILITY_EXPIRED", "capability has expired", 401);
      const session = await tx.controlSession.findUnique({ where: { id: capability.sessionId } });
      if (!session || session.status !== PrismaControlSessionStatus.ACTIVE || !session.currentGoalRepoBindingId) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session authority is invalid", 401);
      const activeSessions = await tx.controlSession.findMany({ where: { deviceId: session.deviceId, workspaceId: session.workspaceId, status: PrismaControlSessionStatus.ACTIVE }, select: { id: true } });
      if (activeSessions.length !== 1 || activeSessions[0]!.id !== session.id) throw new CloudDomainError("CONTROL_SESSION_AMBIGUOUS", "video authority does not resolve to one active control session", 401);
      const [binding, device, membership, workspace, organization, repository, location] = await Promise.all([
        tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } }),
        tx.device.findUnique({ where: { id: session.deviceId }, select: { organizationId: true, workspaceId: true, membershipId: true, status: true } }),
        session.membershipId ? tx.membership.findUnique({ where: { id_workspaceId: { id: session.membershipId, workspaceId: session.workspaceId } }, select: { status: true, workspaceId: true } }) : null,
        tx.workspace.findUnique({ where: { id: session.workspaceId }, select: { organizationId: true, active: true } }),
        tx.organization.findUnique({ where: { id: session.organizationId }, select: { active: true } }),
        session.repositoryId ? tx.logicalRepository.findUnique({ where: { id: session.repositoryId }, select: { id: true, organizationId: true, workspaceId: true, status: true } }) : null,
        session.repositoryId ? tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: session.deviceId, repositoryId: session.repositoryId } }, select: { organizationId: true, workspaceId: true, membershipId: true, canonicalRepoPathHash: true, locationRevision: true } }) : null,
      ]);
      if (!binding || binding.organizationId !== session.organizationId || binding.workspaceId !== session.workspaceId || binding.sessionId !== session.id || binding.repositoryId !== session.repositoryId || binding.legacyActiveGoalRef !== session.activeGoalRef || binding.authorityRevision !== session.authorityRevision || capability.authorityRevision !== session.authorityRevision || capability.repositoryId !== session.repositoryId || capability.workspaceId !== session.workspaceId || capability.deviceId !== session.deviceId || capability.membershipId !== session.membershipId || capability.activeGoalRef !== session.activeGoalRef) throw new CloudDomainError("CAPABILITY_STALE", "video capability authority is stale", 401);
      const boundGoal = await tx.goal.findUnique({ where: { id: binding.goalId } });
      const boundGoalVersion = await tx.goalVersion.findUnique({ where: { id: binding.goalVersionId } });
      if (!boundGoal || boundGoal.organizationId !== session.organizationId || boundGoal.workspaceId !== session.workspaceId || boundGoal.codexGoalId !== binding.legacyActiveGoalRef || boundGoal.status !== "ACTIVE" || boundGoal.runtimeDisposition !== null) throw new CloudDomainError("GOAL_NOT_ACTIVE", "bound Goal is not active", 401);
      if (!boundGoalVersion || boundGoalVersion.organizationId !== session.organizationId || boundGoalVersion.workspaceId !== session.workspaceId || boundGoalVersion.goalId !== boundGoal.id || boundGoalVersion.version !== binding.goalVersion || boundGoalVersion.status !== "ACTIVE") throw new CloudDomainError("GOAL_VERSION_NOT_ACTIVE", "bound Goal version is not active", 401);
      if (!session.membershipId || !device || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId || device.membershipId !== session.membershipId || device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 401);
      if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== session.workspaceId || !workspace?.active || workspace.organizationId !== session.organizationId || !organization?.active) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is invalid", 401);
      if (!repository || repository.organizationId !== session.organizationId || repository.workspaceId !== session.workspaceId || repository.status !== PrismaLogicalRepositoryStatus.ACTIVE) throw new CloudDomainError("REPOSITORY_NOT_ACTIVE", "repository is not active", 401);
      if (!location || location.organizationId !== session.organizationId || location.workspaceId !== session.workspaceId || location.membershipId !== session.membershipId || !/^[a-f0-9]{64}$/i.test(location.canonicalRepoPathHash) || location.locationRevision < 1) throw new CloudDomainError("REPOSITORY_DECLARATION_REQUIRED", "repository must be explicitly declared on the device", 401);
      return {
        snapshotVersion: 1,
        authorityId: capability.id,
        organizationId: session.organizationId,
        workspaceId: session.workspaceId,
        membershipId: session.membershipId,
        deviceId: session.deviceId,
        sessionId: session.id,
        repositoryId: repository.id,
        goalRepoBindingId: binding.id,
        goalId: boundGoal.id,
        goalVersionId: boundGoalVersion.id,
        activeGoalRef: session.activeGoalRef!,
        authorityRevision: session.authorityRevision,
        scope: [VIDEO_UNDERSTANDING_CAPABILITY_SCOPE] as const,
        expiresAt: capability.expiresAt.toISOString(),
      } satisfies VideoAuthoritySnapshot;
    });
  }

  async revokeCapability(capabilityId: string, now: number): Promise<void> {
    const row = await this.prisma.readonlyCapability.findUnique({ where: { id: capabilityId } });
    if (!row) return;
    toCapability(row);
    await this.prisma.readonlyCapability.updateMany({ where: { id: capabilityId, revokedAt: null }, data: { revokedAt: new Date(now) } });
  }

  async revokeVideoCapability(capabilityId: string, now: number): Promise<void> {
    const row = await this.prisma.readonlyCapability.findUnique({ where: { id: capabilityId } });
    if (!row) return;
    if (row.scope.length !== 1 || row.scope[0] !== VIDEO_UNDERSTANDING_CAPABILITY_SCOPE) throw new CloudDomainError("CAPABILITY_SCOPE_INVALID", "capability scope is invalid", 400);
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
