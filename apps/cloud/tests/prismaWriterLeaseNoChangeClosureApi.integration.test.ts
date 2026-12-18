import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { SignJWT } from "jose";
import { PrismaClient } from "@prisma/client";
import {
  canonicalWriterLeaseNoChangeObservationV1Bytes,
  computePayloadDigest,
  computeWriterLeaseDigest,
  writerLeaseNoChangeObservationStatusDigest,
  writerLeaseNoChangePathDigest,
  writerLeaseNoChangeTerminalWorkspaceObservationDigest,
  type WriterLease,
  type WriterLeaseNoChangeObservationV1Facts,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { PrismaAuthoritySnapshotStore } from "../src/stores/prismaAuthoritySnapshotStore.js";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { createGoalSuccessor, terminalizeBlockedGoal } from "../src/goalService.js";
import { publicKeyHashFromPem } from "../src/deviceService.js";
import {
  PrismaWriterLeaseCustodyStore,
  recordWriterLeaseTerminal,
  type WriterLeaseLedgerStore,
} from "../src/writerLeaseRecoveryService.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const EMPTY_CHANGED_PATHS_DIGEST = computePayloadDigest({ changedPaths: [] });
const EXTERNAL_DESKTOP_E2E = process.env.PLANLOOP_DESKTOP_E2E_EXTERNAL === "1";
const NATIVE_E2E_ISSUER = "https://identity.e2e.planloop.test";
const NATIVE_E2E_AUDIENCE = "https://api.e2e.planloop.test";
const NATIVE_E2E_SIGNING_SECRET = "planloop-desktop-cloud-e2e-test-signing-secret-2026";

function externalDesktopE2EKeyPair(seed: Buffer) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

async function nativeE2EAccessToken(input: { userId: string; membershipId: string; organizationId: string }): Promise<string> {
  const subject = `planloop-native-user:${input.userId}`;
  const key = createHash("sha256")
    .update("planloop-native-human-bearer-key-v2\u0000", "utf8")
    .update(NATIVE_E2E_SIGNING_SECRET, "utf8")
    .digest();
  const now = Math.floor(Date.now() / 1_000);
  return new SignJWT({
    typ: "planloop-native-human-bearer",
    pl_org: input.organizationId,
    pl_provider: "planloop-native-human",
    pl_identity_authority: "PLANLOOP_NATIVE",
    pl_identity_iss: NATIVE_E2E_ISSUER,
    pl_identity_sub: subject,
    pl_user: input.userId,
    pl_membership: input.membershipId,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(NATIVE_E2E_ISSUER)
    .setAudience(NATIVE_E2E_AUDIENCE)
    .setSubject(subject)
    .setJti(randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + 3_600)
    .sign(key);
}

function sourceStatus() {
  const generatedMetadataPaths = ["src/._source.swift"];
  return {
    policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1" as const,
    gitStatusOutputDigest: sha256("git status --porcelain=v2 --branch"),
    indexState: "EMPTY" as const,
    worktreeState: "CLEAN" as const,
    changedPaths: [] as string[],
    changedPathsDigest: writerLeaseNoChangePathDigest("changedPaths", []),
    generatedMetadataPaths,
    generatedMetadataPathsDigest: writerLeaseNoChangePathDigest("generatedMetadataPaths", generatedMetadataPaths),
    untrackedState: "NONE" as const,
    untrackedPaths: [] as string[],
    untrackedPathsDigest: writerLeaseNoChangePathDigest("untrackedPaths", []),
    ignoredPaths: [] as string[],
    ignoredPathsDigest: writerLeaseNoChangePathDigest("ignoredPaths", []),
    submoduleState: "CLEAN" as const,
    submoduleStatusDigest: sha256("git submodule status"),
  };
}

async function appendAdmittedFixtureLease(store: WriterLeaseLedgerStore, input: {
  organizationId: string; workspaceId: string; sessionId: string; lease: WriterLease;
}): Promise<void> {
  const { lease } = input;
  await store.appendEvent({
    action: "WRITER_LEASE_ISSUED",
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: lease.repositoryBindingId,
    lease,
    occurredAt: lease.issuedAt,
    actorUserId: null,
    currentEpoch: lease.epoch,
    currentFencingToken: lease.fencingToken,
    recovery: null,
    terminal: null,
    admission: {
      requestId: `fixture-admission-${lease.leaseId}`,
      requestDigest: sha256(`fixture-admission:${lease.leaseId}`),
      scopeApprovalId: randomUUID(),
      scopeDigest: lease.scopeDigest,
      sessionId: input.sessionId,
    },
  });
}

describe.skipIf(!databaseUrl)("HTTP WriterLease no-change closure route", () => {
  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("accepts a device-signed observation over HTTP, persists closure/custody and admits one successor", async () => {
    const db = prisma!;
    const store = new PrismaWriterLeaseCustodyStore(db);
    const fixture = await createPrismaFixture(db);
    const accessToken = await nativeE2EAccessToken({
      userId: fixture.userId,
      membershipId: fixture.membershipId,
      organizationId: fixture.organizationId,
    });
    const ids = {
      deviceId: randomUUID(),
      repositoryId: randomUUID(),
      sessionId: randomUUID(),
      goalId: randomUUID(),
      intentId: randomUUID(),
      intentRevisionId: randomUUID(),
      jobId: randomUUID(),
      runId: randomUUID(),
    };
    const externalDeviceSeed = EXTERNAL_DESKTOP_E2E ? randomBytes(32) : null;
    const keyPair = externalDeviceSeed ? externalDesktopE2EKeyPair(externalDeviceSeed) : generateKeyPairSync("ed25519");
    const publicKeyPem = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const pathDigest = EXTERNAL_DESKTOP_E2E
      ? process.env.PLANLOOP_DESKTOP_E2E_PATH_DIGEST!
      : sha256("registered-http-test-worktree");
    const head = EXTERNAL_DESKTOP_E2E
      ? process.env.PLANLOOP_DESKTOP_E2E_HEAD!
      : "ab".repeat(20);
    const now = Date.now();
    const issuedAt = new Date(now - 60_000).toISOString();
    const terminalAt = new Date(now - 10_000).toISOString();
    const observationIssuedAt = new Date(now - 1_000).toISOString();
    const terminalProofDigest = sha256("http-no-change-terminal-proof");
    const source = sourceStatus();
    const terminalChangedPathsDigest = EMPTY_CHANGED_PATHS_DIGEST;
    const terminalWorkspaceObservation = EXTERNAL_DESKTOP_E2E
      ? JSON.parse(await readFile(process.env.PLANLOOP_DESKTOP_E2E_TERMINAL_WORKSPACE_JSON_PATH!, "utf8")) as {
          branchRef: string; worktreeStatusDigest: string; worktreeState: "CLEAN"; indexState: "EMPTY";
          currentHead: string; workspaceIdentity: { pathDigest: string; device: string; inode: string };
        }
      : {
      branchRef: "main",
      worktreeStatusDigest: sha256("http-managed-worktree-status"),
      worktreeState: "CLEAN" as const,
      indexState: "EMPTY" as const,
      currentHead: head,
      workspaceIdentity: { pathDigest: sha256("http-managed-worktree"), device: "19", inode: "55671" },
        };

      await db.device.create({ data: {
        id: ids.deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        publicKeyPem,
        publicKeyHash: publicKeyHashFromPem(publicKeyPem),
        membershipId: fixture.membershipId,
        status: "ACTIVE",
        desktopLeaseExpiresAt: new Date(now + 60 * 60_000),
      } });
      await db.logicalRepository.create({ data: {
        id: ids.repositoryId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        logicalKey: `closure-api-${ids.repositoryId}`,
        displayName: "No-change HTTP integration repository",
        normalizedRemoteIdentity: `https://example.test/${ids.repositoryId}`,
        defaultBranch: "main",
        status: "ACTIVE",
      } });
      await db.membershipRepositoryAssignment.create({ data: {
        id: randomUUID(),
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        repositoryId: ids.repositoryId,
      } });
      await db.deviceRepositoryLocation.create({ data: {
        id: randomUUID(),
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        deviceId: ids.deviceId,
        repositoryId: ids.repositoryId,
        canonicalRepoPathHash: pathDigest,
        locationRevision: 1,
        observedAt: new Date(now - 5 * 60_000),
      } });
      await db.controlSession.create({ data: {
        id: ids.sessionId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        deviceId: ids.deviceId,
        membershipId: fixture.membershipId,
        repositoryId: ids.repositoryId,
        authorityRevision: 1,
        status: "ACTIVE",
      } });
      await db.goal.create({ data: {
        id: ids.goalId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        codexGoalId: `closure-api-goal-${ids.goalId}`,
        createdByUserId: fixture.userId,
      } });
      const goalVersion = await createGoalVersion(db, {
        goalId: ids.goalId,
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        version: 1,
        contractSchemaVersion: 1,
        contractPayload: {
          objective: "complete an HTTP-bound no-change closure",
          acceptanceCriteria: [{
            criterionId: "closure-api",
            description: "Cloud closes the signed no-change WriterLease over its HTTP endpoint",
            required: true,
            verification: { verifierId: "http-integration", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false },
          }],
          constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
        },
      });
      await transitionGoalVersion(db, {
        goalVersionId: goalVersion.id,
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        toStatus: "ACTIVE",
        changeReason: "activate HTTP no-change closure fixture",
        diffDigest: sha256("activate-http-closure"),
        evidenceValidityImpact: "none",
        planInvalidationAssessment: "none",
      });
      const binding = await bindGoalRepository(db, fixture.userId, {
        workspaceId: fixture.workspaceId,
        sessionId: ids.sessionId,
        goalId: ids.goalId,
        goalVersionId: goalVersion.id,
        expectedAuthorityRevision: 1,
        repositoryId: ids.repositoryId,
        canonicalRemoteIdentity: `https://example.test/${ids.repositoryId}`,
        branch: "main",
        inheritedHead: head,
        inheritedStatusDigest: sha256("clean-http-baseline"),
      });
      const lease: WriterLease = {
        contractVersion: 1,
        messageType: "writer.lease",
        leaseId: `http-no-change-${randomUUID()}`,
        ownerId: ids.deviceId,
        repositoryBindingId: binding.bindingId,
        executionRunId: ids.runId,
        scopeDigest: sha256("http-no-change-scope"),
        expectedHead: head,
        allowedRelativePaths: ["src"],
        issuedAt,
        expiresAt: new Date(now + 30 * 60_000).toISOString(),
        renewBy: new Date(now + 25 * 60_000).toISOString(),
        epoch: 1,
        fencingToken: 1,
      };
      await db.engineeringIntent.create({ data: {
        id: ids.intentId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        currentRevision: 1,
        currentState: "INTENT_READY",
        frozenScopeDigest: sha256("http-no-change-frozen-scope"),
        goalId: ids.goalId,
        createdByUserId: fixture.userId,
      } });
      await db.engineeringIntentRevision.create({ data: {
        id: ids.intentRevisionId,
        intentId: ids.intentId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        revisionNumber: 1,
        payload: { intent: "close no-change lease over HTTP" },
        payloadDigest: sha256("http-no-change-intent"),
        reason: "HTTP integration fixture",
        recordedByUserId: fixture.userId,
      } });
      await db.engineeringExecutionJob.create({ data: {
        id: ids.jobId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        intentId: ids.intentId,
        intentRevisionId: ids.intentRevisionId,
        goalId: ids.goalId,
        goalVersionId: goalVersion.id,
        repositoryBindingId: binding.bindingId,
        repositoryId: ids.repositoryId,
        targetDeviceId: ids.deviceId,
        executionRunId: ids.runId,
        repositoryObservationId: `observation-${ids.jobId}`,
        repositoryObservationDigest: sha256("http-no-change-source-observation"),
        repositoryObservationHead: head,
        repositoryObservationBranch: "main",
        status: EXTERNAL_DESKTOP_E2E ? "RUNNING" : "COMPLETED",
        writerLeaseId: lease.leaseId,
        claimedAt: new Date(now - 40_000),
        startedAt: new Date(now - 30_000),
        terminalAt: EXTERNAL_DESKTOP_E2E ? null : new Date(terminalAt),
        terminalResult: EXTERNAL_DESKTOP_E2E ? undefined : {
          jobId: ids.jobId,
          executionRunId: ids.runId,
          deviceId: ids.deviceId,
          repositoryId: ids.repositoryId,
          repositoryBindingId: binding.bindingId,
          status: "COMPLETED",
          finalHead: head,
          changedPaths: [],
          changedPathsDigest: terminalChangedPathsDigest,
          testSummary: null,
          buildSummary: null,
          failureReason: null,
          terminalProofDigest,
          workspaceObservation: terminalWorkspaceObservation,
          evidenceReference: `writer-lease-release:${lease.leaseId}:${terminalProofDigest}`,
          terminalAt,
        },
      } });
      const scope = { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, repositoryBindingId: binding.bindingId };
      await appendAdmittedFixtureLease(store, {
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        sessionId: ids.sessionId,
        lease,
      });
      if (!EXTERNAL_DESKTOP_E2E) {
        await recordWriterLeaseTerminal(store, {
          ...scope,
          leaseId: lease.leaseId,
          expectedEpoch: lease.epoch,
          expectedFencingToken: lease.fencingToken,
          expectedLeaseDigest: computeWriterLeaseDigest(lease),
          terminalProofDigest,
          canonicalHead: head,
          changedPathsDigest: terminalChangedPathsDigest,
          terminalAt,
          occurredAt: terminalAt,
          executionStatus: "completed",
          now,
        });
      }

      const facts: WriterLeaseNoChangeObservationV1Facts = {
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        sessionId: ids.sessionId,
        deviceId: ids.deviceId,
        intentId: ids.intentId,
        repositoryId: ids.repositoryId,
        goalId: ids.goalId,
        goalVersionId: goalVersion.id,
        repositoryBindingId: binding.bindingId,
        branch: "main",
        head,
        statusDigest: writerLeaseNoChangeObservationStatusDigest(source),
        worktreeIdentity: { pathDigest, device: "17", inode: "30419", locationRevision: 1 },
        requestId: `http-no-change-${randomUUID()}`,
        nonce: `nonce_${randomUUID()}`,
        issuedAt: observationIssuedAt,
        engineeringExecutionJobId: ids.jobId,
        executionRunId: ids.runId,
        writerLeaseId: lease.leaseId,
        writerEpoch: lease.epoch,
        writerFencingToken: lease.fencingToken,
        writerLeaseDigest: computeWriterLeaseDigest(lease),
        expectedHead: head,
        terminalProofDigest,
        terminalStatus: "completed",
        terminalChangedPathsDigest,
        terminalWorkspaceObservationDigest: writerLeaseNoChangeTerminalWorkspaceObservationDigest(terminalWorkspaceObservation),
        sourceStatus: source,
      };
      const envelope = {
        requestVersion: 1 as const,
        purpose: "WRITER_LEASE_NO_CHANGE_OBSERVATION" as const,
        facts,
        signature: sign(null, Buffer.from(canonicalWriterLeaseNoChangeObservationV1Bytes(facts)), keyPair.privateKey).toString("base64url"),
      };

      let failCustodyRevisionOnce = true;
      const goalBindingPrisma = db.$extends({
        query: {
          $allModels: {
            async $allOperations({ model, operation, args, query }) {
              if (failCustodyRevisionOnce && model === "GoalGitCustodyRevision" && operation === "create") {
                failCustodyRevisionOnce = false;
                throw new Error("injected Goal custody revision write failure");
              }
              return query(args);
            },
          },
        },
      });
      const app = buildCloudApp({
        providerStore: {} as any,
        deviceStore: new PrismaDeviceStore(db),
        controlPlaneStore: { getSession: async (id: string) => db.controlSession.findUnique({ where: { id } }) } as any,
        goalBindingPrisma: goalBindingPrisma as any,
        engineeringIntentPrisma: db,
        authoritySnapshotStore: new PrismaAuthoritySnapshotStore(db),
        desktopConcurrencyStore: {
          listDevices: async () => [{ deviceId: ids.deviceId, status: "ACTIVE", leaseActive: true, desktopLeaseExpiresAt: new Date(now + 60 * 60_000).getTime() }],
        } as any,
        writerLeaseCustody: store,
        nativeHumanAuth: {
          config: {
            enabled: true,
            issuer: NATIVE_E2E_ISSUER,
            audience: NATIVE_E2E_AUDIENCE,
            organizationId: fixture.organizationId,
            subjectHashSecret: "planloop-e2e-subject-hash-secret",
            signingSecret: NATIVE_E2E_SIGNING_SECRET,
          },
          store: {
            createChallengeWithRateLimit: async () => { throw new Error("not used in E2E"); },
            findChallengeByTransaction: async () => null,
            consumeChallenge: async () => { throw new Error("not used in E2E"); },
            authorizeWithPassword: async () => { throw new Error("not used in E2E"); },
            consumeAuthorizationCode: async () => { throw new Error("not used in E2E"); },
          },
          identityStore: {
            findNativePrincipalsByEmail: async () => [],
            findNativePrincipal: async () => null,
          },
        } as any,
        resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: fixture.membershipId, userId: fixture.userId }),
      });
      let externalRequestAttempts = 0;
      let externalTerminalRecordAttempts = 0;
      let terminalResultRequestAttempts = 0;
      let resolveExternalSuccess!: () => void;
      const externalRequestSucceeded = new Promise<void>(resolve => { resolveExternalSuccess = resolve; });
      if (EXTERNAL_DESKTOP_E2E) {
        const closurePath = `/v1/goals/${ids.goalId}/writer-lease/no-change-closures`;
        const terminalResultPath = `/v1/engineering-execution-jobs/${ids.jobId}/result`;
        const terminalRecordPath = "/v1/writer-leases/terminal";
        app.addHook("preValidation", async request => {
          if (request.method === "POST" && request.url === terminalResultPath) {
            await writeFile("/tmp/planloop-desktop-terminal-result-request.json", JSON.stringify(request.body));
          }
        });
        app.addHook("onSend", async (request, reply, payload) => {
          if (request.method === "POST" && request.url === terminalResultPath) {
            await writeFile("/tmp/planloop-desktop-terminal-result-response.json", JSON.stringify({ status: reply.statusCode, body: String(payload) }));
          }
          return payload;
        });
        app.addHook("onResponse", (request, reply, done) => {
          if (request.method === "POST" && request.url === terminalRecordPath) externalTerminalRecordAttempts += 1;
          if (request.method === "POST" && request.url === terminalResultPath) terminalResultRequestAttempts += 1;
          if (request.method === "POST" && request.url === closurePath) {
            externalRequestAttempts += 1;
            if (reply.statusCode === 200 || reply.statusCode === 201) resolveExternalSuccess();
          }
          done();
        });
      }
      const baseURL = await app.listen({
        host: EXTERNAL_DESKTOP_E2E ? "0.0.0.0" : "127.0.0.1",
        port: EXTERNAL_DESKTOP_E2E ? Number(process.env.PLANLOOP_DESKTOP_E2E_PORT ?? 3987) : 0,
      });
      const postObservation = async (payload: unknown) => {
        const response = await fetch(`${baseURL}/v1/goals/${ids.goalId}/writer-lease/no-change-closures`, {
          method: "POST",
          headers: { "content-type": "application/json", "cache-control": "no-store" },
          body: JSON.stringify(payload),
        });
        return { statusCode: response.status, json: () => response.json() };
      };
      try {
        if (EXTERNAL_DESKTOP_E2E) {
          await writeFile("/tmp/planloop-desktop-nochange-e2e-fixture.json", JSON.stringify({
            facts,
            terminalWorkspaceObservation,
            accessToken,
            ...(externalDeviceSeed ? { devicePrivateKeySeed: externalDeviceSeed.toString("base64") } : {}),
          }));
          await externalRequestSucceeded;
          // The onResponse hook signals that the external client received
          // success, but a separate Prisma reader can briefly observe the
          // transaction before its durable writes become visible. Synchronize
          // on the committed nonce/event/custody readback rather than treating
          // a timing delay as evidence.
          let persistedClosure = { nonce: 0, event: 0, custodyRevision: 0 };
          const persistenceDeadline = Date.now() + 5_000;
          while (Date.now() <= persistenceDeadline) {
            const [nonce, event, custodyRevision] = await Promise.all([
              db.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, purpose: "WRITER_LEASE_NO_CHANGE_OBSERVATION" } }),
              db.auditEvent.count({ where: { organizationId: fixture.organizationId, resourceId: binding.bindingId, action: "WRITER_LEASE_NO_CHANGE_CLOSED" } }),
              db.goalGitCustodyRevision.count({ where: { organizationId: fixture.organizationId, goalId: ids.goalId } }),
            ]);
            persistedClosure = { nonce, event, custodyRevision };
            if (nonce === 1 && event === 1 && custodyRevision === 1) break;
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          expect(persistedClosure).toEqual({ nonce: 1, event: 1, custodyRevision: 1 });
          expect(externalTerminalRecordAttempts).toBe(1);
          expect(terminalResultRequestAttempts).toBe(2);
          expect(externalRequestAttempts).toBe(2);
          const closureEvent = await db.auditEvent.findFirst({ where: { organizationId: fixture.organizationId, resourceId: binding.bindingId, action: "WRITER_LEASE_NO_CHANGE_CLOSED" } });
          const custody = await db.goalGitCustody.findFirst({ where: { organizationId: fixture.organizationId, goalId: ids.goalId } });
          expect(custody).toBeTruthy();
          const custodyRevision = await db.goalGitCustodyRevision.findUnique({ where: { custodyId_revision: { custodyId: custody!.id, revision: 1 } } });
          expect(custodyRevision?.evaluation).toMatchObject({
            mode: "NO_SOURCE_CHANGE",
            schemaVersion: 2,
            closureEventId: closureEvent?.id,
          });
          await terminalizeBlockedGoal(db, fixture.userId, ids.goalId, {
            workspaceId: fixture.workspaceId,
            sessionId: ids.sessionId,
            deviceId: ids.deviceId,
            membershipId: fixture.membershipId,
            repositoryId: ids.repositoryId,
            expectedAuthorityRevision: binding.authorityRevision,
            expectedHead: head,
            providerGoalId: `closure-api-goal-${ids.goalId}`,
            providerThreadId: `closure-api-thread-${ids.goalId}`,
            providerState: "BLOCKED",
            reason: "Desktop client no-change closure predecessor",
            idempotencyKey: `desktop-e2e-terminal-${ids.goalId}`,
          });
          const successor = await createGoalSuccessor(db, fixture.userId, ids.goalId, {
            workspaceId: fixture.workspaceId,
            predecessorProviderGoalId: `closure-api-goal-${ids.goalId}`,
            predecessorProviderThreadId: `closure-api-thread-${ids.goalId}`,
            successorProviderGoalId: `desktop-e2e-successor-${ids.goalId}`,
            successorProviderThreadId: `desktop-e2e-successor-thread-${ids.goalId}`,
            successorProviderState: "ACTIVE",
            goalGitCustodyId: custody!.id,
            goalGitCustodyRevision: custody!.currentRevision,
            goalGitCustodyIdentityDigest: custody!.identityDigest,
            reason: "successor after live Desktop HTTP closure",
            idempotencyKey: `desktop-e2e-successor-${ids.goalId}`,
          });
          expect(successor.successorProviderGoalId).toBe(`desktop-e2e-successor-${ids.goalId}`);
          expect(await db.goalSuccession.count({ where: { predecessorGoalId: ids.goalId } })).toBe(1);
          return;
        }
        const invalidSignature = envelope.signature[0] === "A"
          ? `B${envelope.signature.slice(1)}`
          : `A${envelope.signature.slice(1)}`;
        const rejectedSignature = await postObservation({ ...envelope, signature: invalidSignature });
        expect(rejectedSignature.statusCode).toBe(401);
        expect(await db.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: facts.nonce } })).toBe(0);
        expect(await db.auditEvent.count({ where: { organizationId: fixture.organizationId, resourceId: binding.bindingId, action: "WRITER_LEASE_NO_CHANGE_CLOSED" } })).toBe(0);

        const mismatchedWorkspaceFacts = { ...facts, terminalWorkspaceObservationDigest: sha256("wrong-terminal-workspace") };
        const mismatchedWorkspaceEnvelope = {
          ...envelope,
          facts: mismatchedWorkspaceFacts,
          signature: sign(null, Buffer.from(canonicalWriterLeaseNoChangeObservationV1Bytes(mismatchedWorkspaceFacts)), keyPair.privateKey).toString("base64url"),
        };
        const rejectedWorkspaceBinding = await postObservation(mismatchedWorkspaceEnvelope);
        expect(rejectedWorkspaceBinding.statusCode).toBe(409);
        expect(await db.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: facts.nonce } })).toBe(0);
        expect(await db.auditEvent.count({ where: { organizationId: fixture.organizationId, resourceId: binding.bindingId, action: "WRITER_LEASE_NO_CHANGE_CLOSED" } })).toBe(0);

        const failedCustodyWrite = await postObservation(envelope);
        expect(failedCustodyWrite.statusCode).toBe(500);
        expect(await db.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: facts.nonce } })).toBe(0);
        expect(await db.auditEvent.count({ where: { organizationId: fixture.organizationId, resourceId: binding.bindingId, action: "WRITER_LEASE_NO_CHANGE_CLOSED" } })).toBe(0);
        expect(await db.goalGitCustodyRevision.count({ where: { organizationId: fixture.organizationId, goalId: ids.goalId } })).toBe(0);

        // The transaction rolled back the nonce and closure together with the
        // injected custody failure, so the exact signed body can be retried.
        const response = await postObservation(envelope);
        expect(response.statusCode).toBe(201);
        expect(await db.goalGitCustodyRevision.count({ where: { organizationId: fixture.organizationId, goalId: ids.goalId } })).toBe(1);
        const body = await response.json() as { closure: any; custody: any };
        expect(body.closure).toMatchObject({
          resolutionStatus: "FENCED",
          reason: "NO_CHANGE_CLOSED",
          currentEpoch: lease.epoch + 1,
          currentFencingToken: lease.fencingToken + 1,
        });
        expect(body.closure.noChangeClosure).toMatchObject({ requestId: facts.requestId, terminalProofDigest });
        expect(body.custody).toMatchObject({
          custodyId: expect.any(String),
          revision: 1,
          evaluation: {
            mode: "NO_SOURCE_CHANGE",
            schemaVersion: 2,
            closureEventId: body.closure.noChangeClosure.eventId,
          },
        });
        expect(await db.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: facts.nonce } })).toBe(1);
        expect(await db.auditEvent.count({ where: { organizationId: fixture.organizationId, resourceId: binding.bindingId, action: "WRITER_LEASE_NO_CHANGE_CLOSED" } })).toBe(1);

        const retry = await postObservation(envelope);
        expect(retry.statusCode).toBe(200);
        expect((await retry.json() as any).closure.noChangeClosure.eventId).toBe(body.closure.noChangeClosure.eventId);
        expect(await db.authoritySnapshotNonce.count({ where: { deviceId: ids.deviceId, nonce: facts.nonce } })).toBe(1);
        expect(await db.auditEvent.count({ where: { organizationId: fixture.organizationId, resourceId: binding.bindingId, action: "WRITER_LEASE_NO_CHANGE_CLOSED" } })).toBe(1);

        await terminalizeBlockedGoal(db, fixture.userId, ids.goalId, {
          workspaceId: fixture.workspaceId,
          sessionId: ids.sessionId,
          deviceId: ids.deviceId,
          membershipId: fixture.membershipId,
          repositoryId: ids.repositoryId,
          expectedAuthorityRevision: binding.authorityRevision,
          expectedHead: head,
          providerGoalId: `closure-api-goal-${ids.goalId}`,
          providerThreadId: `closure-api-thread-${ids.goalId}`,
          providerState: "BLOCKED",
          reason: "HTTP no-change closure predecessor",
          idempotencyKey: `closure-api-terminal-${ids.goalId}`,
        });
        const successor = await createGoalSuccessor(db, fixture.userId, ids.goalId, {
          workspaceId: fixture.workspaceId,
          predecessorProviderGoalId: `closure-api-goal-${ids.goalId}`,
          predecessorProviderThreadId: `closure-api-thread-${ids.goalId}`,
          successorProviderGoalId: `closure-api-successor-${ids.goalId}`,
          successorProviderThreadId: `closure-api-successor-thread-${ids.goalId}`,
          successorProviderState: "ACTIVE",
          goalGitCustodyId: body.custody.custodyId,
          goalGitCustodyRevision: body.custody.revision,
          goalGitCustodyIdentityDigest: body.custody.identityDigest,
          reason: "admit successor after HTTP no-change closure",
          idempotencyKey: `closure-api-successor-${ids.goalId}`,
        });
        expect(successor.successorProviderGoalId).toBe(`closure-api-successor-${ids.goalId}`);
        expect(await db.goalSuccession.count({ where: { predecessorGoalId: ids.goalId } })).toBe(1);
      } finally {
        await app.close();
        if (EXTERNAL_DESKTOP_E2E) {
          await Promise.all([
            rm("/tmp/planloop-desktop-nochange-e2e-fixture.json", { force: true }),
            rm("/tmp/planloop-desktop-terminal-result-request.json", { force: true }),
            rm("/tmp/planloop-desktop-terminal-result-response.json", { force: true }),
          ]);
        }
      }
  }, EXTERNAL_DESKTOP_E2E ? 180_000 : 60_000);
});
