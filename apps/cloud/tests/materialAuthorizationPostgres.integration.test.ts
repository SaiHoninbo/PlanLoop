import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ValidatedCloudIdentity } from "../src/providerBinding.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { PrismaDesktopConcurrencyStore } from "../src/stores/prismaDesktopConcurrencyStore.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";
import {
  consumeMaterialAuthorization,
  issueMaterialAuthorization,
  readMaterialAuthorization,
  revokeMaterialAuthorization,
  MATERIAL_AUTHORIZATION_ACTIONS,
} from "../src/materialAuthorizationService.js";
import {
  createPendingMaterialOperation,
  listPendingMaterialOperations,
  markPendingMaterialOperationApproved,
  markPendingMaterialOperationCancelled,
  PENDING_MATERIAL_OPERATION_ACTIONS,
} from "../src/materialAuthorizationRequestService.js";
import { cleanupPrismaFixture, createPrismaFixture, TEST_SUBJECT_HASH_SECRET, type PrismaFixture } from "./helpers/prismaFixtures.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
let fixture: PrismaFixture | null = null;

const digest = (character: string) => character.repeat(64);

describe.skipIf(!databaseUrl)("Prisma material authorization request durability", () => {
  beforeEach(async () => {
    prisma = await freshPrismaTestDatabase(databaseUrl!);
    fixture = await createPrismaFixture(prisma);
  }, 30_000);

  afterEach(async () => {
    if (prisma && fixture) await cleanupPrismaFixture(prisma, fixture);
    await prisma?.$disconnect();
    prisma = null;
    fixture = null;
  });

  it("serializes durable issue, event filtering, consume, cancellation, and revoke terminal states", async () => {
    const db = prisma!;
    const owner = fixture!;
    const workspaceId = owner.workspaceId;
    const sessionId = randomUUID();
    const deviceId = randomUUID();
    const repositoryId = randomUUID();
    const goalId = randomUUID();
    const scope = {
      organizationId: owner.organizationId,
      workspaceId,
      sessionId,
      deviceId,
      repositoryId,
      goalId,
      operation: "SCHEMA_MIGRATION",
      authorityRevision: 4,
      targetDescription: "PlanLoop disposable test database",
      scopeDescription: "migration 0036 only",
      planDescription: "apply the reviewed migration exactly once",
      actorUserId: owner.userId,
    };

    const event = await createPendingMaterialOperation(db, scope);
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId, repositoryId, authorityRevision: scope.authorityRevision }))
      .resolves.toEqual([event]);

    const issue = () => issueMaterialAuthorization(db, {
      organizationId: owner.organizationId,
      approvalRef: event.eventId,
      goalId,
      operation: scope.operation,
      scopeDigest: event.scopeDigest,
      targetDigest: event.targetDigest,
      planDigest: event.planDigest,
      authorityRevision: scope.authorityRevision,
      actorUserId: owner.userId,
      expiresAt: new Date(event.expiresAt),
      replayPolicy: "SINGLE_USE",
    });
    const [firstIssue, replayIssue] = await Promise.all([issue(), issue()]);
    expect([firstIssue.status, replayIssue.status]).toEqual(["ACTIVE", "ACTIVE"]);
    await markPendingMaterialOperationApproved(db, {
      organizationId: owner.organizationId,
      eventId: event.eventId,
      actorUserId: owner.userId,
    });
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId, repositoryId, authorityRevision: scope.authorityRevision }))
      .resolves.toEqual([event]);
    await expect(readMaterialAuthorization(db, owner.organizationId, event.eventId))
      .resolves.toMatchObject({ status: "ACTIVE", replayPolicy: "SINGLE_USE" });
    await expect(db.auditEvent.findFirst({
      where: { organizationId: owner.organizationId, action: MATERIAL_AUTHORIZATION_ACTIONS.issued, resourceId: event.eventId },
      select: { actorUserId: true },
    })).resolves.toMatchObject({ actorUserId: owner.userId });

    const consume = (consumptionRef: string) => consumeMaterialAuthorization(db, {
      organizationId: owner.organizationId,
      approvalRef: event.eventId,
      goalId,
      operation: scope.operation,
      scopeDigest: event.scopeDigest,
      targetDigest: event.targetDigest,
      planDigest: event.planDigest,
      authorityRevision: scope.authorityRevision,
      consumedBy: deviceId,
      consumptionRef,
    });
    const consumeResults = await Promise.allSettled([consume("consume-a"), consume("consume-b")]);
    expect(consumeResults.filter(result => result.status === "fulfilled")).toHaveLength(1);
    await expect(readMaterialAuthorization(db, owner.organizationId, event.eventId)).resolves.toMatchObject({ status: "CONSUMED" });
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId, repositoryId, authorityRevision: scope.authorityRevision }))
      .resolves.toEqual([]);
    await expect(db.auditEvent.count({
      where: { organizationId: owner.organizationId, action: MATERIAL_AUTHORIZATION_ACTIONS.consumed, resourceId: event.eventId },
    })).resolves.toBe(1);

    const cancelledEvent = await createPendingMaterialOperation(db, {
      ...scope,
      goalId: randomUUID(),
      targetDescription: "a second disposable target",
    });
    await markPendingMaterialOperationCancelled(db, {
      organizationId: owner.organizationId,
      eventId: cancelledEvent.eventId,
      actorUserId: owner.userId,
    });
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId, repositoryId, authorityRevision: scope.authorityRevision }))
      .resolves.toEqual([]);

    const revokeRaceApprovalRef = randomUUID();
    await issueMaterialAuthorization(db, {
      organizationId: owner.organizationId,
      approvalRef: revokeRaceApprovalRef,
      goalId,
      operation: scope.operation,
      scopeDigest: digest("a"),
      targetDigest: digest("b"),
      planDigest: digest("c"),
      authorityRevision: scope.authorityRevision,
      actorUserId: owner.userId,
      expiresAt: new Date(Date.now() + 60_000),
      replayPolicy: "SINGLE_USE",
    });
    const [revokeResult, consumeRaceResult] = await Promise.allSettled([
      revokeMaterialAuthorization(db, {
        organizationId: owner.organizationId,
        approvalRef: revokeRaceApprovalRef,
        revokedBy: owner.userId,
        actorUserId: owner.userId,
        reason: "concurrent owner cancellation",
      }),
      consumeMaterialAuthorization(db, {
        organizationId: owner.organizationId,
        approvalRef: revokeRaceApprovalRef,
        goalId,
        operation: scope.operation,
        scopeDigest: digest("a"),
        targetDigest: digest("b"),
        planDigest: digest("c"),
        authorityRevision: scope.authorityRevision,
        consumedBy: deviceId,
        consumptionRef: "consume-vs-revoke",
      }),
    ]);
    expect([revokeResult, consumeRaceResult].filter(result => result.status === "fulfilled")).toHaveLength(1);
    const terminal = await readMaterialAuthorization(db, owner.organizationId, revokeRaceApprovalRef);
    expect(["CONSUMED", "REVOKED"]).toContain(terminal.status);
    await expect(db.auditEvent.count({
      where: {
        organizationId: owner.organizationId,
        resourceId: revokeRaceApprovalRef,
        action: { in: [MATERIAL_AUTHORIZATION_ACTIONS.consumed, MATERIAL_AUTHORIZATION_ACTIONS.revoked] },
      },
    })).resolves.toBe(1);
  });

  it("serializes real owner approve/cancel API requests against the PostgreSQL ledger", async () => {
    const db = prisma!;
    const owner = fixture!;
    const repositoryId = randomUUID();
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const goalId = randomUUID();
    const activeGoalRef = `codex-m2c-material-api-race-${goalId}`;
    const authorityRevision = 7;
    const keys = generateKeyPairSync("ed25519");
    const now = new Date();

    await db.logicalRepository.create({ data: {
      id: repositoryId,
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      logicalKey: `material-api-race-${repositoryId}`,
      displayName: "Material API race fixture",
      normalizedRemoteIdentity: "https://example.test/material-api-race",
      defaultBranch: "main",
      status: "ACTIVE",
    } });
    await db.membershipRepositoryAssignment.create({ data: {
      id: randomUUID(),
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      membershipId: owner.membershipId,
      repositoryId,
    } });
    await db.device.create({ data: {
      id: deviceId,
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      membershipId: owner.membershipId,
      publicKeyPem: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
      publicKeyHash: createHash("sha256").update(deviceId).digest("hex"),
      status: "ACTIVE",
      desktopLeaseExpiresAt: new Date(now.getTime() + 120_000),
    } });
    await db.deviceRepositoryLocation.create({ data: {
      id: randomUUID(),
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      membershipId: owner.membershipId,
      deviceId,
      repositoryId,
      canonicalRepoPathHash: createHash("sha256").update("material-api-race-path").digest("hex"),
      observedAt: now,
    } });
    await db.goal.create({ data: {
      id: goalId,
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      codexGoalId: activeGoalRef,
      status: "ACTIVE",
      createdByUserId: owner.userId,
    } });
    await db.controlSession.create({ data: {
      id: sessionId,
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      deviceId,
      membershipId: owner.membershipId,
      repositoryId,
      activeGoalRef,
      authorityRevision,
      status: "ACTIVE",
      createdByUserId: owner.userId,
    } });

    const membershipStore = new PrismaMembershipStore(db, TEST_SUBJECT_HASH_SECRET);
    let injectedSerializationConflict = false;
    let materialTransactionAttempts = 0;
    const materialAuthorizationPrisma = new Proxy(db as any, {
      get(target, property) {
        if (property === "$transaction") {
          return async (...args: any[]) => {
            materialTransactionAttempts += 1;
            if (!injectedSerializationConflict) {
              injectedSerializationConflict = true;
              const conflict = new Error("synthetic PostgreSQL serialization conflict") as Error & { code?: string };
              conflict.code = "P2034";
              throw conflict;
            }
            return target.$transaction.apply(target, args);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      controlPlaneStore: new PrismaControlPlaneStore(db),
      desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(db),
      goalBindingPrisma: db,
      materialAuthorizationPrisma,
      nativeHumanAuth: createNativeApiTestRuntime(owner.organizationId, {
        userId: owner.userId,
        membershipId: owner.membershipId,
      }),
      resolveMembership: (identity: ValidatedCloudIdentity, candidateWorkspaceId: string) =>
        membershipStore.resolveMembership(identity, candidateWorkspaceId),
    } as any);
    const bearer = await issueNativeApiTestBearer(owner.organizationId, owner.userId, { membershipId: owner.membershipId });
    const headers = { authorization: `Bearer ${bearer}` };
    const nonOwnerUserId = randomUUID();
    const nonOwnerMembershipId = randomUUID();
    const eventBody = {
      sessionId,
      deviceId,
      repositoryId,
      goalId,
      operation: "SCHEMA_MIGRATION",
      authorityRevision,
      targetDescription: "isolated PostgreSQL integration database",
      scopeDescription: "migration 0036 only",
      planDescription: "approve once or cancel before execution",
    };

    try {
      await db.user.create({ data: {
        id: nonOwnerUserId,
        subjectHash: createHash("sha256").update(`non-owner-${nonOwnerUserId}`).digest("hex"),
      } });
      await db.membership.create({ data: {
        id: nonOwnerMembershipId,
        userId: nonOwnerUserId,
        workspaceId: owner.workspaceId,
        role: "workspace_member",
        status: "ACTIVE",
      } });
      const nonOwnerBearer = await issueNativeApiTestBearer(owner.organizationId, nonOwnerUserId, {
        membershipId: nonOwnerMembershipId,
      });
      const deniedNonOwner = await app.inject({
        method: "POST",
        url: `/v1/admin/workspaces/${owner.workspaceId}/material-operation-events`,
        headers: { authorization: `Bearer ${nonOwnerBearer}` },
        payload: eventBody,
      });
      expect(deniedNonOwner.statusCode).toBe(403);
      expect(deniedNonOwner.json()).toEqual({ error: "MATERIAL_OPERATION_OWNER_REQUIRED" });
      await expect(db.auditEvent.count({
        where: {
          organizationId: owner.organizationId,
          resourceType: "PENDING_MATERIAL_OPERATION",
        },
      })).resolves.toBe(0);

      const created = await app.inject({
        method: "POST",
        url: `/v1/admin/workspaces/${owner.workspaceId}/material-operation-events`,
        headers,
        payload: eventBody,
      });
      expect(created.statusCode, created.body).toBe(201);
      expect(injectedSerializationConflict).toBe(true);
      expect(materialTransactionAttempts).toBe(2);
      const event = created.json();
      await expect(db.auditEvent.count({
        where: {
          organizationId: owner.organizationId,
          resourceType: "PENDING_MATERIAL_OPERATION",
          resourceId: event.eventId,
          action: PENDING_MATERIAL_OPERATION_ACTIONS.requested,
        },
      })).resolves.toBe(1);
      const approveBody = {
        ...eventBody,
        scopeDigest: event.scopeDigest,
        targetDigest: event.targetDigest,
        planDigest: event.planDigest,
        confirmed: true,
      };
      const cancelBody = { sessionId, deviceId };
      const [approved, cancelled] = await Promise.all([
        app.inject({
          method: "POST",
          url: `/v1/admin/workspaces/${owner.workspaceId}/material-operation-events/${event.eventId}/approve`,
          headers,
          payload: approveBody,
        }),
        app.inject({
          method: "POST",
          url: `/v1/admin/workspaces/${owner.workspaceId}/material-operation-events/${event.eventId}/cancel`,
          headers,
          payload: cancelBody,
        }),
      ]);

      expect([201, 409], `approve response: ${approved.statusCode} ${approved.body}`).toContain(approved.statusCode);
      expect([200, 409], `cancel response: ${cancelled.statusCode} ${cancelled.body}`).toContain(cancelled.statusCode);
      expect(approved.statusCode === 201 || cancelled.statusCode === 200).toBe(true);
      const terminalEvents = await db.auditEvent.findMany({
        where: {
          organizationId: owner.organizationId,
          resourceType: "PENDING_MATERIAL_OPERATION",
          resourceId: event.eventId,
          action: { in: [PENDING_MATERIAL_OPERATION_ACTIONS.approved, PENDING_MATERIAL_OPERATION_ACTIONS.cancelled] },
        },
      });
      expect(terminalEvents).toHaveLength(1);

      if (approved.statusCode === 201) {
        expect(cancelled.statusCode).toBe(409);
        await expect(readMaterialAuthorization(db, owner.organizationId, event.eventId))
          .resolves.toMatchObject({ status: "ACTIVE", replayPolicy: "SINGLE_USE" });
      } else {
        expect(cancelled.statusCode).toBe(200);
        await expect(readMaterialAuthorization(db, owner.organizationId, event.eventId))
          .rejects.toMatchObject({ code: "MATERIAL_AUTHORIZATION_NOT_FOUND" });
      }
    } finally {
      await app.close();
      await db.membership.deleteMany({ where: { id: nonOwnerMembershipId } });
      await db.user.deleteMany({ where: { id: nonOwnerUserId } });
    }
  });
});
