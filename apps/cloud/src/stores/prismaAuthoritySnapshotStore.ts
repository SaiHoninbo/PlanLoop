import { randomUUID } from "node:crypto";
import {
  ControlSessionStatus as PrismaControlSessionStatus,
  DeviceStatus as PrismaDeviceStatus,
  LogicalRepositoryStatus as PrismaLogicalRepositoryStatus,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import type {
  RepositoryObservationNonceInput,
  EngineeringWorkStatusObservationNonceInput,
  AuthoritySnapshotNonceInput,
  AuthoritySnapshotState,
  AuthoritySnapshotStore,
} from "../authoritySnapshotService.js";
import type { ControlSessionRecord, LogicalRepositoryRecord } from "../controlPlaneService.js";
import type { DeviceRecord } from "../deviceService.js";

function toDevice(row: {
  id: string;
  organizationId: string;
  workspaceId: string;
  publicKeyPem: string;
  publicKeyHash: string;
  status: PrismaDeviceStatus;
  membershipId: string | null;
  lastHeartbeatAt: Date | null;
  revokedAt: Date | null;
  revokedByUserId: string | null;
}): DeviceRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    publicKeyPem: row.publicKeyPem,
    publicKeyHash: row.publicKeyHash,
    status: row.status,
    membershipId: row.membershipId,
    lastHeartbeatAt: row.lastHeartbeatAt?.getTime() ?? null,
    revokedAt: row.revokedAt?.getTime() ?? null,
    revokedByUserId: row.revokedByUserId,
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

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export class PrismaAuthoritySnapshotStore implements AuthoritySnapshotStore {
  constructor(private readonly prisma: PrismaClient) {}

  async readDevice(deviceId: string): Promise<DeviceRecord | null> {
    const row = await this.prisma.device.findUnique({ where: { id: deviceId } });
    return row ? toDevice(row) : null;
  }

  async consumeRepositoryObservationNonce(input: RepositoryObservationNonceInput): Promise<void> {
    try {
      await this.prisma.authoritySnapshotNonce.create({
        data: {
          id: randomUUID(),
          deviceId: input.deviceId,
          sessionId: input.sessionId,
          nonce: input.nonce,
          requestId: input.requestId,
          runId: input.requestId,
          purpose: input.purpose,
          expectedAuthorityRevision: null,
          issuedAt: new Date(input.issuedAt),
          retentionExpiresAt: new Date(input.retentionExpiresAt),
          consumedAt: new Date(),
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new CloudDomainError("REPOSITORY_OBSERVATION_PROOF_REPLAY", "repository observation proof nonce was already consumed", 409);
      throw error;
    }
  }

  async consumeEngineeringWorkStatusObservationNonce(input: EngineeringWorkStatusObservationNonceInput): Promise<void> {
    try {
      await this.consumeRepositoryObservationNonce({ ...input, purpose: "ENGINEERING_WORK_STATUS_OBSERVATION" });
    } catch (error) {
      if (error instanceof CloudDomainError && error.code === "REPOSITORY_OBSERVATION_PROOF_REPLAY") {
        throw new CloudDomainError("ENGINEERING_WORK_STATUS_PROOF_REPLAY", "engineering work status observation proof nonce was already consumed", 409);
      }
      throw error;
    }
  }

  async consumeNonceAndReadAuthority(input: AuthoritySnapshotNonceInput): Promise<AuthoritySnapshotState> {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.authoritySnapshotNonce.create({
          data: {
            id: randomUUID(),
            deviceId: input.deviceId,
            sessionId: input.sessionId,
            nonce: input.nonce,
            requestId: input.requestId,
            runId: input.runId,
            purpose: input.purpose,
            expectedAuthorityRevision: input.expectedAuthorityRevision,
            issuedAt: new Date(input.issuedAt),
            retentionExpiresAt: new Date(input.retentionExpiresAt),
            consumedAt: new Date(),
          },
        });

        const deviceSeed = await tx.device.findUnique({
          where: { id: input.deviceId },
          select: { organizationId: true, workspaceId: true, membershipId: true },
        });
        if (!deviceSeed) {
          throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 401);
        }

        // Serialize authority checks in the same order used by repo-local writes.
        await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${deviceSeed.organizationId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${deviceSeed.workspaceId}::uuid AND "organizationId" = ${deviceSeed.organizationId}::uuid FOR UPDATE`;
        if (deviceSeed.membershipId) {
          await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${deviceSeed.membershipId}::uuid AND "workspaceId" = ${deviceSeed.workspaceId}::uuid FOR UPDATE`;
        }
        await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${input.deviceId}::uuid FOR UPDATE`;

        const organization = await tx.organization.findUnique({ where: { id: deviceSeed.organizationId } });
        const workspace = await tx.workspace.findUnique({ where: { id: deviceSeed.workspaceId }, include: { organization: true } });
        const membership = deviceSeed.membershipId
          ? await tx.membership.findUnique({ where: { id_workspaceId: { id: deviceSeed.membershipId, workspaceId: deviceSeed.workspaceId } } })
          : null;
        const device = await tx.device.findUnique({ where: { id: input.deviceId } });
        if (!device) {
          throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 401);
        }

        let session = null;
        if (input.sessionId) {
          await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
          session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
        }
        const repository = session?.repositoryId
          ? await tx.logicalRepository.findUnique({ where: { id: session.repositoryId } })
          : null;
        let location = null;
        if (session?.repositoryId) {
          await tx.$queryRaw`SELECT "id" FROM "DeviceRepositoryLocation" WHERE "deviceId" = ${input.deviceId}::uuid AND "repositoryId" = ${session.repositoryId}::uuid FOR UPDATE`;
          location = await tx.deviceRepositoryLocation.findUnique({
            where: { deviceId_repositoryId: { deviceId: input.deviceId, repositoryId: session.repositoryId } },
          });
        }
        const now = Date.now();
        const authorityBindingValid = Boolean(
          organization?.active &&
          workspace?.active &&
          workspace.organization.active &&
          membership?.status === "ACTIVE" &&
          membership.workspaceId === workspace.id &&
          device.status === PrismaDeviceStatus.ACTIVE &&
          device.desktopLeaseExpiresAt &&
          device.desktopLeaseExpiresAt.getTime() > now &&
          session?.status === PrismaControlSessionStatus.ACTIVE &&
          session.organizationId === organization.id &&
          session.workspaceId === workspace.id &&
          session.deviceId === device.id &&
          session?.membershipId &&
          device.membershipId === session.membershipId &&
          session.repositoryId &&
          repository?.status === PrismaLogicalRepositoryStatus.ACTIVE &&
          repository.organizationId === organization.id &&
          repository.workspaceId === workspace.id &&
          location?.organizationId === organization.id &&
          location.workspaceId === workspace.id &&
          location.membershipId === membership.id &&
          location.deviceId === device.id &&
          location.repositoryId === repository.id,
        );

        return {
          device: toDevice(device),
          session: session ? toSession(session) : null,
          repository: repository ? toRepository(repository) : null,
          authorityBindingValid,
        };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CloudDomainError("AUTHORITY_SNAPSHOT_REPLAY", "authority snapshot nonce was already consumed", 409);
      }
      throw error;
    }
  }
}
