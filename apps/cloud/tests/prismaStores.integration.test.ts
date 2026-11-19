import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { canonicalDeviceProofBytes, canonicalHeartbeatBytes } from "@planloop/shared-contracts";
import { approveEnrollmentRequest, enrollDevice, recordHeartbeat, requestDeviceEnrollment, type EnrollDeviceRequest, type HeartbeatRequest } from "../src/deviceService.js";
import {
  bindRepository,
  createControlSession,
  exchangeCloudflareAccessAssertion,
  introspectReadonlyCapability,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";
import { resolveDeclaredRepositoryAlias } from "../src/repoLocalAuthorityService.js";
import {
  cleanupPrismaFixture,
  createPrismaFixture,
  TEST_SUBJECT_HASH_SECRET,
  type PrismaFixture,
} from "./helpers/prismaFixtures.js";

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
  const challenge = await store.createOrReturnEnrollmentChallenge({
    deviceId,
    organizationId: fixture.organizationId,
    workspaceId: fixture.workspaceId,
    createdByUserId: fixture.userId,
    now,
  });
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
  const pending = await requestDeviceEnrollment(
    { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: humanUserId },
    request,
    store,
    now,
  );
  const device = await approveEnrollmentRequest(
    { ...fixture.identity, membershipActive: true, role: "workspace_owner", userId: humanUserId },
    { requestId: pending.request.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, now },
    store,
    now,
  );
  return { device, request, enrollmentRequest: pending.request, key, challenge };
}

function heartbeatRequest(
  fixture: PrismaFixture,
  enrolled: Awaited<ReturnType<typeof enrollOne>>,
  nonce: string = randomUUID(),
  issuedAt = new Date().toISOString(),
): HeartbeatRequest {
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

describe("Prisma store integration boundary", () => {
  it("exposes only the atomic production device write surface", () => {
    const prototype = PrismaDeviceStore.prototype as unknown as Record<string, unknown>;
    expect(prototype.saveDevice).toBeUndefined();
    expect(prototype.consumeChallenge).toBeUndefined();
    expect(prototype.recordHeartbeat).toBeUndefined();
    expect(typeof prototype.createOrReturnEnrollmentChallenge).toBe("function");
    expect(typeof prototype.enrollDeviceAtomically).toBe("function");
    expect(typeof prototype.recordHeartbeatAtomically).toBe("function");
    expect(typeof prototype.revokeDeviceAtomically).toBe("function");
  });

  it("keeps non-revoked devices free of revoked actors", () => {
    const migration = readFileSync(new URL("../prisma/migrations/0003_identity_runtime_enforce/migration.sql", import.meta.url), "utf8");
    expect(migration).toContain('"Device_revocation_state_check"');
    expect(migration).toContain('"status" <> \'REVOKED\' AND "revokedAt" IS NULL AND "revokedByUserId" IS NULL');
  });
});

describe.skipIf(!databaseUrl)("Prisma store disposable PostgreSQL integration", () => {
  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("exchanges one active Prisma endpoint session for a readonly capability and rejects unknown or revoked endpoints", async () => {
    await withFixture(async (fixture, devices) => {
      const enrolled = await enrollOne(fixture, devices);
      const endpointIdentity = `endpoint_${randomUUID().replaceAll("-", "")}`;
      const repositoryId = randomUUID();
      const now = Date.now();
      await devices.registerEndpointAtomically({
        deviceId: enrolled.device.id,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        endpointIdentity,
      });
      await db().logicalRepository.create({
        data: {
          id: repositoryId,
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          logicalKey: `planloop-${repositoryId}`,
          displayName: "PlanLoop",
          normalizedRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git",
          defaultBranch: "main",
          status: "ACTIVE",
        },
      });
      await db().repositoryAlias.create({
        data: {
          id: randomUUID(),
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          repositoryId,
          kind: "CANONICAL",
          alias: "planloop",
          normalizedAlias: "planloop",
        },
      });
      await db().membershipRepositoryAssignment.create({
        data: {
          id: randomUUID(),
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          membershipId: fixture.membershipId,
          repositoryId,
          updatedAt: new Date(now),
        },
      });
      await db().deviceRepositoryLocation.create({
        data: {
          id: randomUUID(),
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          membershipId: fixture.membershipId,
          deviceId: enrolled.device.id,
          repositoryId,
          canonicalRepoPathHash: "a".repeat(64),
          observedAt: new Date(now),
        },
      });
      await db().device.update({
        where: { id: enrolled.device.id },
        data: { desktopLeaseExpiresAt: new Date(now + 60_000) },
      });

      const controlPlane = new PrismaControlPlaneStore(db());
      const session = await createControlSession(
        {
          ...fixture.identity,
          userId: fixture.userId,
          membershipId: fixture.membershipId,
          membershipActive: true,
        },
        {
          workspaceId: fixture.workspaceId,
          deviceId: enrolled.device.id,
          membershipId: fixture.membershipId,
          projectRef: "project_ref-01",
        },
        controlPlane,
        devices,
        now,
      );
      await bindRepository(session.id, repositoryId, controlPlane, now, fixture.userId);
      await setActiveGoal(session.id, "PL_CONTROL_PLANE_G1", controlPlane, now, fixture.userId);

      const memberships = new PrismaMembershipStore(db(), TEST_SUBJECT_HASH_SECRET);
      const resolveMembership = (workspaceId: string) => memberships.resolveMembership(fixture.identity, workspaceId);
      const exchanged = await exchangeCloudflareAccessAssertion(
        fixture.identity,
        endpointIdentity,
        devices,
        controlPlane,
        resolveMembership,
        now,
        "planloop",
        alias => resolveDeclaredRepositoryAlias(db(), { ...alias, now }),
      );
      await expect(introspectReadonlyCapability(exchanged.capabilityToken, controlPlane, now + 1)).resolves.toMatchObject({
        sessionId: session.id,
        workspaceId: fixture.workspaceId,
        deviceId: enrolled.device.id,
        repositoryId,
        activeGoalRef: "PL_CONTROL_PLANE_G1",
        scope: ["readonly_filesystem"],
      });
      expect(await db().readonlyCapability.count({ where: { sessionId: session.id } })).toBe(1);

      await expect(exchangeCloudflareAccessAssertion(
        fixture.identity,
        `unknown_${randomUUID().replaceAll("-", "")}`,
        devices,
        controlPlane,
        resolveMembership,
        now,
      )).rejects.toMatchObject({ code: "ENDPOINT_NOT_FOUND" });
      expect(await db().readonlyCapability.count({ where: { sessionId: session.id } })).toBe(1);

      const { authorityRevision: revisionBeforeRevoke } = await db().controlSession.findUniqueOrThrow({
        where: { id: session.id }, select: { authorityRevision: true },
      });
      const revoked = await devices.revokeDeviceAtomically({
        deviceId: enrolled.device.id,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        reason: "DIRECT_PRISMA_EXCHANGE_NEGATIVE",
        now: now + 2,
      });
      expect(revoked).toMatchObject({
        deviceId: enrolled.device.id,
        status: "REVOKED",
        stateChanged: true,
        endpointIdentity,
      });
      expect(await db().device.findUnique({ where: { id: enrolled.device.id }, select: { status: true, desktopLeaseExpiresAt: true, revokedAt: true, revokedByUserId: true } })).toMatchObject({ status: "REVOKED", desktopLeaseExpiresAt: null, revokedByUserId: fixture.userId });
      expect(await db().deviceEndpointRegistration.findUnique({ where: { deviceId: enrolled.device.id } })).toMatchObject({ endpointIdentity, status: "REVOKED" });
      expect(await db().controlSession.findUnique({ where: { id: session.id }, select: { status: true, closedAt: true, authorityRevision: true } })).toMatchObject({ status: "CLOSED", authorityRevision: revisionBeforeRevoke + 1 });
      expect((await db().readonlyCapability.findFirst({ where: { sessionId: session.id } }))?.revokedAt).not.toBeNull();
      expect(await db().auditEvent.count({ where: { resourceId: session.id, action: "CONTROL_SESSION_CLOSED" } })).toBe(1);

      const repeated = await devices.revokeDeviceAtomically({
        deviceId: enrolled.device.id,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        reason: "DIRECT_PRISMA_EXCHANGE_NEGATIVE",
        now: now + 3,
      });
      expect(repeated).toMatchObject({ stateChanged: false, endpointIdentity, revokedAt: revoked.revokedAt });
      expect(await db().auditEvent.count({ where: { resourceId: enrolled.device.id, action: "DEVICE_REVOKED" } })).toBe(1);
      expect(await db().auditEvent.count({ where: { resourceId: session.id, action: "CONTROL_SESSION_CLOSED" } })).toBe(1);
      await expect(exchangeCloudflareAccessAssertion(
        fixture.identity,
        endpointIdentity,
        devices,
        controlPlane,
        resolveMembership,
        now + 3,
      )).rejects.toMatchObject({ code: "ENDPOINT_REVOKED" });
      expect(await db().readonlyCapability.count({ where: { sessionId: session.id } })).toBe(1);
    });
  });

  it("challenge creation and reuse returns one active challenge", async () => {
    await withFixture(async (fixture, store) => {
      const request = {
        deviceId: randomUUID(),
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        createdByUserId: fixture.userId,
        now: Date.now(),
      };
      const first = await store.createOrReturnEnrollmentChallenge(request);
      const second = await store.createOrReturnEnrollmentChallenge(request);

      expect(first.reused).toBe(false);
      expect(second).toMatchObject({ challengeId: first.challengeId, nonce: first.nonce, reused: true });
      await expect(db().enrollmentChallenge.count({ where: { organizationId: fixture.organizationId, deviceId: request.deviceId } })).resolves.toBe(1);
    });
  });

  it("concurrent challenge creation leaves exactly one active challenge", async () => {
    await withFixture(async (fixture, store) => {
      const request = {
        deviceId: randomUUID(),
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        createdByUserId: fixture.userId,
        now: Date.now(),
      };
      const results = await Promise.all(Array.from({ length: 8 }, () => store.createOrReturnEnrollmentChallenge(request)));

      expect(new Set(results.map((result) => result.challengeId)).size).toBe(1);
      expect(await db().enrollmentChallenge.count({ where: { organizationId: fixture.organizationId, deviceId: request.deviceId, consumedAt: null } })).toBe(1);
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

  it("concurrent self-enrollment requests converge on one approved device", async () => {
    await withFixture(async (fixture, store) => {
      const key = newDeviceKey();
      const now = Date.now();
      const deviceId = randomUUID();
      const challenge = await store.createOrReturnEnrollmentChallenge({
        deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        createdByUserId: fixture.userId,
        now,
      });
      const request: EnrollDeviceRequest = {
        deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        idempotencyKey: `concurrent-${deviceId}`,
        challengeId: challenge.challengeId,
        nonce: challenge.nonce,
        issuedAt: new Date(now).toISOString(),
        publicKeyPem: key.publicKeyPem,
        deviceKeySignature: "",
      };
      request.deviceKeySignature = signDeviceProof(key.privateKey, request);
      const human = { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId };
      const outcomes = await Promise.allSettled([
        requestDeviceEnrollment(human, request, store, now),
        requestDeviceEnrollment(human, request, store, now),
      ]);

      expect(outcomes.every((outcome) => outcome.status === "fulfilled")).toBe(true);
      const enrollmentResults = outcomes.flatMap((outcome) => outcome.status === "fulfilled" ? [outcome.value] : []);
      expect(new Set(enrollmentResults.map((result) => result.request.id)).size).toBe(1);
      const enrollment = enrollmentResults[0];
      if (!enrollment) throw new Error("concurrent enrollment did not return an approved request");
      expect(await db().device.count({ where: { id: deviceId } })).toBe(1);
      expect((await db().device.findUnique({ where: { id: deviceId } }))?.status).toBe("ACTIVE");
      expect(await db().enrollmentRequest.count({ where: { deviceId } })).toBe(1);
      expect(await db().deviceEnrollment.count({ where: { deviceId, challengeId: challenge.challengeId } })).toBe(1);
      expect((await db().enrollmentChallenge.findUnique({ where: { id: challenge.challengeId } }))?.consumedAt).not.toBeNull();

      const approved = await approveEnrollmentRequest(
        { ...fixture.identity, membershipActive: true, role: "workspace_owner", userId: fixture.userId },
        { requestId: enrollment.request.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, now },
        store,
        now,
      );
      expect(approved).toMatchObject({ id: deviceId, status: "ACTIVE", membershipId: fixture.membershipId });
      expect(await db().deviceEnrollment.count({ where: { deviceId, challengeId: challenge.challengeId } })).toBe(1);
      expect((await db().enrollmentChallenge.findUnique({ where: { id: challenge.challengeId } }))?.consumedAt).not.toBeNull();

      await expect(approveEnrollmentRequest(
        { ...fixture.identity, membershipActive: true, role: "workspace_owner", userId: fixture.userId },
        { requestId: enrollment.request.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, now: now + 1 },
        store,
        now + 1,
      )).resolves.toEqual(approved);
      expect(await db().deviceEnrollment.count({ where: { deviceId, challengeId: challenge.challengeId } })).toBe(1);
    });
  });

  it("repeated enrollment request is idempotent for the same device key", async () => {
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
      expect(await db().device.count({ where: { id: first.device.id } })).toBe(1);
    });
  });

  it("approved enrollment retry with the consumed original challenge does not create another row", async () => {
    await withFixture(async (fixture, store) => {
      const first = await enrollOne(fixture, store);
      const retry = await requestDeviceEnrollment(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "member", userId: fixture.userId },
        first.request,
        store,
        Date.now(),
      );

      expect(retry.request.id).toBe(first.enrollmentRequest.id);
      expect(retry.device).toMatchObject({ id: first.device.id, status: "ACTIVE", membershipId: fixture.membershipId });
      expect(await db().enrollmentRequest.count({ where: { idempotencyKey: first.request.idempotencyKey } })).toBe(1);
      expect(await db().deviceEnrollment.count({ where: { deviceId: first.device.id } })).toBe(1);
    });
  });

  it("heartbeat persistence records one heartbeat and updates the device timestamp", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const request = heartbeatRequest(fixture, enrolled);
      const result = await recordHeartbeat(request, store);

      expect(result.deviceId).toBe(enrolled.device.id);
      expect(await db().heartbeat.count({ where: { deviceId: enrolled.device.id } })).toBe(1);
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.lastHeartbeatAt).not.toBeNull();
    });
  });

  it("heartbeat replay rejects a repeated nonce without a second row", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const request = heartbeatRequest(fixture, enrolled, "replay-nonce");

      await recordHeartbeat(request, store);
      await expect(recordHeartbeat(request, store)).rejects.toMatchObject({ code: "HEARTBEAT_REPLAY" });
      expect(await db().heartbeat.count({ where: { deviceId: enrolled.device.id, nonce: "replay-nonce" } })).toBe(1);
    });
  });

  it("heartbeat last-seen timestamp never regresses", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const base = Date.now();
      const newer = heartbeatRequest(fixture, enrolled, "heartbeat-newer", new Date(base).toISOString());
      const older = heartbeatRequest(fixture, enrolled, "heartbeat-older", new Date(base - 1_000).toISOString());

      await store.recordHeartbeatAtomically(newer, base + 2_000);
      await store.recordHeartbeatAtomically(older, base + 1_000);

      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.lastHeartbeatAt?.getTime()).toBe(base + 2_000);
    });
  });

  it("concurrent heartbeat writes preserve the greatest received timestamp", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const base = Date.now();
      const first = heartbeatRequest(fixture, enrolled, "concurrent-heartbeat-1", new Date(base).toISOString());
      const second = heartbeatRequest(fixture, enrolled, "concurrent-heartbeat-2", new Date(base + 1).toISOString());

      await Promise.all([
        store.recordHeartbeatAtomically(first, base + 1_000),
        store.recordHeartbeatAtomically(second, base + 2_000),
      ]);

      expect(await db().heartbeat.count({ where: { deviceId: enrolled.device.id } })).toBe(2);
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.lastHeartbeatAt?.getTime()).toBe(base + 2_000);
    });
  });

  it("revoke atomically writes revoked state and one audit event", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const result = await store.revokeDeviceAtomically({
        deviceId: enrolled.device.id,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        reason: "ADMIN_REQUEST",
      });

      expect(result).toMatchObject({ status: "REVOKED", stateChanged: true });
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.revokedAt).not.toBeNull();
      expect(await db().auditEvent.count({ where: { resourceId: enrolled.device.id, action: "DEVICE_REVOKED" } })).toBe(1);
    });
  });

  it("repeated revoke is idempotent and does not duplicate the audit event", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const request = {
        deviceId: enrolled.device.id,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        reason: "ADMIN_REQUEST",
      };

      await store.revokeDeviceAtomically(request);
      const repeated = await store.revokeDeviceAtomically(request);

      expect(repeated.stateChanged).toBe(false);
      expect(await db().auditEvent.count({ where: { resourceId: enrolled.device.id, action: "DEVICE_REVOKED" } })).toBe(1);
    });
  });

  it("serializes endpoint registration behind device revocation", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const endpointIdentity = `endpoint_${randomUUID().replaceAll("-", "")}`;
      const [revocation, registration] = await Promise.allSettled([
        store.revokeDeviceAtomically({
          deviceId: enrolled.device.id,
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          actorUserId: fixture.userId,
          reason: "DEVICE_REPLACED",
        }),
        store.registerEndpointAtomically({
          deviceId: enrolled.device.id,
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          endpointIdentity,
        }),
      ]);
      expect(revocation.status).toBe("fulfilled");
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.status).toBe("REVOKED");
      const endpoint = await db().deviceEndpointRegistration.findUnique({ where: { deviceId: enrolled.device.id } });
      if (endpoint) expect(endpoint.status).toBe("REVOKED");
      if (registration.status === "fulfilled") expect(registration.value.endpointIdentity).toBe(endpointIdentity);
      else expect(registration.reason).toMatchObject({ code: "DEVICE_NOT_ACTIVE" });
    });
  });

  it("serializes control-session creation behind device revocation", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const controlPlane = new PrismaControlPlaneStore(db());
      const human = { ...fixture.identity, userId: fixture.userId, membershipId: fixture.membershipId, membershipActive: true };
      const [revocation, sessionCreation] = await Promise.allSettled([
        store.revokeDeviceAtomically({
          deviceId: enrolled.device.id,
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          actorUserId: fixture.userId,
          reason: "DEVICE_LOST",
        }),
        createControlSession(human, {
          workspaceId: fixture.workspaceId,
          deviceId: enrolled.device.id,
          membershipId: fixture.membershipId,
          projectRef: "project_ref-race",
        }, controlPlane, store),
      ]);
      expect(revocation.status).toBe("fulfilled");
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.status).toBe("REVOKED");
      expect(await db().controlSession.count({ where: { deviceId: enrolled.device.id, status: "ACTIVE" } })).toBe(0);
      if (sessionCreation.status === "fulfilled") {
        expect(await db().controlSession.findUnique({ where: { id: sessionCreation.value.id } })).toMatchObject({ status: "CLOSED" });
      }
    });
  });

  it("revoke rejects an actor from another organization without changing device state", async () => {
    const firstFixture = await createPrismaFixture(db());
    const secondFixture = await createPrismaFixture(db());
    try {
      const store = new PrismaDeviceStore(db());
      const enrolled = await enrollOne(firstFixture, store);

      await expect(store.revokeDeviceAtomically({
        deviceId: enrolled.device.id,
        organizationId: firstFixture.organizationId,
        workspaceId: firstFixture.workspaceId,
        actorUserId: secondFixture.userId,
        reason: "CROSS_ORGANIZATION_ACTOR",
      })).rejects.toMatchObject({ code: "ACTOR_ORGANIZATION_MISMATCH" });

      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.status).toBe("ACTIVE");
      expect(await db().auditEvent.count({ where: { resourceId: enrolled.device.id } })).toBe(0);
    } finally {
      await cleanupPrismaFixture(db(), firstFixture);
      await cleanupPrismaFixture(db(), secondFixture);
    }
  });

  it("revoke rejects an actor from another organization before an idempotent revoked return", async () => {
    const firstFixture = await createPrismaFixture(db());
    const secondFixture = await createPrismaFixture(db());
    try {
      const store = new PrismaDeviceStore(db());
      const enrolled = await enrollOne(firstFixture, store);
      const revokeRequest = {
        deviceId: enrolled.device.id,
        organizationId: firstFixture.organizationId,
        workspaceId: firstFixture.workspaceId,
        actorUserId: firstFixture.userId,
        reason: "INITIAL_REVOKE",
      };

      await store.revokeDeviceAtomically(revokeRequest);
      await expect(store.revokeDeviceAtomically({
        ...revokeRequest,
        actorUserId: secondFixture.userId,
        reason: "CROSS_ORGANIZATION_RETRY",
      })).rejects.toMatchObject({ code: "ACTOR_ORGANIZATION_MISMATCH" });

      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.status).toBe("REVOKED");
      expect(await db().auditEvent.count({ where: { resourceId: enrolled.device.id, action: "DEVICE_REVOKED" } })).toBe(1);
    } finally {
      await cleanupPrismaFixture(db(), firstFixture);
      await cleanupPrismaFixture(db(), secondFixture);
    }
  });

  it("transaction rollback leaves no heartbeat or device timestamp after a later write failure", async () => {
    await withFixture(async (fixture, store) => {
      const enrolled = await enrollOne(fixture, store);
      const request = heartbeatRequest(fixture, enrolled, "rollback-heartbeat");

      await expect(store.recordHeartbeatAtomically(request, Number.NaN)).rejects.toBeDefined();
      expect(await db().heartbeat.count({ where: { deviceId: enrolled.device.id, nonce: "rollback-heartbeat" } })).toBe(0);
      expect((await db().device.findUnique({ where: { id: enrolled.device.id } }))?.lastHeartbeatAt).toBeNull();
    });
  });

  it("self-enrollment remains accepted when a later invalid approval actor is rejected", async () => {
    await withFixture(async (fixture, store) => {
      const deviceId = randomUUID();
      await expect(enrollOne(fixture, store, newDeviceKey(), deviceId, "not-a-valid-uuid")).rejects.toBeDefined();

      const challenge = await db().enrollmentChallenge.findFirst({ where: { deviceId } });
      expect(challenge?.consumedAt).not.toBeNull();
      expect(await db().device.findUnique({ where: { id: deviceId } })).toMatchObject({ status: "ACTIVE", membershipId: fixture.membershipId });
      expect(await db().enrollmentRequest.findFirst({ where: { deviceId } })).toMatchObject({ status: "APPROVED", membershipId: fixture.membershipId, approvedByUserId: null });
      expect(await db().deviceEnrollment.count({ where: { deviceId } })).toBe(1);
    });
  });

  it("active device rejects new challenges and new idempotency keys without state changes", async () => {
    await withFixture(async (fixture, store) => {
      const existing = await enrollOne(fixture, store);
      const before = await db().device.findUnique({ where: { id: existing.device.id } });
      await expect(store.createOrReturnEnrollmentChallenge({
        deviceId: existing.device.id,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        createdByUserId: fixture.userId,
        now: Date.now(),
      })).rejects.toMatchObject({ code: "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN" });

      await expect(enrollDevice(
        { ...fixture.identity, membershipActive: true, membershipId: fixture.membershipId, role: "workspace_owner", userId: fixture.userId },
        { ...existing.request, idempotencyKey: `new-${existing.device.id}` },
        store,
      )).rejects.toMatchObject({ code: "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN" });

      expect(await db().device.findUnique({ where: { id: existing.device.id } })).toEqual(before);
      expect(await db().enrollmentRequest.count({ where: { deviceId: existing.device.id } })).toBe(1);
      expect(await db().deviceEnrollment.count({ where: { deviceId: existing.device.id } })).toBe(1);
      expect(await db().enrollmentChallenge.count({ where: { deviceId: existing.device.id } })).toBe(1);
    });
  });
});
