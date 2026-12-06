import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { recordGoalGitCustodyRevision } from "../src/goalGitCustodyService.js";
import { createGoalSuccessor, terminalizeBlockedGoal } from "../src/goalService.js";
import { cleanupPrismaFixture, createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function setup(withBinding = true) {
  prisma ??= new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  const fixture = await createPrismaFixture(prisma);
  const repositoryId = randomUUID();
  const deviceId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  await prisma.device.create({ data: { id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, publicKeyPem: "lifecycle-device", publicKeyHash: digest(deviceId), membershipId: fixture.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 120_000) } });
  await prisma.logicalRepository.create({ data: { id: repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: "lifecycle-repository", displayName: "Lifecycle Repository", normalizedRemoteIdentity: "https://example.com/lifecycle", defaultBranch: "main", status: "ACTIVE" } });
  await prisma.membershipRepositoryAssignment.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
  await prisma.controlSession.create({ data: { id: sessionId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, repositoryId, authorityRevision: 1, status: "ACTIVE" } });
  await prisma.goal.create({ data: { id: goalId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, codexGoalId: `provider-goal-${goalId}`, createdByUserId: fixture.userId } });
  const version = await createGoalVersion(prisma, { goalId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, version: 1, contractSchemaVersion: 1, contractPayload: { objective: "lifecycle", acceptanceCriteria: [{ criterionId: "one", description: "one", required: true, verification: { verifierId: "v", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} } });
  await transitionGoalVersion(prisma, { goalVersionId: version.id, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, toStatus: "ACTIVE", changeReason: "activate", diffDigest: digest("activate"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
  const binding = withBinding ? await bindGoalRepository(prisma, fixture.userId, { workspaceId: fixture.workspaceId, sessionId, goalId, goalVersionId: version.id, expectedAuthorityRevision: 1, repositoryId, canonicalRemoteIdentity: "https://example.com/lifecycle", branch: "main", inheritedHead: digest("head"), inheritedStatusDigest: digest("status") }) : null;
  return { fixture, repositoryId, deviceId, sessionId, goalId, goalVersionId: version.id, repositoryBindingId: binding?.bindingId ?? null, providerGoalId: `provider-goal-${goalId}`, expectedAuthorityRevision: binding?.authorityRevision ?? 1, expectedHead: digest("head") };
}

async function cleanup(state: Awaited<ReturnType<typeof setup>>) {
  // GoalGitCustodyRevision is intentionally append-only and its database
  // trigger rejects DELETE. Leave custody-bearing disposable fixtures in the
  // isolated test database rather than weakening the immutability guard.
  if (state.repositoryBindingId) return;
  await prisma!.goalSuccession.deleteMany({ where: { organizationId: state.fixture.organizationId } });
  await prisma!.providerThreadBinding.deleteMany({ where: { organizationId: state.fixture.organizationId } });
  await prisma!.goalLifecycleDisposition.deleteMany({ where: { organizationId: state.fixture.organizationId } });
  await cleanupPrismaFixture(prisma!, state.fixture);
}

describe.skipIf(!databaseUrl)("Prisma Goal lifecycle durability", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("persists blocked runtime disposition, fences thread, and binds one distinct successor", async () => {
    const state = await setup();
    const providerThreadId = `provider-thread-${randomUUID()}`;
    const successorProviderGoalId = `provider-goal-successor-${randomUUID()}`;
    const successorProviderThreadId = `provider-thread-successor-${randomUUID()}`;
    const otherSuccessorProviderGoalId = `provider-goal-other-${randomUUID()}`;
    try {
      const terminal = await terminalizeBlockedGoal(prisma!, state.fixture.userId, state.goalId, { workspaceId: state.fixture.workspaceId, sessionId: state.sessionId, deviceId: state.deviceId, membershipId: state.fixture.membershipId, repositoryId: state.repositoryId, expectedAuthorityRevision: state.expectedAuthorityRevision, expectedHead: state.expectedHead, providerGoalId: state.providerGoalId, providerThreadId: providerThreadId, providerState: "BLOCKED", reason: "provider blocked", idempotencyKey: "terminal-once" });
      expect(terminal.planloopDisposition).toBe("BLOCKED_MATERIAL");
      expect(terminal.providerThreadReusable).toBe(false);
      const custody = await recordGoalGitCustodyRevision(prisma!, { organizationId: state.fixture.organizationId, workspaceId: state.fixture.workspaceId, idempotencyKey: "successor-no-source-custody", evaluation: { mode: "NO_SOURCE_CHANGE", repositoryBindingId: state.repositoryBindingId!, goalId: state.goalId, goalVersionId: state.goalVersionId, explicitTerminalProof: true } });
      const successor = await createGoalSuccessor(prisma!, state.fixture.userId, state.goalId, { workspaceId: state.fixture.workspaceId, predecessorProviderGoalId: state.providerGoalId, predecessorProviderThreadId: providerThreadId, successorProviderGoalId, successorProviderThreadId, successorProviderState: "ACTIVE", goalGitCustodyId: custody.custodyId, goalGitCustodyRevision: custody.revision, goalGitCustodyIdentityDigest: custody.identityDigest, reason: "new provider thread", idempotencyKey: "successor-once" });
      expect(successor.successorProviderGoalId).toBe(successorProviderGoalId);
      await expect(createGoalSuccessor(prisma!, state.fixture.userId, state.goalId, { workspaceId: state.fixture.workspaceId, predecessorProviderGoalId: state.providerGoalId, predecessorProviderThreadId: providerThreadId, successorProviderGoalId: otherSuccessorProviderGoalId, successorProviderThreadId, successorProviderState: "ACTIVE", reason: "reuse", idempotencyKey: "successor-two" })).rejects.toMatchObject({ code: "GOAL_SUCCESSOR_ALREADY_EXISTS" });
    } finally { await cleanup(state); }
  });

  it("rejects a false COMPLETE provider state and preserves no terminal mutation", async () => {
    const state = await setup();
    try {
      await expect(terminalizeBlockedGoal(prisma!, state.fixture.userId, state.goalId, { workspaceId: state.fixture.workspaceId, sessionId: state.sessionId, deviceId: state.deviceId, membershipId: state.fixture.membershipId, repositoryId: state.repositoryId, expectedAuthorityRevision: state.expectedAuthorityRevision, expectedHead: state.expectedHead, providerGoalId: state.providerGoalId, providerThreadId: "provider-thread-complete", providerState: "COMPLETE", reason: "false complete", idempotencyKey: "complete-once" })).rejects.toThrow();
      await expect(prisma!.goalLifecycleDisposition.count({ where: { goalId: state.goalId } })).resolves.toBe(0);
    } finally { await cleanup(state); }
  });

  it("restores canonical Goal, thread fence, disposition, and audit after a fresh runtime client restart", async () => {
    const state = await setup();
    const providerThreadId = `provider-thread-runtime-restart-${randomUUID()}`;
    try {
      await terminalizeBlockedGoal(prisma!, state.fixture.userId, state.goalId, {
        workspaceId: state.fixture.workspaceId,
        sessionId: state.sessionId,
        deviceId: state.deviceId,
        membershipId: state.fixture.membershipId,
        repositoryId: state.repositoryId,
        expectedAuthorityRevision: state.expectedAuthorityRevision,
        expectedHead: state.expectedHead,
        providerGoalId: state.providerGoalId,
        providerThreadId: providerThreadId,
        providerState: "BLOCKED",
        reason: "restart durability proof",
        idempotencyKey: "runtime-restart-once",
      });

      await prisma!.$disconnect();
      prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });

      const [goal, disposition, thread, audit] = await Promise.all([
        prisma.goal.findUnique({ where: { id: state.goalId } }),
        prisma.goalLifecycleDisposition.findUnique({ where: { goalId_organizationId_workspaceId: { goalId: state.goalId, organizationId: state.fixture.organizationId, workspaceId: state.fixture.workspaceId } } }),
        prisma.providerThreadBinding.findUnique({ where: { providerThreadId: providerThreadId } }),
        prisma.auditEvent.findFirst({ where: { organizationId: state.fixture.organizationId, resourceType: "GOAL", resourceId: state.goalId, action: "GOAL_TERMINALIZED_BLOCKED" } }),
      ]);
      expect(goal).toMatchObject({ id: state.goalId, status: "BLOCKED", runtimeDisposition: "BLOCKED_MATERIAL" });
      expect(disposition).toMatchObject({ goalId: state.goalId, disposition: "BLOCKED_MATERIAL", providerState: "BLOCKED", providerThreadReusable: false, idempotencyKey: "runtime-restart-once" });
      expect(thread).toMatchObject({ goalId: state.goalId, providerGoalId: state.providerGoalId, reusable: false, terminalDisposition: "BLOCKED_MATERIAL" });
      expect(audit).toMatchObject({ resourceId: state.goalId, action: "GOAL_TERMINALIZED_BLOCKED" });
    } finally { await cleanup(state); }
  });

  it("serializes concurrent terminalization and keeps one immutable disposition", async () => {
    const state = await setup();
    const providerThreadId = `provider-thread-concurrent-${randomUUID()}`;
    try {
      const input = { workspaceId: state.fixture.workspaceId, sessionId: state.sessionId, deviceId: state.deviceId, membershipId: state.fixture.membershipId, repositoryId: state.repositoryId, expectedAuthorityRevision: state.expectedAuthorityRevision, expectedHead: state.expectedHead, providerGoalId: state.providerGoalId, providerThreadId, providerState: "BLOCKED" as const, reason: "same blocker", idempotencyKey: "terminal-concurrent" };
      const results = await Promise.all([terminalizeBlockedGoal(prisma!, state.fixture.userId, state.goalId, input), terminalizeBlockedGoal(prisma!, state.fixture.userId, state.goalId, input)]);
      expect(new Set(results.map((result) => result.terminalIdempotencyKey)).size).toBe(1);
      await expect(prisma!.goalLifecycleDisposition.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
      await expect(prisma!.providerThreadBinding.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
    } finally { await cleanup(state); }
  });

  it("recovers a blocked pre-binding Goal without creating a synthetic repository binding", async () => {
    const state = await setup(false);
    try {
      const terminal = await terminalizeBlockedGoal(prisma!, state.fixture.userId, state.goalId, {
        workspaceId: state.fixture.workspaceId,
        sessionId: state.sessionId,
        deviceId: state.deviceId,
        membershipId: state.fixture.membershipId,
        repositoryId: state.repositoryId,
        expectedAuthorityRevision: state.expectedAuthorityRevision,
        expectedHead: state.expectedHead,
        providerGoalId: state.providerGoalId,
        providerThreadId: "provider-thread-pre-binding",
        providerState: "BLOCKED",
        terminalizationMode: "ADMINISTRATIVE_PRE_BINDING_RECOVERY",
        reason: "blocked before repository custody was established",
        idempotencyKey: "pre-binding-terminal-once",
      });
      expect(terminal.planloopDisposition).toBe("BLOCKED_MATERIAL");
      expect(await prisma!.goalRepoBinding.count({ where: { goalId: state.goalId } })).toBe(0);
      await expect(createGoalSuccessor(prisma!, state.fixture.userId, state.goalId, {
        workspaceId: state.fixture.workspaceId,
        predecessorProviderGoalId: state.providerGoalId,
        predecessorProviderThreadId: "provider-thread-pre-binding",
        successorProviderGoalId: "provider-goal-pre-binding-successor",
        successorProviderThreadId: "provider-thread-pre-binding-successor",
        successorProviderState: "ACTIVE",
        reason: "resume with a distinct provider Goal/thread",
        idempotencyKey: "pre-binding-successor-once",
      })).rejects.toMatchObject({ code: "GOAL_GIT_CUSTODY_REQUIRED" });
      expect(await prisma!.providerThreadBinding.count({ where: { goalId: state.goalId } })).toBe(1);
    } finally { await cleanup(state); }
  });
});
