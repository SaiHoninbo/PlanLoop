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

        await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${input.deviceId}::uuid FOR UPDATE`;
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
        const assignment = session?.membershipId && session.repositoryId
          ? await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: session.membershipId, repositoryId: session.repositoryId } }, select: { workspaceId: true, membership: { select: { status: true, workspaceId: true } }, repository: { select: { status: true, workspaceId: true } } } })
          : null;
        const authorityBindingValid = Boolean(
          session?.membershipId &&
          device.membershipId === session.membershipId &&
          assignment &&
          assignment.workspaceId === session.workspaceId &&
          assignment.membership.status === "ACTIVE" &&
          assignment.membership.workspaceId === session.workspaceId &&
          assignment.repository.status === "ACTIVE" &&
          assignment.repository.workspaceId === session.workspaceId,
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
