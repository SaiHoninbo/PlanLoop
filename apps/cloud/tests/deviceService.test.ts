import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalDeviceProofBytes, canonicalHeartbeatBytes } from "@planloop/shared-contracts";
import { enrollDevice, InMemoryDeviceStore, recordHeartbeat } from "../src/deviceService.js";

const now = Date.parse("2026-07-17T00:00:00.000Z");
const issuedAt = new Date(now).toISOString();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const human = { subject: "user-1", organizationId: "org-1", providerBindingId: "binding-1", tenantClaimValue: null, claims: {}, membershipActive: true, role: "workspace_owner" };

function proof() {
  return sign(null, Buffer.from(canonicalDeviceProofBytes({ organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-1", challengeId: "challenge-1", nonce: "nonce-1", issuedAt })), privateKey).toString("base64url");
}

describe("device proof and heartbeat", () => {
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
});
