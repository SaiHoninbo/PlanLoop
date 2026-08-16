import { CloudDomainError } from "./errors.js";

export const DESKTOP_CONCURRENCY_DEFAULT_LIMIT = 1;
export const DESKTOP_CONCURRENCY_MIN_LIMIT = 1;
export const DESKTOP_CONCURRENCY_MAX_LIMIT = 32;
export const DESKTOP_HEARTBEAT_INTERVAL_SECONDS = 30;
export const DESKTOP_LEASE_TTL_SECONDS = 90;

export interface DesktopLeaseScope {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  now?: number;
}

export interface DesktopLeaseRecord {
  deviceId: string;
  membershipId: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface DesktopPolicyRecord {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  desktopConcurrentLimit: number;
  activeLeaseDeviceIds: readonly string[];
}

export interface DesktopDeviceSummary {
  deviceId: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string | null;
  status: "PENDING" | "ACTIVE" | "INACTIVE" | "REVOKED";
  desktopLeaseExpiresAt: number | null;
  leaseActive: boolean;
}

export interface DesktopPolicyUpdateRequest {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  actorUserId: string;
  desktopConcurrentLimit: number;
  now?: number;
}

export interface DesktopConcurrencyStore {
  acquireLease(scope: DesktopLeaseScope): Promise<DesktopLeaseRecord>;
  renewLease(scope: DesktopLeaseScope): Promise<DesktopLeaseRecord>;
  releaseLease(scope: DesktopLeaseScope): Promise<{ deviceId: string; released: boolean }>;
  getPolicy(scope: Omit<DesktopLeaseScope, "deviceId">): Promise<DesktopPolicyRecord>;
  updatePolicy(request: DesktopPolicyUpdateRequest): Promise<DesktopPolicyRecord>;
  listDevices(scope: Omit<DesktopLeaseScope, "deviceId">): Promise<readonly DesktopDeviceSummary[]>;
}

export function assertDesktopConcurrentLimit(value: number): number {
  if (!Number.isInteger(value) || value < DESKTOP_CONCURRENCY_MIN_LIMIT || value > DESKTOP_CONCURRENCY_MAX_LIMIT) {
    throw new CloudDomainError(
      "INVALID_DESKTOP_CONCURRENCY_LIMIT",
      `desktop concurrency limit must be an integer from ${DESKTOP_CONCURRENCY_MIN_LIMIT} to ${DESKTOP_CONCURRENCY_MAX_LIMIT}`,
      400,
    );
  }
  return value;
}

export function desktopLeaseExpiry(now: number, ttlSeconds = DESKTOP_LEASE_TTL_SECONDS): number {
  return now + ttlSeconds * 1_000;
}

function compareDeviceIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function activeLeaseDeviceIds(
  devices: readonly Pick<DesktopDeviceSummary, "deviceId" | "status" | "desktopLeaseExpiresAt">[],
  now: number,
): string[] {
  return devices
    .filter(device => device.status === "ACTIVE" && device.desktopLeaseExpiresAt !== null && device.desktopLeaseExpiresAt > now)
    .map(device => device.deviceId)
    .sort(compareDeviceIds);
}

type MemoryMembership = {
  organizationId: string;
  workspaceId: string;
  active: boolean;
  roleByUser: Map<string, string>;
  limit: number;
};

type MemoryDevice = DesktopDeviceSummary;

/** Small deterministic store used by unit/API tests. Production uses PrismaDesktopConcurrencyStore. */
export class InMemoryDesktopConcurrencyStore implements DesktopConcurrencyStore {
  private readonly memberships = new Map<string, MemoryMembership>();
  private readonly devices = new Map<string, MemoryDevice>();

  seedMembership(input: {
    organizationId: string;
    workspaceId: string;
    membershipId: string;
    active?: boolean;
    desktopConcurrentLimit?: number;
    roles?: Record<string, string>;
  }): void {
    this.memberships.set(input.membershipId, {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      active: input.active ?? true,
      roleByUser: new Map(Object.entries(input.roles ?? {})),
      limit: assertDesktopConcurrentLimit(input.desktopConcurrentLimit ?? DESKTOP_CONCURRENCY_DEFAULT_LIMIT),
    });
  }

  seedDevice(input: Omit<MemoryDevice, "leaseActive"> & { leaseActive?: boolean }): void {
    this.devices.set(input.deviceId, { ...input, leaseActive: input.leaseActive ?? false });
  }

  private membership(scope: { organizationId: string; workspaceId: string; membershipId: string }): MemoryMembership {
    const membership = this.memberships.get(scope.membershipId);
    if (!membership || membership.organizationId !== scope.organizationId || membership.workspaceId !== scope.workspaceId || !membership.active) {
      throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active membership is required", 403);
    }
    return membership;
  }

  private device(scope: DesktopLeaseScope): MemoryDevice {
    const device = this.devices.get(scope.deviceId);
    if (!device || device.organizationId !== scope.organizationId || device.workspaceId !== scope.workspaceId || device.membershipId !== scope.membershipId) {
      throw new CloudDomainError("DEVICE_BINDING_MISMATCH", "device is outside the requested membership scope", 403);
    }
    if (device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
    return device;
  }

  private active(scope: Omit<DesktopLeaseScope, "deviceId">, now: number): MemoryDevice[] {
    this.membership(scope);
    return [...this.devices.values()].filter(device => device.organizationId === scope.organizationId && device.workspaceId === scope.workspaceId && device.membershipId === scope.membershipId && device.status === "ACTIVE" && device.desktopLeaseExpiresAt !== null && device.desktopLeaseExpiresAt > now);
  }

  async acquireLease(scope: DesktopLeaseScope): Promise<DesktopLeaseRecord> {
    const now = scope.now ?? Date.now();
    const membership = this.membership(scope);
    const device = this.device(scope);
    if (device.desktopLeaseExpiresAt !== null && device.desktopLeaseExpiresAt > now) {
      return { deviceId: device.deviceId, membershipId: scope.membershipId, acquiredAt: now, expiresAt: device.desktopLeaseExpiresAt };
    }
    const active = this.active(scope, now);
    if (active.length >= membership.limit) throw new CloudDomainError("DESKTOP_CONCURRENCY_LIMIT_REACHED", "desktop concurrency limit has been reached", 409);
    const expiresAt = desktopLeaseExpiry(now);
    device.desktopLeaseExpiresAt = expiresAt;
    device.leaseActive = true;
    return { deviceId: device.deviceId, membershipId: scope.membershipId, acquiredAt: now, expiresAt };
  }

  async renewLease(scope: DesktopLeaseScope): Promise<DesktopLeaseRecord> {
    const now = scope.now ?? Date.now();
    const membership = this.membership(scope);
    const device = this.device(scope);
    if (device.desktopLeaseExpiresAt === null || device.desktopLeaseExpiresAt <= now) throw new CloudDomainError("DESKTOP_LEASE_EXPIRED", "desktop lease has expired", 409);
    const ranked = activeLeaseDeviceIds(this.active(scope, now), now);
    if (ranked.indexOf(scope.deviceId) >= membership.limit) throw new CloudDomainError("DESKTOP_CONCURRENCY_LIMIT_REACHED", "desktop lease is not in the deterministic renewal set", 409);
    const expiresAt = desktopLeaseExpiry(now);
    device.desktopLeaseExpiresAt = expiresAt;
    return { deviceId: device.deviceId, membershipId: scope.membershipId, acquiredAt: now, expiresAt };
  }

  async releaseLease(scope: DesktopLeaseScope): Promise<{ deviceId: string; released: boolean }> {
    this.membership(scope);
    const device = this.devices.get(scope.deviceId);
    if (!device || device.organizationId !== scope.organizationId || device.workspaceId !== scope.workspaceId || device.membershipId !== scope.membershipId) throw new CloudDomainError("DEVICE_BINDING_MISMATCH", "device is outside the requested membership scope", 403);
    const released = device.desktopLeaseExpiresAt !== null;
    device.desktopLeaseExpiresAt = null;
    device.leaseActive = false;
    return { deviceId: scope.deviceId, released };
  }

  async getPolicy(scope: Omit<DesktopLeaseScope, "deviceId">): Promise<DesktopPolicyRecord> {
    const membership = this.membership(scope);
    const now = Date.now();
    return { organizationId: scope.organizationId, workspaceId: scope.workspaceId, membershipId: scope.membershipId, desktopConcurrentLimit: membership.limit, activeLeaseDeviceIds: activeLeaseDeviceIds(this.active(scope, now), now) };
  }

  async updatePolicy(request: DesktopPolicyUpdateRequest): Promise<DesktopPolicyRecord> {
    const membership = this.membership(request);
    const role = membership.roleByUser.get(request.actorUserId);
    if (role !== "workspace_owner" && role !== "workspace_admin") throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "workspace administration is required", 403);
    membership.limit = assertDesktopConcurrentLimit(request.desktopConcurrentLimit);
    return this.getPolicy(request);
  }

  async listDevices(scope: Omit<DesktopLeaseScope, "deviceId">): Promise<readonly DesktopDeviceSummary[]> {
    this.membership(scope);
    const now = Date.now();
    return [...this.devices.values()].filter(device => device.organizationId === scope.organizationId && device.workspaceId === scope.workspaceId && device.membershipId === scope.membershipId).sort((left, right) => compareDeviceIds(left.deviceId, right.deviceId)).map(device => ({ ...device, leaseActive: device.status === "ACTIVE" && device.desktopLeaseExpiresAt !== null && device.desktopLeaseExpiresAt > now }));
  }
}
