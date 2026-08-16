import { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "../errors.js";
import {
  assertDesktopConcurrentLimit,
  activeLeaseDeviceIds,
  desktopLeaseExpiry,
  type DesktopConcurrencyStore,
  type DesktopDeviceSummary,
  type DesktopLeaseRecord,
  type DesktopLeaseScope,
  type DesktopPolicyRecord,
  type DesktopPolicyUpdateRequest,
} from "../desktopConcurrencyService.js";

type Tx = any;

function asDate(value: Date | null): number | null {
  return value?.getTime() ?? null;
}

function toDevice(row: any, now: number): DesktopDeviceSummary {
  const expiresAt = asDate(row.desktopLeaseExpiresAt ?? null);
  return {
    deviceId: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    membershipId: row.membershipId,
    status: row.status,
    desktopLeaseExpiresAt: expiresAt,
    leaseActive: row.status === "ACTIVE" && expiresAt !== null && expiresAt > now,
  };
}

function ensureScope(scope: { organizationId: string; workspaceId: string; membershipId: string }, organization: any, workspace: any, membership: any): void {
  if (!organization || !organization.active) throw new CloudDomainError("ORGANIZATION_NOT_ACTIVE", "organization is not active", 403);
  if (!workspace || workspace.organizationId !== scope.organizationId || !workspace.active) throw new CloudDomainError("WORKSPACE_NOT_ACTIVE", "workspace is not active in the requested organization", 403);
  if (!membership || membership.workspaceId !== scope.workspaceId || membership.status !== "ACTIVE") throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
}

async function lockScope(tx: Tx, scope: { organizationId: string; workspaceId: string; membershipId: string }): Promise<{ organization: any; workspace: any; membership: any }> {
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${scope.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${scope.workspaceId}::uuid AND "organizationId" = ${scope.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${scope.membershipId}::uuid AND "workspaceId" = ${scope.workspaceId}::uuid FOR UPDATE`;
  const organization = await tx.organization.findUnique({ where: { id: scope.organizationId }, select: { id: true, active: true } });
  const workspace = await tx.workspace.findUnique({ where: { id: scope.workspaceId }, select: { id: true, organizationId: true, active: true } });
  const membership = await tx.membership.findUnique({ where: { id: scope.membershipId }, select: { id: true, workspaceId: true, status: true, desktopConcurrentLimit: true, userId: true, role: true } });
  ensureScope(scope, organization, workspace, membership);
  return { organization, workspace, membership };
}

async function lockDevices(tx: Tx, scope: { workspaceId: string; membershipId: string }): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "membershipId" = ${scope.membershipId}::uuid ORDER BY "id" ASC FOR UPDATE`;
}

function leaseFromDevice(device: any, now: number): DesktopLeaseRecord {
  const expiresAt = asDate(device.desktopLeaseExpiresAt);
  if (expiresAt === null) throw new CloudDomainError("DESKTOP_LEASE_NOT_ACTIVE", "desktop lease is not active", 409);
  return { deviceId: device.id, membershipId: device.membershipId, acquiredAt: now, expiresAt };
}

export class PrismaDesktopConcurrencyStore implements DesktopConcurrencyStore {
  constructor(private readonly prisma: PrismaClient) {}

  async acquireLease(scope: DesktopLeaseScope): Promise<DesktopLeaseRecord> {
    const now = scope.now ?? Date.now();
    return this.prisma.$transaction(async (tx: Tx) => {
      const { membership } = await lockScope(tx, scope);
      await lockDevices(tx, scope);
      const device = await tx.device.findUnique({ where: { id: scope.deviceId } });
      if (!device || device.organizationId !== scope.organizationId || device.workspaceId !== scope.workspaceId || device.membershipId !== scope.membershipId) throw new CloudDomainError("DEVICE_BINDING_MISMATCH", "device is outside the requested membership scope", 403);
      if (device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
      const currentExpiry = asDate(device.desktopLeaseExpiresAt);
      if (currentExpiry !== null && currentExpiry > now) return leaseFromDevice(device, now);
      const devices = await tx.device.findMany({ where: { organizationId: scope.organizationId, workspaceId: scope.workspaceId, membershipId: scope.membershipId }, orderBy: { id: "asc" } });
      const activeIds = activeLeaseDeviceIds(devices.map((row: any) => toDevice(row, now)), now);
      if (activeIds.length >= membership.desktopConcurrentLimit) throw new CloudDomainError("DESKTOP_CONCURRENCY_LIMIT_REACHED", "desktop concurrency limit has been reached", 409);
      const expiresAt = desktopLeaseExpiry(now);
      const updated = await tx.device.update({ where: { id: scope.deviceId }, data: { desktopLeaseExpiresAt: new Date(expiresAt) } });
      await tx.auditEvent.create({ data: { organizationId: scope.organizationId, actorUserId: null, action: "DESKTOP_LEASE_ACQUIRED", resourceType: "DEVICE", resourceId: scope.deviceId, metadata: { membershipId: scope.membershipId, expiresAt } } });
      return leaseFromDevice(updated, now);
    });
  }

  async renewLease(scope: DesktopLeaseScope): Promise<DesktopLeaseRecord> {
    const now = scope.now ?? Date.now();
    return this.prisma.$transaction(async (tx: Tx) => {
      const { membership } = await lockScope(tx, scope);
      await lockDevices(tx, scope);
      const device = await tx.device.findUnique({ where: { id: scope.deviceId } });
      if (!device || device.organizationId !== scope.organizationId || device.workspaceId !== scope.workspaceId || device.membershipId !== scope.membershipId) throw new CloudDomainError("DEVICE_BINDING_MISMATCH", "device is outside the requested membership scope", 403);
      if (device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
      const currentExpiry = asDate(device.desktopLeaseExpiresAt);
      if (currentExpiry === null || currentExpiry <= now) throw new CloudDomainError("DESKTOP_LEASE_EXPIRED", "desktop lease has expired", 409);
      const devices = await tx.device.findMany({ where: { organizationId: scope.organizationId, workspaceId: scope.workspaceId, membershipId: scope.membershipId }, orderBy: { id: "asc" } });
      const activeIds = activeLeaseDeviceIds(devices.map((row: any) => toDevice(row, now)), now);
      if (activeIds.indexOf(scope.deviceId) < 0 || activeIds.indexOf(scope.deviceId) >= membership.desktopConcurrentLimit) throw new CloudDomainError("DESKTOP_CONCURRENCY_LIMIT_REACHED", "desktop lease is not in the deterministic renewal set", 409);
      const expiresAt = desktopLeaseExpiry(now);
      const updated = await tx.device.update({ where: { id: scope.deviceId }, data: { desktopLeaseExpiresAt: new Date(expiresAt) } });
      await tx.auditEvent.create({ data: { organizationId: scope.organizationId, actorUserId: null, action: "DESKTOP_LEASE_RENEWED", resourceType: "DEVICE", resourceId: scope.deviceId, metadata: { membershipId: scope.membershipId, expiresAt, ranking: activeIds } } });
      return leaseFromDevice(updated, now);
    });
  }

  async releaseLease(scope: DesktopLeaseScope): Promise<{ deviceId: string; released: boolean }> {
    return this.prisma.$transaction(async (tx: Tx) => {
      await lockScope(tx, scope);
      await lockDevices(tx, scope);
      const device = await tx.device.findUnique({ where: { id: scope.deviceId } });
      if (!device || device.organizationId !== scope.organizationId || device.workspaceId !== scope.workspaceId || device.membershipId !== scope.membershipId) throw new CloudDomainError("DEVICE_BINDING_MISMATCH", "device is outside the requested membership scope", 403);
      const released = device.desktopLeaseExpiresAt !== null;
      if (released) {
        await tx.device.update({ where: { id: scope.deviceId }, data: { desktopLeaseExpiresAt: null } });
        await tx.auditEvent.create({ data: { organizationId: scope.organizationId, actorUserId: null, action: "DESKTOP_LEASE_RELEASED", resourceType: "DEVICE", resourceId: scope.deviceId, metadata: { membershipId: scope.membershipId } } });
      }
      return { deviceId: scope.deviceId, released };
    });
  }

  async getPolicy(scope: Omit<DesktopLeaseScope, "deviceId">): Promise<DesktopPolicyRecord> {
    const now = Date.now();
    return this.prisma.$transaction(async (tx: Tx) => {
      const { membership } = await lockScope(tx, scope);
      const devices = await tx.device.findMany({ where: { organizationId: scope.organizationId, workspaceId: scope.workspaceId, membershipId: scope.membershipId }, orderBy: { id: "asc" } });
      return { organizationId: scope.organizationId, workspaceId: scope.workspaceId, membershipId: scope.membershipId, desktopConcurrentLimit: membership.desktopConcurrentLimit, activeLeaseDeviceIds: activeLeaseDeviceIds(devices.map((row: any) => toDevice(row, now)), now) };
    });
  }

  async updatePolicy(request: DesktopPolicyUpdateRequest): Promise<DesktopPolicyRecord> {
    const limit = assertDesktopConcurrentLimit(request.desktopConcurrentLimit);
    const now = request.now ?? Date.now();
    return this.prisma.$transaction(async (tx: Tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${request.organizationId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${request.workspaceId}::uuid AND "organizationId" = ${request.organizationId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "workspaceId" = ${request.workspaceId}::uuid AND ("id" = ${request.membershipId}::uuid OR "userId" = ${request.actorUserId}::uuid) ORDER BY "id" ASC FOR UPDATE`;
      const target = await tx.membership.findUnique({ where: { id: request.membershipId }, select: { id: true, workspaceId: true, status: true, userId: true, role: true, desktopConcurrentLimit: true } });
      const actor = await tx.membership.findFirst({ where: { userId: request.actorUserId, workspaceId: request.workspaceId }, select: { id: true, status: true, role: true, workspaceId: true } });
      const organization = await tx.organization.findUnique({ where: { id: request.organizationId }, select: { id: true, active: true } });
      const workspace = await tx.workspace.findUnique({ where: { id: request.workspaceId }, select: { id: true, organizationId: true, active: true } });
      ensureScope(request, organization, workspace, target);
      if (!actor || actor.workspaceId !== request.workspaceId || actor.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(actor.role)) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace administration is required", 403);
      await lockDevices(tx, request);
      const updated = await tx.membership.update({ where: { id: request.membershipId }, data: { desktopConcurrentLimit: limit } });
      await tx.auditEvent.create({ data: { organizationId: request.organizationId, actorUserId: request.actorUserId, action: "DESKTOP_POLICY_UPDATED", resourceType: "MEMBERSHIP", resourceId: request.membershipId, metadata: { previousLimit: target.desktopConcurrentLimit, nextLimit: limit, existingLeasesPreservedUntilExpiry: true } } });
      const devices = await tx.device.findMany({ where: { organizationId: request.organizationId, workspaceId: request.workspaceId, membershipId: request.membershipId }, orderBy: { id: "asc" } });
      return { organizationId: request.organizationId, workspaceId: request.workspaceId, membershipId: updated.id, desktopConcurrentLimit: updated.desktopConcurrentLimit, activeLeaseDeviceIds: activeLeaseDeviceIds(devices.map((row: any) => toDevice(row, now)), now) };
    });
  }

  async listDevices(scope: Omit<DesktopLeaseScope, "deviceId">): Promise<readonly DesktopDeviceSummary[]> {
    const now = Date.now();
    return this.prisma.$transaction(async (tx: Tx) => {
      await lockScope(tx, scope);
      const devices = await tx.device.findMany({ where: { organizationId: scope.organizationId, workspaceId: scope.workspaceId, membershipId: scope.membershipId }, orderBy: { id: "asc" } });
      return devices.map((row: any) => toDevice(row, now));
    });
  }
}
