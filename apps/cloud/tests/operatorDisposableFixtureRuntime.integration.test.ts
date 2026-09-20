import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  digestProviderGoalReadback,
  type ProviderGoalReadback,
} from "@planloop/shared-contracts";
import {
  createOperatorDisposableFixtureRuntimeModule,
} from "../src/operatorDisposableFixtureRuntime.js";
import {
  InMemoryFixtureManifestStore,
  OperatorDisposableFixtureService,
  type AuthenticatedOperatorPrincipal,
} from "../src/operatorDisposableFixtureService.js";
import { cleanupPrismaFixture, createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeWithDatabase = describe.skipIf(!databaseUrl);
let prisma: PrismaClient | null = null;

function db(): PrismaClient {
  if (!prisma) throw new Error("TEST_DATABASE_URL is required for Prisma integration tests");
  return prisma;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function principalFor(fixture: PrismaFixture): AuthenticatedOperatorPrincipal {
  return {
    authenticated: true,
    source: "CLOUD_OPERATOR_CHANNEL",
    subject: fixture.subject,
    organizationId: fixture.organizationId,
    userId: fixture.userId,
    role: "workspace_owner",
  };
}

function runtimeFor(fixture: PrismaFixture, worktreeRoot: string) {
  const principal = principalFor(fixture);
  const signers = new Map<string, KeyObject>();
  const retainedCapabilityIds: string[] = [];
  const module = createOperatorDisposableFixtureRuntimeModule({
    prisma: db(),
    authenticateOperator: async () => principal,
    resolveValidatedIdentity: async ({ workspaceId, membershipId }) => ({
      ...fixture.identity,
      userId: fixture.userId,
      membershipId,
      membershipActive: true as const,
      role: "workspace_owner",
      workspaceId,
    }),
    createDeviceSigner: async ({ deviceId }) => {
      const keyPair = generateKeyPairSync("ed25519");
      signers.set(deviceId, keyPair.privateKey);
      return {
        publicKeyPem: keyPair.publicKey.export({ type: "spki", format: "pem" }).toString(),
        reference: `test-memory-signer/${deviceId}`,
        sign: (bytes: Uint8Array) => sign(null, Buffer.from(bytes), keyPair.privateKey).toString("base64url"),
      };
    },
    retainReadonlyCapabilityToken: ({ capabilityId }) => {
      retainedCapabilityIds.push(capabilityId);
    },
    readProviderGoal: async (context): Promise<ProviderGoalReadback> => {
      const namespace = context.repository.repositoryAlias;
      const unsigned = {
        providerGoalId: `provider-goal-${namespace}`,
        providerThreadId: `provider-thread-${namespace}`,
        objective: `PLANLOOP_DISPOSABLE_FIXTURE_${namespace}`,
        observedState: "ACTIVE" as const,
        observedAt: new Date().toISOString(),
      };
      return { ...unsigned, providerEvidenceDigest: digestProviderGoalReadback(unsigned) };
    },
    worktreeRoot,
  });
  return { principal, runtime: module.createOperatorFixtureRuntime(), signers, retainedCapabilityIds };
}

describeWithDatabase("Prisma operator disposable fixture runtime", () => {
  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("provisions and reads back the complete authority chain with independent worktree identity", async () => {
    const fixture = await createPrismaFixture(db());
    const worktreeRoot = await mkdtemp(join(tmpdir(), "planloop-operator-runtime-integration-"));
    try {
      const composed = runtimeFor(fixture, worktreeRoot);
      const service = new OperatorDisposableFixtureService(composed.runtime.services, new InMemoryFixtureManifestStore());
      const namespace = `e2e-operator-${fixture.organizationId.slice(0, 8)}`;
      const created = await service.create({ namespace, disposable: true, targetScope: "DISPOSABLE", ttlSeconds: 600 }, composed.principal);
      const readback = await service.inspect(namespace, composed.principal);
      expect(created.manifest).toMatchObject({ readonlyCapability: "AVAILABLE", deviceSigningCapability: "AVAILABLE", executionAuthority: false, automaticContinuation: false });
      expect(readback.readback.identityLinks.organizationWorkspace.organizationId).toBe(fixture.organizationId);
      expect(readback.readback.identityLinks.goalRepoBinding.bindingRepositoryId).toBe(created.manifest.repositoryId);
      expect(readback.readback.identityLinks.deviceSigning.signingDeviceId).toBe(created.manifest.deviceId);
      expect(composed.retainedCapabilityIds).toHaveLength(1);

      const [bindingCount, genesisCount, attestationCount, threadCount, binding, goal, session, capability] = await Promise.all([
        db().goalRepoBinding.count({ where: { id: created.manifest.goalRepoBindingId } }),
        db().genesisBootstrap.count({ where: { organizationId: fixture.organizationId, goalId: created.manifest.goalId } }),
        db().providerGoalBindingAttestation.count({ where: { goalRepoBindingId: created.manifest.goalRepoBindingId } }),
        db().providerThreadBinding.count({ where: { goalId: created.manifest.goalId } }),
        db().goalRepoBinding.findUnique({ where: { id: created.manifest.goalRepoBindingId } }),
        db().goal.findUnique({ where: { id: created.manifest.goalId } }),
        db().controlSession.findUnique({ where: { id: created.manifest.sessionId } }),
        db().readonlyCapability.findUnique({ where: { id: created.manifest.readonlyCapabilityId } }),
      ]);
      expect(bindingCount).toBe(1);
      expect(genesisCount).toBe(1);
      expect(attestationCount).toBe(1);
      expect(threadCount).toBe(1);
      expect(binding?.repositoryId).toBe(created.manifest.repositoryId);
      expect(binding?.goalVersionId).toBe(created.manifest.goalVersionId);
      expect(goal?.codexGoalId).toBe(`provider-goal-${namespace}`);
      expect(session?.currentGoalRepoBindingId).toBe(created.manifest.goalRepoBindingId);
      expect(capability?.scope).toEqual(["readonly_filesystem"]);
      const worktreeStat = await stat(join(worktreeRoot, namespace));
      expect(String(worktreeStat.dev)).not.toBe(created.manifest.deviceId);
    } finally {
      // GenesisBootstrap and GenesisAuditEvent are intentionally immutable.
      // This suite runs against a fresh disposable database and the outer
      // test runner drops that database after the run; do not weaken those
      // authority invariants with a destructive in-test cleanup.
      await rm(worktreeRoot, { recursive: true, force: true });
    }
  });

  it("retirement revokes the readonly capability, device, and session without hard delete", async () => {
    const fixture = await createPrismaFixture(db());
    const worktreeRoot = await mkdtemp(join(tmpdir(), "planloop-operator-runtime-retire-"));
    try {
      const composed = runtimeFor(fixture, worktreeRoot);
      const service = new OperatorDisposableFixtureService(composed.runtime.services, new InMemoryFixtureManifestStore());
      const namespace = `e2e-retire-${fixture.organizationId.slice(0, 8)}`;
      const created = await service.create({ namespace, disposable: true, targetScope: "DISPOSABLE", ttlSeconds: 600 }, composed.principal);
      const retired = await service.retire(namespace, composed.principal);
      expect(retired.revoked).toEqual({ readonlyCapability: true, device: true, session: true });
      expect(retired.manifest.fixtureState).toBe("RETIRED");
      expect(retired.manifest.cleanupRequirement).toContain("no hard-delete was attempted");
      const [device, session, capability] = await Promise.all([
        db().device.findUnique({ where: { id: created.manifest.deviceId } }),
        db().controlSession.findUnique({ where: { id: created.manifest.sessionId } }),
        db().readonlyCapability.findUnique({ where: { id: created.manifest.readonlyCapabilityId } }),
      ]);
      expect(device?.status).toBe("REVOKED");
      expect(session?.status).toBe("CLOSED");
      expect(capability?.revokedAt).not.toBeNull();
    } finally {
      // The disposable database is torn down by the bounded runner. Keep
      // immutable Genesis authority rows intact during the test process.
      await rm(worktreeRoot, { recursive: true, force: true });
    }
  });
});
