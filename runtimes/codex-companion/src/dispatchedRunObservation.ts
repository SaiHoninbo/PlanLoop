import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { computePayloadDigest, type DispatchedRunReconciliationReadbackV1 } from "@planloop/shared-contracts";
import { CandidateBytesEscrowSinkV1 } from "./candidateBytesEscrowSinkV1.js";
import { FileExecutionRunRecoveryStoreV1, type ExecutionRunRecoveryRecordV1 } from "./executionRunRecoveryStore.js";
import { GitIsolatedWorkspaceProvider, managedRunWorktreeBranch } from "./isolatedWorkspace.js";
import { verifyLocalWriterProcessGroupStoppedV1 } from "./localProcessRecoverySafety.js";

const execGit = promisify(execFile);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const EMPTY_STATUS = createHash("sha256").update("").digest("hex");
const MAX_ROLLOUT_BYTES = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_READBACK_AGE_MS = 60_000;

export interface DispatchedRunObservationPaths {
  canonicalRepositoryPath: string;
  isolatedWorkspaceRoot: string;
  codexHomePath: string;
  candidateBytesRoot: string;
}

function fail(code: string): never {
  throw new Error(`COMPANION_DISPATCHED_RUN_${code}`);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertReviewReadback(
  value: unknown,
  now: number,
): asserts value is DispatchedRunReconciliationReadbackV1 {
  if (!record(value) || value.contractVersion !== 1
    || value.messageType !== "execution.run.dispatched-reconciliation.readback"
    || value.executionAuthority !== false || typeof value.executionRunId !== "string"
    || !UUID.test(value.executionRunId) || !record(value.custody) || typeof value.observedAt !== "string") {
    fail("READBACK_INVALID");
  }
  const observedAt = Date.parse(value.observedAt);
  if (!Number.isFinite(now) || !Number.isFinite(observedAt) || observedAt > now || now - observedAt > MAX_READBACK_AGE_MS) {
    fail("READBACK_STALE");
  }
}

function assertCheckpointBinding(
  saved: ExecutionRunRecoveryRecordV1,
  cloud: DispatchedRunReconciliationReadbackV1,
): void {
  const id = saved.identity;
  const proof = saved.pendingTerminalProof;
  if (id.jobId !== cloud.jobId || id.executionRunId !== cloud.executionRunId || id.leaseId !== cloud.leaseId
    || id.goalId !== cloud.goalId || id.goalVersionId !== cloud.goalVersionId || id.repositoryId !== cloud.repositoryId
    || id.repositoryBindingId !== cloud.repositoryBindingId || id.sessionId !== cloud.sessionId || id.deviceId !== cloud.deviceId
    || id.authorityRevision !== cloud.authorityRevision || id.leaseEpoch !== cloud.leaseEpoch
    || id.fencingToken !== cloud.leaseFencingToken || id.expectedHead !== cloud.expectedHead || id.scopeDigest !== cloud.scopeDigest
    || id.requestedPaths.length !== 1 || id.requestedPaths[0] !== cloud.approvedRelativePath
    || id.allowedPathsDigest !== computePayloadDigest([cloud.approvedRelativePath])) {
    fail("BINDING_MISMATCH");
  }
  const custody = cloud.custody;
  const fenced = custody.status === "FENCED" && typeof custody.recoveryId === "string" && UUID.test(custody.recoveryId)
    && Number.isSafeInteger(custody.currentEpoch) && custody.currentEpoch > id.leaseEpoch
    && Number.isSafeInteger(custody.currentFencingToken) && custody.currentFencingToken > id.fencingToken;
  const fenceRequired = custody.status === "FENCE_REQUIRED" && custody.recoveryId === null
    && custody.currentEpoch === id.leaseEpoch && custody.currentFencingToken === id.fencingToken;
  if (!fenced && !fenceRequired) fail("CUSTODY_UNPROVEN");

  if (saved.phase !== "TURN_FINISHED_AWAITING_CLOUD" || !saved.threadId || !UUID.test(saved.threadId)
    || !saved.turnId || !UUID.test(saved.turnId) || !saved.localProcess
    || !proof || proof.threadId !== saved.threadId || proof.turnId !== saved.turnId || proof.status !== "completed"
    || proof.candidateContentDigest !== null || proof.testSummary !== null || proof.buildSummary !== null
    || proof.terminalEvidence.changedPaths.length !== 0 || proof.terminalEvidence.canonicalHead !== id.expectedHead
    || proof.terminalEvidence.workspaceObservation.worktreeState !== "CLEAN"
    || proof.terminalEvidence.workspaceObservation.indexState !== "EMPTY"
    || proof.terminalEvidence.workspaceObservation.branchRef !== saved.workspace.branchRef
    || proof.terminalEvidence.workspaceObservation.currentHead !== id.expectedHead
    || proof.terminalEvidence.workspaceObservation.worktreeStatusDigest !== EMPTY_STATUS
    || saved.workspace.currentStatusDigest !== EMPTY_STATUS || saved.workspace.baselineStatusDigest !== EMPTY_STATUS
    || saved.workspace.currentHead !== id.expectedHead || saved.workspace.baselineHead !== id.expectedHead
    || saved.workspace.branchRef !== managedRunWorktreeBranch(id.executionRunId)) {
    fail("TERMINAL_CHECKPOINT_UNPROVEN");
  }
}

async function readBoundedFile(path: string, maxBytes: number): Promise<Buffer> {
  if (await realpath(path) !== path) fail("SOURCE_FILE_UNSAFE");
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes) fail("SOURCE_FILE_UNSAFE");
    const bytes = Buffer.alloc(info.size);
    const read = await file.read(bytes, 0, bytes.byteLength, 0);
    const after = await file.stat();
    if (read.bytesRead !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
      fail("SOURCE_FILE_CHANGED");
    }
    return bytes;
  } finally {
    await file.close();
  }
}

/** Locate the saved thread around its recorded process start, across local date boundaries. */
async function readRollout(home: string, threadId: string, startedAt: string): Promise<Buffer> {
  const paths: string[] = [];
  const time = Date.parse(startedAt);
  for (const day of [-1, 0, 1]) {
    const directory = join(home, "sessions", ...new Date(time + day * 86_400_000).toISOString().slice(0, 10).split("-"));
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith("rollout-") && entry.name.endsWith(`-${threadId}.jsonl`)) {
          paths.push(join(directory, entry.name));
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (paths.length !== 1) fail("ROLLOUT_IDENTITY_UNPROVEN");
  return readBoundedFile(paths[0]!, MAX_ROLLOUT_BYTES);
}

/** Check the recorded Codex 0.157.1 turn which failed at code-mode process startup. */
export function readFailedToolAttempts(bytes: Buffer, workspacePath: string, threadId: string, turnId: string): number {
  const pending = new Set<string>();
  const completed = new Set<string>();
  let sawSession = false;
  let sawWorldState = false;
  let started = false;
  let finished = false;
  for (const line of bytes.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    const row: unknown = JSON.parse(line);
    if (!record(row) || !record(row.payload)) fail("ROLLOUT_MALFORMED");
    const payload = row.payload;
    if (row.type === "session_meta") {
      if (sawSession || started || payload.id !== threadId || payload.cwd !== workspacePath || payload.cli_version !== "0.157.1") {
        fail("ROLLOUT_SESSION_MISMATCH");
      }
      sawSession = true;
    } else if (row.type === "event_msg") {
      if (payload.type === "task_started") {
        if (!sawSession || started || payload.turn_id !== turnId) fail("ROLLOUT_TURN_MISMATCH");
        started = true;
      } else if (payload.type === "task_complete") {
        if (!started || finished || payload.turn_id !== turnId || pending.size > 0 || completed.size === 0) fail("ROLLOUT_TURN_MISMATCH");
        finished = true;
      } else if (payload.type === "item_completed") {
        if (!started || finished || payload.thread_id !== threadId || payload.turn_id !== turnId
          || !record(payload.item) || !["UserMessage", "AgentMessage", "Reasoning"].includes(String(payload.item.type))) {
          fail("ROLLOUT_ACTION_UNPROVEN");
        }
      } else if (payload.type !== "token_count") {
        fail("ROLLOUT_ACTION_UNPROVEN");
      }
    } else if (row.type === "response_item") {
      if (payload.type === "reasoning"
        || (payload.type === "message" && ["user", "assistant", "developer", "system"].includes(String(payload.role)))) continue;
      const id = payload.call_id;
      if (!started || finished || typeof id !== "string" || !id || id.length > 256) fail("ROLLOUT_ACTION_UNPROVEN");
      if (payload.type === "custom_tool_call") {
        if (payload.name !== "exec" || pending.has(id) || completed.has(id)) fail("ROLLOUT_ACTION_UNPROVEN");
        pending.add(id);
      } else if (payload.type === "custom_tool_call_output" && pending.has(id)
        && typeof payload.output === "string"
        && /^failed to spawn code-mode host \/[^\r\n]+\/codex-code-mode-host: No such file or directory \(os error 2\)\s*$/u.test(payload.output)) {
        pending.delete(id);
        completed.add(id);
      } else {
        fail("ROLLOUT_ACTION_UNPROVEN");
      }
    } else if (row.type === "world_state") {
      // The saved CLI records its initial environment before tool traffic.
      if (!started || finished || sawWorldState || pending.size > 0 || completed.size > 0
        || payload.full !== true || !record(payload.state)) fail("ROLLOUT_ACTION_UNPROVEN");
      sawWorldState = true;
    } else if (row.type === "token_usage_record") {
      if (!started || finished || payload.thread_id !== threadId || payload.turn_id !== turnId
        || !record(payload.usage)) fail("ROLLOUT_TURN_MISMATCH");
    } else if (row.type !== "turn_context" || payload.turn_id !== turnId || finished) {
      fail("ROLLOUT_ACTION_UNPROVEN");
    }
  }
  if (!finished) fail("ROLLOUT_TURN_INCOMPLETE");
  return completed.size;
}

async function git(args: readonly string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  if (!cwd) fail("WORKTREE_PATH_REQUIRED");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return execGit("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], { cwd, env, timeout: 8_000, maxBuffer: MAX_FILE_BYTES });
}

async function assertUnchangedWorktree(
  provider: GitIsolatedWorkspaceProvider,
  saved: ExecutionRunRecoveryRecordV1,
  approvedRelativePath: string,
): Promise<void> {
  const { workspace, identity, pendingTerminalProof } = saved;
  const expected = pendingTerminalProof?.terminalEvidence.workspaceObservation.workspaceIdentity;
  const actual = await provider.readWorkspaceIdentity(workspace.workspacePath);
  if (!expected || actual.pathDigest !== workspace.workspacePathDigest || actual.pathDigest !== expected.pathDigest
    || actual.device !== workspace.filesystemDeviceId || actual.device !== expected.device
    || actual.inode !== workspace.filesystemInode || actual.inode !== expected.inode
    || await provider.readHead(workspace.workspacePath) !== identity.expectedHead
    || await provider.readBranch(workspace.workspacePath) !== workspace.branchRef) fail("WORKTREE_DRIFT");
  const cwd = workspace.workspacePath;
  const [status, index, flags] = await Promise.all([
    git(["status", "--porcelain=v1", "--untracked-files=all", "--ignored=matching", "-z"], cwd),
    provider.readIndexState(cwd),
    git(["ls-files", "-v", "-z"], cwd),
  ]);
  if (status.stdout !== "" || index !== "EMPTY" || flags.stdout.split("\0").some(flag => flag !== "" && !flag.startsWith("H "))) {
    fail("WORKTREE_CHANGES_PRESENT");
  }
  const filePath = resolve(cwd, approvedRelativePath);
  if (isAbsolute(approvedRelativePath) || !filePath.startsWith(cwd + "/") || approvedRelativePath.split("/").includes("..")
    || !flags.stdout.split("\0").includes("H " + approvedRelativePath)) fail("APPROVED_FILE_UNPROVEN");
  const [working, baseline] = await Promise.all([
    readBoundedFile(filePath, MAX_FILE_BYTES),
    execGit("git", ["--no-optional-locks", "--no-replace-objects", "show", `${identity.expectedHead}:${approvedRelativePath}`],
      { cwd, env: { PATH: process.env.PATH }, encoding: "buffer", timeout: 8_000, maxBuffer: MAX_FILE_BYTES }),
  ]);
  if (!working.equals(baseline.stdout)) fail("APPROVED_FILE_CHANGED");
}

/** Produce a review-only observation from a Cloud readback and the retained local Run. */
export async function observeDispatchedRun(
  value: unknown,
  paths: DispatchedRunObservationPaths,
  now = Date.now(),
) {
  assertReviewReadback(value, now);
  if (Object.values(paths).some(path => !isAbsolute(path) || path.includes("\0"))) fail("PATH_REQUIRED");
  const [repository, workspaces, home, escrow] = await Promise.all([
    realpath(paths.canonicalRepositoryPath), realpath(paths.isolatedWorkspaceRoot),
    realpath(paths.codexHomePath), realpath(paths.candidateBytesRoot),
  ]);
  const store = new FileExecutionRunRecoveryStoreV1(join(home, "planloop-execution-recovery-v1"));
  const unlock = await store.acquireWriterLock(value.executionRunId);
  try {
    const saved = await store.read(value.executionRunId);
    if (!saved || !saved.threadId || !saved.turnId || !saved.localProcess
      || saved.workspace.canonicalRepositoryPath !== repository) fail("CHECKPOINT_UNPROVEN");
    assertCheckpointBinding(saved, value);
    if (await verifyLocalWriterProcessGroupStoppedV1(saved) !== "SAFE_TO_RESUME") fail("LOCAL_WRITER_UNPROVEN");
    const provider = new GitIsolatedWorkspaceProvider(repository, workspaces, git);
    await provider.resumeNamed(saved.workspace.workspacePath, saved.identity.expectedHead, saved.workspace.branchRef);
    await assertUnchangedWorktree(provider, saved, value.approvedRelativePath);
    const rollout = await readRollout(home, saved.threadId, saved.localProcess.observedAt);
    const toolAttempts = readFailedToolAttempts(rollout, saved.workspace.workspacePath, saved.threadId, saved.turnId);
    if (await new CandidateBytesEscrowSinkV1(escrow).hasRetainedCandidateForRun(saved.identity.jobId, saved.identity.executionRunId)) {
      fail("CANDIDATE_PRESENT");
    }
    if ((await store.read(value.executionRunId))?.recordDigest !== saved.recordDigest) fail("CHECKPOINT_CHANGED");
    if (await provider.readHead(saved.workspace.workspacePath) !== saved.identity.expectedHead
      || await provider.readWorktreeStatusDigest(saved.workspace.workspacePath) !== EMPTY_STATUS) fail("WORKTREE_DRIFT");
    return {
      contractVersion: 1,
      messageType: "execution.run.dispatched-reconciliation.observation",
      jobId: value.jobId,
      executionRunId: value.executionRunId,
      leaseId: value.leaseId,
      approvedRelativePath: value.approvedRelativePath,
      expectedHead: value.expectedHead,
      scopeDigest: value.scopeDigest,
      threadId: saved.threadId,
      turnId: saved.turnId,
      checkpointDigest: saved.recordDigest,
      rolloutDigest: createHash("sha256").update(rollout).digest("hex"),
      toolAttempts,
      localOutcome: "NO_SOURCE_CHANGES_OBSERVED",
      custody: {
        status: value.custody.status,
        currentEpoch: value.custody.currentEpoch,
        currentFencingToken: value.custody.currentFencingToken,
        recoveryId: value.custody.recoveryId,
      },
      executionAuthority: false,
    } as const;
  } finally {
    await unlock();
  }
}

export async function runDispatchedRunObservationCommand(): Promise<void> {
  const canonicalRepositoryPath = process.env.PLANLOOP_CANONICAL_REPOSITORY_PATH;
  const isolatedWorkspaceRoot = process.env.PLANLOOP_ISOLATED_WORKSPACE_ROOT;
  const codexHomePath = process.env.CODEX_HOME;
  const candidateBytesRoot = process.env.PLANLOOP_CANDIDATE_BYTES_ROOT;
  if (!canonicalRepositoryPath || !isolatedWorkspaceRoot || !codexHomePath || !candidateBytesRoot) fail("PATH_REQUIRED");
  let body = "";
  for await (const bytes of process.stdin) {
    body += String(bytes);
    if (Buffer.byteLength(body) > 8192) fail("READBACK_INVALID");
  }
  const observation = await observeDispatchedRun(JSON.parse(body), {
    canonicalRepositoryPath, isolatedWorkspaceRoot, codexHomePath, candidateBytesRoot,
  });
  process.stdout.write(JSON.stringify(observation) + "\n");
}
