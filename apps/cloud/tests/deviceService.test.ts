import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalDeviceProofBytes, canonicalHeartbeatBytes } from "@planloop/shared-contracts";
import { approveEnrollmentRequest, InMemoryDeviceStore, recordHeartbeat, requestDeviceEnrollment, type DeviceReadStore, type EnrollDeviceRequest } from "../src/deviceService.js";

const now = Date.parse("2026-07-17T00:00:00.000Z");
const issuedAt = new Date(now).toISOString();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const replacementKeyPair = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const replacementPublicKeyPem = replacementKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const human = { subject: "user-1", normalizedIssuer: "https://idp.example", organizationId: "org-1", providerBindingId: "binding-1", tenantClaimValue: null, claims: {}, membershipActive: true, membershipId: "membership-1", userId: "user-1", role: "workspace_owner" };

function proof(input: { deviceId?: string; challengeId?: string; nonce?: string } = {}, key = privateKey) {
  return sign(null, Buffer.from(canonicalDeviceProofBytes({ organizationId: "org-1", workspaceId: "workspace-1", deviceId: input.deviceId ?? "device-1", challengeId: input.challengeId ?? "challenge-1", nonce: input.nonce ?? "nonce-1", issuedAt })), key).toString("base64url");
}

function enrollment(input: Partial<EnrollDeviceRequest> = {}): EnrollDeviceRequest {
  return {
    deviceId: input.deviceId ?? "device-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    membershipId: "membership-1",
    idempotencyKey: input.idempotencyKey ?? "idempotency-1",
    challengeId: input.challengeId ?? "challenge-1",
    nonce: input.nonce ?? "nonce-1",
    issuedAt,
    publicKeyPem: input.publicKeyPem ?? publicKeyPem,
    deviceKeySignature: input.deviceKeySignature ?? proof(input),
  };
}

function addChallenge(store: InMemoryDeviceStore, request: EnrollDeviceRequest): void {
  store.addChallenge({ id: request.challengeId, organizationId: request.organizationId, workspaceId: request.workspaceId, deviceId: request.deviceId, nonce: request.nonce, expiresAt: now + 60_000, consumedAt: null });
}

describe("membership/device enrollment authority", () => {
  it("keeps challenge enrollment pending until an admin approval transaction", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const pending = await requestDeviceEnrollment(human, request, store, now);
    expect(pending.request.status).toBe("PENDING");
    expect(pending.device.status).toBe("PENDING");
    expect((await store.getChallenge(request.challengeId))?.consumedAt).toBeNull();

    const active = await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now }, store, now);
    expect(active).toMatchObject({ id: request.deviceId, status: "ACTIVE", membershipId: "membership-1" });
    expect((await store.getChallenge(request.challengeId))?.consumedAt).toBe(now);
  });

  it("returns a stable result for an idempotent request and rejects conflicting reuse", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const first = await requestDeviceEnrollment(human, request, store, now);
    const second = await requestDeviceEnrollment(human, request, store, now + 1);
    expect(second.request.id).toBe(first.request.id);
    await expect(requestDeviceEnrollment(human, { ...request, deviceId: "device-2", challengeId: "challenge-2", nonce: "nonce-2" }, store, now + 2)).rejects.toMatchObject({ code: "ENROLLMENT_IDEMPOTENCY_CONFLICT" });
  });

  it("returns the approved device after retrying with the consumed original challenge", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const pending = await requestDeviceEnrollment(human, request, store, now);
    const active = await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now }, store, now);

    const retry = await requestDeviceEnrollment(human, request, store, now + 10 * 60_000);
    expect(retry.request.id).toBe(pending.request.id);
    expect(retry.device).toMatchObject({ id: active.id, status: "ACTIVE", membershipId: "membership-1" });
    expect((await store.getChallenge(request.challengeId))?.consumedAt).toBe(now);
  });

  it("rejects idempotency reuse when membership or public-key identity changes", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    await requestDeviceEnrollment(human, request, store, now);

    await expect(requestDeviceEnrollment(
      { ...human, membershipId: "membership-2" },
      { ...request, membershipId: "membership-2" },
      store,
      now + 1,
    )).rejects.toMatchObject({ code: "ENROLLMENT_IDEMPOTENCY_CONFLICT" });

    await expect(requestDeviceEnrollment(
      human,
      { ...request, publicKeyPem: replacementPublicKeyPem },
      store,
      now + 1,
    )).rejects.toMatchObject({ code: "ENROLLMENT_IDEMPOTENCY_CONFLICT" });
  });

  it("rejects a first request when its challenge was already consumed", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    await store.consumeChallenge(request.challengeId, now);

    await expect(requestDeviceEnrollment(human, request, store, now + 1)).rejects.toMatchObject({ code: "ENROLLMENT_CHALLENGE_INVALID" });
  });

  it("returns a stable active device for duplicate approval", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const pending = await requestDeviceEnrollment(human, request, store, now);
    const first = await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now }, store, now);
    const duplicate = await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now: now + 1 }, store, now + 1);

    expect(duplicate).toEqual(first);
  });

  it("rejects active-device reenrollment with a new key or challenge without state changes", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const pending = await requestDeviceEnrollment(human, request, store, now);
    const active = await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now }, store, now);

    await expect(store.createOrReturnEnrollmentChallenge({
      deviceId: request.deviceId,
      organizationId: request.organizationId,
      workspaceId: request.workspaceId,
      createdByUserId: human.userId,
      now: now + 1,
    })).rejects.toMatchObject({ code: "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN" });
    await expect(requestDeviceEnrollment(
      human,
      { ...request, idempotencyKey: "new-active-device-key" },
      store,
      now + 1,
    )).rejects.toMatchObject({ code: "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN" });

    expect(await store.getEnrollmentRequestByIdempotencyKey("new-active-device-key")).toBeNull();
    expect(await store.getDevice(request.deviceId)).toEqual(active);
    expect((await store.getChallenge(request.challengeId))?.consumedAt).toBe(now);
  });

  it("rejects membership mismatch, key replacement, and duplicate public keys", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    await expect(requestDeviceEnrollment({ ...human, membershipId: "membership-2" }, request, store, now)).rejects.toMatchObject({ code: "MEMBERSHIP_BINDING_MISMATCH" });
    await requestDeviceEnrollment(human, request, store, now);

    const replacement = enrollment({ challengeId: "challenge-2", nonce: "nonce-2", idempotencyKey: "idempotency-2", publicKeyPem: replacementPublicKeyPem, deviceKeySignature: proof({ challengeId: "challenge-2", nonce: "nonce-2" }, replacementKeyPair.privateKey) });
    addChallenge(store, replacement);
    await expect(requestDeviceEnrollment(human, replacement, store, now)).rejects.toMatchObject({ code: "DEVICE_KEY_MISMATCH" });

    const duplicate = enrollment({ deviceId: "device-2", challengeId: "challenge-3", nonce: "nonce-3", idempotencyKey: "idempotency-3" });
    addChallenge(store, duplicate);
    await expect(requestDeviceEnrollment(human, duplicate, store, now)).rejects.toMatchObject({ code: "PUBLIC_KEY_ALREADY_REGISTERED" });
  });

  it("accepts heartbeat only for the active device and revocation fails closed", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const pending = await requestDeviceEnrollment(human, request, store, now);
    await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now }, store, now);
    const heartbeat = { deviceId: request.deviceId, organizationId: request.organizationId, issuedAt, nonce: "heartbeat-1", status: "ONLINE" as const, runtimeVersion: "1.0.0", deviceKeySignature: sign(null, Buffer.from(canonicalHeartbeatBytes({ organizationId: request.organizationId, deviceId: request.deviceId, issuedAt, nonce: "heartbeat-1", status: "ONLINE", runtimeVersion: "1.0.0" })), privateKey).toString("base64url") };
    expect((await recordHeartbeat(heartbeat, store, now)).deviceId).toBe(request.deviceId);
    await expect(recordHeartbeat(heartbeat, store, now)).rejects.toMatchObject({ code: "HEARTBEAT_REPLAY" });
    await store.revokeDeviceAtomically({ deviceId: request.deviceId, organizationId: request.organizationId, workspaceId: request.workspaceId, actorUserId: human.userId, reason: "DEVICE_LOST", now });
    await expect(recordHeartbeat({ ...heartbeat, nonce: "heartbeat-2" }, store, now)).rejects.toMatchObject({ code: "DEVICE_NOT_ACTIVE" });
  });

  it("preserves one-to-one opaque endpoint identity and rejects reassignment", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const pending = await requestDeviceEnrollment(human, request, store, now);
    await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now }, store, now);
    await expect(store.registerEndpointAtomically({ deviceId: request.deviceId, organizationId: request.organizationId, workspaceId: request.workspaceId, endpointIdentity: "opaque-device-endpoint-1" })).resolves.toMatchObject({ status: "ACTIVE" });
    await expect(store.registerEndpointAtomically({ deviceId: request.deviceId, organizationId: request.organizationId, workspaceId: request.workspaceId, endpointIdentity: "opaque-device-endpoint-2" })).rejects.toMatchObject({ code: "ENDPOINT_REASSIGNMENT_FORBIDDEN" });
  });

  it("fails closed when no atomic store is available", async () => {
    const readOnlyStore: DeviceReadStore = { getChallenge: async () => null, getDevice: async () => null };
    await expect(requestDeviceEnrollment(human, {} as never, readOnlyStore)).rejects.toMatchObject({ code: "ATOMIC_DEVICE_STORE_REQUIRED", httpStatus: 500 });
  });
});
