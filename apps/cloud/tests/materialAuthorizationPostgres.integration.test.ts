import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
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
} from "../src/materialAuthorizationRequestService.js";
import { cleanupPrismaFixture, createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";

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
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId }))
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
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId }))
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
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId }))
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
    await expect(listPendingMaterialOperations(db, { organizationId: owner.organizationId, workspaceId, sessionId, deviceId }))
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
});
