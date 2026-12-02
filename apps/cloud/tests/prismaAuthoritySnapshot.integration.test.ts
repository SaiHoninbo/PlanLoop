import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  canonicalAuthoritySnapshotRequestBytes,
  type AuthoritySnapshotRequest,
} from "@planloop/shared-contracts";
import {
  bindRepository,
  createControlSession,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { issueAuthoritySnapshot } from "../src/authoritySnapshotService.js";
import { publicKeyHashFromPem } from "../src/deviceService.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { PrismaAuthoritySnapshotStore } from "../src/stores/prismaAuthoritySnapshotStore.js";
import { cleanupPrismaFixture, createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;

function db(): PrismaClient {
  if (!prisma) throw new Error("TEST_DATABASE_URL is required for Prisma integration tests");
  return prisma;
}

function signedRequest(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  request: Omit<AuthoritySnapshotRequest, "deviceKeySignature">,
): AuthoritySnapshotRequest {
  return {
    ...request,
    deviceKeySignature: sign(null, Buffer.from(canonicalAuthoritySnapshotRequestBytes(request)), privateKey).toString("base64url"),
  };
}

async function setup(fixture: PrismaFixture, options: { declareRepositoryOnDevice?: boolean } = {}) {
  const declareRepositoryOnDevice = options.declareRepositoryOnDevice ?? true;
  const keyPair = generateKeyPairSync("ed25519");
  const deviceId = randomUUID();
  const repositoryId = randomUUID();
  const now = Date.now();

  await db().device.create({
    data: {
      id: deviceId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      membershipId: fixture.membershipId,
      publicKeyPem: keyPair.publicKey.export({ type: "spki", format: "pem" }).toString(),
      publicKeyHash: publicKeyHashFromPem(keyPair.publicKey.export({ type: "spki", format: "pem" }).toString()),
      status: "ACTIVE",
      desktopLeaseExpiresAt: new Date(now + 90_000),
    },
  });
  await db().logicalRepository.create({
    data: {
      id: repositoryId,
      organizationId: fixture.organizationId,
      workspaceId: fixture.workspaceId,
      logicalKey: `planloop-${repositoryId}`,
      displayName: "PlanLoop",
      status: "ACTIVE",
    },
  });
  if (declareRepositoryOnDevice) {
    await db().deviceRepositoryLocation.create({
      data: {
        id: randomUUID(),
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        deviceId,
        repositoryId,
        canonicalRepoPathHash: "a".repeat(64),
        observedAt: new Date(now),
      },
    });
  }

  const controlPlane = new PrismaControlPlaneStore(db());
  let session = await createControlSession(
    { ...fixture.identity, userId: fixture.userId, membershipId: fixture.membershipId, membershipActive: true },
    { workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, projectRef: "project_ref-01" },
    controlPlane,
    new PrismaDeviceStore(db()),
    now,
  );
  if (declareRepositoryOnDevice) {
    session = await bindRepository(session.id, repositoryId, controlPlane, now);
    session = await setActiveGoal(session.id, "PL_CONTROL_PLANE_G1", controlPlane, now);
  } else {
    // Create an intentionally incomplete legacy authority state directly so
    // the snapshot service can prove it rejects a session whose Repo is not
    // declared on this device. Do not delete DeviceRepositoryLocation: 0036
    // preserves location revisions with a restrictive foreign key.
    session = await db().controlSession.update({
      where: { id: session.id },
      data: { repositoryId, activeGoalRef: "PL_CONTROL_PLANE_G1", authorityRevision: 3 },
    });
  }

  const request = (overrides: Partial<Omit<AuthoritySnapshotRequest, "deviceKeySignature">> = {}) => signedRequest(keyPair.privateKey, {
    snapshotRequestVersion: 1,
    deviceId,
    sessionId: session.id,
    requestId: randomUUID(),
    runId: "PLCP-20260719-S2A-01",
    purpose: "PLAN_IDENTITY_VERIFY",
    expectedAuthorityRevision: 3,
    issuedAt: new Date(now).toISOString(),
    nonce: randomUUID(),
    httpMethod: "POST",
    requestPath: `/v1/control-sessions/${session.id}/authority-snapshot`,
    ...overrides,
  });

  return {
    deviceId,
    repositoryId,
    session,
    request,
    authority: new PrismaAuthoritySnapshotStore(db()),
  };
}

describe.skipIf(!databaseUrl)("Prisma S2A authority snapshot integration", () => {
  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("commits valid-proof nonce consumption for active and rejected authority", async () => {
    const fixture = await createPrismaFixture(db());
    try {
      const state = await setup(fixture);
      expect(await db().membershipRepositoryAssignment.count({ where: { membershipId: fixture.membershipId } })).toBe(0);
      const active = await issueAuthoritySnapshot(state.request(), state.authority);
      expect(active.snapshotKind).toBe("ACTIVE_AUTHORITY");
      expect(await db().authoritySnapshotNonce.count({ where: { deviceId: state.deviceId } })).toBe(1);

      const rejected = state.request({ expectedAuthorityRevision: 2 });
      await expect(issueAuthoritySnapshot(rejected, state.authority)).rejects.toMatchObject({ code: "STALE_AUTHORITY_REVISION" });
      expect(await db().authoritySnapshotNonce.count({ where: { deviceId: state.deviceId } })).toBe(2);
      await expect(issueAuthoritySnapshot(rejected, state.authority)).rejects.toMatchObject({ code: "AUTHORITY_SNAPSHOT_REPLAY" });
    } finally {
      await cleanupPrismaFixture(db(), fixture);
    }
  });

  it("fails closed when device and session memberships differ", async () => {
    const fixture = await createPrismaFixture(db());
    const otherUserId = randomUUID();
    const otherMembershipId = randomUUID();
    try {
      await db().user.create({ data: { id: otherUserId, subjectHash: `membership-mismatch-${otherUserId}` } });
      await db().membership.create({
        data: {
          id: otherMembershipId,
          userId: otherUserId,
          workspaceId: fixture.workspaceId,
          role: "member",
          status: "ACTIVE",
        },
      });

      const state = await setup(fixture);
      await db().controlSession.update({ where: { id: state.session.id }, data: { membershipId: otherMembershipId } });

      const request = state.request();
      await expect(issueAuthoritySnapshot(request, state.authority)).rejects.toMatchObject({ code: "IDENTITY_INCOMPLETE" });
      expect(await db().authoritySnapshotNonce.count({ where: { deviceId: state.deviceId } })).toBe(1);
      await expect(issueAuthoritySnapshot(request, state.authority)).rejects.toMatchObject({ code: "AUTHORITY_SNAPSHOT_REPLAY" });
    } finally {
      await cleanupPrismaFixture(db(), fixture);
      await db().user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("fails closed when the repository is not declared on the device", async () => {
    const fixture = await createPrismaFixture(db());
    try {
      const state = await setup(fixture, { declareRepositoryOnDevice: false });

      const request = state.request();
      await expect(issueAuthoritySnapshot(request, state.authority)).rejects.toMatchObject({ code: "IDENTITY_INCOMPLETE" });
      expect(await db().authoritySnapshotNonce.count({ where: { deviceId: state.deviceId } })).toBe(1);
      await expect(issueAuthoritySnapshot(request, state.authority)).rejects.toMatchObject({ code: "AUTHORITY_SNAPSHOT_REPLAY" });
    } finally {
      await cleanupPrismaFixture(db(), fixture);
    }
  });

  it("does not commit a nonce when the transaction cannot insert its device foreign key", async () => {
    const fixture = await createPrismaFixture(db());
    try {
      const authority = new PrismaAuthoritySnapshotStore(db());
      const deviceId = randomUUID();
      await expect(authority.consumeNonceAndReadAuthority({
        deviceId,
        sessionId: randomUUID(),
        requestId: randomUUID(),
        runId: "PLCP-20260719-S2A-01",
        purpose: "PLAN_IDENTITY_VERIFY",
        expectedAuthorityRevision: 1,
        issuedAt: Date.now(),
        nonce: randomUUID(),
        retentionExpiresAt: Date.now() + 900_000,
      })).rejects.toBeDefined();
      expect(await db().authoritySnapshotNonce.count({ where: { deviceId } })).toBe(0);
    } finally {
      await cleanupPrismaFixture(db(), fixture);
    }
  });
});
