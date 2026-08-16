import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { canonicalDeviceProofBytes, canonicalHeartbeatBytes } from "@planloop/shared-contracts";
import { approveEnrollmentRequest, enrollDevice, publicKeyHashFromPem, recordHeartbeat, requestDeviceEnrollment, type EnrollDeviceRequest, type HeartbeatRequest } from "../src/deviceService.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { cleanupPrismaFixture, createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;

function db(): PrismaClient {
  if (!prisma) throw new Error("TEST_DATABASE_URL is required for Prisma integration tests");
  return prisma;
}

async function withFixture<T>(callback: (fixture: PrismaFixture, store: PrismaDeviceStore) => Promise<T>): Promise<T> {
  const fixture = await createPrismaFixture(db());
  const store = new PrismaDeviceStore(db());
  try {
    return await callback(fixture, store);
  } finally {
    await cleanupPrismaFixture(db(), fixture);
  }
}

function newDeviceKey() {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKey: pair.privateKey,
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function signDeviceProof(privateKey: KeyObject, request: EnrollDeviceRequest): string {
  return sign(null, Buffer.from(canonicalDeviceProofBytes({
    organizationId: request.organizationId,
    workspaceId: request.workspaceId,
    deviceId: request.deviceId,
    challengeId: request.challengeId,
    nonce: request.nonce,
    issuedAt: request.issuedAt,
  })), privateKey).toString("base64url");
}

async function enrollOne(
  fixture: PrismaFixture,
  store: PrismaDeviceStore,
  key = newDeviceKey(),
  deviceId: string = randomUUID(),
  humanUserId = fixture.userId,
) {
  const now = Date.now();
  const challenge = await store.createOrReturnEnrollmentChallenge({ deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId, now });
  const request: EnrollDeviceRequest = {
    deviceId,
    organizationId: fixture.organizationId,
    workspaceId: fixture.workspaceId,
    membershipId: fixture.membershipId,
    idempotencyKey: `idempotency-${deviceId}`,
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    issuedAt: new Date(now).toISOString(),
    publicKeyPem: key.publicKeyPem,
    deviceKeySignature: "",
  };
  request.deviceKeySignature = signDeviceProof(key.privateKey, request);
  const pending = await requestDeviceEnrollment({ ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: humanUserId }, request, store, now);
  const device = await approveEnrollmentRequest({ ...fixture.identity, membershipActive: true, role: "workspace_owner", userId: humanUserId }, { requestId: pending.request.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, now }, store, now);
  return { device, request, enrollmentRequest: pending.request, key, challenge };
}

async function createPendingEnrollment(
  fixture: PrismaFixture,
  store: PrismaDeviceStore,
  initialNow: number,
  key = newDeviceKey(),
  deviceId: string = randomUUID(),
) {
  const challenge = await store.createOrReturnEnrollmentChallenge({
    deviceId,
    organizationId: fixture.organizationId,
    workspaceId: fixture.workspaceId,
    createdByUserId: fixture.userId,
    now: initialNow,
  });
  const request: EnrollDeviceRequest = {
    deviceId,
    organizationId: fixture.organizationId,
    workspaceId: fixture.workspaceId,
    membershipId: fixture.membershipId,
    idempotencyKey: `idempotency-${deviceId}`,
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    issuedAt: new Date(initialNow).toISOString(),
    publicKeyPem: key.publicKeyPem,
    deviceKeySignature: "",
  };
  request.deviceKeySignature = signDeviceProof(key.privateKey, request);
  await db().device.create({
    data: {
      id: deviceId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      publicKeyPem: key.publicKeyPem,
      publicKeyHash: publicKeyHashFromPem(key.publicKeyPem),
      status: "PENDING",
      membershipId: null,
    },
  });
  const enrollmentRequestId = randomUUID();
  await db().enrollmentRequest.create({
    data: {
      id: enrollmentRequestId,
      idempotencyKey: request.idempotencyKey,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      membershipId: fixture.membershipId,
      deviceId,
      status: "PENDING",
      expiresAt: new Date(initialNow + 10 * 60_000),
      createdAt: new Date(initialNow),
      updatedAt: new Date(initialNow),
    },
  });
  const pendingRequest = await store.getEnrollmentRequestByIdempotencyKey(request.idempotencyKey);
  const pendingDevice = await store.getDevice(deviceId);
  if (!pendingRequest || !pendingDevice) throw new Error("legacy pending enrollment fixture was not created");
  const pending = { request: pendingRequest, device: pendingDevice };
  return { pending, request, key, challenge };
}

function renewEnrollmentRequest(
  fixture: PrismaFixture,
  pending: Awaited<ReturnType<typeof createPendingEnrollment>>,
  challenge: { challengeId: string; nonce: string },
  now: number,
): EnrollDeviceRequest {
  const request: EnrollDeviceRequest = {
    ...pending.request,
    organizationId: fixture.organizationId,
    workspaceId: fixture.workspaceId,
    membershipId: fixture.membershipId,
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    issuedAt: new Date(now).toISOString(),
    deviceKeySignature: "",
  };
  request.deviceKeySignature = signDeviceProof(pending.key.privateKey, request);
  return request;
}

function heartbeatRequest(fixture: PrismaFixture, enrolled: Awaited<ReturnType<typeof enrollOne>>, nonce: string = randomUUID()): HeartbeatRequest {
  const issuedAt = new Date().toISOString();
  const request: HeartbeatRequest = {
    deviceId: enrolled.device.id,
    organizationId: fixture.organizationId,
    issuedAt,
    nonce,
    status: "ONLINE",
    runtimeVersion: "1.0.0-test",
    deviceKeySignature: "",
  };
  request.deviceKeySignature = sign(null, Buffer.from(canonicalHeartbeatBytes({
    organizationId: request.organizationId,
    deviceId: request.deviceId,
    issuedAt: request.issuedAt,
    nonce: request.nonce,
    status: request.status,
    runtimeVersion: request.runtimeVersion,
  })), enrolled.key.privateKey).toString("base64url");
  return request;
}

describe.skipIf(!databaseUrl)("Prisma device lifecycle integration", () => {
  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("challenge_create and challenge_reuse return one active challenge", async () => {
    await withFixture(async (fixture, store) => {
      const request = { deviceId: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId, now: Date.now() };
      const first = await store.createOrReturnEnrollmentChallenge(request);
      const second = await store.createOrReturnEnrollmentChallenge(request);
      expect(first.reused).toBe(false);
      expect(second).toMatchObject({ challengeId: first.challengeId, nonce: first.nonce, reused: true });
      await expect(db().enrollmentChallenge.count({ where: { organizationId: fixture.organizationId, deviceId: request.deviceId } })).resolves.toBe(1);
    });
  });

  it("expired_challenge_not_reused creates a new challenge", async () => {
    await withFixture(async (fixture, store) => {
      const request = { deviceId: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId, now: Date.now() };
      const first = await store.createOrReturnEnrollmentChallenge(request);
      await db().enrollmentChallenge.update({ where: { id: first.challengeId }, data: { expiresAt: new Date(request.now - 1) } });
      const second = await store.createOrReturnEnrollmentChallenge({ ...request, now: request.now + 1 });
      expect(second.challengeId).not.toBe(first.challengeId);
      expect(second.reused).toBe(false);
    });
  });

  it("different_device_not_reused creates a separate challenge", async () => {
    await withFixture(async (fixture, store) => {
      const first = await store.createOrReturnEnrollmentChallenge({ deviceId: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId });
      const second = await store.createOrReturnEnrollmentChallenge({ deviceId: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId });
      expect(second.challengeId).not.toBe(first.challengeId);
    });
  });

  it("concurrent_challenge_creation leaves exactly one active challenge", async () => {
    await withFixture(async (fixture, store) => {
      const request = { deviceId: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId, now: Date.now() };
      const results = await Promise.all(Array.from({ length: 8 }, () => store.createOrReturnEnrollmentChallenge(request)));
      expect(new Set(results.map((result) => result.challengeId)).size).toBe(1);
      expect(await db().enrollmentChallenge.count({ where: { organizationId: fixture.organizationId, deviceId: request.deviceId, consumedAt: null } })).toBe(1);
    });
  });

  it("workspace_authority_revalidation rejects an organization mismatch", async () => {
    await withFixture(async (fixture, store) => {
      await expect(store.createOrReturnEnrollmentChallenge({ deviceId: randomUUID(), organizationId: randomUUID(), workspaceId: fixture.workspaceId, createdByUserId: fixture.userId })).rejects.toMatchObject({ code: "WORKSPACE_ORGANIZATION_MISMATCH" });
    });
  });

  it("a rejected administrative approval does not roll back completed self-enrollment", async () => {
    await withFixture(async (fixture, store) => {
      const deviceId = randomUUID();
      await expect(enrollOne(fixture, store, newDeviceKey(), deviceId, "not-a-valid-uuid")).rejects.toBeDefined();
      expect(await db().device.findUnique({ where: { id: deviceId } })).toMatchObject({ status: "ACTIVE", membershipId: fixture.membershipId });
      expect(await db().enrollmentRequest.findFirst({ where: { deviceId } })).toMatchObject({ status: "APPROVED", membershipId: fixture.membershipId, approvedByUserId: null });
      expect((await db().enrollmentChallenge.findFirst({ where: { deviceId } }))?.consumedAt).not.toBeNull();
      expect(await db().deviceEnrollment.count({ where: { deviceId } })).toBe(1);
    });
  });

  it("same_device_same_key_idempotency succeeds without replacing the key", async () => {
    await withFixture(async (fixture, store) => {
      const first = await enrollOne(fixture, store);
      const second = await requestDeviceEnrollment(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId },
        first.request,
        store,
        Date.now(),
      );
      expect(second.device.id).toBe(first.device.id);
      expect(second.device.publicKeyHash).toBe(first.device.publicKeyHash);
      expect(second.request.id).toBe(first.enrollmentRequest.id);
      expect((await db().device.count({ where: { id: first.device.id } }))).toBe(1);
    });
  });

  it("expired_pending_idempotent_renewal updates the same request and preserves the binding", async () => {
    await withFixture(async (fixture, store) => {
      const initialNow = Date.now() - 11 * 60_000;
      const pending = await createPendingEnrollment(fixture, store, initialNow);
      const renewalNow = Date.now();
      const freshChallenge = await store.createOrReturnEnrollmentChallenge({
        deviceId: pending.request.deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        createdByUserId: fixture.userId,
        now: renewalNow,
      });
      const renewed = await requestDeviceEnrollment(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId },
        renewEnrollmentRequest(fixture, pending, freshChallenge, renewalNow),
        store,
        renewalNow,
      );

      expect(renewed.request.id).toBe(pending.pending.request.id);
      expect(renewed.request.idempotencyKey).toBe(pending.pending.request.idempotencyKey);
      expect(renewed.request.status).toBe("PENDING");
      expect(renewed.request.expiresAt).toBe(renewalNow + 10 * 60_000);
      expect(renewed.device).toMatchObject({
        id: pending.pending.device.id,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        publicKeyHash: pending.pending.device.publicKeyHash,
        membershipId: null,
        status: "PENDING",
      });
      expect(await db().enrollmentRequest.count({ where: { idempotencyKey: pending.pending.request.idempotencyKey } })).toBe(1);
      expect((await db().enrollmentChallenge.findUnique({ where: { id: pending.challenge.challengeId } }))?.consumedAt).not.toBeNull();
      expect((await db().enrollmentChallenge.findUnique({ where: { id: freshChallenge.challengeId } }))?.consumedAt).toBeNull();
    });
  });

  it("concurrent_expired_pending_renewal leaves one request with one request id", async () => {
    await withFixture(async (fixture, store) => {
      const initialNow = Date.now() - 11 * 60_000;
      const pending = await createPendingEnrollment(fixture, store, initialNow);
      const renewalNow = Date.now();
      const freshChallenge = await store.createOrReturnEnrollmentChallenge({
        deviceId: pending.request.deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        createdByUserId: fixture.userId,
        now: renewalNow,
      });
      const renewalRequest = renewEnrollmentRequest(fixture, pending, freshChallenge, renewalNow);
      const results = await Promise.all([
        requestDeviceEnrollment({ ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId }, renewalRequest, store, renewalNow),
        requestDeviceEnrollment({ ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId }, renewalRequest, store, renewalNow),
      ]);

      expect(new Set(results.map(result => result.request.id))).toEqual(new Set([pending.pending.request.id]));
      expect(await db().enrollmentRequest.count({ where: { idempotencyKey: pending.pending.request.idempotencyKey } })).toBe(1);
      expect((await db().enrollmentRequest.findUnique({ where: { id: pending.pending.request.id } }))?.expiresAt?.getTime()).toBe(renewalNow + 10 * 60_000);
    });
  });

  it("approval_after_challenge_ttl succeeds while the pending request remains valid", async () => {
    await withFixture(async (fixture, store) => {
      const initialNow = Date.now();
      const pending = await createPendingEnrollment(fixture, store, initialNow);
      const approvalNow = initialNow + 6 * 60_000;
      const device = await approveEnrollmentRequest(
        { ...fixture.identity, membershipActive: true, role: "workspace_owner", userId: fixture.userId },
        { requestId: pending.pending.request.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, now: approvalNow },
        store,
        approvalNow,
      );

      expect(device).toMatchObject({ id: pending.pending.device.id, status: "ACTIVE", membershipId: fixture.membershipId });
      expect(await db().enrollmentRequest.findUnique({ where: { id: pending.pending.request.id } })).toMatchObject({ status: "APPROVED" });
      expect(await db().deviceEnrollment.count({ where: { deviceId: pending.pending.device.id } })).toBe(1);
    });
  });

  it("approval_after_renewed_request_expiry remains fail-closed", async () => {
    await withFixture(async (fixture, store) => {
      const initialNow = Date.now() - 11 * 60_000;
      const pending = await createPendingEnrollment(fixture, store, initialNow);
      const renewalNow = Date.now();
      const freshChallenge = await store.createOrReturnEnrollmentChallenge({
        deviceId: pending.request.deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        createdByUserId: fixture.userId,
        now: renewalNow,
      });
      await requestDeviceEnrollment(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId },
        renewEnrollmentRequest(fixture, pending, freshChallenge, renewalNow),
        store,
        renewalNow,
      );

      await expect(approveEnrollmentRequest(
        { ...fixture.identity, membershipActive: true, role: "workspace_owner", userId: fixture.userId },
        { requestId: pending.pending.request.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, now: renewalNow + 10 * 60_000 + 1 },
        store,
        renewalNow + 10 * 60_000 + 1,
      )).rejects.toMatchObject({ code: "ENROLLMENT_REQUEST_NOT_APPROVABLE" });
      expect(await db().device.findUnique({ where: { id: pending.pending.device.id } })).toMatchObject({ status: "PENDING", membershipId: null });
    });
  });

  it("approved enrollment retry with the consumed original challenge is stable", async () => {
    await withFixture(async (fixture, store) => {
      const first = await enrollOne(fixture, store);
      const retry = await requestDeviceEnrollment(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId },
        first.request,
        store,
        Date.now(),
      );
      const duplicateApproval = await approveEnrollmentRequest(
        { ...fixture.identity, membershipActive: true, role: "workspace_owner", userId: fixture.userId },
        { requestId: first.enrollmentRequest.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, now: Date.now() },
        store,
      );

      expect(retry.request.id).toBe(first.enrollmentRequest.id);
      expect(retry.device).toMatchObject({ id: first.device.id, status: "ACTIVE", membershipId: fixture.membershipId });
      expect(duplicateApproval).toEqual(first.device);
      expect(await db().deviceEnrollment.count({ where: { deviceId: first.device.id } })).toBe(1);
    });
  });

  it("active device rejects a new idempotency request even with a consumed challenge", async () => {
    await withFixture(async (fixture, store) => {
      const first = await enrollOne(fixture, store);
      await expect(enrollDevice(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "workspace_owner", userId: fixture.userId },
        { ...first.request, idempotencyKey: `new-${first.device.id}` },
        store,
      )).rejects.toMatchObject({ code: "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN" });
    });
  });

  it("same_idempotency_key_new_key_rejection rejects changed identity", async () => {
    await withFixture(async (fixture, store) => {
      const first = await enrollOne(fixture, store);
      const replacementKey = newDeviceKey();
      await expect(requestDeviceEnrollment(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId },
        { ...first.request, publicKeyPem: replacementKey.publicKeyPem, deviceKeySignature: "" },
        store,
        Date.now(),
      )).rejects.toMatchObject({ code: "ENROLLMENT_IDEMPOTENCY_CONFLICT" });
    });
  });

  it("duplicate_public_key_rejection rejects a second installation", async () => {
    await withFixture(async (fixture, store) => {
      const first = await enrollOne(fixture, store);
      await expect(enrollOne(fixture, store, first.key)).rejects.toMatchObject({ code: "PUBLIC_KEY_ALREADY_REGISTERED" });
    });
  });

  it("binding_conflict_rejection rejects a device bound to another organization", async () => {
    const firstFixture = await createPrismaFixture(db());
    const secondFixture = await createPrismaFixture(db());
    try {
      const store = new PrismaDeviceStore(db());
      const first = await enrollOne(firstFixture, store);
      await expect(store.createOrReturnEnrollmentChallenge({ deviceId: first.device.id, organizationId: secondFixture.organizationId, workspaceId: secondFixture.workspaceId, createdByUserId: secondFixture.userId })).rejects.toMatchObject({ code: "DEVICE_BINDING_CONFLICT" });
    } finally {
      await cleanupPrismaFixture(db(), firstFixture);
      await cleanupPrismaFixture(db(), secondFixture);
    }
  });

  it("revoked_device_reenrollment_rejection rejects a revoked installation", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      await store.revokeDeviceAtomically({ deviceId: enrolled.device.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, reason: "DEVICE_LOST" });
      await expect(store.createOrReturnEnrollmentChallenge({ deviceId: enrolled.device.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId })).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
    });
  });

  it("heartbeat_persistence and last_heartbeat_update persist one valid heartbeat", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const request = heartbeatRequest(fixture, enrolled);
      const result = await recordHeartbeat(request, store);
      expect(result.deviceId).toBe(enrolled.device.id);
      expect((await db().heartbeat.count({ where: { deviceId: enrolled.device.id } }))).toBe(1);
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.lastHeartbeatAt).not.toBeNull();
    });
  });

  it("heartbeat_replay_rejection rejects the same nonce", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const request = heartbeatRequest(fixture, enrolled, "replay-nonce");
      await recordHeartbeat(request, store);
      await expect(recordHeartbeat(request, store)).rejects.toMatchObject({ code: "HEARTBEAT_REPLAY" });
    });
  });

  it("revoked_device_heartbeat_rejection fails closed", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      await store.revokeDeviceAtomically({ deviceId: enrolled.device.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, reason: "SECURITY_RESPONSE" });
      await expect(recordHeartbeat(heartbeatRequest(fixture, enrolled), store)).rejects.toMatchObject({ code: "DEVICE_NOT_ACTIVE" });
    });
  });

  it("organization_mismatch_rejection occurs before device proof verification", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      await expect(recordHeartbeat({ ...heartbeatRequest(fixture, enrolled), organizationId: randomUUID(), deviceKeySignature: "invalid" }, store)).rejects.toMatchObject({ code: "ORGANIZATION_MISMATCH" });
    });
  });

  it("transaction_rollback leaves no heartbeat after a later invalid update", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const request = heartbeatRequest(fixture, enrolled);
      await expect(store.recordHeartbeatAtomically(request, Number.NaN)).rejects.toBeDefined();
      expect(await db().heartbeat.count({ where: { deviceId: enrolled.device.id } })).toBe(0);
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.lastHeartbeatAt).toBeNull();
    });
  });

  it("revoke_persistence and audit_event_created are atomic", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const result = await store.revokeDeviceAtomically({ deviceId: enrolled.device.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, reason: "ADMIN_REQUEST" });
      expect(result).toMatchObject({ status: "REVOKED", stateChanged: true });
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.revokedAt).not.toBeNull();
      expect(await db().auditEvent.count({ where: { resourceId: enrolled.device.id, action: "DEVICE_REVOKED" } })).toBe(1);
    });
  });

  it("repeated_revoke_idempotency creates no duplicate audit", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      await store.revokeDeviceAtomically({ deviceId: enrolled.device.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, reason: "ADMIN_REQUEST" });
      const repeated = await store.revokeDeviceAtomically({ deviceId: enrolled.device.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, reason: "ADMIN_REQUEST" });
      expect(repeated.stateChanged).toBe(false);
      expect(await db().auditEvent.count({ where: { resourceId: enrolled.device.id, action: "DEVICE_REVOKED" } })).toBe(1);
    });
  });

  it("system_revoke_null_actor_constraint allows a revoked device without an actor", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      await expect(db().device.update({ where: { id: enrolled.device.id }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: null } })).resolves.toMatchObject({ status: "REVOKED", revokedByUserId: null });
    });
  });

  it("non_revoked_actor_constraint_rejection rejects a revoked actor on an active device", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      await expect(db().device.update({ where: { id: enrolled.device.id }, data: { status: "ACTIVE", revokedAt: null, revokedByUserId: fixture.userId } })).rejects.toBeDefined();
    });
  });
});
