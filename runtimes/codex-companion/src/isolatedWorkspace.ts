import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, readlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(nodeExecFile);

export interface IsolatedWorkspace {
  path: string;
  baselineHead: string;
  canonicalPath: string;
  /** Present when the worktree is bound to a named Goal branch. */
  branchRef?: string;
}

/** A deterministic snapshot of one currently changed path. */
export interface ChangedPathSnapshot {
  path: string;
  digest: string;
}

export interface NamedWorkspaceRetirementProof {
  /** Readonly evidence produced by the existing GoalGitCustody evaluator. */
  sourceCustodyClosed: boolean;
  integrationContainmentProven: boolean;
  retirementEligible: boolean;
}

export interface IsolatedWorkspaceProvider {
  create(expectedHead: string): Promise<IsolatedWorkspace>;
  /** Write-capable managed ingress must use a Goal-owned named branch. */
  createNamed?(expectedHead: string, branchRef: string): Promise<IsolatedWorkspace & { branchRef: string }>;
  /** Read-only lookup of one previously retained named worktree; never creates or cleans it. */
  resumeNamed?(workspacePath: string, expectedHead: string, branchRef: string): Promise<IsolatedWorkspace & { branchRef: string }>;
  readHead(workspacePath: string): Promise<string>;
  /** Read-only terminal metadata from the exact isolated workspace. */
  readBranch?(workspacePath: string): Promise<string | null>;
  readWorktreeStatusDigest?(workspacePath: string): Promise<string>;
  readIndexState?(workspacePath: string): Promise<"EMPTY" | "CONTAMINATED">;
  readWorkspaceIdentity?(workspacePath: string): Promise<{ pathDigest: string; device: string; inode: string }>;
  readChangedPaths(workspacePath: string): Promise<readonly string[]>;
  /** Read changed paths together with content/type digests for drift detection. */
  readChangedPathSnapshots(workspacePath: string): Promise<readonly ChangedPathSnapshot[]>;
  dispose(workspace: IsolatedWorkspace): Promise<void>;
}

export interface GitCommandRunner {
  (args: readonly string[], cwd?: string): Promise<{ stdout: string; stderr: string }>;
}

export function managedRunWorktreeBranch(executionRunId: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(executionRunId) || executionRunId.includes("..") || executionRunId.endsWith(".")) {
    throw new Error("MANAGED_RUN_BRANCH_INVALID");
  }
  return `codex/planloop-run-${executionRunId}`;
}

function parseStatusPaths(status: string): readonly string[] {
  const paths: string[] = [];
  for (const line of status.split("\n")) {
    if (!line) continue;
    const payload = line.length >= 4 ? line.slice(3) : "";
    // Porcelain v1 renders a rename as `old -> new`. Include both names in a
    // mutation inventory: a lease that allows only the destination must not
    // silently authorize deleting an out-of-scope source path. Ignore arrow
    // text inside Git's quoted path spelling; unusual quoted paths remain
    // conservatively visible to downstream scope validation.
    let quoted = false;
    let escaped = false;
    let renameSeparator = -1;
    for (let index = 0; index <= payload.length - 4; index += 1) {
      const character = payload[index];
      if (quoted && escaped) {
        escaped = false;
        continue;
      }
      if (quoted && character === "\\") {
        escaped = true;
        continue;
      }
      if (character === '"') {
        quoted = !quoted;
        continue;
      }
      if (!quoted && payload.startsWith(" -> ", index)) {
        renameSeparator = index;
        break;
      }
    }
    if (renameSeparator >= 0) {
      const source = payload.slice(0, renameSeparator);
      const destination = payload.slice(renameSeparator + 4);
      if (source) paths.push(source);
      if (destination) paths.push(destination);
    } else if (payload) {
      paths.push(payload);
    }
  }
  return paths.sort();
}

function assertSafeRelativePath(path: string): void {
  if (typeof path !== "string" || path.length === 0 || path.startsWith("/") || path.split("/").includes("..")) {
    throw new Error("ISOLATED_WORKSPACE_PATH_INVALID: changed path is not a safe relative path.");
  }
}

async function digestChangedPath(workspacePath: string, path: string): Promise<string> {
  assertSafeRelativePath(path);
  const absolutePath = join(resolve(workspacePath), path);
  const hash = createHash("sha256");
  let stat: Awaited<ReturnType<typeof lstat>>;
  try {
    stat = await lstat(absolutePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      hash.update("deleted\0");
      return hash.digest("hex");
    }
    throw error;
  }
  hash.update(`${stat.mode.toString(8)}\0`);
  if (stat.isSymbolicLink()) {
    hash.update("symlink\0");
    hash.update(await readlink(absolutePath), "utf8");
  } else if (stat.isFile()) {
    hash.update("file\0");
    hash.update(await readFile(absolutePath));
  } else {
    throw new Error("ISOLATED_WORKSPACE_PATH_UNSUPPORTED: changed path is not a regular file or symlink.");
  }
  return hash.digest("hex");
}

function assertBranchRef(branchRef: string): void {
  if (typeof branchRef !== "string" || branchRef.trim() === "") throw new Error("GOAL_BRANCH_REQUIRED: a named Goal branch is required.");
  const value = branchRef.trim();
  if (value !== branchRef || value.startsWith("-") || value.endsWith("/") || value.includes("..") || /[~^:?*[\\\x00\s]/u.test(value)) {
    throw new Error("GOAL_BRANCH_INVALID: branchRef is not a safe Git branch name.");
  }
}

export class GitIsolatedWorkspaceProvider implements IsolatedWorkspaceProvider {
  constructor(
    private readonly canonicalPath: string,
    private readonly root = tmpdir(),
    private readonly run: GitCommandRunner = async (args, cwd) => {
      const result = await execFile("git", [...args], { cwd });
      return { stdout: result.stdout, stderr: result.stderr };
    },
  ) {}

  async create(expectedHead: string): Promise<IsolatedWorkspace> {
    const canonical = resolve(this.canonicalPath);
    const observedHead = (await this.run(["rev-parse", "HEAD"], canonical)).stdout.trim();
    if (!observedHead || observedHead !== expectedHead) throw new Error("ISOLATED_WORKSPACE_BASELINE_STALE: canonical HEAD does not match the execution binding.");
    const path = await mkdtemp(join(this.root, "planloop-companion-"));
    await rm(path, { recursive: true, force: true });
    try {
      await this.run(["worktree", "add", "--detach", path, expectedHead], canonical);
      const workspace = { path: resolve(path), baselineHead: expectedHead, canonicalPath: canonical };
      if (workspace.path === workspace.canonicalPath) throw new Error("ISOLATED_WORKSPACE_REQUIRED: worktree path resolves to canonical repository.");
      return workspace;
    } catch (error) {
      await rm(path, { recursive: true, force: true });
      throw error;
    }
  }

  /** Create a worktree on a Goal-owned named branch instead of detached HEAD. */
  async createNamed(expectedHead: string, branchRef: string): Promise<IsolatedWorkspace & { branchRef: string }> {
    assertBranchRef(branchRef);
    const canonical = resolve(this.canonicalPath);
    const observedHead = (await this.run(["rev-parse", "HEAD"], canonical)).stdout.trim();
    if (!observedHead || observedHead !== expectedHead) throw new Error("ISOLATED_WORKSPACE_BASELINE_STALE: canonical HEAD does not match the execution binding.");
    const path = await mkdtemp(join(this.root, "planloop-named-"));
    await rm(path, { recursive: true, force: true });
    try {
      await this.run(["worktree", "add", "-b", branchRef, path, expectedHead], canonical);
      const workspace = { path: resolve(path), baselineHead: expectedHead, canonicalPath: canonical, branchRef };
      if (workspace.path === workspace.canonicalPath) throw new Error("ISOLATED_WORKSPACE_REQUIRED: worktree path resolves to canonical repository.");
      return workspace;
    } catch (error) {
      await rm(path, { recursive: true, force: true });
      throw error;
    }
  }

  async resumeNamed(workspacePath: string, expectedHead: string, branchRef: string): Promise<IsolatedWorkspace & { branchRef: string }> {
    assertBranchRef(branchRef);
    const canonical = resolve(this.canonicalPath);
    const workspace = resolve(workspacePath);
    const root = resolve(this.root);
    const [canonicalRealPath, workspaceRealPath, rootRealPath] = await Promise.all([
      realpath(canonical), realpath(workspace), realpath(root),
    ]);
    const relativeWorkspacePath = relative(rootRealPath, workspaceRealPath);
    if (!relativeWorkspacePath || relativeWorkspacePath === "." || relativeWorkspacePath.startsWith("..") || isAbsolute(relativeWorkspacePath)
      || workspaceRealPath === canonicalRealPath) {
      throw new Error("ISOLATED_WORKSPACE_RECOVERY_PATH_REJECTED: saved workspace is outside the managed worktree root.");
    }
    const workspaceInfo = await lstat(workspace);
    if (!workspaceInfo.isDirectory() || workspaceInfo.isSymbolicLink()) {
      throw new Error("ISOLATED_WORKSPACE_RECOVERY_PATH_INVALID: saved worktree is not a real directory.");
    }
    const listed = (await this.run(["worktree", "list", "--porcelain"], canonical)).stdout;
    let currentPath: string | null = null;
    let currentBranch: string | null = null;
    let matched = false;
    for (const line of listed.split("\n")) {
      if (line.startsWith("worktree ")) {
        try {
          currentPath = await realpath(resolve(line.slice("worktree ".length)));
        } catch {
          currentPath = null;
        }
        currentBranch = null;
      } else if (line.startsWith("branch ")) {
        currentBranch = line.slice("branch ".length);
      } else if (line === "") {
        if (currentPath === workspaceRealPath && currentBranch === `refs/heads/${branchRef}`) matched = true;
        currentPath = null;
        currentBranch = null;
      }
    }
    if (currentPath === workspaceRealPath && currentBranch === `refs/heads/${branchRef}`) matched = true;
    if (!matched) throw new Error("ISOLATED_WORKSPACE_RECOVERY_BINDING_MISMATCH: saved path is not attached to the admitted Goal branch.");
    const head = (await this.run(["rev-parse", "HEAD"], workspace)).stdout.trim();
    if (head !== expectedHead) throw new Error("ISOLATED_WORKSPACE_RECOVERY_HEAD_MISMATCH: saved worktree HEAD differs from the Run baseline.");
    return { path: workspace, baselineHead: expectedHead, canonicalPath: canonical, branchRef };
  }

  async readHead(workspacePath: string): Promise<string> {
    return (await this.run(["rev-parse", "HEAD"], resolve(workspacePath))).stdout.trim();
  }

  async readBranch(workspacePath: string): Promise<string | null> {
    const value = (await this.run(["symbolic-ref", "--quiet", "--short", "HEAD"], resolve(workspacePath))).stdout.trim();
    return value || null;
  }

  async readWorktreeStatusDigest(workspacePath: string): Promise<string> {
    const value = (await this.run(["status", "--porcelain=v1", "--untracked-files=all", "-z"], resolve(workspacePath))).stdout;
    return createHash("sha256").update(value, "utf8").digest("hex");
  }

  async readIndexState(workspacePath: string): Promise<"EMPTY" | "CONTAMINATED"> {
    const value = (await this.run(["diff", "--cached", "--name-only", "-z", "--"], resolve(workspacePath))).stdout;
    return value.length === 0 ? "EMPTY" : "CONTAMINATED";
  }

  async readWorkspaceIdentity(workspacePath: string): Promise<{ pathDigest: string; device: string; inode: string }> {
    const path = resolve(workspacePath);
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev < 0 || stat.ino < 1) {
      throw new Error("ISOLATED_WORKSPACE_IDENTITY_INVALID");
    }
    return {
      pathDigest: createHash("sha256").update(path, "utf8").digest("hex"),
      device: String(stat.dev),
      inode: String(stat.ino),
    };
  }

  async readChangedPaths(workspacePath: string): Promise<readonly string[]> {
    return parseStatusPaths((await this.run(["status", "--porcelain=v1", "--untracked-files=all"], resolve(workspacePath))).stdout);
  }

  async readChangedPathSnapshots(workspacePath: string): Promise<readonly ChangedPathSnapshot[]> {
    const paths = await this.readChangedPaths(workspacePath);
    return Promise.all(paths.map(async path => ({ path, digest: await digestChangedPath(workspacePath, path) })));
  }

  async dispose(workspace: IsolatedWorkspace): Promise<void> {
    if (resolve(workspace.canonicalPath) !== resolve(this.canonicalPath)) throw new Error("ISOLATED_WORKSPACE_DISPOSAL_REJECTED: canonical repository identity changed.");
    const changed = await this.readChangedPaths(workspace.path);
    if (changed.length > 0) throw new Error("ISOLATED_WORKSPACE_DISPOSAL_BLOCKED: uncommitted or untracked bytes remain.");
    await this.run(["worktree", "remove", workspace.path], workspace.canonicalPath);
  }

  /**
   * Retire a named Goal branch only with existing custody evidence. This is a
   * local Git operation; it never infers retirement from directory names or
   * from a clean worktree alone.
   */
  async retireNamed(workspace: IsolatedWorkspace & { branchRef: string }, proof: NamedWorkspaceRetirementProof): Promise<void> {
    assertBranchRef(workspace.branchRef);
    if (!proof || proof.sourceCustodyClosed !== true || proof.integrationContainmentProven !== true || proof.retirementEligible !== true) {
      throw new Error("GOAL_BRANCH_RETIREMENT_NOT_ELIGIBLE: closed custody, integration containment, and retirement eligibility are required.");
    }
    if (resolve(workspace.canonicalPath) !== resolve(this.canonicalPath)) throw new Error("ISOLATED_WORKSPACE_DISPOSAL_REJECTED: canonical repository identity changed.");
    const changed = await this.readChangedPaths(workspace.path);
    if (changed.length > 0) throw new Error("GOAL_BRANCH_RETIREMENT_BLOCKED: named worktree is not clean.");
    const branch = await this.readBranch(workspace.path);
    if (branch !== workspace.branchRef) throw new Error("GOAL_BRANCH_RETIREMENT_BLOCKED: worktree branch does not match the Goal branchRef.");
    await this.run(["worktree", "remove", workspace.path], workspace.canonicalPath);
    await this.run(["branch", "-d", workspace.branchRef], workspace.canonicalPath);
  }
}
