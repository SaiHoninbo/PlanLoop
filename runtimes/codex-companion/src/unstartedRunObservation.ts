import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { unstartedExecutionRunObservationDigestV1 } from "@planloop/shared-contracts";
import { FileExecutionRunRecoveryStoreV1 } from "./executionRunRecoveryStore.js";
import { managedRunWorktreeBranch } from "./isolatedWorkspace.js";

const git = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export async function observeUnstartedRun(
  value: unknown,
  repositoryPath: string,
  codexHomePath: string,
): Promise<{ companionObservationDigest: string }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("COMPANION_UNSTARTED_RUN_INPUT_INVALID");
  const { jobId, executionRunId, predecessorLeaseId, goalId, head } = value as Record<string, unknown>;
  if (Object.keys(value).length !== 5 || typeof head !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(head)
    || typeof jobId !== "string" || typeof executionRunId !== "string" || typeof predecessorLeaseId !== "string" || typeof goalId !== "string"
    || [jobId, executionRunId, predecessorLeaseId, goalId].some(id => !UUID.test(id))
    || !isAbsolute(repositoryPath) || !isAbsolute(codexHomePath)) {
    throw new Error("COMPANION_UNSTARTED_RUN_INPUT_INVALID");
  }
  const [repository, codexHome] = await Promise.all([realpath(repositoryPath), realpath(codexHomePath)]);
  const store = new FileExecutionRunRecoveryStoreV1(join(codexHome, "planloop-execution-recovery-v1"));
  // A failed lock or unreadable checkpoint is unknown. Even a workspace-only
  // checkpoint proves dispatch reached the local execution path.
  const unlock = await store.acquireWriterLock(executionRunId);
  try {
    if (await store.read(executionRunId)) throw new Error("COMPANION_RUN_ALREADY_DISPATCHED");
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    const read = async (...args: string[]) =>
      (await git("git", args, { cwd: repository, env, timeout: 5_000, maxBuffer: 256 * 1024 })).stdout;
    const [root, observedHead, status, worktrees, runRef] = await Promise.all([
      read("rev-parse", "--show-toplevel"),
      read("rev-parse", "HEAD"),
      read("-c", "core.fsmonitor=false", "status", "--porcelain=v1", "--untracked-files=normal"),
      read("worktree", "list", "--porcelain", "-z"),
      read("for-each-ref", "--format=%(refname)", "refs/heads/" + managedRunWorktreeBranch(executionRunId)),
    ]);
    const linked = worktrees.split("\0").filter(line => line.startsWith("worktree "));
    if (await realpath(root.trim()) !== repository || observedHead.trim() !== head || status !== ""
      || linked.length !== 1 || await realpath(linked[0].slice("worktree ".length)) !== repository || runRef !== "") {
      throw new Error("COMPANION_UNSTARTED_RUN_WORKSPACE_UNPROVEN");
    }
    return { companionObservationDigest: unstartedExecutionRunObservationDigestV1({ jobId, executionRunId, predecessorLeaseId, goalId, head }) };
  } finally {
    await unlock();
  }
}

export async function runUnstartedRunObservationCommand(): Promise<void> {
  const repository = process.env.PLANLOOP_CANONICAL_REPOSITORY_PATH;
  const home = process.env.CODEX_HOME;
  if (!repository || !home) throw new Error("COMPANION_UNSTARTED_RUN_PATH_REQUIRED");
  let body = "";
  for await (const bytes of process.stdin) {
    body += String(bytes);
    if (Buffer.byteLength(body) > 8192) throw new Error("COMPANION_UNSTARTED_RUN_INPUT_INVALID");
  }
  const proof = await observeUnstartedRun(JSON.parse(body), repository, home);
  process.stdout.write(JSON.stringify(proof) + "\n");
}
