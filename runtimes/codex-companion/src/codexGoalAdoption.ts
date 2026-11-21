import { lstat, mkdir, mkdtemp, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { digestProviderGoalReadback, type ProviderGoalReadback } from "@planloop/shared-contracts";
import { resolveVerifiedBundledCodexRuntime } from "./bundledCodexRuntime.js";
import { CodexAppServerProcess, type CodexAppServerTransport } from "./codexAppServerProcess.js";
import { managedCodexAppServerEnvironment } from "./managedCompanionRuntime.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const METADATA_WORKSPACE_PREFIX = "provider-goal-metadata-";

interface CodexGoalMetadata {
  providerGoalId: string;
  providerThreadId: string;
  objective: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("CODEX_GOAL_READBACK_INVALID");
  return value as Record<string, unknown>;
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error("CODEX_GOAL_IDENTITY_INVALID");
  return value;
}

function objectiveText(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || value.trim() !== value) {
    throw new Error("CODEX_GOAL_OBJECTIVE_INVALID");
  }
  return value;
}

async function privateDirectory(input: string | undefined): Promise<string> {
  if (!input || !isAbsolute(input)) throw new Error("CODEX_GOAL_DIRECTORY_UNAVAILABLE");
  const stat = await lstat(input);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || await realpath(input) !== input) {
    throw new Error("CODEX_GOAL_DIRECTORY_UNSAFE");
  }
  return input;
}

async function requireUnloaded(server: CodexAppServerTransport): Promise<void> {
  // Use a fresh server that has never resumed or loaded any thread. Setting
  // an ACTIVE Goal on a loaded thread can immediately start a Codex turn.
  const loaded = await server.request("thread/loaded/list", {});
  if (!Array.isArray(loaded.data) || loaded.data.length !== 0 || loaded.nextCursor != null) {
    throw new Error("CODEX_GOAL_EXPECTED_UNLOADED_SERVER");
  }
}

async function readUnstartedGoal(
  server: CodexAppServerTransport,
  codexHome: string,
  workspaceRoot: string,
  threadId: string,
  objective: string,
): Promise<CodexGoalMetadata & { status: "paused" | "active" }> {
  const { goal: returned } = await server.request("thread/goal/get", { threadId });
  const goal = object(returned);
  const status = goal.status;
  if (goal.threadId !== threadId || goal.objective !== objective || (status !== "paused" && status !== "active")
    || goal.tokensUsed !== 0 || goal.timeUsedSeconds !== 0) throw new Error("CODEX_GOAL_READBACK_MISMATCH");
  const thread = object((await server.request("thread/read", { threadId, includeTurns: true })).thread);
  if (thread.id !== threadId || !Array.isArray(thread.turns) || thread.turns.length !== 0) {
    throw new Error("CODEX_GOAL_EXECUTION_ALREADY_OBSERVED");
  }
  const workspace = await privateDirectory(typeof thread.cwd === "string" ? thread.cwd : undefined);
  if (dirname(workspace) !== workspaceRoot || !basename(workspace).startsWith(METADATA_WORKSPACE_PREFIX)) {
    throw new Error("CODEX_GOAL_METADATA_WORKSPACE_MISMATCH");
  }
  // 0.157.1's public App Server readback does not include the Goal ID.
  // Corroborate it with the corresponding provider-owned SQLite row.
  const state = join(codexHome, "goals_1.sqlite");
  const stat = await lstat(state);
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 || (stat.mode & 0o022) !== 0) {
    throw new Error("CODEX_GOAL_STATE_UNSAFE");
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(state, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT goal_id, objective, status, tokens_used, time_used_seconds, updated_at_ms
      FROM thread_goals WHERE thread_id = ? LIMIT 2
    `).all(threadId);
    const row = rows[0];
    if (rows.length !== 1 || !row || row.objective !== objective || row.status !== status
      || row.tokens_used !== 0 || row.time_used_seconds !== 0 || typeof row.updated_at_ms !== "number"
      || Math.floor(row.updated_at_ms / 1000) !== goal.updatedAt) throw new Error("CODEX_GOAL_STATE_READBACK_MISMATCH");
    const providerGoalId = uuid(row.goal_id);
    if (providerGoalId === threadId) throw new Error("CODEX_GOAL_IDENTITY_INVALID");
    return { providerGoalId, providerThreadId: threadId, objective, status };
  } finally {
    db.close();
  }
}

async function prepareCodexGoalForAdoption(
  objective: string,
  codexHomePath: string,
  workspace: { path: string; created: boolean },
  newServer: (cwd: string) => CodexAppServerProcess,
): Promise<CodexGoalMetadata> {
  const server = newServer(workspace.path);
  await server.start(async () => { await server.readLocalExecutorProcessIdentity(); });
  try {
    if (!workspace.created) {
      await requireUnloaded(server);
      // The bundled app-server records its current sessions as "vscode".
      const existing = await server.request("thread/list", {
        cwd: workspace.path, limit: 2, sourceKinds: ["vscode", "appServer"], useStateDbOnly: true,
      });
      if (!Array.isArray(existing.data) || existing.data.length !== 1 || existing.nextCursor != null) {
        throw new Error("CODEX_GOAL_METADATA_THREAD_NOT_UNIQUE");
      }
      const thread = object(existing.data[0]);
      if (thread.cwd !== workspace.path) throw new Error("CODEX_GOAL_METADATA_WORKSPACE_MISMATCH");
      const threadId = uuid(thread.id);
      const { status: _status, ...observed } = await readUnstartedGoal(server, codexHomePath, dirname(workspace.path), threadId, objective);
      return observed;
    }
    const { thread } = await server.request("thread/start", {
      cwd: workspace.path, sandbox: "read-only", approvalPolicy: "never", ephemeral: false,
    });
    const threadId = uuid(object(thread).id);
    await server.request("thread/goal/set", { threadId, objective, status: "paused" });
    const observed = await readUnstartedGoal(server, codexHomePath, dirname(workspace.path), threadId, objective);
    if (observed.status !== "paused") throw new Error("CODEX_GOAL_PAUSE_NOT_PROVEN");
    return { providerGoalId: observed.providerGoalId, providerThreadId: threadId, objective };
  } finally {
    await server.shutdown();
  }
}

async function goalMetadataWorkspace(workspaceRoot: string, cloudGoalId: unknown) {
  if (cloudGoalId === undefined) {
    return { path: await mkdtemp(join(workspaceRoot, METADATA_WORKSPACE_PREFIX)), created: true };
  }
  const path = join(workspaceRoot, METADATA_WORKSPACE_PREFIX + uuid(cloudGoalId));
  try {
    // Creating the workspace is the one opportunity to start a new metadata
    // thread for this Cloud Goal. Reopens must read the provider's existing
    // thread, even when the first command's response was lost.
    await mkdir(path, { mode: 0o700 });
    return { path, created: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return { path: await privateDirectory(path), created: false };
  }
}

async function observeCodexGoalForAdoption(
  prepared: CodexGoalMetadata,
  codexHomePath: string,
  workspaceRoot: string,
  newServer: (cwd: string) => CodexAppServerProcess,
): Promise<ProviderGoalReadback> {
  const { providerGoalId, providerThreadId, objective } = prepared;
  const server = newServer(workspaceRoot);
  await server.start(async () => { await server.readLocalExecutorProcessIdentity(); });
  try {
    await requireUnloaded(server);
    const initial = await readUnstartedGoal(server, codexHomePath, workspaceRoot, providerThreadId, objective);
    if (initial.providerGoalId !== providerGoalId) throw new Error("CODEX_GOAL_IDENTITY_MISMATCH");
    if (initial.status === "paused") await server.request("thread/goal/set", { threadId: providerThreadId, status: "active" });
    const current = await readUnstartedGoal(server, codexHomePath, workspaceRoot, providerThreadId, objective);
    await requireUnloaded(server);
    if (current.status !== "active" || current.providerGoalId !== providerGoalId) throw new Error("CODEX_GOAL_ACTIVATION_NOT_PROVEN");
    const result = { providerGoalId, providerThreadId, objective, observedState: "ACTIVE" as const, observedAt: new Date().toISOString() };
    return { ...result, providerEvidenceDigest: digestProviderGoalReadback(result) };
  } finally {
    await server.shutdown();
  }
}

/** One-shot Companion command. It accepts only local Goal metadata over stdin. */
export async function runCodexGoalAdoptionCommand(mode: "--prepare-provider-goal" | "--observe-provider-goal"): Promise<void> {
  const codexHomePath = await privateDirectory(process.env.CODEX_HOME);
  const workspaceRoot = await privateDirectory(process.env.PLANLOOP_ISOLATED_WORKSPACE_ROOT);
  const runtimeDirectory = process.env.PLANLOOP_RUNTIME_DIRECTORY;
  if (!runtimeDirectory) throw new Error("CODEX_RUNTIME_DIRECTORY_REQUIRED");
  const { binaryPath } = resolveVerifiedBundledCodexRuntime(runtimeDirectory);
  const chunks: Buffer[] = [];
  let inputSize = 0;
  for await (const chunk of process.stdin) {
    inputSize += chunk.length;
    if (inputSize > 16_384) throw new Error("CODEX_GOAL_REQUEST_TOO_LARGE");
    chunks.push(chunk);
  }
  const input = object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  const objective = objectiveText(input.objective);
  const expectedKeys = mode === "--prepare-provider-goal"
    ? ("cloudGoalId" in input ? ["cloudGoalId", "objective"] : ["objective"])
    : ["objective", "providerGoalId", "providerThreadId"];
  if (Object.keys(input).sort().join(",") !== expectedKeys.join(",")) throw new Error("CODEX_GOAL_REQUEST_INVALID");
  const newServer = (directory: string) => new CodexAppServerProcess({
    binaryPath, cwd: directory, env: managedCodexAppServerEnvironment(codexHomePath),
  });
  const result = mode === "--prepare-provider-goal"
    ? await prepareCodexGoalForAdoption(objective, codexHomePath, await goalMetadataWorkspace(workspaceRoot, input.cloudGoalId), newServer)
    : await observeCodexGoalForAdoption({
      objective, providerGoalId: uuid(input.providerGoalId), providerThreadId: uuid(input.providerThreadId),
    }, codexHomePath, workspaceRoot, newServer);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
