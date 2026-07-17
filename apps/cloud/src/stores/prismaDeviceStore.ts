import { randomBytes, randomUUID } from "node:crypto";
import { MembershipStatus as PrismaMembershipStatus, Prisma, PrismaClient, DeviceStatus as PrismaDeviceStatus } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import type {
  AtomicEnrollmentRequest,
  DeviceRecord,
  DeviceRevocationRequest,
  DeviceRevocationResult,
  AtomicDeviceStore,
  EnrollmentChallengeRecord,
  EnrollmentChallengeRequest,
  EnrollmentChallengeResult,
  HeartbeatRequest,
} from "../deviceService.js";

function toDeviceStatus(status: PrismaDeviceStatus): DeviceRecord["status"] {
  return status;
}

function toDevice(row: {
  id: string;
  organizationId: string;
  workspaceId: string;
  publicKeyPem: string;
  publicKeyHash: string;
  status: PrismaDeviceStatus;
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
    status: toDeviceStatus(row.status),
    lastHeartbeatAt: row.lastHeartbeatAt?.getTime() ?? null,
    revokedAt: row.revokedAt?.getTime() ?? null,
    revokedByUserId: row.revokedByUserId,
  };
}

function toChallenge(row: {
  id: string;
  organizationId: string;
  workspaceId: string;
  deviceId: string;
  createdByUserId: string | null;
  nonce: string;
  expiresAt: Date;
  consumedAt: Date | null;
}): EnrollmentChallengeRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    deviceId: row.deviceId,
    createdByUserId: row.createdByUserId,
    nonce: row.nonce,
    expiresAt: row.expiresAt.getTime(),
    consumedAt: row.consumedAt?.getTime() ?? null,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export class PrismaDeviceStore implements AtomicDeviceStore {
  constructor(private readonly prisma: PrismaClient) {}

  async getChallenge(id: string): Promise<EnrollmentChallengeRecord | null> {
    const row = await this.prisma.enrollmentChallenge.findUnique({ where: { id } });
    return row ? toChallenge(row) : null;
  }

  async getDevice(id: string): Promise<DeviceRecord | null> {
    const row = await this.prisma.device.findUnique({ where: { id } });
    return row ? toDevice(row) : null;
  }

  async createOrReturnEnrollmentChallenge(request: EnrollmentChallengeRequest): Promise<EnrollmentChallengeResult> {
    const now = request.now ?? Date.now();
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${request.workspaceId}::uuid FOR UPDATE`;
        const workspace = await tx.workspace.findUnique({ where: { id: request.workspaceId }, select: { id: true, organizationId: true, active: true, organization: { select: { active: true } } } });
        if (!workspace || !workspace.active || !workspace.organization.active || workspace.organizationId !== request.organizationId) {
          throw new CloudDomainError("WORKSPACE_ORGANIZATION_MISMATCH", "workspace is not active in the requested organization", 403);
        }
        const device = await tx.device.findUnique({ where: { id: request.deviceId } });
        if (device && (device.organizationId !== request.organizationId || device.workspaceId !== request.workspaceId)) {
          throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is bound to another organization or workspace", 409);
        }
        if (device?.status === PrismaDeviceStatus.REVOKED) throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
        const existing = await tx.enrollmentChallenge.findFirst({
          where: { deviceId: request.deviceId, organizationId: request.organizationId, workspaceId: request.workspaceId, consumedAt: null, expiresAt: { gt: new Date(now) } },
          orderBy: { createdAt: "desc" },
        });
        if (existing) return { challengeId: existing.id, deviceId: existing.deviceId, organizationId: existing.organizationId, workspaceId: existing.workspaceId, nonce: existing.nonce, expiresAt: existing.expiresAt.getTime(), reused: true };
        const created = await tx.enrollmentChallenge.create({ data: {
          id: randomUUID(),
          organizationId: request.organizationId,
          workspaceId: request.workspaceId,
          deviceId: request.deviceId,
          createdByUserId: request.createdByUserId,
          nonce: randomBytes(32).toString("base64url"),
          expiresAt: new Date(now + 5 * 60_000),
        } });
        return { challengeId: created.id, deviceId: created.deviceId, organizationId: created.organizationId, workspaceId: created.workspaceId, nonce: created.nonce, expiresAt: created.expiresAt.getTime(), reused: false };
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new CloudDomainError("ENROLLMENT_CHALLENGE_CONFLICT", "enrollment challenge could not be created", 409);
      throw error;
    }
  }

  async enrollDeviceAtomically(request: AtomicEnrollmentRequest): Promise<DeviceRecord> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "EnrollmentChallenge" WHERE "id" = ${request.request.challengeId}::uuid FOR UPDATE`;
        const challenge = await tx.enrollmentChallenge.findUnique({ where: { id: request.request.challengeId } });
        if (!challenge || challenge.consumedAt || challenge.expiresAt.getTime() <= request.now) throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
        if (challenge.organizationId !== request.request.organizationId || challenge.workspaceId !== request.request.workspaceId || challenge.deviceId !== request.request.deviceId || challenge.nonce !== request.request.nonce) {
          throw new CloudDomainError("ENROLLMENT_BINDING_MISMATCH", "enrollment challenge binding does not match", 403);
        }
        const existing = await tx.device.findUnique({ where: { id: request.request.deviceId } });
        if (existing) {
          if (existing.organizationId !== request.request.organizationId || existing.workspaceId !== request.request.workspaceId) throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is bound to another organization or workspace", 409);
          if (existing.status === PrismaDeviceStatus.REVOKED) throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
          if (existing.publicKeyHash !== request.publicKeyHash) throw new CloudDomainError("DEVICE_KEY_MISMATCH", "device key does not match the existing installation identity", 409);
          const consumed = await tx.enrollmentChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: new Date(request.now) } });
          if (consumed.count !== 1) throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or already consumed", 409);
          await tx.deviceEnrollment.create({ data: { deviceId: existing.id, challengeId: challenge.id, approvedByUserId: request.human.userId ?? null } });
          return toDevice(existing);
        }
        const consumed = await tx.enrollmentChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: new Date(request.now) } });
        if (consumed.count !== 1) throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or already consumed", 409);
        const created = await tx.device.create({ data: {
          id: request.request.deviceId,
          organizationId: request.request.organizationId,
          workspaceId: request.request.workspaceId,
          publicKeyPem: request.request.publicKeyPem,
          publicKeyHash: request.publicKeyHash,
          status: PrismaDeviceStatus.ACTIVE,
          revokedAt: null,
          revokedByUserId: null,
        } });
        await tx.deviceEnrollment.create({ data: { deviceId: created.id, challengeId: challenge.id, approvedByUserId: request.human.userId ?? null } });
        return toDevice(created);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new CloudDomainError("PUBLIC_KEY_ALREADY_REGISTERED", "public key is already registered", 409);
      throw error;
    }
  }

  async recordHeartbeatAtomically(request: HeartbeatRequest, now: number): Promise<{ deviceId: string; receivedAt: number }> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${request.deviceId}::uuid FOR UPDATE`;
        const device = await tx.device.findUnique({ where: { id: request.deviceId } });
        if (!device || device.status !== PrismaDeviceStatus.ACTIVE) throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
        if (device.organizationId !== request.organizationId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
        const nextLastHeartbeatAt = !device.lastHeartbeatAt || device.lastHeartbeatAt.getTime() < now
          ? new Date(now)
          : device.lastHeartbeatAt;
        await tx.heartbeat.create({ data: {
          deviceId: request.deviceId,
          organizationId: request.organizationId,
          issuedAt: new Date(request.issuedAt),
          nonce: request.nonce,
          status: request.status,
          runtimeVersion: request.runtimeVersion,
        } });
        await tx.device.update({ where: { id: request.deviceId }, data: { lastHeartbeatAt: nextLastHeartbeatAt } });
      });
      return { deviceId: request.deviceId, receivedAt: now };
    } catch (error) {
      if (isUniqueViolation(error)) throw new CloudDomainError("HEARTBEAT_REPLAY", "heartbeat nonce was already used", 409);
      throw error;
    }
  }

  async revokeDeviceAtomically(request: DeviceRevocationRequest): Promise<DeviceRevocationResult> {
    return this.prisma.$transaction(async (tx) => {
      const device = await tx.device.findUnique({ where: { id: request.deviceId } });
      if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
      if (device.organizationId !== request.organizationId || device.workspaceId !== request.workspaceId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
      const actorMembership = await tx.membership.findFirst({
        where: {
          userId: request.actorUserId,
          status: PrismaMembershipStatus.ACTIVE,
          workspace: {
            organizationId: request.organizationId,
            active: true,
            organization: { active: true },
          },
        },
        select: { id: true },
      });
      if (!actorMembership) throw new CloudDomainError("ACTOR_ORGANIZATION_MISMATCH", "revoke actor is not an active member of the organization", 403);
      if (device.status === PrismaDeviceStatus.REVOKED) return { deviceId: device.id, status: "REVOKED" as const, revokedAt: device.revokedAt?.getTime() ?? null, stateChanged: false };
      const revokedAt = request.now ?? Date.now();
      const updated = await tx.device.update({ where: { id: device.id }, data: { status: PrismaDeviceStatus.REVOKED, revokedAt: new Date(revokedAt), revokedByUserId: request.actorUserId } });
      await tx.auditEvent.create({ data: { organizationId: updated.organizationId, actorUserId: request.actorUserId, action: "DEVICE_REVOKED", resourceType: "DEVICE", resourceId: updated.id, metadata: { reason: request.reason } } });
      return { deviceId: updated.id, status: "REVOKED" as const, revokedAt, stateChanged: true };
    });
  }
}
