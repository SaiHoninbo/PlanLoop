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

function proof(input: Partial<Pick<EnrollDeviceRequest, "deviceId" | "challengeId" | "nonce" | "issuedAt">> = {}, key = privateKey) {
  return sign(null, Buffer.from(canonicalDeviceProofBytes({ organizationId: "org-1", workspaceId: "workspace-1", deviceId: input.deviceId ?? "device-1", challengeId: input.challengeId ?? "challenge-1", nonce: input.nonce ?? "nonce-1", issuedAt: input.issuedAt ?? issuedAt })), key).toString("base64url");
}

function enrollment(input: Partial<EnrollDeviceRequest> = {}): EnrollDeviceRequest {
  return {
    deviceId: input.deviceId ?? "device-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    membershipId: input.membershipId ?? "membership-1",
    idempotencyKey: input.idempotencyKey ?? "idempotency-1",
    challengeId: input.challengeId ?? "challenge-1",
    nonce: input.nonce ?? "nonce-1",
    issuedAt: input.issuedAt ?? issuedAt,
    publicKeyPem: input.publicKeyPem ?? publicKeyPem,
    deviceKeySignature: input.deviceKeySignature ?? proof(input),
  };
}

function addChallengeAt(store: InMemoryDeviceStore, request: EnrollDeviceRequest, challengeNow = now): void {
  store.addChallenge({ id: request.challengeId, organizationId: request.organizationId, workspaceId: request.workspaceId, deviceId: request.deviceId, nonce: request.nonce, expiresAt: challengeNow + 60_000, consumedAt: null });
}

function addChallenge(store: InMemoryDeviceStore, request: EnrollDeviceRequest): void {
  addChallengeAt(store, request, now);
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

  it("renews an expired pending request with the same idempotency key and request id", async () => {
    const store = new InMemoryDeviceStore();
    const firstRequest = enrollment();
    addChallenge(store, firstRequest);
    const first = await requestDeviceEnrollment(human, firstRequest, store, now);
    const renewalNow = now + 11 * 60_000;
    const renewalRequest = enrollment({ challengeId: "challenge-2", nonce: "nonce-2", issuedAt: new Date(renewalNow).toISOString() });
    addChallengeAt(store, renewalRequest, renewalNow);

    const renewed = await requestDeviceEnrollment(human, renewalRequest, store, renewalNow);

    expect(renewed.request.id).toBe(first.request.id);
    expect(renewed.request.idempotencyKey).toBe(first.request.idempotencyKey);
    expect(renewed.request.status).toBe("PENDING");
    expect(renewed.request.expiresAt).toBe(renewalNow + 10 * 60_000);
    expect(renewed.device).toMatchObject({ id: first.device.id, status: "PENDING", membershipId: null, publicKeyPem });
    expect((await store.getChallenge(firstRequest.challengeId))?.consumedAt).toBe(renewalNow);
    expect((await store.getChallenge(renewalRequest.challengeId))?.consumedAt).toBeNull();
  });

  it("returns an unexpired pending request without extending its expiry", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const first = await requestDeviceEnrollment(human, request, store, now);
    const retry = await requestDeviceEnrollment(human, request, store, now + 1);

    expect(retry.request.id).toBe(first.request.id);
    expect(retry.request.expiresAt).toBe(first.request.expiresAt);
  });

  it("requires a fresh unconsumed challenge and valid device proof when renewing", async () => {
    const store = new InMemoryDeviceStore();
    const firstRequest = enrollment();
    addChallenge(store, firstRequest);
    await requestDeviceEnrollment(human, firstRequest, store, now);
    const renewalNow = now + 11 * 60_000;
    const consumedChallengeRequest = enrollment({ challengeId: "challenge-2", nonce: "nonce-2", issuedAt: new Date(renewalNow).toISOString() });
    addChallengeAt(store, consumedChallengeRequest, renewalNow);
    await store.consumeChallenge(consumedChallengeRequest.challengeId, renewalNow);

    await expect(requestDeviceEnrollment(human, consumedChallengeRequest, store, renewalNow)).rejects.toMatchObject({ code: "ENROLLMENT_CHALLENGE_INVALID" });

    const validChallengeRequest = enrollment({ challengeId: "challenge-3", nonce: "nonce-3", issuedAt: new Date(renewalNow).toISOString(), deviceKeySignature: "invalid-proof" });
    addChallengeAt(store, validChallengeRequest, renewalNow);
    await expect(requestDeviceEnrollment(human, validChallengeRequest, store, renewalNow)).rejects.toMatchObject({ code: "INVALID_DEVICE_PROOF" });
  });

  it("rejects renewal when membership, device, or public key binding changes", async () => {
    const store = new InMemoryDeviceStore();
    const firstRequest = enrollment();
    addChallenge(store, firstRequest);
    await requestDeviceEnrollment(human, firstRequest, store, now);
    const renewalNow = now + 11 * 60_000;

    const membershipChanged = enrollment({ challengeId: "challenge-membership", nonce: "nonce-membership", issuedAt: new Date(renewalNow).toISOString(), membershipId: "membership-2" });
    addChallengeAt(store, membershipChanged, renewalNow);
    await expect(requestDeviceEnrollment({ ...human, membershipId: "membership-2" }, membershipChanged, store, renewalNow)).rejects.toMatchObject({ code: "ENROLLMENT_IDEMPOTENCY_CONFLICT" });

    const deviceChanged = enrollment({ deviceId: "device-2", challengeId: "challenge-device", nonce: "nonce-device", issuedAt: new Date(renewalNow).toISOString() });
    addChallengeAt(store, deviceChanged, renewalNow);
    await expect(requestDeviceEnrollment(human, deviceChanged, store, renewalNow)).rejects.toMatchObject({ code: "ENROLLMENT_IDEMPOTENCY_CONFLICT" });

    const keyChanged = enrollment({ challengeId: "challenge-key", nonce: "nonce-key", issuedAt: new Date(renewalNow).toISOString(), publicKeyPem: replacementPublicKeyPem, deviceKeySignature: proof({ challengeId: "challenge-key", nonce: "nonce-key", issuedAt: new Date(renewalNow).toISOString() }, replacementKeyPair.privateKey) });
    addChallengeAt(store, keyChanged, renewalNow);
    await expect(requestDeviceEnrollment(human, keyChanged, store, renewalNow)).rejects.toMatchObject({ code: "ENROLLMENT_IDEMPOTENCY_CONFLICT" });
  });

  it("approves after challenge expiry while the enrollment request remains valid", async () => {
    const store = new InMemoryDeviceStore();
    const request = enrollment();
    addChallenge(store, request);
    const pending = await requestDeviceEnrollment(human, request, store, now);
    const approvalNow = now + 2 * 60_000;

    const active = await approveEnrollmentRequest(human, { requestId: pending.request.id, organizationId: request.organizationId, workspaceId: request.workspaceId, now: approvalNow }, store, approvalNow);

    expect(active).toMatchObject({ id: request.deviceId, status: "ACTIVE", membershipId: request.membershipId });
    expect((await store.getChallenge(request.challengeId))?.consumedAt).toBe(approvalNow);
  });

  it("rejects approval after a renewed request expires", async () => {
    const store = new InMemoryDeviceStore();
    const firstRequest = enrollment();
    addChallenge(store, firstRequest);
    await requestDeviceEnrollment(human, firstRequest, store, now);
    const renewalNow = now + 11 * 60_000;
    const renewalRequest = enrollment({ challengeId: "challenge-2", nonce: "nonce-2", issuedAt: new Date(renewalNow).toISOString() });
    addChallengeAt(store, renewalRequest, renewalNow);
    const renewed = await requestDeviceEnrollment(human, renewalRequest, store, renewalNow);

    await expect(approveEnrollmentRequest(human, { requestId: renewed.request.id, organizationId: renewalRequest.organizationId, workspaceId: renewalRequest.workspaceId, now: renewalNow + 10 * 60_000 + 1 }, store, renewalNow + 10 * 60_000 + 1)).rejects.toMatchObject({ code: "ENROLLMENT_REQUEST_NOT_APPROVABLE" });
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
    await store.registerEndpointAtomically({ deviceId: request.deviceId, organizationId: request.organizationId, workspaceId: request.workspaceId, endpointIdentity: "endpoint_identity_heartbeat_test" });
    const heartbeat = { deviceId: request.deviceId, organizationId: request.organizationId, issuedAt, nonce: "heartbeat-1", status: "ONLINE" as const, runtimeVersion: "1.0.0", deviceKeySignature: sign(null, Buffer.from(canonicalHeartbeatBytes({ organizationId: request.organizationId, deviceId: request.deviceId, issuedAt, nonce: "heartbeat-1", status: "ONLINE", runtimeVersion: "1.0.0" })), privateKey).toString("base64url") };
    expect((await recordHeartbeat(heartbeat, store, now)).deviceId).toBe(request.deviceId);
    await expect(recordHeartbeat(heartbeat, store, now)).rejects.toMatchObject({ code: "HEARTBEAT_REPLAY" });
    const revoked = await store.revokeDeviceAtomically({ deviceId: request.deviceId, organizationId: request.organizationId, workspaceId: request.workspaceId, actorUserId: human.userId, reason: "DEVICE_LOST", now });
    expect(revoked).toMatchObject({ endpointIdentity: "endpoint_identity_heartbeat_test", stateChanged: true });
    const repeated = await store.revokeDeviceAtomically({ deviceId: request.deviceId, organizationId: request.organizationId, workspaceId: request.workspaceId, actorUserId: human.userId, reason: "DEVICE_LOST", now: now + 1 });
    expect(repeated).toMatchObject({ endpointIdentity: "endpoint_identity_heartbeat_test", stateChanged: false, revokedAt: now });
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
