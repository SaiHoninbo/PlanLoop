import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { projectEngineeringContextMatrix } from "../src/semantic/engineeringContextMatrixProjection.js";
import { LocalArtifactSemanticProvider } from "../src/semantic/localArtifactSemanticProvider.js";
import { createPolicyContext } from "../src/policy.js";

function git(root: string, args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

async function createGitFixture(): Promise<{ root: string; head: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-context-runtime-git-"));
  await fs.writeFile(path.join(root, "README.md"), "baseline\n", "utf8");
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.name", "PlanLoop Test"]);
  git(root, ["config", "user.email", "test@example.invalid"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "baseline"]);
  return { root, head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim() };
}

function provider(root: string): LocalArtifactSemanticProvider {
  return new LocalArtifactSemanticProvider({
    artifactRoot: root,
    repositoryRoot: root,
    rootLabel: "PLANLOOP",
  });
}

test("runtime observation projects a restricted local capability without authorization", async () => {
  const fixture = await createGitFixture();
  try {
    const matrix = await projectEngineeringContextMatrix(provider(fixture.root), {
      runtime: { mcpReachable: true, localEngineeringServiceAvailable: true },
    });
    assert.equal(matrix.runtimeCapability.status, "PROVEN");
    assert.equal(matrix.runtimeCapability.value, "RESTRICTED");
    assert.deepEqual(matrix.runtimeCapability.details, {
      desktopInstalled: null,
      desktopRunning: null,
      mcpReachable: true,
      providerChatBound: null,
      localEngineeringServiceAvailable: true,
    });
    assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    assert.equal(matrix.authoritySummary.value?.runtime, "NOT_PROVEN");
    assert.equal(matrix.continuationDecision, "NOT_PROVEN");
    assert.equal(JSON.stringify(matrix).includes(fixture.root), false);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test("explicitly disconnected runtime remains non-authorizing", async () => {
  const fixture = await createGitFixture();
  try {
    const matrix = await projectEngineeringContextMatrix(provider(fixture.root), { runtime: { mcpReachable: false } });
    assert.equal(matrix.runtimeCapability.status, "PROVEN");
    assert.equal(matrix.runtimeCapability.value, "DISCONNECTED");
    assert.equal(matrix.runtimeCapability.details?.mcpReachable, false);
    assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    assert.equal(matrix.authoritySummary.status, "NOT_PROVEN");
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test("planloop_context_get reports restricted MCP reachability while preserving the readonly envelope", async () => {
  const fixture = await createGitFixture();
  const config = parseConfig(["--root-map", `planloop=${fixture.root}`, "--port", "18887"]);
  const context = await createPolicyContext(config);
  const app = createReadonlyApp(context);
  const server = await new Promise<import("node:http").Server>((resolve, reject) => {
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
    const payload = JSON.parse(dataLine.slice("data:".length).trim()) as { result?: { structuredContent?: { data?: { engineering_context_matrix?: { runtimeCapability?: { status?: string; value?: string; details?: { mcpReachable?: boolean } }; projectionAuthority?: { canGrantExecution?: boolean } } } } } };
    const matrix = payload.result?.structuredContent?.data?.engineering_context_matrix;
    assert.equal(matrix?.runtimeCapability?.status, "PROVEN");
    assert.equal(matrix?.runtimeCapability?.value, "RESTRICTED");
    assert.equal(matrix?.runtimeCapability?.details?.mcpReachable, true);
    assert.equal(matrix?.projectionAuthority?.canGrantExecution, false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
