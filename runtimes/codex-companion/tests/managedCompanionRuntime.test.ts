import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createManagedCompanionRuntime,
  createManagedSourceMutationRuntime,
  createProductionManagedCompanionRuntime,
  createProductionManagedSourceMutationRuntime,
  managedCodexAppServerEnvironment,
  resolveVerifiedBundledCodexRuntime,
  type AuthenticatedCloudMaterialAuthorizationTransport,
  type AuthoritativeWorkContextReader,
  type CodexAppServerTransport,
  type CodexExecutionAdmission,
  type IsolatedWorkspaceProvider,
  type JsonRpcMessage,
} from "../src/index.js";
import { createAuthoritySatisfactionRecord, type ContinuationLane } from "../src/continuationEngine.js";

function ownerInput() {
  const context = {
    authenticated: true as const,
    organizationId: "org-companion-entrypoint-v1",
    workspaceId: "workspace-companion-entrypoint-v1",
    sessionId: "session-companion-entrypoint-v1",
    deviceId: "device-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    goalId: "goal-companion-entrypoint-v1",
    authorityRevision: 5,
    expiresAt: "2099-01-01T00:00:00.000Z",
    capabilityReference: "capability://cloud/companion-entrypoint-v1",
  };
  let provisioningCalls = 0;
  let executionCalls = 0;
  const runtime = {
    readContext: async () => context,
    provision: async () => { provisioningCalls += 1; throw new Error("must not provision during construction"); },
    readiness: async () => { throw new Error("must not probe during construction"); },
    execute: async () => { executionCalls += 1; throw new Error("must not execute during construction"); },
    reconcileExecution: async () => { throw new Error("must not reconcile during construction"); },
    retire: async () => { throw new Error("must not retire during construction"); },
  };
  const materialAuthorization: AuthenticatedCloudMaterialAuthorizationTransport = {
    readContext: async () => context,
    read: async ({ grant }) => ({ ...grant, organizationId: context.organizationId }),
    consume: async () => { throw new Error("must not consume during construction"); },
  };
  const transport: CodexAppServerTransport = {
    request: async (_method: string, _params: Record<string, unknown>): Promise<JsonRpcMessage> => ({}),
    notify: () => undefined,
    onNotification: () => () => undefined,
    onExit: () => () => undefined,
    close: () => undefined,
  };
  const input = {
    provider: {} as IsolatedWorkspaceProvider,
    reader: { read: async () => { throw new Error("reader must not be called during construction"); } } as AuthoritativeWorkContextReader,
    delegate: {
      admitTurnStart: async () => { throw new Error("delegate must not be called during construction"); },
      admitInterrupt: async () => { throw new Error("delegate must not be called during construction"); },
      admitReplacement: async () => { throw new Error("delegate must not be called during construction"); },
    } as CodexExecutionAdmission,
    createTransport: () => transport,
    trustedOperatorRuntimeEnabled: true as const,
    authenticatedCloudRuntimeChannels: {
      runtime,
      materialAuthorization,
      materialAuthorizationContext: context,
      executionJournalPath: "/private/tmp/planloop-companion-entrypoint-v1.json",
    },
  };
  return { input, counters: () => ({ provisioningCalls, executionCalls }) };
}

function codexRuntimeFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "planloop-managed-codex-")));
  const binaryPath = join(root, "codex", "bin", "codex");
  mkdirSync(join(root, "codex", "bin"), { recursive: true });
  const artifact = Buffer.from("#!/bin/sh\nexit 0\n", "utf8");
  writeFileSync(binaryPath, artifact);
  chmodSync(binaryPath, 0o755);
  writeFileSync(join(root, "runtime-manifest.json"), JSON.stringify({
    manifest_version: 1,
    codex_runtime: {
      status: "INCLUDED",
      relative_path: "codex/bin/codex",
      version: "0.157.1",
      source_release_url: "https://github.com/openai/codex/releases/download/rust-v0.157.1/codex-aarch64-apple-darwin.tar.gz",
      artifact_sha256: createHash("sha256").update(artifact).digest("hex"),
    },
  }));
  return { root, binaryPath };
}

test("construction exposes only bounded ingress and trusted-runtime operations", () => {
  const { input, counters } = ownerInput();
  const companion = createManagedCompanionRuntime(input);

  assert.deepEqual(Object.keys(companion).sort(), ["execute", "ingress", "recoverPending"]);
  assert.equal("provider" in companion, false);
  assert.equal("authority" in companion, false);
  assert.equal("lifecycle" in companion, false);
  assert.equal("executionJournal" in companion, false);
  assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
});

test("construction requires explicit trusted runtime and owner channels", () => {
  const { input } = ownerInput();
  assert.throws(
    () => createManagedCompanionRuntime({ ...input, trustedOperatorRuntimeEnabled: false as never }),
    error => error instanceof Error
      && error.name === "ManagedCompanionRuntimeEntrypointError"
      && (error as Error & { code?: string }).code === "TRUSTED_RUNTIME_REQUIRED",
  );
  assert.throws(
    () => createManagedCompanionRuntime({ ...input, authenticatedCloudRuntimeChannels: undefined }),
    error => error instanceof Error
      && error.name === "ManagedCompanionRuntimeEntrypointError"
      && (error as Error & { code?: string }).code === "OWNER_CHANNELS_REQUIRED",
  );
});

test("source-mutation runtime constructs from the existing ingress without TrustedOperatorRuntime", () => {
  const { input } = ownerInput();
  const sourceMutation = createManagedSourceMutationRuntime({
    provider: input.provider,
    reader: input.reader,
    delegate: input.delegate,
    createTransport: input.createTransport,
  });

  assert.deepEqual(Object.keys(sourceMutation), ["ingress"]);
  assert.equal(typeof sourceMutation.ingress.run, "function");
  assert.equal("execute" in sourceMutation, false);
  assert.equal("recoverPending" in sourceMutation, false);
});

test("production construction wires the real providers without starting them", () => {
  const { input, counters } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  const fixture = codexRuntimeFixture();
  try {
    const verified = resolveVerifiedBundledCodexRuntime(fixture.root);
    assert.equal(verified.binaryPath, fixture.binaryPath);
    assert.equal(verified.version, "0.157.1");
    const companion = createProductionManagedCompanionRuntime({
      ...owner,
      canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      runtimeDirectory: fixture.root,
      gitCommandRunner: async () => {
        throw new Error("Git must remain lazy until an admitted execution run");
      },
    });

    assert.deepEqual(Object.keys(companion).sort(), ["execute", "ingress", "recoverPending"]);
    assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("production source-mutation runtime verifies bundled Codex and composes ingress without material channels", () => {
  const { input, counters } = ownerInput();
  const {
    provider: _fixtureProvider,
    createTransport: _fixtureTransport,
    trustedOperatorRuntimeEnabled: _trustedOperatorRuntimeEnabled,
    authenticatedCloudRuntimeChannels: _authenticatedCloudRuntimeChannels,
    ...owner
  } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  void _trustedOperatorRuntimeEnabled;
  void _authenticatedCloudRuntimeChannels;
  const fixture = codexRuntimeFixture();
  try {
    const sourceMutation = createProductionManagedSourceMutationRuntime({
      ...owner,
      canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      runtimeDirectory: fixture.root,
      gitCommandRunner: async () => {
        throw new Error("Git must remain lazy until an admitted execution run");
      },
    });

    assert.deepEqual(Object.keys(sourceMutation), ["ingress"]);
    assert.equal(typeof sourceMutation.ingress.run, "function");
    assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("production construction rejects non-absolute provider paths", () => {
  const { input } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  assert.throws(
    () => createProductionManagedCompanionRuntime({
      ...owner,
      canonicalRepositoryPath: "relative/repository",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      runtimeDirectory: "/private/tmp/missing-runtime",
    }),
    error => error instanceof Error
      && error.name === "ProductionManagedCompanionRuntimeConstructionError"
      && (error as Error & { code?: string }).code === "CANONICAL_REPOSITORY_PATH_REQUIRED",
  );
});

test("production Codex source fails closed when the bundle manifest has no packaged product binary", () => {
  const { input } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "planloop-no-codex-")));
  writeFileSync(join(root, "runtime-manifest.json"), JSON.stringify({
    manifest_version: 1,
    codex_runtime: { status: "NOT_INCLUDED" },
  }));
  try {
    assert.throws(
      () => createProductionManagedCompanionRuntime({
        ...owner,
        canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
        isolatedWorkspaceRoot: "/private/tmp",
        codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
        runtimeDirectory: root,
      }),
      error => error instanceof Error
        && error.name === "ProductionManagedCompanionRuntimeConstructionError"
        && (error as Error & { code?: string }).code === "CODEX_BINARY_PROVENANCE_REQUIRED",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Codex manifest digest mismatch and noncanonical executable path fail closed", () => {
  const fixture = codexRuntimeFixture();
  try {
    writeFileSync(fixture.binaryPath, "changed");
    assert.throws(() => resolveVerifiedBundledCodexRuntime(fixture.root), /CODEX_RUNTIME_BINARY_DIGEST_MISMATCH/);
    writeFileSync(join(fixture.root, "runtime-manifest.json"), JSON.stringify({
      manifest_version: 1,
      codex_runtime: {
        status: "INCLUDED",
        relative_path: "other/codex",
        version: "0.157.1",
        source_release_url: "https://github.com/openai/codex/releases/download/rust-v0.157.1/codex-aarch64-apple-darwin.tar.gz",
        artifact_sha256: createHash("sha256").update("changed").digest("hex"),
      },
    }));
    assert.throws(() => resolveVerifiedBundledCodexRuntime(fixture.root), /CODEX_RUNTIME_PROVENANCE_INVALID/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("Codex resolver rejects non-pinned release version and source", () => {
  const fixture = codexRuntimeFixture();
  const manifestPath = join(fixture.root, "runtime-manifest.json");
  try {
    const validManifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      manifest_version: number;
      codex_runtime: Record<string, unknown>;
    };
    for (const codexRuntime of [
      { ...validManifest.codex_runtime, version: "0.157.2" },
      { ...validManifest.codex_runtime, source_release_url: "https://vendor.example/codex" },
    ]) {
      writeFileSync(manifestPath, JSON.stringify({ ...validManifest, codex_runtime: codexRuntime }));
      assert.throws(() => resolveVerifiedBundledCodexRuntime(fixture.root), /CODEX_RUNTIME_PROVENANCE_INVALID/);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("managed Codex app-server receives only its isolated home environment", () => {
  assert.deepEqual(
    managedCodexAppServerEnvironment("/private/tmp/PlanLoop Desktop/Managed Companion/codex-home"),
    {
      HOME: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      CODEX_HOME: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      LANG: "en_US.UTF-8",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    },
  );
  assert.throws(
    () => managedCodexAppServerEnvironment("relative/.codex"),
    error => error instanceof Error
      && error.name === "ProductionManagedCompanionRuntimeConstructionError"
      && (error as Error & { code?: string }).code === "CODEX_HOME_PATH_REQUIRED",
  );
});

test("the production Companion owner drains dependency-ready lanes in one runUntilStop turn", async () => {
  const { input } = ownerInput();
  const executed: string[] = [];
  const authority = createAuthoritySatisfactionRecord({
    recordId: "continuation-authority-1",
    goalId: "goal-companion-entrypoint-v1",
    workspaceId: "workspace-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    approvedScope: ["runtimes/codex-companion"],
    allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD"],
    authorityRevision: 5,
    approvedBy: "human-1",
    approvalEvidenceRef: "approval-1",
    approvedAt: "2098-01-01T00:00:00.000Z",
    validUntil: "2099-01-02T00:00:00.000Z",
    executionContextId: "context-companion-entrypoint-v1",
  });
  const first: ContinuationLane = {
    laneId: "continuation-first",
    mode: "READONLY",
    status: "READY",
    dependencies: [],
    scope: ["runtimes/codex-companion"],
    requiredCapabilities: ["LOCAL_REPO_READONLY"],
  };
  const second: ContinuationLane = {
    laneId: "continuation-second",
    mode: "READONLY",
    status: "READY",
    dependencies: [first.laneId],
    scope: ["runtimes/codex-companion"],
    requiredCapabilities: ["LOCAL_REPO_READONLY"],
  };
  const companion = createManagedCompanionRuntime({
    ...input,
    continuation: {
      input: {
        authority,
        request: {
          goalId: authority.goalId,
          workspaceId: authority.workspaceId,
          repositoryId: authority.repositoryId,
          scope: authority.approvedScope,
          capabilities: authority.allowedCapabilities,
          authorityRevision: authority.authorityRevision,
        },
        lanes: [first, second],
        criteria: [{ criterionId: "continuation-criterion", status: "PENDING", required: true }],
        operation: "TEST",
      },
      runner: async lane => {
        executed.push(lane.laneId);
        return { laneId: lane.laneId, status: "PASS" };
      },
      now: () => new Date("2099-01-01T00:01:00.000Z"),
    },
  });

  assert.equal(typeof companion.continueUntilStop, "function");
  const result = await companion.continueUntilStop!();
  assert.equal(result.turns, 1);
  assert.deepEqual(executed, [first.laneId, second.laneId]);
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
});
