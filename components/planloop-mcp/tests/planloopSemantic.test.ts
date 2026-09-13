import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseEngineeringContextMatrix, type AuthoritativeGoalRepoBindingReadback } from "@planloop/shared-contracts";
import { LocalArtifactSemanticProvider } from "../src/semantic/localArtifactSemanticProvider.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { createReadonlyApp } from "../src/index.js";

async function withTempRoot<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-semantic-"));
  try {
    return await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function createPlanloopComponentFixture(repositoryRoot: string): Promise<string> {
  const componentRoot = path.join(repositoryRoot, "components", "planloop-mcp");
  await Promise.all([
    fs.mkdir(path.join(componentRoot, "docs"), { recursive: true }),
    fs.mkdir(path.join(componentRoot, "src"), { recursive: true }),
    fs.mkdir(path.join(componentRoot, "tests"), { recursive: true }),
    fs.mkdir(path.join(componentRoot, ".mcp-runtime"), { recursive: true }),
  ]);
  await Promise.all([
    fs.writeFile(path.join(componentRoot, "docs", "planloop-product-boundary.md"), "# boundary\n", "utf8"),
    fs.writeFile(path.join(componentRoot, "src", "index.ts"), "export {};\n", "utf8"),
  ]);
  return componentRoot;
}

function git(repositoryRoot: string, args: string[]): void {
  execFileSync("git", args, { cwd: repositoryRoot, stdio: "ignore" });
}

function gitOutput(repositoryRoot: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repositoryRoot, encoding: "utf8" }).trim();
}

const AUTHORITATIVE_GOAL_ID = "11111111-1111-4111-8111-111111111111";
const AUTHORITATIVE_WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const AUTHORITATIVE_ORGANIZATION_ID = "33333333-3333-4333-8333-333333333333";
const AUTHORITATIVE_VERSION_ID = "44444444-4444-4444-8444-444444444444";
const AUTHORITATIVE_BINDING_ID = "55555555-5555-4555-8555-555555555555";
const AUTHORITATIVE_REPOSITORY_ID = "66666666-6666-4666-8666-666666666666";
const AUTHORITATIVE_SESSION_ID = "77777777-7777-4777-8777-777777777777";
const AUTHORITATIVE_REMOTE = "https://github.com/example/planloop";

function authoritativeReadback(remote = AUTHORITATIVE_REMOTE): AuthoritativeGoalRepoBindingReadback {
  return {
    authority: "CLOUD_AUTHORITATIVE",
    source: "cloud_control_plane",
    goal: {
      goalId: AUTHORITATIVE_GOAL_ID,
      workspaceId: AUTHORITATIVE_WORKSPACE_ID,
      organizationId: AUTHORITATIVE_ORGANIZATION_ID,
      codexGoalId: "codex-goal-1",
      planloopDisposition: null,
      providerState: "ACTIVE",
    },
    goalVersion: {
      goalVersionId: AUTHORITATIVE_VERSION_ID,
      goalVersion: 3,
      contractDigest: "a".repeat(64),
      contractSchemaVersion: 1,
    },
    binding: {
      bindingId: AUTHORITATIVE_BINDING_ID,
      workspaceId: AUTHORITATIVE_WORKSPACE_ID,
      sessionId: AUTHORITATIVE_SESSION_ID,
      goalId: AUTHORITATIVE_GOAL_ID,
      goalVersionId: AUTHORITATIVE_VERSION_ID,
      goalVersion: 3,
      legacyActiveGoalRef: "codex-goal-1",
      repositoryId: AUTHORITATIVE_REPOSITORY_ID,
      canonicalRemoteIdentity: remote,
      branch: "main",
      inheritedHead: "f".repeat(40),
      inheritedStatusDigest: "b".repeat(64),
      authorityRevision: 7,
      boundAt: new Date(Date.now() - 2_000).toISOString(),
    },
  };
}

test("LocalArtifactSemanticProvider uses its explicit artifact root", async () => {
  await withTempRoot(async root => {
    const runId = "20260831T120000Z-deadbeef";
    await fs.mkdir(path.join(root, ".orchestrator", "runs", runId), { recursive: true });
    await fs.writeFile(
      path.join(root, ".orchestrator", "runs", runId, "request.md"),
      "# Explicit root run\n\nThis artifact is reviewer-facing context only.\n",
      "utf8",
    );

    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root, rootLabel: "PLANLOOP" });
    const runs = await provider.runsList();
    assert.equal(runs.runs.length, 1);
    assert.equal(runs.runs[0]?.run_id, runId);
    assert.equal(runs.runs[0]?.handoff_footer.role, "READONLY_OBSERVER");
    assert.equal(runs.runs[0]?.handoff_footer.authority, "OBSERVATION_ONLY");
    assert.equal(runs.runs[0]?.handoff_footer.goal_identity.run_id, runId);
    assert.equal(runs.runs[0]?.handoff_footer.execution_surface.progress, "NOT_PROVEN");
    assert.deepEqual(runs.runs[0]?.handoff_footer.execution_surface.chats, []);
    const context = await provider.context();
    assert.equal(context.cloud_authoritative, false);
    assert.equal(context.pm_operating_contract.contractId, "ENGINEERING_INTENT_AND_PM_OPERATING_CONTRACT_V1");
    assert.equal(context.engineering_intent_boundary.ready_gate, "INTENT_READY");
    assert.equal(context.engineering_intent_boundary.readonly_consult_kind, "planloop.engineering-readonly-consult");
    assert.deepEqual(context.engineering_intent_boundary.readonly_consult_tools, ["planloop_context_get", "planloop_source_change_summary_get", "search_text", "read_file", "read_files"]);
    assert.equal(context.engineering_intent_boundary.execution_allowed_before_ready, false);
    assert.equal(context.engineering_context_matrix.engineeringVisibility.status, "UNAVAILABLE");
    assert.equal(context.engineering_context_matrix.engineeringVisibility.value, "UNAVAILABLE");
    assert.equal(context.engineering_context_matrix.workIdentity.status, "NOT_PROVEN");
    assert.equal(context.engineering_context_matrix.claimCeiling, "NO_LOCAL_REPO_CLAIM");
    assert.equal(context.engineering_context_matrix.projectionAuthority.canGrantExecution, false);
  });
});

test("semantic context resolves existing product reality without PlanLoop continuity", async () => {
  await withTempRoot(async repositoryRoot => {
    const componentRoot = await createPlanloopComponentFixture(repositoryRoot);
    await fs.writeFile(path.join(repositoryRoot, "README.md"), "# Mature product\n", "utf8");
    await fs.mkdir(path.join(repositoryRoot, "src"), { recursive: true });
    git(repositoryRoot, ["init", "-q"]);
    git(repositoryRoot, ["add", "."]);
    git(repositoryRoot, ["-c", "user.name=PlanLoop Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"]);

    const provider = new LocalArtifactSemanticProvider({ artifactRoot: componentRoot, repositoryRoot, rootLabel: "PLANLOOP" });
    const reality = await provider.productReality();
    assert.equal(reality.result, "EXISTING_PRODUCT");
    assert.equal(reality.nextCapability, "EXISTING_DESIGN_GUARD");
    assert.equal(reality.planloopContinuity, "NOT_PROVEN");
    assert.equal(reality.authoritySummary.executionAuthorized, false);
    const context = await provider.context();
    assert.equal(context.product_reality.result, "EXISTING_PRODUCT");
    assert.equal(context.existing_design_guard.product_reality, "EXISTING_PRODUCT");
    assert.equal(context.existing_design_guard.evidence.completeness, "PARTIAL");
    assert.equal(context.existing_design_guard.evidence.freshness, "NOT_PROVEN");
    assert.equal(context.existing_design_guard.invariants.proven.length, 0);
    assert.ok(context.existing_design_guard.invariants.not_proven.length >= 1);
    assert.equal(context.existing_design_guard.downstream_guard.unknown_design_must_not_be_invented, true);
    assert.equal(context.existing_design_guard.authority_summary.execution_authorized, false);
    const matrix = context.engineering_context_matrix;
    assert.equal(matrix.engineeringVisibility.value, "FRESH_READ");
    assert.equal(matrix.engineeringVisibility.status, "PROVEN");
    assert.equal(matrix.repositoryReality.observationCoherence, "COHERENT");
    assert.equal(matrix.repositoryReality.worktreeIdentity, "PROVEN");
    assert.equal(matrix.repositoryReality.goalWorktreeBinding, "NOT_PROVEN");
    assert.equal(matrix.workIdentity.status, "NOT_PROVEN");
    assert.equal(matrix.claimCeiling, "PARTIAL_REPO_EVIDENCE");
    assert.equal(matrix.continuationDecision, "NOT_PROVEN");
    assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    assert.deepEqual(parseEngineeringContextMatrix(matrix), matrix);
  });
});

test("engineering context matrix composes validated Goal identity without inferring local binding or authority", async () => {
  await withTempRoot(async repositoryRoot => {
    const componentRoot = await createPlanloopComponentFixture(repositoryRoot);
    await fs.writeFile(path.join(repositoryRoot, "README.md"), "# PlanLoop\n", "utf8");
    git(repositoryRoot, ["init", "-q"]);
    git(repositoryRoot, ["add", "."]);
    git(repositoryRoot, ["-c", "user.name=PlanLoop Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"]);

    const provider = new LocalArtifactSemanticProvider({
      artifactRoot: componentRoot,
      repositoryRoot,
      authoritativeGoalReadback: authoritativeReadback(),
      rootLabel: "PLANLOOP",
    });
    const first = await provider.context();
    const second = await provider.context();
    const matrix = first.engineering_context_matrix;
    assert.equal(matrix.workIdentity.status, "PROVEN");
    assert.equal(matrix.workIdentity.value?.goalId, AUTHORITATIVE_GOAL_ID);
    assert.equal(matrix.authoritySummary.status, "PROVEN");
    assert.equal(matrix.authoritySummary.value?.goal, "AUTHORIZED");
    assert.equal(matrix.authoritySummary.value?.writer, "NOT_PROVEN");
    assert.equal(matrix.authoritySummary.value?.runtime, "NOT_PROVEN");
    assert.equal(matrix.repositoryReality.goalWorktreeBinding, "PARTIAL");
    assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    assert.equal(matrix.pmAcceptance.status, "NOT_PROVEN");
    assert.equal(matrix.continuationDecision, "NOT_PROVEN");
    assert.deepEqual(parseEngineeringContextMatrix(matrix), matrix);
    assert.equal(matrix.contentDigest, second.engineering_context_matrix.contentDigest);
  });
});

test("engineering context matrix preserves a dirty local repository as fresh observation without Goal binding", async () => {
  await withTempRoot(async repositoryRoot => {
    const componentRoot = await createPlanloopComponentFixture(repositoryRoot);
    await fs.writeFile(path.join(repositoryRoot, "README.md"), "# PlanLoop\n", "utf8");
    git(repositoryRoot, ["init", "-q"]);
    git(repositoryRoot, ["add", "."]);
    git(repositoryRoot, ["-c", "user.name=PlanLoop Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"]);
    await fs.writeFile(path.join(repositoryRoot, "README.md"), "# PlanLoop\n\nInherited dirty bytes.\n", "utf8");

    const matrix = (await new LocalArtifactSemanticProvider({ artifactRoot: componentRoot, repositoryRoot }).context()).engineering_context_matrix;
    assert.equal(matrix.engineeringVisibility.value, "FRESH_READ");
    assert.equal(matrix.repositoryReality.observationCoherence, "COHERENT");
    assert.equal(matrix.repositoryReality.worktreeIdentity, "PROVEN");
    assert.equal(matrix.repositoryReality.goalWorktreeBinding, "NOT_PROVEN");
    assert.equal(matrix.claimCeiling, "PARTIAL_REPO_EVIDENCE");
  });
});

test("planloop_context_get exposes the Product Reality projection at the MCP HTTP surface", async () => {
  await withTempRoot(async repositoryRoot => {
    const componentRoot = await createPlanloopComponentFixture(repositoryRoot);
    await fs.mkdir(path.join(repositoryRoot, "src"), { recursive: true });
    await fs.writeFile(path.join(repositoryRoot, "README.md"), "# Mature product\n", "utf8");
    git(repositoryRoot, ["init", "-q"]);
    git(repositoryRoot, ["add", "."]);
    git(repositoryRoot, ["-c", "user.name=PlanLoop Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"]);

    const config = parseConfig(["--root-map", `planloop=${repositoryRoot}`, "--port", "18887"]);
    const context = await createPolicyContext(config);
    const app = createReadonlyApp(context);
    const server = await new Promise<http.Server>((resolve, reject) => {
      const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
      candidate.once("error", reject);
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "planloop_context_get", arguments: {} } }),
      });
      assert.equal(response.status, 200);
      const line = (await response.text()).split(/\r?\n/).find(value => value.startsWith("data:"));
      assert.ok(line);
      const payload = JSON.parse(line.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { product_reality?: Record<string, unknown>; existing_design_guard?: Record<string, unknown>; engineering_context_matrix?: Record<string, unknown> }; errors?: unknown[] } } };
      const envelope = payload.result?.structuredContent;
      assert.deepEqual(envelope?.errors, []);
      const productReality = envelope?.data?.product_reality;
      assert.ok(productReality);
      assert.equal(productReality.kind, "planloop.product-reality-resolution");
      assert.equal(productReality.authority, "READONLY_PROJECTION");
      assert.equal(productReality.source, "LOCAL_READONLY_GIT");
      assert.equal(productReality.result, "EXISTING_PRODUCT");
      assert.equal(productReality.nextCapability, "EXISTING_DESIGN_GUARD");
      assert.equal(productReality.planloopContinuity, "NOT_PROVEN");
      assert.equal((productReality.authoritySummary as { executionAuthorized?: boolean }).executionAuthorized, false);
      assert.equal((productReality.repositoryIdentity as { status?: string }).status, "PROVEN");
      const designGuard = envelope?.data?.existing_design_guard;
      assert.ok(designGuard);
      assert.equal(designGuard.product_reality, "EXISTING_PRODUCT");
      assert.equal((designGuard.evidence as { completeness?: string }).completeness, "PARTIAL");
      assert.equal((designGuard.evidence as { freshness?: string }).freshness, "NOT_PROVEN");
      assert.equal((designGuard.downstream_guard as { unknown_design_must_not_be_invented?: boolean }).unknown_design_must_not_be_invented, true);
      assert.equal((designGuard.authority_summary as { execution_authorized?: boolean }).execution_authorized, false);
      const matrix = envelope?.data?.engineering_context_matrix;
      assert.ok(matrix);
      assert.equal((matrix.projectionAuthority as { canGrantExecution?: boolean }).canGrantExecution, false);
      assert.equal(matrix.claimCeiling, "PARTIAL_REPO_EVIDENCE");
      assert.equal((matrix.repositoryReality as { goalWorktreeBinding?: string }).goalWorktreeBinding, "NOT_PROVEN");
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("semantic product reality fails closed for an empty repository", async () => {
  await withTempRoot(async repositoryRoot => {
    git(repositoryRoot, ["init", "-q"]);
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: repositoryRoot, repositoryRoot, rootLabel: "EMPTY" });
    const reality = await provider.productReality();
    assert.equal(reality.result, "PRODUCT_REALITY_NOT_PROVEN");
    assert.equal(reality.nextCapability, "BOUNDED_PRODUCT_REALITY_DISCOVERY");
    assert.equal(reality.authoritySummary.goalCreated, false);
    const designGuard = await provider.existingDesignGuard(reality);
    assert.equal(designGuard.product_reality, "PRODUCT_REALITY_NOT_PROVEN");
    assert.equal(designGuard.invariants.proven.length, 0);
    assert.ok(designGuard.invariants.not_proven.length >= 1);
    assert.equal(designGuard.authority_summary.goal_created, false);
  });
});

test("semantic provider separates component artifacts from the monorepo Git root", async () => {
  await withTempRoot(async repositoryRoot => {
    const componentRoot = await createPlanloopComponentFixture(repositoryRoot);
    await fs.writeFile(path.join(repositoryRoot, "README.md"), "# PlanLoop\n", "utf8");
    git(repositoryRoot, ["init", "-q"]);
    git(repositoryRoot, ["add", "."]);
    git(repositoryRoot, ["-c", "user.name=PlanLoop Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"]);

    const provider = new LocalArtifactSemanticProvider({
      artifactRoot: componentRoot,
      repositoryRoot,
      rootLabel: "PLANLOOP",
    });
    const gap = await provider.implementationGap();
    assert.deepEqual(gap.chain.map(stage => stage.state), ["PROVEN", "PROVEN", "PROVEN", "PROVEN", "PROVEN"]);

    const source = await provider.sourceChangeSummary({ baselineHead: gitOutput(repositoryRoot, ["rev-parse", "HEAD"]), comparisonRef: "HEAD" });
    assert.equal(source.state, "PROVEN");
    assert.equal(source.alignment, "EQUAL");
    assert.match(source.observed_head ?? "", /^[0-9a-f]{40}$/);
  });
});

test("semantic provider fails closed when the component root is missing or escapes the repository", async () => {
  await withTempRoot(async repositoryRoot => {
    const missingComponentRoot = path.join(repositoryRoot, "components", "planloop-mcp");
    const missing = new LocalArtifactSemanticProvider({ artifactRoot: missingComponentRoot, repositoryRoot });
    assert.deepEqual((await missing.implementationGap()).chain.map(stage => stage.state), [
      "NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND",
    ]);

    await assert.rejects(
      Promise.resolve().then(() => new LocalArtifactSemanticProvider({
        artifactRoot: path.join(repositoryRoot, "..", "outside"),
        repositoryRoot,
      })),
      /within repositoryRoot/,
    );

    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-semantic-component-outside-"));
    const link = path.join(repositoryRoot, "components-link");
    try {
      await fs.symlink(outside, link);
      const symlinked = new LocalArtifactSemanticProvider({ artifactRoot: link, repositoryRoot });
      assert.deepEqual((await symlinked.implementationGap()).chain.map(stage => stage.state), [
        "NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND",
      ]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

test("semantic provider rejects unsafe and missing run artifacts without path disclosure", async () => {
  await withTempRoot(async root => {
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root });
    assert.equal(await provider.runGet("../../etc/passwd"), null);
    assert.equal(await provider.runGet("missing"), null);
    const goal = await provider.goalState();
    assert.equal(goal.state, "NOT_MATERIALIZED");
    assert.equal(goal.authority, "NOT_PROVEN");
  });
});

test("semantic provider projects only a verified request-scoped Cloud Goal binding", async () => {
  const readback = authoritativeReadback();
  const provider = new LocalArtifactSemanticProvider({
    artifactRoot: "/tmp",
    authoritativeGoalReadback: readback,
    rootLabel: "PLANLOOP",
  });
  const goal = await provider.goalState();
  assert.equal(goal.state, "PROVEN");
  assert.equal(goal.goal_id, AUTHORITATIVE_GOAL_ID);
  assert.equal(goal.plan_id, null);
  assert.equal(goal.slice_id, null);
  assert.equal(goal.authority, "NOT_PROVEN");
  assert.equal(goal.source, "local_artifact_only");
  assert.equal(goal.authoritative_readback?.authority, "CLOUD_AUTHORITATIVE");
  assert.equal(goal.authoritative_readback?.source, "cloud_control_plane");
  assert.equal(goal.authoritative_readback?.authority_revision, 7);
  const context = await provider.context();
  assert.equal(context.engineering_context_matrix.workIdentity.status, "PROVEN");
  assert.equal(context.engineering_context_matrix.engineeringVisibility.value, "IDENTIFIED_ONLY");
  assert.equal(context.engineering_context_matrix.claimCeiling, "IDENTIFIED_ONLY");
  assert.equal(context.engineering_context_matrix.repositoryReality.worktreeIdentity, "NOT_PROVEN");
  assert.equal(context.engineering_context_matrix.projectionAuthority.canGrantExecution, false);
});

test("semantic provider does not consume local forged or legacy Goal files", async () => {
  await withTempRoot(async root => {
    await fs.mkdir(path.join(root, ".mcp-runtime"), { recursive: true });
    await fs.writeFile(path.join(root, ".mcp-runtime", "authoritative-goal-repo-binding.json"), JSON.stringify(authoritativeReadback()), "utf8");
    await fs.writeFile(path.join(root, ".mcp-runtime", "CODEX_GOAL_BINDING_READBACK.yaml"), "authority: CLOUD_AUTHORITATIVE\n", "utf8");
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root, rootLabel: "PLANLOOP" });
    const goal = await provider.goalState();
    assert.equal(goal.state, "NOT_MATERIALIZED");
    assert.equal(goal.goal_id, null);
    assert.equal(goal.authoritative_readback, null);
  });
});

test("semantic provider requires the request-scoped readback object to be supplied by the caller", async () => {
  await withTempRoot(async root => {
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root, rootLabel: "PLANLOOP" });
    const goal = await provider.goalState();
    assert.equal(goal.state, "NOT_MATERIALIZED");
    assert.equal(goal.authority, "NOT_PROVEN");
    assert.equal(goal.goal_id, null);
    assert.equal(goal.authoritative_readback, null);
  });
});

test("source change summary stays UNPROVEN without an explicit baseline", async () => {
  await withTempRoot(async root => {
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root });
    const result = await provider.sourceChangeSummary();
    assert.equal(result.state, "UNPROVEN");
    assert.equal(result.alignment, "UNKNOWN");
    assert.equal(result.authority, "NOT_PROVEN");
    assert.match(result.note, /explicit baseline_head and comparison_ref/);
  });
});

test("legacy tools/list exposes the frozen readonly tool surface", async () => {
  await withTempRoot(async root => {
    const config = parseConfig(["--root", root, "--port", "18887"]);
    const context = await createPolicyContext(config);
    const app = createReadonlyApp(context);
    const server = await new Promise<http.Server>((resolve, reject) => {
      const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
      candidate.once("error", reject);
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const body = await response.text();
      const dataLine = body.split(/\r?\n/).find(line => line.startsWith("data:"));
      assert.ok(dataLine);
      const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { tools?: Array<{ name?: string; inputSchema?: { required?: string[] } }> } };
      const tools = payload.result?.tools ?? [];
      const names = tools.map(tool => tool.name).filter((name): name is string => Boolean(name));
      const workStatus = tools.find(tool => tool.name === "planloop_engineering_work_status_get");
      assert.ok(workStatus?.inputSchema?.required?.includes("repository_alias"));
      assert.deepEqual(new Set(names), new Set([
        "list_dir",
        "read_file",
        "read_files",
        "review_skills_list",
        "review_skills_validate",
        "review_skills_resolve",
        "search_text",
        "list_repositories",
        "resolve_repository",
        "planloop_context_get",
        "planloop_engineering_work_status_get",
        "planloop_genesis_admission_intent_prepare",
        "planloop_runs_list",
        "planloop_run_get",
        "planloop_review_packet_get",
        "planloop_goal_state_get",
        "planloop_project_state_get",
        "planloop_implementation_gap_get",
        "planloop_source_change_summary_get",
        "repo_git_snapshot_get",
      ]));
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("all semantic tools dispatch through the readonly envelope", async () => {
  await withTempRoot(async root => {
    const config = parseConfig(["--root", root, "--port", "18887"]);
    const context = await createPolicyContext(config);
    const app = createReadonlyApp(context);
    const server = await new Promise<http.Server>((resolve, reject) => {
      const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
      candidate.once("error", reject);
    });
    const calls: Array<[string, Record<string, unknown>]> = [
      ["planloop_context_get", {}],
      ["planloop_runs_list", {}],
      ["planloop_run_get", { run_id: "invalid" }],
      ["planloop_review_packet_get", { run_id: "invalid" }],
      ["planloop_goal_state_get", {}],
      ["planloop_project_state_get", {}],
      ["planloop_implementation_gap_get", {}],
      ["planloop_source_change_summary_get", {}],
    ];
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      for (const [name, args] of calls) {
        const result = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
          method: "POST",
          headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: args } }),
        });
        assert.equal(result.status, 200);
        const body = await result.text();
        const dataLine = body.split(/\r?\n/).find(line => line.startsWith("data:"));
        assert.ok(dataLine, name);
        const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { structuredContent?: Record<string, unknown> } };
        const envelope = payload.result?.structuredContent;
        assert.equal(envelope?.tool, name);
        assert.equal(envelope?.path_scope, "semantic");
        assert.ok(Array.isArray(envelope?.warnings));
        assert.ok(Array.isArray(envelope?.errors));
        assert.equal(envelope?.source, "local_artifact_only");
        assert.equal(envelope?.authority, "NOT_PROVEN");
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("planloop_context_get can carry an explicit request-scoped Cloud PM bootstrap", async () => {
  await withTempRoot(async root => {
    const config = parseConfig(["--root", root, "--port", "18887"]);
    const context = await createPolicyContext(config);
    const bootstrap = {
      kind: "planloop.engineering-intent-pm-bootstrap",
      version: 1,
      intent: { id: "intent-mcp-1", revision: 2, revisionId: "revision-mcp-2", state: "NEEDS_ENGINEERING_READBACK" },
      authority: { executionAuthorized: false },
    };
    const app = createReadonlyApp({ ...context, authoritativePmBootstrap: bootstrap as any });
    const server = await new Promise<http.Server>((resolve, reject) => {
      const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
      candidate.once("error", reject);
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const result = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "planloop_context_get", arguments: { intent_id: "intent-mcp-1", workspace_id: "22222222-2222-4222-8222-222222222222" } } }),
      });
      assert.equal(result.status, 200);
      const line = (await result.text()).split(/\r?\n/).find(value => value.startsWith("data:"));
      assert.ok(line);
      const payload = JSON.parse(line.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { cloud_pm_context?: typeof bootstrap }; warnings?: unknown[] } } };
      assert.equal(payload.result?.structuredContent?.data?.cloud_pm_context?.intent.id, "intent-mcp-1");
      assert.equal(payload.result?.structuredContent?.data?.cloud_pm_context?.authority.executionAuthorized, false);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("semantic provider rejects foreign aliases and non-PlanLoop primary roots", async () => {
  await withTempRoot(async planloopRoot => {
    await withTempRoot(async foreignRoot => {
      const config = parseConfig([
        "--root-map", `planloop=${planloopRoot}`,
        "--root-map", `foreign=${foreignRoot}`,
        "--port", "18887",
      ]);
      const context = await createPolicyContext(config);
      const app = createReadonlyApp(context);
      const server = await new Promise<http.Server>((resolve, reject) => {
        const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
        candidate.once("error", reject);
      });
      try {
        const address = server.address();
        assert.ok(address && typeof address === "object");
        const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
          method: "POST",
          headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "planloop_context_get", arguments: { repository_alias: "foreign" } } }),
        });
        assert.equal(response.status, 200);
        assert.match(await response.text(), /REPOSITORY_ALIAS_NOT_FOUND/);
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  });
});

test("semantic tools resolve the named PlanLoop root when it is not roots[0]", async () => {
  await withTempRoot(async foreignRoot => {
    await withTempRoot(async planloopRoot => {
      const runId = "20260905T120000Z-aabbccdd";
      const componentRoot = await createPlanloopComponentFixture(planloopRoot);
      await fs.mkdir(path.join(componentRoot, ".orchestrator", "runs", runId), { recursive: true });
      await fs.writeFile(path.join(componentRoot, ".orchestrator", "runs", runId, "request.md"), "# Selected PlanLoop root\n", "utf8");
      await fs.mkdir(path.join(foreignRoot, ".orchestrator", "runs", "20260905T120000Z-deadbeef"), { recursive: true });
      await fs.writeFile(path.join(foreignRoot, ".orchestrator", "runs", "20260905T120000Z-deadbeef", "request.md"), "# Foreign root\n", "utf8");

      const config = parseConfig([
        "--root-map", `foreign=${foreignRoot}`,
        "--root-map", `planloop=${planloopRoot}`,
        "--port", "18887",
      ]);
      const context = await createPolicyContext(config);
      const app = createReadonlyApp(context);
      const server = await new Promise<http.Server>((resolve, reject) => {
        const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
        candidate.once("error", reject);
      });
      const call = async (name: string, args: Record<string, unknown>) => {
        const address = server.address();
        assert.ok(address && typeof address === "object");
        const result = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
          method: "POST",
          headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: args } }),
        });
        const body = await result.text();
        const dataLine = body.split(/\r?\n/).find(line => line.startsWith("data:"));
        assert.ok(dataLine, name);
        const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { structuredContent?: Record<string, unknown> } };
        return payload.result?.structuredContent ?? {};
      };

      try {
        const runs = await call("planloop_runs_list", { repository_alias: "planloop" });
        assert.equal(runs.root_label, "PLANLOOP");
        assert.deepEqual(runs.errors, []);
        assert.equal(((runs.data as { runs?: Array<{ run_id?: string }> }).runs ?? [])[0]?.run_id, runId);

        const project = await call("planloop_project_state_get", { repository_alias: "planloop" });
        assert.equal(project.root_label, "PLANLOOP");
        assert.deepEqual(project.errors, []);
        assert.equal((project.data as { state?: string }).state, "PROVEN");

        const gap = await call("planloop_implementation_gap_get", { repository_alias: "planloop" });
        assert.deepEqual(
          ((gap.data as { chain?: Array<{ state?: string }> }).chain ?? []).map(stage => stage.state),
          ["PROVEN", "PROVEN", "PROVEN", "PROVEN", "PROVEN"],
        );

        const goal = await call("planloop_goal_state_get", { repository_alias: "planloop" });
        assert.equal(goal.root_label, "PLANLOOP");
        assert.deepEqual(goal.errors, []);
        assert.equal((goal.data as { state?: string }).state, "NOT_MATERIALIZED");

        const source = await call("planloop_source_change_summary_get", {
          repository_alias: "planloop",
          baseline_head: "HEAD",
          comparison_ref: "HEAD",
        });
        assert.equal(source.root_label, "PLANLOOP");
        assert.deepEqual(source.errors, []);

        const missingAlias = await call("planloop_project_state_get", {});
        assert.equal((missingAlias.errors as Array<{ code?: string }>)[0]?.code, "REPOSITORY_SELECTION_REQUIRED");

        const foreignAlias = await call("planloop_project_state_get", { repository_alias: "foreign" });
        assert.equal((foreignAlias.errors as Array<{ code?: string }>)[0]?.code, "REPOSITORY_ALIAS_NOT_FOUND");
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  });
});

test("semantic provider rejects a sole non-PlanLoop primary alias", async () => {
  await withTempRoot(async root => {
    const config = parseConfig(["--root-map", `idin_pm_branch=${root}`, "--port", "18887"]);
    const context = await createPolicyContext(config);
    const app = createReadonlyApp(context);
    const server = await new Promise<http.Server>((resolve, reject) => {
      const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
      candidate.once("error", reject);
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "planloop_context_get", arguments: {} } }),
      });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /REPOSITORY_CONTEXT_REQUIRED/);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("semantic artifact reads fail closed for symlink, malformed UTF-8, NUL, and oversized files", async () => {
  await withTempRoot(async root => {
    const runId = "20260831T120000Z-deadbeef";
    const runsRoot = path.join(root, ".orchestrator", "runs");
    await fs.mkdir(runsRoot, { recursive: true });
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-semantic-outside-"));
    try {
      await fs.mkdir(path.join(outside, runId), { recursive: true });
      await fs.writeFile(path.join(outside, runId, "request.md"), "# outside\n", "utf8");
      await fs.symlink(path.join(outside, runId), path.join(runsRoot, runId));
      const provider = new LocalArtifactSemanticProvider({ artifactRoot: root });
      assert.equal(await provider.runGet(runId), null);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  await withTempRoot(async root => {
    const runId = "20260831T120000Z-cafebabe";
    const runDir = path.join(root, ".orchestrator", "runs", runId);
    await fs.mkdir(runDir, { recursive: true });
    await fs.writeFile(path.join(runDir, "request.md"), Buffer.from([0xc3, 0x28]));
    await fs.writeFile(path.join(runDir, "execution-prep-handoff.md"), Buffer.from("# ok\n\0", "utf8"));
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root, maxOutputBytes: 1_024 });
    const result = await provider.runGet(runId);
    assert.equal(result?.request_summary, "unavailable");
    assert.equal(result?.boundary_summary, "unavailable");
  });

  await withTempRoot(async root => {
    const runId = "20260831T120000Z-feedface";
    const runDir = path.join(root, ".orchestrator", "runs", runId);
    await fs.mkdir(runDir, { recursive: true });
    await fs.writeFile(path.join(runDir, "request.md"), `# ${"x".repeat(2_000)}\n`, "utf8");
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root, maxOutputBytes: 1_024 });
    const result = await provider.runGet(runId);
    assert.equal(result?.request_summary, "unavailable");
  });
});

test("semantic artifact projections redact absolute paths and authority-looking statuses", async () => {
  await withTempRoot(async root => {
    const runId = "20260831T120000Z-abcdef12";
    const runDir = path.join(root, ".orchestrator", "runs", runId);
    await fs.mkdir(runDir, { recursive: true });
    await fs.writeFile(path.join(runDir, "request.md"), "# /Users/boss/private\n", "utf8");
    await fs.writeFile(path.join(runDir, "codex-plan-review-summary.json"), JSON.stringify({ review_result: "PM_PASS" }), "utf8");
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root });
    const result = await provider.runGet(runId);
    assert.equal(result?.request_summary, "redacted");
    assert.equal(result?.review_result, "evidence-status-redacted");
    assert.equal(result?.source, "local_artifact_only");
    assert.equal(result?.authority, "NOT_PROVEN");
    assert.equal((await provider.context()).authority, "NOT_PROVEN");
  });
});
