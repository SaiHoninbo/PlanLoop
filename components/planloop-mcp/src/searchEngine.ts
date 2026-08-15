import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

export type SearchEngineKind = "ripgrep" | "filesystem_fallback";

export type SearchEngineSource =
  | "explicit_env"
  | "bundled_runtime"
  | "system_path"
  | "filesystem_fallback";

export interface SearchEngine {
  kind: SearchEngineKind;
  source: SearchEngineSource;
  executablePath?: string;
}

export interface SearchEngineResolverOptions {
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  cwd?: string;
  probe?: (candidate: string) => Promise<boolean>;
}

const RG_VERSION_PROBE_TIMEOUT_MS = 1_000;

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    const stat = await fs.stat(candidate);
    if (!stat.isFile()) {
      return false;
    }

    await fs.access(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function probeRipgrep(candidate: string): Promise<boolean> {
  return await new Promise(resolve => {
    const child = spawn(candidate, ["--version"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(false);
    }, RG_VERSION_PROBE_TIMEOUT_MS);

    const finish = (result: boolean): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stdout.on("data", chunk => {
      if (stdout.length < 256) {
        stdout += chunk.toString("utf8").slice(0, 256 - stdout.length);
      }
    });
    child.on("error", () => finish(false));
    child.on("close", code => finish(code === 0 && /^ripgrep\s+\S+/u.test(stdout.trim())));
  });
}

function uniqueCandidates(
  candidates: Array<{ path: string; source: SearchEngineSource }>,
): Array<{ path: string; source: SearchEngineSource }> {
  const seen = new Set<string>();
  return candidates.filter(candidate => {
    if (seen.has(candidate.path)) {
      return false;
    }

    seen.add(candidate.path);
    return true;
  });
}

function buildCandidates(options: SearchEngineResolverOptions): Array<{
  path: string;
  source: SearchEngineSource;
}> {
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const cwd = options.cwd ?? process.cwd();
  const candidates: Array<{ path: string; source: SearchEngineSource }> = [];
  const explicit = env.MCP_RG_BIN?.trim();

  if (explicit && path.isAbsolute(explicit)) {
    candidates.push({ path: explicit, source: "explicit_env" });
  }

  candidates.push({
    path: path.join(path.dirname(execPath), "rg"),
    source: "bundled_runtime",
  });

  for (const directory of (env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    candidates.push({
      path: path.resolve(cwd, directory, "rg"),
      source: "system_path",
    });
  }

  return uniqueCandidates(candidates);
}

export async function resolveSearchEngine(
  options: SearchEngineResolverOptions = {},
): Promise<SearchEngine> {
  const probe = options.probe ?? probeRipgrep;

  for (const candidate of buildCandidates(options)) {
    if (!(await isExecutableFile(candidate.path))) {
      continue;
    }

    if (await probe(candidate.path)) {
      return {
        kind: "ripgrep",
        source: candidate.source,
        executablePath: candidate.path,
      };
    }
  }

  return {
    kind: "filesystem_fallback",
    source: "filesystem_fallback",
  };
}

let cachedSearchEngine: Promise<SearchEngine> | undefined;

export function resolveSearchEngineOnce(): Promise<SearchEngine> {
  cachedSearchEngine ??= resolveSearchEngine();
  return cachedSearchEngine;
}

export function resetSearchEngineCacheForTests(): void {
  cachedSearchEngine = undefined;
}
