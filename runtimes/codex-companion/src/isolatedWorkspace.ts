import { execFile as nodeExecFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(nodeExecFile);

export interface IsolatedWorkspace {
  path: string;
  baselineHead: string;
  canonicalPath: string;
}

export interface IsolatedWorkspaceProvider {
  create(expectedHead: string): Promise<IsolatedWorkspace>;
  readHead(workspacePath: string): Promise<string>;
  readChangedPaths(workspacePath: string): Promise<readonly string[]>;
  dispose(workspace: IsolatedWorkspace): Promise<void>;
}

export interface GitCommandRunner {
  (args: readonly string[], cwd?: string): Promise<{ stdout: string; stderr: string }>;
}

function parseStatusPaths(status: string): readonly string[] {
  const paths: string[] = [];
  for (const line of status.split("\n")) {
    if (!line) continue;
    const payload = line.length >= 4 ? line.slice(3) : "";
    const path = payload.includes(" -> ") ? payload.slice(payload.lastIndexOf(" -> ") + 4) : payload;
    if (path) paths.push(path);
  }
  return paths.sort();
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

  async readHead(workspacePath: string): Promise<string> {
    return (await this.run(["rev-parse", "HEAD"], resolve(workspacePath))).stdout.trim();
  }

  async readChangedPaths(workspacePath: string): Promise<readonly string[]> {
    return parseStatusPaths((await this.run(["status", "--porcelain=v1", "--untracked-files=all"], resolve(workspacePath))).stdout);
  }

  async dispose(workspace: IsolatedWorkspace): Promise<void> {
    if (resolve(workspace.canonicalPath) !== resolve(this.canonicalPath)) throw new Error("ISOLATED_WORKSPACE_DISPOSAL_REJECTED: canonical repository identity changed.");
    const changed = await this.readChangedPaths(workspace.path);
    if (changed.length > 0) throw new Error("ISOLATED_WORKSPACE_DISPOSAL_BLOCKED: uncommitted or untracked bytes remain.");
    await this.run(["worktree", "remove", workspace.path], workspace.canonicalPath);
  }
}

