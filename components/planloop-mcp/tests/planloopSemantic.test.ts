import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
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
    assert.equal((await provider.context()).cloud_authoritative, false);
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

test("legacy tools/list exposes all seventeen tools", async () => {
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
      const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { tools?: Array<{ name?: string }> } };
      const names = payload.result?.tools?.map(tool => tool.name).filter((name): name is string => Boolean(name)) ?? [];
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
        "planloop_runs_list",
        "planloop_run_get",
        "planloop_review_packet_get",
        "planloop_goal_state_get",
        "planloop_project_state_get",
        "planloop_implementation_gap_get",
        "planloop_source_change_summary_get",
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
