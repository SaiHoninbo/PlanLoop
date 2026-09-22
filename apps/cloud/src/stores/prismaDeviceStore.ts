import { randomBytes, randomUUID } from "node:crypto";
import { ControlSessionStatus as PrismaControlSessionStatus, MembershipStatus as PrismaMembershipStatus, Prisma, PrismaClient, DeviceStatus as PrismaDeviceStatus } from "@prisma/client";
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
  EnrollmentRequestCreate,
  EnrollmentRequestRecord,
  EnrollmentRequestResult,
  EnrollmentApprovalRequest,
  DeviceEndpointRegistrationRecord,
  DeviceEndpointRegistrationRequest,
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
  membershipId: string | null;
  lastHeartbeatAt: Date | null;
  desktopLeaseExpiresAt?: Date | null;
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
    membershipId: row.membershipId,
    lastHeartbeatAt: row.lastHeartbeatAt?.getTime() ?? null,
    desktopLeaseExpiresAt: row.desktopLeaseExpiresAt?.getTime() ?? null,
    revokedAt: row.revokedAt?.getTime() ?? null,
    revokedByUserId: row.revokedByUserId,
  };
}

function toEnrollmentRequest(row: {
  id: string;
  idempotencyKey: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "CANCELLED";
  expiresAt: Date | null;
  decidedAt: Date | null;
  approvedByUserId: string | null;
}): EnrollmentRequestRecord {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    membershipId: row.membershipId,
    deviceId: row.deviceId,
    status: row.status,
    expiresAt: row.expiresAt?.getTime() ?? null,
    decidedAt: row.decidedAt?.getTime() ?? null,
    approvedByUserId: row.approvedByUserId,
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

function uniqueViolationTargets(error: unknown): string[] {
  if (!isUniqueViolation(error)) return [];
  const target = (error as Prisma.PrismaClientKnownRequestError).meta?.target;
  if (Array.isArray(target)) return target.map(String);
  return typeof target === "string" ? [target] : [];
}

function hasUniqueViolationTarget(error: unknown, targetName: string): boolean {
  return uniqueViolationTargets(error).some(target => target.includes(targetName));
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
        if (device?.status === PrismaDeviceStatus.ACTIVE) throw new CloudDomainError("ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN", "an active device must be revoked before reenrollment", 409);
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

  async getEnrollmentRequest(id: string): Promise<EnrollmentRequestRecord | null> {
    const row = await this.prisma.enrollmentRequest.findUnique({ where: { id } });
    return row ? toEnrollmentRequest(row) : null;
  }

  async getEnrollmentRequestByIdempotencyKey(idempotencyKey: string): Promise<EnrollmentRequestRecord | null> {
    const row = await this.prisma.enrollmentRequest.findUnique({ where: { idempotencyKey } });
    return row ? toEnrollmentRequest(row) : null;
  }

  private async readExistingEnrollmentResult(request: EnrollmentRequestCreate): Promise<EnrollmentRequestResult | null> {
    const existing = await this.prisma.enrollmentRequest.findUnique({ where: { idempotencyKey: request.idempotencyKey } });
    if (!existing) return null;
    if (existing.organizationId !== request.organizationId || existing.workspaceId !== request.workspaceId || existing.membershipId !== request.membershipId || existing.deviceId !== request.deviceId) {
      throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
    }
    const device = await this.prisma.device.findUnique({ where: { id: existing.deviceId } });
    if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
    if (
      device.organizationId !== request.organizationId ||
      device.workspaceId !== request.workspaceId ||
      (device.membershipId !== null && device.membershipId !== request.membershipId) ||
      device.publicKeyHash !== request.publicKeyHash
    ) {
      throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
    }
    return { request: toEnrollmentRequest(existing), device: toDevice(device) };
  }

  async createEnrollmentRequestAtomically(request: EnrollmentRequestCreate): Promise<EnrollmentRequestResult> {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${request.workspaceId}::uuid FOR UPDATE`;
        const workspace = await tx.workspace.findUnique({ where: { id: request.workspaceId }, select: { id: true, organizationId: true, active: true, organization: { select: { active: true } } } });
        const membership = await tx.membership.findUnique({ where: { id: request.membershipId }, select: { id: true, workspaceId: true, status: true } });
        if (!workspace || workspace.organizationId !== request.organizationId || !workspace.active || !workspace.organization.active || !membership || membership.workspaceId !== request.workspaceId || membership.status !== PrismaMembershipStatus.ACTIVE) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "membership is not active in the requested scope", 403);
        await tx.$queryRaw`SELECT "id" FROM "EnrollmentRequest" WHERE "idempotencyKey" = ${request.idempotencyKey} FOR UPDATE`;
        const existing = await tx.enrollmentRequest.findUnique({ where: { idempotencyKey: request.idempotencyKey } });
        if (existing) {
          if (existing.organizationId !== request.organizationId || existing.workspaceId !== request.workspaceId || existing.membershipId !== request.membershipId || existing.deviceId !== request.deviceId) throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
          const device = await tx.device.findUnique({ where: { id: existing.deviceId } });
          if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
          if (
            device.organizationId !== request.organizationId ||
            device.workspaceId !== request.workspaceId ||
            (device.membershipId !== null && device.membershipId !== request.membershipId) ||
            device.publicKeyHash !== request.publicKeyHash
          ) throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "idempotency key is bound to different enrollment data", 409);
          if (existing.status === "APPROVED") {
            return { request: toEnrollmentRequest(existing), device: toDevice(device) };
          }
          if (existing.status !== "PENDING") {
            throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_RENEWABLE", "enrollment request is not renewable", 409);
          }
          if (!existing.expiresAt || existing.expiresAt.getTime() > request.now) {
            return { request: toEnrollmentRequest(existing), device: toDevice(device) };
          }
          if (device.status !== PrismaDeviceStatus.PENDING) {
            throw new CloudDomainError("DEVICE_NOT_PENDING", "device is not pending enrollment", 409);
          }
          const challenge = await tx.enrollmentChallenge.findUnique({ where: { id: request.challengeId } });
          if (!challenge || challenge.consumedAt || challenge.expiresAt.getTime() <= request.now || challenge.organizationId !== request.organizationId || challenge.workspaceId !== request.workspaceId || challenge.deviceId !== request.deviceId || challenge.nonce !== request.nonce) {
            throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
          }
          await tx.enrollmentChallenge.updateMany({
            where: {
              deviceId: request.deviceId,
              organizationId: request.organizationId,
              workspaceId: request.workspaceId,
              consumedAt: null,
              expiresAt: { lte: new Date(request.now) },
              id: { not: request.challengeId },
            },
            data: { consumedAt: new Date(request.now) },
          });
          const renewed = await tx.enrollmentRequest.update({ where: { id: existing.id }, data: { expiresAt: new Date(request.now + 10 * 60_000), updatedAt: new Date(request.now) } });
          return { request: toEnrollmentRequest(renewed), device: toDevice(device) };
        }
        const existingDevice = await tx.device.findUnique({ where: { id: request.deviceId } });
        if (existingDevice && (existingDevice.organizationId !== request.organizationId || existingDevice.workspaceId !== request.workspaceId)) throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is bound to another organization or workspace", 409);
        if (existingDevice?.status === PrismaDeviceStatus.REVOKED) throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
        if (existingDevice?.status === PrismaDeviceStatus.ACTIVE) throw new CloudDomainError("ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN", "an active device must be revoked before reenrollment", 409);
        if (existingDevice?.membershipId && existingDevice.membershipId !== request.membershipId) throw new CloudDomainError("DEVICE_MEMBERSHIP_CONFLICT", "device is bound to another membership", 409);
        if (existingDevice?.publicKeyHash && existingDevice.publicKeyHash !== request.publicKeyHash) throw new CloudDomainError("DEVICE_KEY_MISMATCH", "device key does not match the existing installation identity", 409);
        const challenge = await tx.enrollmentChallenge.findUnique({ where: { id: request.challengeId } });
        if (!challenge || challenge.consumedAt || challenge.expiresAt.getTime() <= request.now || challenge.organizationId !== request.organizationId || challenge.workspaceId !== request.workspaceId || challenge.deviceId !== request.deviceId) throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
        if (!existingDevice) {
          await tx.device.create({ data: {
            id: request.deviceId,
            organizationId: request.organizationId,
            workspaceId: request.workspaceId,
            publicKeyPem: request.publicKeyPem,
            publicKeyHash: request.publicKeyHash,
            status: PrismaDeviceStatus.ACTIVE,
            membershipId: request.membershipId,
          } });
        } else {
          await tx.device.update({ where: { id: existingDevice.id }, data: { status: PrismaDeviceStatus.ACTIVE, membershipId: request.membershipId, revokedAt: null, revokedByUserId: null } });
        }
        const row = await tx.enrollmentRequest.create({ data: {
          id: randomUUID(),
          idempotencyKey: request.idempotencyKey,
          organizationId: request.organizationId,
          workspaceId: request.workspaceId,
          membershipId: request.membershipId,
          deviceId: request.deviceId,
          status: "APPROVED",
          expiresAt: new Date(request.now + 10 * 60_000),
          decidedAt: new Date(request.now),
          approvedByUserId: null,
          updatedAt: new Date(request.now),
        } });
        await tx.enrollmentChallenge.update({ where: { id: request.challengeId }, data: { consumedAt: new Date(request.now) } });
        await tx.deviceEnrollment.create({ data: { deviceId: request.deviceId, challengeId: request.challengeId, approvedByUserId: null } });
        const device = await tx.device.findUniqueOrThrow({ where: { id: request.deviceId } });
        return { request: toEnrollmentRequest(row), device: toDevice(device) };
      });
    } catch (error) {
      if (hasUniqueViolationTarget(error, "publicKeyHash")) throw new CloudDomainError("PUBLIC_KEY_ALREADY_REGISTERED", "public key is already registered", 409);
      if (isUniqueViolation(error)) {
        const stable = await this.readExistingEnrollmentResult(request);
        if (stable) return stable;
        throw new CloudDomainError("ENROLLMENT_IDEMPOTENCY_CONFLICT", "enrollment request could not be created", 409);
      }
      throw error;
    }
  }

  async approveEnrollmentRequestAtomically(request: EnrollmentApprovalRequest): Promise<DeviceRecord> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "EnrollmentRequest" WHERE "id" = ${request.requestId}::uuid FOR UPDATE`;
      const enrollment = await tx.enrollmentRequest.findUnique({ where: { id: request.requestId } });
      if (!enrollment) throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_FOUND", "enrollment request was not found", 404);
      if (enrollment.organizationId !== request.organizationId || enrollment.workspaceId !== request.workspaceId) throw new CloudDomainError("ENROLLMENT_BINDING_MISMATCH", "enrollment request is outside the requested scope", 403);
      const approver = await tx.membership.findFirst({ where: { userId: request.actorUserId, workspaceId: request.workspaceId, status: PrismaMembershipStatus.ACTIVE, role: { in: ["workspace_owner", "workspace_admin"] }, workspace: { organizationId: request.organizationId, active: true, organization: { active: true } } }, select: { id: true } });
      if (!approver) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
      if (enrollment.status === "APPROVED") {
        const approved = await tx.device.findUnique({ where: { id: enrollment.deviceId } });
        if (!approved) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
        return toDevice(approved);
      }
      const now = request.now ?? Date.now();
      if (enrollment.status !== "PENDING" || (enrollment.expiresAt && enrollment.expiresAt.getTime() <= now)) throw new CloudDomainError("ENROLLMENT_REQUEST_NOT_APPROVABLE", "enrollment request is not pending", 409);
      const challenge = await tx.enrollmentChallenge.findFirst({ where: { deviceId: enrollment.deviceId, organizationId: enrollment.organizationId, workspaceId: enrollment.workspaceId, consumedAt: null }, orderBy: { createdAt: "desc" } });
      if (!challenge) throw new CloudDomainError("ENROLLMENT_CHALLENGE_INVALID", "enrollment challenge is invalid or expired", 409);
      await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${enrollment.deviceId}::uuid FOR UPDATE`;
      const device = await tx.device.findUnique({ where: { id: enrollment.deviceId } });
      if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 409);
      if (device.organizationId !== enrollment.organizationId || device.workspaceId !== enrollment.workspaceId) throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is outside the enrollment scope", 409);
      if (device.status === PrismaDeviceStatus.REVOKED) throw new CloudDomainError("DEVICE_REVOKED", "device is revoked", 409);
      if (device.membershipId && device.membershipId !== enrollment.membershipId) throw new CloudDomainError("DEVICE_MEMBERSHIP_CONFLICT", "device is bound to another membership", 409);
      const updated = await tx.device.update({ where: { id: device.id }, data: { status: PrismaDeviceStatus.ACTIVE, membershipId: enrollment.membershipId, revokedAt: null, revokedByUserId: null } });
      await tx.enrollmentRequest.update({ where: { id: enrollment.id }, data: { status: "APPROVED", decidedAt: new Date(now), approvedByUserId: request.actorUserId, updatedAt: new Date(now) } });
      await tx.enrollmentChallenge.update({ where: { id: challenge.id }, data: { consumedAt: new Date(now) } });
      await tx.deviceEnrollment.create({ data: { deviceId: updated.id, challengeId: challenge.id, approvedByUserId: request.actorUserId } });
      return toDevice(updated);
    });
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
          status: PrismaDeviceStatus.PENDING,
          revokedAt: null,
          revokedByUserId: null,
          membershipId: null,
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
      // Revoke, session creation, and endpoint registration all serialize on
      // the same Device row. This prevents an active session/endpoint from
      // being created after the revoke has passed its authorization check.
      await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${request.deviceId}::uuid FOR UPDATE`;
      const device = await tx.device.findUnique({ where: { id: request.deviceId } });
      if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
      if (device.organizationId !== request.organizationId || device.workspaceId !== request.workspaceId) throw new CloudDomainError("ORGANIZATION_MISMATCH", "device does not belong to this organization", 403);
      const actorMembership = await tx.membership.findFirst({
        where: {
          userId: request.actorUserId,
          status: PrismaMembershipStatus.ACTIVE,
          workspaceId: request.workspaceId,
          workspace: {
            organizationId: request.organizationId,
            active: true,
            organization: { active: true },
          },
        },
        select: { id: true },
      });
      if (!actorMembership) throw new CloudDomainError("ACTOR_ORGANIZATION_MISMATCH", "revoke actor is not an active member of the organization", 403);
      const endpoint = await tx.deviceEndpointRegistration.findUnique({ where: { deviceId: device.id } });
      const endpointIdentity = endpoint?.endpointIdentity ?? null;
      const firstTransition = device.status !== PrismaDeviceStatus.REVOKED;
      const activeTransition = device.status === PrismaDeviceStatus.ACTIVE;
      const requestedRevocationAt = request.now ?? Date.now();
      // Preserve the original device history on retries. A missing legacy
      // timestamp is repaired only in the convergence timestamp used for
      // dependent rows; the device's original fields are not rewritten.
      const convergenceAt = device.revokedAt?.getTime() ?? requestedRevocationAt;
      const updated = firstTransition
        ? await tx.device.update({
          where: { id: device.id },
          data: {
            status: PrismaDeviceStatus.REVOKED,
            revokedAt: new Date(requestedRevocationAt),
            revokedByUserId: request.actorUserId,
            desktopLeaseExpiresAt: null,
          },
        })
        : (device.desktopLeaseExpiresAt === null
          ? device
          : await tx.device.update({ where: { id: device.id }, data: { desktopLeaseExpiresAt: null } }));

      if (endpoint?.status === "ACTIVE") {
        await tx.deviceEndpointRegistration.update({
          where: { deviceId: device.id },
          data: { status: "REVOKED", revokedAt: endpoint.revokedAt ?? new Date(convergenceAt) },
        });
      }

      // Lock candidate sessions after the Device row, matching createSession's
      // lock ordering. All cleanup remains in this single transaction.
      await tx.$queryRaw`
        SELECT "id"
        FROM "ControlSession"
        WHERE "organizationId" = ${device.organizationId}::uuid
          AND "workspaceId" = ${device.workspaceId}::uuid
          AND "deviceId" = ${device.id}::uuid
          AND "status" = 'ACTIVE'
        ORDER BY "id"
        FOR UPDATE
      `;
      const activeSessions = await tx.controlSession.findMany({
        where: {
          organizationId: device.organizationId,
          workspaceId: device.workspaceId,
          deviceId: device.id,
          status: PrismaControlSessionStatus.ACTIVE,
        },
        orderBy: { id: "asc" },
      });
      for (const session of activeSessions) {
        await tx.readonlyCapability.updateMany({
          where: { sessionId: session.id, deviceId: device.id, workspaceId: device.workspaceId, revokedAt: null },
          data: { revokedAt: new Date(convergenceAt) },
        });
        const closed = await tx.controlSession.update({
          where: { id: session.id },
          data: {
            status: PrismaControlSessionStatus.CLOSED,
            closedAt: new Date(convergenceAt),
            authorityRevision: { increment: 1 },
          },
        });
        await tx.auditEvent.create({
          data: {
            organizationId: closed.organizationId,
            actorUserId: request.actorUserId,
            action: "CONTROL_SESSION_CLOSED",
            resourceType: "CONTROL_SESSION",
            resourceId: closed.id,
            metadata: {
              authorityRevisionBefore: session.authorityRevision,
              authorityRevisionAfter: closed.authorityRevision,
            },
          },
        });
      }
      if (activeTransition) {
        await tx.auditEvent.create({ data: { organizationId: updated.organizationId, actorUserId: request.actorUserId, action: "DEVICE_REVOKED", resourceType: "DEVICE", resourceId: updated.id, metadata: { reason: request.reason } } });
      }
      return {
        deviceId: updated.id,
        status: PrismaDeviceStatus.REVOKED,
        revokedAt: updated.revokedAt?.getTime() ?? null,
        stateChanged: firstTransition,
        endpointIdentity,
      };
    });
  }

  async registerEndpointAtomically(request: DeviceEndpointRegistrationRequest): Promise<DeviceEndpointRegistrationRecord> {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${request.deviceId}::uuid FOR UPDATE`;
        const device = await tx.device.findUnique({ where: { id: request.deviceId } });
        if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
        if (device.organizationId !== request.organizationId || device.workspaceId !== request.workspaceId) throw new CloudDomainError("DEVICE_BINDING_CONFLICT", "device is outside the requested scope", 403);
        if (device.status !== PrismaDeviceStatus.ACTIVE) throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 409);
        const existing = await tx.deviceEndpointRegistration.findUnique({ where: { deviceId: device.id } });
        if (existing) {
          if (existing.endpointIdentity !== request.endpointIdentity) throw new CloudDomainError("ENDPOINT_REASSIGNMENT_FORBIDDEN", "device endpoint identity cannot be reassigned", 409);
          if (existing.status !== "ACTIVE") throw new CloudDomainError("ENDPOINT_REVOKED", "device endpoint is revoked", 409);
          return { deviceId: existing.deviceId, endpointIdentity: existing.endpointIdentity, status: existing.status, revokedAt: existing.revokedAt?.getTime() ?? null };
        }
        const created = await tx.deviceEndpointRegistration.create({ data: { id: randomUUID(), deviceId: device.id, endpointIdentity: request.endpointIdentity, status: "ACTIVE" } });
        return { deviceId: created.deviceId, endpointIdentity: created.endpointIdentity, status: created.status, revokedAt: created.revokedAt?.getTime() ?? null };
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new CloudDomainError("ENDPOINT_IDENTITY_CONFLICT", "endpoint identity is already registered", 409);
      throw error;
    }
  }

  async findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]> {
    const rows = await this.prisma.deviceEndpointRegistration.findMany({
      where: { endpointIdentity },
      select: { deviceId: true, endpointIdentity: true, status: true, revokedAt: true },
    });
    return rows.map(row => ({
      deviceId: row.deviceId,
      endpointIdentity: row.endpointIdentity,
      status: row.status,
      revokedAt: row.revokedAt?.getTime() ?? null,
    }));
  }
}
