import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalDeviceProofBytes, canonicalHeartbeatBytes } from "@planloop/shared-contracts";
import { enrollDevice, InMemoryDeviceStore, recordHeartbeat, type DeviceReadStore } from "../src/deviceService.js";

const now = Date.parse("2026-07-17T00:00:00.000Z");
const issuedAt = new Date(now).toISOString();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const replacementKeyPair = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const replacementPublicKeyPem = replacementKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const human = { subject: "user-1", normalizedIssuer: "https://idp.example", organizationId: "org-1", providerBindingId: "binding-1", tenantClaimValue: null, claims: {}, membershipActive: true, role: "workspace_owner" };

function proof(input: { deviceId?: string; challengeId?: string; nonce?: string } = {}, key = privateKey) {
  return sign(null, Buffer.from(canonicalDeviceProofBytes({ organizationId: "org-1", workspaceId: "workspace-1", deviceId: input.deviceId ?? "device-1", challengeId: input.challengeId ?? "challenge-1", nonce: input.nonce ?? "nonce-1", issuedAt })), key).toString("base64url");
}

describe("device proof and heartbeat", () => {
  const readOnlyStore: DeviceReadStore = {
    getChallenge: async () => null,
    getDevice: async () => null,
  };

  it("exposes atomic challenge, enrollment, heartbeat, and revoke operations", () => {
    const store = new InMemoryDeviceStore();

    expect(typeof store.createOrReturnEnrollmentChallenge).toBe("function");
    expect(typeof store.enrollDeviceAtomically).toBe("function");
    expect(typeof store.recordHeartbeatAtomically).toBe("function");
    expect(typeof store.revokeDeviceAtomically).toBe("function");
  });

  it("enrolls with human authorization plus device proof", async () => {
    const store = new InMemoryDeviceStore();
    store.addChallenge({ id: "challenge-1", organizationId: "org-1", workspaceId: "workspace-1", nonce: "nonce-1", expiresAt: now + 60_000, consumedAt: null });
    const device = await enrollDevice(human, { deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", challengeId: "challenge-1", nonce: "nonce-1", issuedAt, publicKeyPem, deviceKeySignature: proof() }, store, now);
    expect(device.status).toBe("ACTIVE");
  });

  it("accepts heartbeat with device proof and no human bearer token", async () => {
    const store = new InMemoryDeviceStore();
    store.addChallenge({ id: "challenge-1", organizationId: "org-1", workspaceId: "workspace-1", nonce: "nonce-1", expiresAt: now + 60_000, consumedAt: null });
    await enrollDevice(human, { deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", challengeId: "challenge-1", nonce: "nonce-1", issuedAt, publicKeyPem, deviceKeySignature: proof() }, store, now);
    const heartbeat = { deviceId: "device-1", organizationId: "org-1", issuedAt, nonce: "heartbeat-1", status: "ONLINE" as const, runtimeVersion: "1.0.0", deviceKeySignature: sign(null, Buffer.from(canonicalHeartbeatBytes({ organizationId: "org-1", deviceId: "device-1", issuedAt, nonce: "heartbeat-1", status: "ONLINE", runtimeVersion: "1.0.0" })), privateKey).toString("base64url") };
    expect((await recordHeartbeat(heartbeat, store, now)).deviceId).toBe("device-1");
    await expect(recordHeartbeat(heartbeat, store, now)).rejects.toMatchObject({ code: "HEARTBEAT_REPLAY" });
  });

  it("rejects heartbeat organization mismatch", async () => {
    const store = new InMemoryDeviceStore();
    await store.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", publicKeyPem, status: "ACTIVE", lastHeartbeatAt: null });
    await expect(recordHeartbeat({ deviceId: "device-1", organizationId: "org-2", issuedAt, nonce: "heartbeat-2", status: "ONLINE", runtimeVersion: "1.0.0", deviceKeySignature: "bad" }, store, now)).rejects.toMatchObject({ code: "ORGANIZATION_MISMATCH" });
  });

  it("fails closed when enrollment has no atomic store", async () => {
    await expect(enrollDevice(human, {} as never, readOnlyStore)).rejects.toMatchObject({ code: "ATOMIC_DEVICE_STORE_REQUIRED", httpStatus: 500 });
  });

  it("fails closed when heartbeat has no atomic store", async () => {
    await expect(recordHeartbeat({} as never, readOnlyStore)).rejects.toMatchObject({ code: "ATOMIC_DEVICE_STORE_REQUIRED", httpStatus: 500 });
  });

  it("rejects a replacement key for the same installation identity", async () => {
    const store = new InMemoryDeviceStore();
    store.addChallenge({ id: "challenge-1", organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-1", nonce: "nonce-1", expiresAt: now + 60_000, consumedAt: null });
    await enrollDevice(human, { deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", challengeId: "challenge-1", nonce: "nonce-1", issuedAt, publicKeyPem, deviceKeySignature: proof() }, store, now);
    store.addChallenge({ id: "challenge-2", organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-1", nonce: "nonce-2", expiresAt: now + 60_000, consumedAt: null });
    await expect(enrollDevice(human, { deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", challengeId: "challenge-2", nonce: "nonce-2", issuedAt, publicKeyPem: replacementPublicKeyPem, deviceKeySignature: proof({ challengeId: "challenge-2", nonce: "nonce-2" }, replacementKeyPair.privateKey) }, store, now)).rejects.toMatchObject({ code: "DEVICE_KEY_MISMATCH" });
  });

  it("rejects reuse of a public key by another installation", async () => {
    const store = new InMemoryDeviceStore();
    store.addChallenge({ id: "challenge-1", organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-1", nonce: "nonce-1", expiresAt: now + 60_000, consumedAt: null });
    await enrollDevice(human, { deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", challengeId: "challenge-1", nonce: "nonce-1", issuedAt, publicKeyPem, deviceKeySignature: proof() }, store, now);
    store.addChallenge({ id: "challenge-2", organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-2", nonce: "nonce-2", expiresAt: now + 60_000, consumedAt: null });
    await expect(enrollDevice(human, { deviceId: "device-2", organizationId: "org-1", workspaceId: "workspace-1", challengeId: "challenge-2", nonce: "nonce-2", issuedAt, publicKeyPem, deviceKeySignature: proof({ deviceId: "device-2", challengeId: "challenge-2", nonce: "nonce-2" }) }, store, now)).rejects.toMatchObject({ code: "PUBLIC_KEY_ALREADY_REGISTERED" });
  });

  it("makes revoke idempotent and rejects subsequent heartbeat", async () => {
    const store = new InMemoryDeviceStore();
    store.addChallenge({ id: "challenge-1", organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-1", nonce: "nonce-1", expiresAt: now + 60_000, consumedAt: null });
    await enrollDevice(human, { deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", challengeId: "challenge-1", nonce: "nonce-1", issuedAt, publicKeyPem, deviceKeySignature: proof() }, store, now);
    const first = await store.revokeDeviceAtomically!({ deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", actorUserId: "user-row-1", reason: "ADMIN_REQUEST", now });
    const second = await store.revokeDeviceAtomically!({ deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", actorUserId: "user-row-1", reason: "ADMIN_REQUEST", now: now + 1 });
    expect(first).toMatchObject({ status: "REVOKED", stateChanged: true, revokedAt: now });
    expect(second).toMatchObject({ status: "REVOKED", stateChanged: false, revokedAt: now });
    await expect(recordHeartbeat({ deviceId: "device-1", organizationId: "org-1", issuedAt, nonce: "heartbeat-after-revoke", status: "ONLINE", runtimeVersion: "1.0.0", deviceKeySignature: "bad" }, store, now)).rejects.toMatchObject({ code: "DEVICE_NOT_ACTIVE" });
  });
});
