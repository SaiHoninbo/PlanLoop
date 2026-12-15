import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, readFile, readlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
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

interface ParsedStatusPaths {
  paths: readonly string[];
  untrackedPaths: readonly string[];
}

function parseStatusPaths(status: string): ParsedStatusPaths {
  const paths: string[] = [];
  const untrackedPaths: string[] = [];
  const nulDelimited = status.includes("\0");
  const records = status.split(nulDelimited ? "\0" : "\n");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    const statusCode = record.slice(0, 2);
    const payload = record.length >= 4 ? record.slice(3) : "";
    if (statusCode === "??") untrackedPaths.push(payload);
    if (nulDelimited) {
      if (payload) paths.push(payload);
      // In porcelain -z mode a rename/copy source is a second NUL-delimited
      // field. Keep both sides visible to WriterLease scope validation.
      if (statusCode.includes("R") || statusCode.includes("C")) {
        const sourcePath = records[index + 1];
        if (sourcePath) paths.push(sourcePath);
        index += 1;
      }
      continue;
    }

    // Legacy line parsing remains useful for deterministic Git runner tests.
    const linePayload = payload;
    // Porcelain v1 renders a rename as `old -> new`. Include both names in a
    // mutation inventory: a lease that allows only the destination must not
    // silently authorize deleting an out-of-scope source path. Ignore arrow
    // text inside Git's quoted path spelling; unusual quoted paths remain
    // conservatively visible to downstream scope validation.
    let quoted = false;
    let escaped = false;
    let renameSeparator = -1;
    for (let pathIndex = 0; pathIndex <= linePayload.length - 4; pathIndex += 1) {
      const character = linePayload[pathIndex];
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
      if (!quoted && linePayload.startsWith(" -> ", pathIndex)) {
        renameSeparator = pathIndex;
        break;
      }
    }
    if (renameSeparator >= 0) {
      const source = linePayload.slice(0, renameSeparator);
      const destination = linePayload.slice(renameSeparator + 4);
      if (source) paths.push(source);
      if (destination) paths.push(destination);
    } else if (linePayload) {
      paths.push(linePayload);
    }
  }
  return { paths: paths.sort(), untrackedPaths: [...new Set(untrackedPaths)].sort() };
}

function assertSafeRelativePath(path: string): void {
  if (typeof path !== "string" || path.length === 0 || path.startsWith("/") || path.split("/").includes("..")) {
    throw new Error("ISOLATED_WORKSPACE_PATH_INVALID: changed path is not a safe relative path.");
  }
}

async function isGeneratedAppleDoubleMetadataPath(workspacePath: string, path: string, untrackedPaths: ReadonlySet<string>): Promise<boolean> {
  assertSafeRelativePath(path);
  const name = basename(path);
  if (!name.startsWith("._") || name.length <= 2) return false;
  const parent = dirname(path);
  const siblingPath = join(parent === "." ? "" : parent, name.slice(2));
  assertSafeRelativePath(siblingPath);
  if (untrackedPaths.has(siblingPath)) return false;

  const absoluteSidecarPath = join(resolve(workspacePath), path);
  const absoluteSiblingPath = join(resolve(workspacePath), siblingPath);
  try {
    await lstat(absoluteSiblingPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }

  let sidecarStat: Awaited<ReturnType<typeof lstat>>;
  try {
    sidecarStat = await lstat(absoluteSidecarPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (!sidecarStat.isFile() || sidecarStat.size < 26) return false;

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(absoluteSidecarPath, "r");
    const header = Buffer.alloc(8);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead !== header.length) return false;
    const validMagic = header.subarray(0, 4).equals(Buffer.from([0x00, 0x05, 0x16, 0x07]));
    const version = header.subarray(4, 8);
    const validVersion = version.equals(Buffer.from([0x00, 0x01, 0x00, 0x00]))
      || version.equals(Buffer.from([0x00, 0x02, 0x00, 0x00]));
    return validMagic && validVersion;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  } finally {
    await handle?.close();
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
    const status = parseStatusPaths((await this.run(["status", "--porcelain=v1", "--untracked-files=all", "-z"], resolve(workspacePath))).stdout);
    const untrackedPaths = new Set(status.untrackedPaths);
    const generatedMetadataPaths = new Set<string>();
    for (const path of status.untrackedPaths) {
      if (await isGeneratedAppleDoubleMetadataPath(workspacePath, path, untrackedPaths)) generatedMetadataPaths.add(path);
    }
    return [...new Set(status.paths.filter(path => !generatedMetadataPaths.has(path)))].sort();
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
