import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const RUNTIME_CACHE_DIRECTORY = ".codebase-memory";

export const ALLOWED_RUNTIME_CACHE_ENTRIES = [
  ".gitattributes",
  "artifact.json",
  "graph.db.zst",
] as const;

export interface RuntimeCacheArtifact {
  schema_version: number;
  project: string;
  indexed_at: string;
  nodes: number;
  edges: number;
}

export interface RuntimeCacheGitState {
  trackedPaths: readonly string[];
  stagedPaths: readonly string[];
  ignored: boolean;
}

export interface RuntimeCacheValidation {
  valid: boolean;
  directory: string;
  entries: readonly string[];
  errors: readonly string[];
  artifact?: RuntimeCacheArtifact;
  graphSizeBytes: number;
  gitState: RuntimeCacheGitState;
}

export interface GitStatusEntry {
  indexStatus: string;
  worktreeStatus: string;
  path: string;
}

export interface DirtyBaselineClassification {
  blocking: boolean;
  blockingPaths: readonly string[];
  reasons: readonly string[];
  nonBlockingRuntimeCache: boolean;
}

export interface DirtyBaselineInput {
  statusEntries: readonly GitStatusEntry[];
  cacheValidation: RuntimeCacheValidation;
  featureSourceHashChanged?: boolean;
  featureDiffChangedByCache?: boolean;
  buildInputHashChangedByCache?: boolean;
}

function runGit(repoRoot: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

export function readRuntimeCacheGitState(repoRoot: string): RuntimeCacheGitState {
  let trackedPaths: string[] = [];
  let stagedPaths: string[] = [];
  let ignored = false;

  try {
    trackedPaths = runGit(repoRoot, ["ls-files", "--", `${RUNTIME_CACHE_DIRECTORY}/`])
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    trackedPaths = [];
  }

  try {
    stagedPaths = runGit(repoRoot, ["diff", "--cached", "--name-only", "--", `${RUNTIME_CACHE_DIRECTORY}/`])
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    stagedPaths = [];
  }

  try {
    execFileSync("git", ["check-ignore", "-q", "--", `${RUNTIME_CACHE_DIRECTORY}/artifact.json`], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    ignored = true;
  } catch {
    ignored = false;
  }

  return { trackedPaths, stagedPaths, ignored };
}

export function parseGitStatusPorcelain(output: string): GitStatusEntry[] {
  return output
    .split(/\0|\r?\n/)
    .filter(line => line.length >= 3)
    .map(line => ({
      indexStatus: line[0] ?? " ",
      worktreeStatus: line[1] ?? " ",
      path: line.slice(3),
    }));
}

export function isRuntimeCachePath(path: string): boolean {
  return path === RUNTIME_CACHE_DIRECTORY || path.startsWith(`${RUNTIME_CACHE_DIRECTORY}/`);
}

function validateArtifact(cacheDirectory: string, errors: string[]): RuntimeCacheArtifact | undefined {
  const artifactPath = join(cacheDirectory, "artifact.json");
  let value: unknown;

  try {
    value = JSON.parse(readFileSync(artifactPath, "utf8")) as unknown;
  } catch {
    errors.push("ARTIFACT_JSON_UNPARSEABLE");
    return undefined;
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    errors.push("ARTIFACT_JSON_NOT_OBJECT");
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const schemaVersion = record.schema_version;
  const project = record.project;
  const indexedAt = record.indexed_at;
  const nodes = record.nodes;
  const edges = record.edges;

  if (typeof schemaVersion !== "number" || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    errors.push("ARTIFACT_SCHEMA_VERSION_INVALID");
  }
  if (typeof project !== "string" || project.trim() === "") {
    errors.push("ARTIFACT_PROJECT_INVALID");
  }
  if (typeof indexedAt !== "string" || Number.isNaN(Date.parse(indexedAt))) {
    errors.push("ARTIFACT_INDEXED_AT_INVALID");
  }
  if (typeof nodes !== "number" || !Number.isInteger(nodes) || nodes < 0) {
    errors.push("ARTIFACT_NODES_INVALID");
  }
  if (typeof edges !== "number" || !Number.isInteger(edges) || edges < 0) {
    errors.push("ARTIFACT_EDGES_INVALID");
  }

  if (
    typeof schemaVersion !== "number" ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 1 ||
    typeof project !== "string" ||
    project.trim() === "" ||
    typeof indexedAt !== "string" ||
    Number.isNaN(Date.parse(indexedAt)) ||
    typeof nodes !== "number" ||
    !Number.isInteger(nodes) ||
    nodes < 0 ||
    typeof edges !== "number" ||
    !Number.isInteger(edges) ||
    edges < 0
  ) {
    return undefined;
  }

  return { schema_version: schemaVersion, project, indexed_at: indexedAt, nodes, edges };
}

function validateGeneratorAttributes(cacheDirectory: string, errors: string[]): void {
  try {
    const lines = readFileSync(join(cacheDirectory, ".gitattributes"), "utf8")
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);

    const valid = lines.every(line =>
      line.startsWith("#") || line === "graph.db.zst merge=ours binary",
    );
    if (!valid) errors.push("GITATTRIBUTES_CONTAINS_NON_GENERATOR_RULE");
  } catch {
    errors.push("GITATTRIBUTES_UNREADABLE");
  }
}

export function validateRuntimeCache(
  repoRoot: string,
  options: { gitState?: RuntimeCacheGitState } = {},
): RuntimeCacheValidation {
  const cacheDirectory = resolve(repoRoot, RUNTIME_CACHE_DIRECTORY);
  const errors: string[] = [];
  const entries: string[] = [];
  let artifact: RuntimeCacheArtifact | undefined;
  let graphSizeBytes = 0;
  const gitState = options.gitState ?? readRuntimeCacheGitState(repoRoot);

  try {
    entries.push(...readdirSync(cacheDirectory).sort());
  } catch {
    errors.push("RUNTIME_CACHE_DIRECTORY_MISSING");
  }

  for (const entry of entries) {
    if (!(ALLOWED_RUNTIME_CACHE_ENTRIES as readonly string[]).includes(entry)) {
      errors.push(`UNEXPECTED_ENTRY:${entry}`);
      continue;
    }

    try {
      if (!lstatSync(join(cacheDirectory, entry)).isFile()) {
        errors.push(`ENTRY_NOT_REGULAR_FILE:${entry}`);
      }
    } catch {
      errors.push(`ENTRY_UNREADABLE:${entry}`);
    }
  }

  for (const requiredEntry of ALLOWED_RUNTIME_CACHE_ENTRIES) {
    if (!entries.includes(requiredEntry)) errors.push(`MISSING_ENTRY:${requiredEntry}`);
  }

  if (entries.includes("artifact.json")) artifact = validateArtifact(cacheDirectory, errors);
  if (entries.includes(".gitattributes")) validateGeneratorAttributes(cacheDirectory, errors);

  const graphPath = join(cacheDirectory, "graph.db.zst");
  if (entries.includes("graph.db.zst")) {
    try {
      graphSizeBytes = statSync(graphPath).size;
      if (graphSizeBytes <= 0) errors.push("GRAPH_DB_EMPTY");
    } catch {
      errors.push("GRAPH_DB_UNREADABLE");
    }
  }

  if (gitState.trackedPaths.length > 0) errors.push("RUNTIME_CACHE_TRACKED");
  if (gitState.stagedPaths.length > 0) errors.push("RUNTIME_CACHE_STAGED");
  if (!gitState.ignored) errors.push("RUNTIME_CACHE_NOT_IGNORED");

  return {
    valid: errors.length === 0,
    directory: cacheDirectory,
    entries,
    errors,
    artifact,
    graphSizeBytes,
    gitState,
  };
}

export function classifyDirtyBaseline(input: DirtyBaselineInput): DirtyBaselineClassification {
  const blockingPaths = new Set<string>();
  const reasons = new Set<string>();

  for (const entry of input.statusEntries) {
    if (entry.indexStatus === "!" && entry.worktreeStatus === "!") {
      if (isRuntimeCachePath(entry.path) && !input.cacheValidation.valid) {
        blockingPaths.add(entry.path);
        reasons.add("INVALID_RUNTIME_CACHE");
      }
      continue;
    }

    if (isRuntimeCachePath(entry.path)) {
      if (!input.cacheValidation.valid) {
        blockingPaths.add(entry.path);
        reasons.add("INVALID_RUNTIME_CACHE");
      }
      continue;
    }

    blockingPaths.add(entry.path);
    reasons.add(entry.indexStatus !== " " ? "STAGED_OR_INDEX_CHANGE" : "WORKTREE_CHANGE");
  }

  if (input.cacheValidation.errors.length > 0) {
    reasons.add(...input.cacheValidation.errors);
  }
  if (input.featureSourceHashChanged) reasons.add("FEATURE_SOURCE_HASH_CHANGED");
  if (input.featureDiffChangedByCache) reasons.add("FEATURE_DIFF_CHANGED_BY_CACHE");
  if (input.buildInputHashChangedByCache) reasons.add("BUILD_INPUT_HASH_CHANGED_BY_CACHE");

  return {
    blocking: blockingPaths.size > 0 || input.cacheValidation.errors.length > 0 || reasons.has("FEATURE_SOURCE_HASH_CHANGED") || reasons.has("FEATURE_DIFF_CHANGED_BY_CACHE") || reasons.has("BUILD_INPUT_HASH_CHANGED_BY_CACHE"),
    blockingPaths: [...blockingPaths].sort(),
    reasons: [...reasons].sort(),
    nonBlockingRuntimeCache: input.cacheValidation.valid && !input.featureSourceHashChanged && !input.featureDiffChangedByCache && !input.buildInputHashChangedByCache,
  };
}
