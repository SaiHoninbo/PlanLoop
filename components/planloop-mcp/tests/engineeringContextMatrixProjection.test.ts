import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AuthoritativeGoalRepoBindingReadback } from "@planloop/shared-contracts";
import { parseEngineeringContextMatrix } from "@planloop/shared-contracts";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { projectEngineeringContextMatrix } from "../src/semantic/engineeringContextMatrixProjection.js";
import { LocalArtifactSemanticProvider } from "../src/semantic/localArtifactSemanticProvider.js";
import { createPolicyContext } from "../src/policy.js";
import { FROZEN_TOOL_NAMES } from "../src/toolSurface.js";

async function withTempDirectory<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-context-matrix-"));
  try {
    return await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function git(root: string, args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

function gitOutput(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

async function createGitFixture(): Promise<{ root: string; head: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-context-matrix-git-"));
  await fs.mkdir(path.join(root, "components", "planloop-mcp"), { recursive: true });
  await fs.writeFile(path.join(root, "README.md"), "baseline\n", "utf8");
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.name", "PlanLoop Test"]);
  git(root, ["config", "user.email", "test@example.invalid"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "baseline"]);
  await fs.writeFile(path.join(root, "README.md"), "dirty-but-fresh\n", "utf8");
  return { root, head: gitOutput(root, ["rev-parse", "HEAD"]) };
}

function readback(): AuthoritativeGoalRepoBindingReadback {
  return {
    authority: "CLOUD_AUTHORITATIVE",
    source: "cloud_control_plane",
    goal: {
      goalId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      organizationId: "33333333-3333-4333-8333-333333333333",
      codexGoalId: "codex-goal-1",
      planloopDisposition: null,
      providerState: "ACTIVE",
    },
    goalVersion: {
      goalVersionId: "44444444-4444-4444-8444-444444444444",
      goalVersion: 3,
      contractDigest: "a".repeat(64),
      contractSchemaVersion: 1,
    },
    binding: {
      bindingId: "55555555-5555-4555-8555-555555555555",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sessionId: "77777777-7777-4777-8777-777777777777",
      goalId: "11111111-1111-4111-8111-111111111111",
      goalVersionId: "44444444-4444-4444-8444-444444444444",
      goalVersion: 3,
      legacyActiveGoalRef: "codex-goal-1",
      repositoryId: "66666666-6666-4666-8666-666666666666",
      canonicalRemoteIdentity: "https://github.com/example/planloop",
      branch: "main",
      inheritedHead: "f".repeat(40),
      inheritedStatusDigest: "b".repeat(64),
      authorityRevision: 7,
      boundAt: "2026-09-14T03:00:00.000Z",
    },
  };
}

test("projects fresh dirty Git visibility without manufacturing authority or stale state", async () => {
  const fixture = await createGitFixture();
  try {
    const provider = new LocalArtifactSemanticProvider({
      artifactRoot: path.join(fixture.root, "components", "planloop-mcp"),
      repositoryRoot: fixture.root,
      rootLabel: "PLANLOOP",
    });
    const matrix = await projectEngineeringContextMatrix(provider);
    assert.equal(matrix.engineeringVisibility.status, "PROVEN");
    assert.equal(matrix.engineeringVisibility.value, "FRESH_READ");
    assert.equal(matrix.environmentBinding.value?.branch, "main");
    assert.equal(matrix.environmentBinding.value?.head, fixture.head);
    assert.equal(matrix.claimCeiling, "PARTIAL_REPO_EVIDENCE");
    assert.equal(matrix.consistency, "NOT_PROVEN");
    assert.equal(matrix.authoritySummary.value?.pm, "NOT_PROVEN");
    assert.equal(matrix.authoritySummary.value?.writer, "NOT_PROVEN");
    assert.equal(matrix.continuationDecision, "NOT_PROVEN");
    assert.equal(matrix.pmAcceptance.status, "NOT_PROVEN");
    assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    assert.doesNotThrow(() => parseEngineeringContextMatrix(matrix));
    assert.equal(JSON.stringify(matrix).includes(fixture.root), false);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test("missing GoalRepoBinding remains NOT_PROVEN while an authoritative readback only proves identity", async () => {
  const fixture = await createGitFixture();
  try {
    const withoutBinding = new LocalArtifactSemanticProvider({
      artifactRoot: path.join(fixture.root, "components", "planloop-mcp"),
      repositoryRoot: fixture.root,
      rootLabel: "PLANLOOP",
    });
    const missing = await projectEngineeringContextMatrix(withoutBinding);
    assert.equal(missing.workIdentity.status, "NOT_PROVEN");
    assert.equal(missing.workIdentity.value, null);
    assert.equal(missing.consistency, "NOT_PROVEN");

    const withReadback = new LocalArtifactSemanticProvider({
      artifactRoot: path.join(fixture.root, "components", "planloop-mcp"),
      repositoryRoot: fixture.root,
      rootLabel: "PLANLOOP",
      authoritativeGoalReadback: readback(),
    });
    const projected = await projectEngineeringContextMatrix(withReadback);
    assert.equal(projected.workIdentity.status, "PROVEN");
    assert.equal(projected.workIdentity.value?.goalId, "11111111-1111-4111-8111-111111111111");
    assert.equal(projected.workIdentity.value?.repositoryBindingId, "55555555-5555-4555-8555-555555555555");
    assert.equal(projected.authoritySummary.status, "NOT_PROVEN");
    assert.equal(projected.authoritySummary.value?.runtime, "NOT_PROVEN");
    assert.equal(projected.projectionAuthority.canGrantExecution, false);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test("planloop_context_get carries the matrix while preserving the frozen readonly surface", async () => {
  const fixture = await createGitFixture();
  const config = parseConfig(["--root-map", `planloop=${fixture.root}`, "--port", "18887"]);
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
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "planloop_context_get", arguments: { repository_alias: "planloop" } } }),
    });
    assert.equal(response.status, 200);
    const dataLine = (await response.text()).split(/\r?\n/).find(line => line.startsWith("data:"));
    assert.ok(dataLine);
    const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { engineering_context_matrix?: Record<string, unknown> } } } };
    const matrix = payload.result?.structuredContent?.data?.engineering_context_matrix;
    assert.ok(matrix);
    assert.equal((matrix.projectionAuthority as { canGrantExecution?: boolean }).canGrantExecution, false);
    assert.equal((matrix.continuationDecision as string), "NOT_PROVEN");
    assert.equal(JSON.stringify(matrix).includes(fixture.root), false);
    assert.ok(FROZEN_TOOL_NAMES.length > 0);
    assert.equal((FROZEN_TOOL_NAMES as readonly string[]).includes("engineering_context_matrix_get"), false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test("non-Git roots fail closed to unavailable matrix without breaking projection callers", async () => {
  await withTempDirectory(async root => {
    const provider = new LocalArtifactSemanticProvider({ artifactRoot: root, rootLabel: "PLANLOOP" });
    const matrix = await projectEngineeringContextMatrix(provider);
    assert.equal(matrix.engineeringVisibility.status, "UNAVAILABLE");
    assert.equal(matrix.engineeringVisibility.value, "UNAVAILABLE");
    assert.equal(matrix.workIdentity.status, "NOT_PROVEN");
    assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    assert.equal(JSON.stringify(matrix).includes(root), false);
  });
});
