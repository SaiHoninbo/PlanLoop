import { describe, expect, it } from "vitest";
import {
  DESKTOP_LEASE_TTL_SECONDS,
  InMemoryDesktopConcurrencyStore,
} from "../src/desktopConcurrencyService.js";

const organizationId = "00000000-0000-0000-0000-000000000001";
const workspaceId = "00000000-0000-0000-0000-000000000002";
const membershipId = "00000000-0000-0000-0000-000000000003";
const ownerId = "00000000-0000-0000-0000-000000000004";
const scope = { organizationId, workspaceId, membershipId };

function device(deviceId: string) {
  return { deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE" as const, desktopLeaseExpiresAt: null };
}

describe("desktop concurrency authority", () => {
  it("defaults to one slot and rejects the second device without changing device status", async () => {
    const store = new InMemoryDesktopConcurrencyStore();
    store.seedMembership({ ...scope, roles: { [ownerId]: "workspace_owner" } });
    store.seedDevice(device("00000000-0000-0000-0000-000000000010"));
    store.seedDevice(device("00000000-0000-0000-0000-000000000011"));
    await store.acquireLease({ ...scope, deviceId: "00000000-0000-0000-0000-000000000010", now: 1_000 });
    await expect(store.acquireLease({ ...scope, deviceId: "00000000-0000-0000-0000-000000000011", now: 1_000 })).rejects.toMatchObject({ code: "DESKTOP_CONCURRENCY_LIMIT_REACHED" });
    const devices = await store.listDevices(scope);
    expect(devices.every(item => item.status === "ACTIVE")).toBe(true);
    expect(devices.find(item => item.deviceId.endsWith("011"))?.desktopLeaseExpiresAt).toBeNull();
  });

  it("releases immediately and permits the next device", async () => {
    const store = new InMemoryDesktopConcurrencyStore();
    store.seedMembership(scope);
    store.seedDevice(device("00000000-0000-0000-0000-000000000010"));
    store.seedDevice(device("00000000-0000-0000-0000-000000000011"));
    await store.acquireLease({ ...scope, deviceId: "00000000-0000-0000-0000-000000000010", now: 1_000 });
    await store.releaseLease({ ...scope, deviceId: "00000000-0000-0000-0000-000000000010", now: 1_001 });
    await expect(store.acquireLease({ ...scope, deviceId: "00000000-0000-0000-0000-000000000011", now: 1_002 })).resolves.toBeTruthy();
  });

  it("keeps existing leases until expiry and renews only first deviceId", async () => {
    const store = new InMemoryDesktopConcurrencyStore();
    store.seedMembership({ ...scope, desktopConcurrentLimit: 2, roles: { [ownerId]: "workspace_owner" } });
    const ids = ["00000000-0000-0000-0000-000000000011", "00000000-0000-0000-0000-000000000010"];
    ids.forEach(id => store.seedDevice(device(id)));
    await Promise.all(ids.map(deviceId => store.acquireLease({ ...scope, deviceId, now: 1_000 })));
    await store.updatePolicy({ ...scope, actorUserId: ownerId, desktopConcurrentLimit: 1, now: 1_001 });
    await expect(store.renewLease({ ...scope, deviceId: ids[0], now: 1_002 })).rejects.toMatchObject({ code: "DESKTOP_CONCURRENCY_LIMIT_REACHED" });
    await expect(store.renewLease({ ...scope, deviceId: ids[1], now: 1_002 })).resolves.toBeTruthy();
  });

  it("expires leases and renews within the fixed 90 second window", async () => {
    const store = new InMemoryDesktopConcurrencyStore();
    store.seedMembership(scope);
    store.seedDevice(device("00000000-0000-0000-0000-000000000010"));
    const lease = await store.acquireLease({ ...scope, deviceId: "00000000-0000-0000-0000-000000000010", now: 1_000 });
    expect(lease.expiresAt).toBe(1_000 + DESKTOP_LEASE_TTL_SECONDS * 1_000);
    await expect(store.renewLease({ ...scope, deviceId: "00000000-0000-0000-0000-000000000010", now: lease.expiresAt })).rejects.toMatchObject({ code: "DESKTOP_LEASE_EXPIRED" });
  });

  it("requires workspace administration for policy updates", async () => {
    const store = new InMemoryDesktopConcurrencyStore();
    store.seedMembership({ ...scope, roles: { [ownerId]: "workspace_member" } });
    await expect(store.updatePolicy({ ...scope, actorUserId: ownerId, desktopConcurrentLimit: 2 })).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
    const adminStore = new InMemoryDesktopConcurrencyStore();
    adminStore.seedMembership({ ...scope, roles: { [ownerId]: "workspace_owner" } });
    await expect(adminStore.updatePolicy({ ...scope, actorUserId: ownerId, desktopConcurrentLimit: 33 })).rejects.toMatchObject({ code: "INVALID_DESKTOP_CONCURRENCY_LIMIT" });
  });
});
