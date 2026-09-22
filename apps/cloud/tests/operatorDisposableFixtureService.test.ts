import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFixtureCliArguments, runFixtureCli } from "../src/operatorDisposableFixtureCli.js";
import {
  InMemoryFixtureManifestStore,
  OperatorDisposableFixtureService,
  type AuthenticatedOperatorPrincipal,
  type ExistingCloudFixtureServiceAdapter,
  type FixtureAuthoritativeReadback,
  type ProvisionedFixture,
} from "../src/operatorDisposableFixtureService.js";

const now = Date.parse("2026-09-17T04:00:00.000Z");
const principal: AuthenticatedOperatorPrincipal = {
  authenticated: true,
  source: "CLOUD_OPERATOR_CHANNEL",
  subject: "operator-subject-1",
  organizationId: "org-disposable-1",
  userId: "user-operator-1",
  role: "platform_operator",
};

function resource(expiresAt: string): ProvisionedFixture {
  return {
    organizationId: principal.organizationId,
    workspaceId: "workspace-disposable-1",
    sessionId: "session-disposable-1",
    deviceId: "device-disposable-1",
    repositoryId: "repository-disposable-1",
    intentId: "intent-disposable-1",
    goalId: "goal-disposable-1",
    goalVersionId: "goal-version-disposable-1",
    goalRepoBindingId: "goal-repo-binding-disposable-1",
    repositoryAlias: "fixture-planloop",
    worktreeReference: "worktree://fixture/planloop-1",
    authorityRevision: 7,
    createdAt: new Date(now).toISOString(),
    expiresAt,
    readonlyCapabilityId: "capability-disposable-1",
    readonlyCapability: "AVAILABLE",
    deviceSigningCapability: "AVAILABLE",
    deviceSigningReference: "keychain://fixture/device-1",
    executionAuthority: false,
    automaticContinuation: false,
  };
}

function readback(provisioned: ProvisionedFixture): FixtureAuthoritativeReadback {
  return {
    ...provisioned,
    fixtureState: "ACTIVE",
    identityLinks: {
      organizationWorkspace: { organizationId: provisioned.organizationId, workspaceOrganizationId: provisioned.organizationId },
      workspaceSession: { workspaceId: provisioned.workspaceId, sessionWorkspaceId: provisioned.workspaceId },
      sessionDevice: { sessionDeviceId: provisioned.deviceId, deviceId: provisioned.deviceId },
      sessionRepository: { sessionRepositoryId: provisioned.repositoryId, repositoryId: provisioned.repositoryId },
      deviceSigning: { deviceId: provisioned.deviceId, signingDeviceId: provisioned.deviceId, signingReference: provisioned.deviceSigningReference! },
      goalVersion: { goalId: provisioned.goalId, versionGoalId: provisioned.goalId, goalVersionId: provisioned.goalVersionId },
      goalRepoBinding: {
        goalId: provisioned.goalId,
        bindingGoalId: provisioned.goalId,
        goalVersionId: provisioned.goalVersionId,
        bindingGoalVersionId: provisioned.goalVersionId,
        repositoryId: provisioned.repositoryId,
        bindingRepositoryId: provisioned.repositoryId,
      },
      sessionAuthority: { sessionAuthorityRevision: provisioned.authorityRevision, bindingAuthorityRevision: provisioned.authorityRevision },
      bindingIdentity: { bindingId: provisioned.goalRepoBindingId },
    },
  };
}

function adapterFixture() {
  const counters = { provision: 0, inspect: 0, capability: 0, device: 0, session: 0 };
  const calls: string[] = [];
  let provisioned: ProvisionedFixture | null = null;
  let coherenceFault = false;
  const adapter: ExistingCloudFixtureServiceAdapter = {
    async provision(input) {
      counters.provision += 1;
      provisioned = resource(input.expiresAt);
      return provisioned;
    },
    async inspect() {
      counters.inspect += 1;
      if (!provisioned) throw new Error("not provisioned");
      const result = readback(provisioned);
      if (coherenceFault) result.identityLinks.sessionDevice.deviceId = "wrong-device";
      return result;
    },
    async revokeReadonlyCapability() { counters.capability += 1; calls.push("capability"); },
    async revokeDevice() { counters.device += 1; calls.push("device"); },
    async closeSession() { counters.session += 1; calls.push("session"); },
  };
  return { adapter, counters, calls, setCoherenceFault(value: boolean) { coherenceFault = value; } };
}

function service(fixture = adapterFixture()) {
  return {
    fixture,
    service: new OperatorDisposableFixtureService(fixture.adapter, new InMemoryFixtureManifestStore(), () => now),
  };
}

describe("operator disposable fixture service", () => {
  it("parses only the bounded create, inspect, and retire CLI commands", () => {
    expect(parseFixtureCliArguments(["create", "--namespace", "e2e-planloop-1", "--manifest", "/private/tmp/e2e-planloop-1.json", "--disposable", "--ttl-seconds", "600"])).toMatchObject({
      operation: "create",
      namespace: "e2e-planloop-1",
      disposable: true,
      ttlSeconds: 600,
    });
    expect(parseFixtureCliArguments(["inspect", "--namespace", "e2e-planloop-1", "--manifest", "/private/tmp/e2e-planloop-1.json"]).operation).toBe("inspect");
    expect(parseFixtureCliArguments(["retire", "--namespace", "e2e-planloop-1", "--manifest", "/private/tmp/e2e-planloop-1.json"]).operation).toBe("retire");
    expect(() => parseFixtureCliArguments(["delete", "--namespace", "e2e-planloop-1", "--manifest", "/private/tmp/e2e-planloop-1.json"])).toThrowError(expect.objectContaining({ code: "FIXTURE_COMMAND_INVALID" }));
    expect(() => parseFixtureCliArguments(["create", "--namespace", "customer-fixture", "--manifest", "/private/tmp/customer-fixture.json", "--disposable", "--ttl-seconds", "600"])).toThrowError(expect.objectContaining({ code: "INVALID_FIXTURE_NAMESPACE" }));
  });

  it("does not accept an environment variable as operator authority and fails before fixture work", async () => {
    await expect(runFixtureCli([
      "create", "--namespace", "e2e-planloop-1", "--manifest", "/private/tmp/e2e-planloop-1.json", "--disposable", "--ttl-seconds", "600",
    ], { PLANLOOP_OPERATOR_FIXTURE_RUNTIME_MODULE: "/private/tmp/not-an-authentication-proof.js" })).rejects.toMatchObject({ code: "AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING" });
  });

  it("fails closed at runtime-module composition when existing Cloud delegates are incomplete", async () => {
    const directory = await mkdtemp(join(tmpdir(), "planloop-fixture-runtime-"));
    const modulePath = join(directory, "runtime.mjs");
    await writeFile(modulePath, "export function createOperatorFixtureRuntime() { return { authenticateOperator: async () => ({}), services: {} }; }\n", { mode: 0o600 });
    try {
      await expect(runFixtureCli([
        "inspect", "--namespace", "e2e-planloop-1", "--manifest", "/private/tmp/e2e-planloop-1.json",
      ], { PLANLOOP_OPERATOR_FIXTURE_RUNTIME_MODULE: modulePath })).rejects.toMatchObject({ code: "FIXTURE_REQUIRED_SERVICE_MISSING" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("creates one coherent redacted manifest with no execution authority", async () => {
    const { fixture, service: sut } = service();
    const result = await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);

    expect(fixture.counters.provision).toBe(1);
    expect(fixture.counters.inspect).toBe(1);
    expect(result).toMatchObject({ idempotent: false, manifest: {
      namespace: "e2e-planloop-1",
      fixtureState: "ACTIVE",
      organizationId: principal.organizationId,
      workspaceId: "workspace-disposable-1",
      sessionId: "session-disposable-1",
      deviceId: "device-disposable-1",
      repositoryId: "repository-disposable-1",
      goalId: "goal-disposable-1",
      goalVersionId: "goal-version-disposable-1",
      goalRepoBindingId: "goal-repo-binding-disposable-1",
      readonlyCapability: "AVAILABLE",
      deviceSigningCapability: "AVAILABLE",
      executionAuthority: false,
      automaticContinuation: false,
    } });
    expect(JSON.stringify(result.manifest)).not.toMatch(/token|bearer|private.?key|operator.?key|secret/i);
    expect(fixture.calls).toEqual([]);
  });

  it("is idempotent for the same active namespace and does not provision twice", async () => {
    const { fixture, service: sut } = service();
    await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);
    const retry = await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);

    expect(retry.idempotent).toBe(true);
    expect(fixture.counters.provision).toBe(1);
  });

  it("inspects authoritative readback without mutating fixture state", async () => {
    const { fixture, service: sut } = service();
    await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);
    const before = { ...fixture.counters };
    const result = await sut.inspect("e2e-planloop-1", principal);

    expect(result.readback.identityLinks.bindingIdentity.bindingId).toBe("goal-repo-binding-disposable-1");
    expect(fixture.counters).toEqual({ ...before, inspect: before.inspect + 1 });
    expect(fixture.calls).toEqual([]);
  });

  it("does not allow a principal from another organization to inspect or retire the fixture", async () => {
    const { fixture, service: sut } = service();
    await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);
    const otherPrincipal = { ...principal, organizationId: "org-other-1" };

    await expect(sut.inspect("e2e-planloop-1", otherPrincipal)).rejects.toMatchObject({ code: "FIXTURE_ORGANIZATION_MISMATCH" });
    await expect(sut.retire("e2e-planloop-1", otherPrincipal)).rejects.toMatchObject({ code: "FIXTURE_ORGANIZATION_MISMATCH" });
    expect(fixture.calls).toEqual([]);
  });

  it("rejects an incoherent authoritative identity tuple and retains a cleanup manifest", async () => {
    const fixture = adapterFixture();
    fixture.setCoherenceFault(true);
    const manifests = new InMemoryFixtureManifestStore();
    const sut = new OperatorDisposableFixtureService(fixture.adapter, manifests, () => now);

    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal)).rejects.toMatchObject({ code: "FIXTURE_IDENTITY_INCOHERENT" });
    await expect(manifests.get("e2e-planloop-1")).resolves.toMatchObject({
      fixtureState: "RETIREMENT_PENDING",
      cleanupRequirement: expect.stringContaining("coherence verification failed"),
    });
  });

  it("rejects a signing identity that is not bound to the enrolled device", async () => {
    const fixture = adapterFixture();
    const originalInspect = fixture.adapter.inspect;
    fixture.adapter.inspect = async (...args) => {
      const result = await originalInspect(...args);
      result.identityLinks.deviceSigning.signingDeviceId = "device-other-1";
      return result;
    };
    const sut = new OperatorDisposableFixtureService(fixture.adapter, new InMemoryFixtureManifestStore(), () => now);

    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal)).rejects.toMatchObject({ code: "FIXTURE_IDENTITY_INCOHERENT" });
  });

  it("rejects secret material from the service adapter before persisting a manifest", async () => {
    const fixture = adapterFixture();
    const unsafe = {
      ...fixture.adapter,
      async provision(input: Parameters<ExistingCloudFixtureServiceAdapter["provision"]>[0]) {
        return { ...resource(input.expiresAt), privateKeyPem: "must-not-persist" } as ProvisionedFixture;
      },
    } satisfies ExistingCloudFixtureServiceAdapter;
    const manifests = new InMemoryFixtureManifestStore();
    const sut = new OperatorDisposableFixtureService(unsafe, manifests, () => now);

    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal)).rejects.toMatchObject({ code: "FIXTURE_SECRET_MATERIAL_REJECTED" });
    await expect(manifests.get("e2e-planloop-1")).resolves.toBeNull();
  });

  it("retires capability, device, and session only and records the non-destructive cleanup requirement", async () => {
    const { fixture, service: sut } = service();
    await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);
    const result = await sut.retire("e2e-planloop-1", principal);

    expect(fixture.calls).toEqual(["capability", "device", "session"]);
    expect(result.revoked).toEqual({ readonlyCapability: true, device: true, session: true });
    expect(result.manifest.fixtureState).toBe("RETIRED");
    expect(result.manifest.cleanupRequirement).toContain("no hard-delete was attempted");
  });

  it("makes repeat retirement a bounded no-op", async () => {
    const { fixture, service: sut } = service();
    await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);
    await sut.retire("e2e-planloop-1", principal);
    const countsAfterFirstRetire = { ...fixture.counters };
    const retry = await sut.retire("e2e-planloop-1", principal);

    expect(retry.idempotent).toBe(true);
    expect(fixture.counters).toEqual(countsAfterFirstRetire);
    expect(fixture.calls).toEqual(["capability", "device", "session"]);
  });

  it("resumes only incomplete retirement steps after a partial failure", async () => {
    const base = adapterFixture();
    let failDevice = true;
    const failing: ExistingCloudFixtureServiceAdapter = {
      ...base.adapter,
      async revokeDevice(input) {
        if (failDevice) throw new Error("bounded failure");
        return base.adapter.revokeDevice(input);
      },
    };
    const manifests = new InMemoryFixtureManifestStore();
    const sut = new OperatorDisposableFixtureService(failing, manifests, () => now);
    await sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal);
    await expect(sut.retire("e2e-planloop-1", principal)).rejects.toMatchObject({ code: "FIXTURE_RETIRE_PARTIAL" });
    expect(await manifests.get("e2e-planloop-1")).toMatchObject({
      fixtureState: "RETIREMENT_PENDING",
      retirementProgress: { readonlyCapabilityRevoked: true, deviceRevoked: false, sessionClosed: false },
    });

    failDevice = false;
    await sut.retire("e2e-planloop-1", principal);
    expect(base.counters.capability).toBe(1);
    expect(base.counters.device).toBe(1);
    expect(base.counters.session).toBe(1);
  });

  it("fails closed without an authenticated operator principal", async () => {
    const { service: sut } = service();
    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, null as never)).rejects.toMatchObject({ code: "AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING" });
  });

  it("fails closed if a required existing Cloud service operation is unavailable", async () => {
    const sut = new OperatorDisposableFixtureService({} as ExistingCloudFixtureServiceAdapter, new InMemoryFixtureManifestStore(), () => now);
    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600 }, principal)).rejects.toMatchObject({ code: "FIXTURE_REQUIRED_SERVICE_MISSING" });
  });

  it("rejects invalid TTL, reserved/customer namespaces, and non-disposable targets", async () => {
    const { service: sut } = service();
    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 59 }, principal)).rejects.toMatchObject({ code: "INVALID_FIXTURE_TTL" });
    await expect(sut.create({ namespace: "production", disposable: true, ttlSeconds: 600 }, principal)).rejects.toMatchObject({ code: "INVALID_FIXTURE_NAMESPACE" });
    await expect(sut.create({ namespace: "customer-foo", disposable: true, targetScope: "CUSTOMER", ttlSeconds: 600 }, principal)).rejects.toMatchObject({ code: "NON_DISPOSABLE_FIXTURE_TARGET" });
    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: false as true, ttlSeconds: 600 }, principal)).rejects.toMatchObject({ code: "NON_DISPOSABLE_FIXTURE_TARGET" });
  });

  it("requires one bounded future TTL or expiry", async () => {
    const { service: sut } = service();
    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true }, principal)).rejects.toMatchObject({ code: "FIXTURE_TTL_REQUIRED" });
    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, ttlSeconds: 600, expiresAt: new Date(now + 600_000).toISOString() }, principal)).rejects.toMatchObject({ code: "FIXTURE_TTL_REQUIRED" });
    await expect(sut.create({ namespace: "e2e-planloop-1", disposable: true, expiresAt: new Date(now + 86_400_001_000).toISOString() }, principal)).rejects.toMatchObject({ code: "INVALID_FIXTURE_EXPIRY" });
  });
});
