import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AuthoritativeGoalRepoBindingReadback, WorktreeIdentityProjection } from "@planloop/shared-contracts";
import { parseEngineeringContextMatrix } from "@planloop/shared-contracts";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { LocalArtifactSemanticProvider } from "../src/semantic/localArtifactSemanticProvider.js";
import { projectEngineeringContextMatrix } from "../src/semantic/engineeringContextMatrixProjection.js";
import { registerPlanloopSemanticTools } from "../src/tools/planloopSemantic.js";
import { FROZEN_TOOL_NAMES } from "../src/toolSurface.js";

const GOAL_ID = "11111111-1111-4111-8111-111111111111";
const GOAL_VERSION_ID = "44444444-4444-4444-8444-444444444444";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const REPOSITORY_ID = "66666666-6666-4666-8666-666666666666";
const BINDING_ID = "55555555-5555-4555-8555-555555555555";
const SESSION_ID = "77777777-7777-4777-8777-777777777777";
const INTENT_ID = "intent-binding-1";

function git(root: string, args: string[]): void { execFileSync("git", args, { cwd: root, stdio: "ignore" }); }
function gitOutput(root: string, args: string[]): string { return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim(); }

async function fixture(): Promise<{ root: string; head: string; cleanup: () => Promise<void> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-matrix-binding-"));
  await fs.mkdir(path.join(root, "components", "planloop-mcp"), { recursive: true });
  await fs.writeFile(path.join(root, "README.md"), "baseline\n", "utf8");
  git(root, ["init", "-q", "-b", "main"]); git(root, ["config", "user.name", "PlanLoop Test"]); git(root, ["config", "user.email", "test@example.invalid"]); git(root, ["add", "."]); git(root, ["commit", "-qm", "baseline"]);
  await fs.writeFile(path.join(root, "README.md"), "foreign dirty bytes\n", "utf8");
  return { root, head: gitOutput(root, ["rev-parse", "HEAD"]), cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}

async function identity(root: string): Promise<WorktreeIdentityProjection> {
  const resolved = await fs.realpath(root); const stat = await fs.stat(resolved);
  return { status: "PROVEN", pathDigest: createHash("sha256").update(resolved).digest("hex"), device: String(stat.dev), inode: String(stat.ino) };
}

function readback(head: string, overrides: Partial<AuthoritativeGoalRepoBindingReadback["binding"]> = {}): AuthoritativeGoalRepoBindingReadback {
  return {
    authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane",
    goal: { goalId: GOAL_ID, workspaceId: WORKSPACE_ID, organizationId: "33333333-3333-4333-8333-333333333333", codexGoalId: "codex-goal", planloopDisposition: null, providerState: "ACTIVE" },
    goalVersion: { goalVersionId: GOAL_VERSION_ID, goalVersion: 1, contractDigest: "a".repeat(64), contractSchemaVersion: 1 },
    binding: { bindingId: BINDING_ID, workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, goalId: GOAL_ID, goalVersionId: GOAL_VERSION_ID, goalVersion: 1, legacyActiveGoalRef: "codex-goal", repositoryId: REPOSITORY_ID, canonicalRemoteIdentity: "https://example.invalid/planloop", branch: "main", inheritedHead: head, inheritedStatusDigest: "b".repeat(64), authorityRevision: 7, boundAt: "2026-09-14T00:00:00.000Z", ...overrides },
  };
}

function provider(root: string, binding: AuthoritativeGoalRepoBindingReadback): LocalArtifactSemanticProvider {
  return new LocalArtifactSemanticProvider({ repositoryRoot: root, artifactRoot: path.join(root, "components", "planloop-mcp"), rootLabel: "PLANLOOP", authoritativeGoalReadback: binding });
}

test("exact Goal, repository, branch, HEAD, and independently attested worktree project PROVEN", async () => {
  const run = await fixture();
  try {
    const worktree = await identity(run.root); const binding = readback(run.head);
    const matrix = await projectEngineeringContextMatrix(provider(run.root, binding), { goalWorktreeBinding: { readback: binding, repositoryId: REPOSITORY_ID, boundWorktreeIdentity: worktree, freshness: "FRESH", provenance: "COMPOSED" } });
    assert.equal(matrix.repositoryReality.observationCoherence, "COHERENT"); assert.equal(matrix.repositoryReality.worktreeIdentity, "PROVEN"); assert.equal(matrix.repositoryReality.goalWorktreeBinding, "PROVEN"); assert.equal(matrix.projectionAuthority.canGrantExecution, false); assert.doesNotThrow(() => parseEngineeringContextMatrix(matrix)); assert.equal(JSON.stringify(matrix).includes(run.root), false);
  } finally { await run.cleanup(); }
});

test("valid authoritative identities without bound worktree attestation remain PARTIAL", async () => {
  const run = await fixture();
  try {
    const binding = readback(run.head); const matrix = await projectEngineeringContextMatrix(provider(run.root, binding), { goalWorktreeBinding: { readback: binding, repositoryId: REPOSITORY_ID, freshness: "FRESH", provenance: "COMPOSED" } });
    assert.equal(matrix.repositoryReality.worktreeIdentity, "PROVEN"); assert.equal(matrix.repositoryReality.goalWorktreeBinding, "PARTIAL"); assert.equal(matrix.projectionAuthority.canGrantExecution, false);
  } finally { await run.cleanup(); }
});

test("missing, stale, and mismatched binding evidence fail closed", async () => {
  const run = await fixture();
  try {
    const worktree = await identity(run.root); const baseline = await projectEngineeringContextMatrix(provider(run.root, readback(run.head))); assert.equal(baseline.repositoryReality.goalWorktreeBinding, "NOT_PROVEN");
    const staleBinding = readback(run.head); const stale = await projectEngineeringContextMatrix(provider(run.root, staleBinding), { goalWorktreeBinding: { readback: staleBinding, repositoryId: REPOSITORY_ID, boundWorktreeIdentity: worktree, freshness: "STALE", provenance: "COMPOSED" } }); assert.equal(stale.repositoryReality.goalWorktreeBinding, "NOT_PROVEN");
    const cases = [
      { binding: readback(run.head, { branch: "release" }), repositoryId: REPOSITORY_ID, boundWorktreeIdentity: worktree },
      { binding: readback("e".repeat(40)), repositoryId: REPOSITORY_ID, boundWorktreeIdentity: worktree },
      { binding: readback(run.head), repositoryId: "99999999-9999-4999-8999-999999999999", boundWorktreeIdentity: worktree },
      { binding: readback(run.head), repositoryId: REPOSITORY_ID, boundWorktreeIdentity: { ...worktree, inode: "different" } },
    ];
    for (const current of cases) {
      const matrix = await projectEngineeringContextMatrix(provider(run.root, current.binding), { goalWorktreeBinding: { readback: current.binding, repositoryId: current.repositoryId, boundWorktreeIdentity: current.boundWorktreeIdentity, freshness: "FRESH", provenance: "COMPOSED" } });
      assert.equal(matrix.repositoryReality.goalWorktreeBinding, "NOT_PROVEN"); assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    }
  } finally { await run.cleanup(); }
});

test("explicit PM context consumes correlated binding without changing the frozen tool surface", async () => {
  const run = await fixture();
  try {
    const config = parseConfig(["--root-map", `planloop=${run.root}`, "--port", "18887"]); const base = await createPolicyContext(config);
    const context = { ...base, authority: { sessionId: SESSION_ID, workspaceId: WORKSPACE_ID, deviceId: "88888888-8888-4888-8888-888888888888", repositoryId: REPOSITORY_ID }, authoritativePmBootstrap: { intent: { id: INTENT_ID }, goal: { id: GOAL_ID, authority: "CLOUD_AUTHORITATIVE" } }, authoritativeGoalReadback: readback(run.head) } as any;
    const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>(); registerPlanloopSemanticTools({ registerTool(name: string, _definition: unknown, handler: (args: Record<string, unknown>) => Promise<unknown>) { handlers.set(name, handler); } } as never, context);
    const response = await handlers.get("planloop_context_get")!({ intent_id: INTENT_ID, workspace_id: WORKSPACE_ID }) as { structuredContent?: any }; const matrix = response.structuredContent?.data?.engineering_context_matrix;
    assert.equal(matrix.repositoryReality.goalWorktreeBinding, "PARTIAL"); assert.equal(matrix.projectionAuthority.canGrantExecution, false); assert.equal(handlers.get("engineering_context_matrix_get"), undefined); assert.ok([...handlers.keys()].every(name => (FROZEN_TOOL_NAMES as readonly string[]).includes(name)));
  } finally { await run.cleanup(); }
});
