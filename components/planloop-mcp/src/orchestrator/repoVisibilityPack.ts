import fs from "node:fs/promises";
import path from "node:path";
import { observeReadonlyGit } from "./readonlyGitObservation.js";
import { projectReadonlyGitSnapshot, type ProjectedSection } from "./readonlyGitMarkdownProjection.js";

const SUPPORTED_MODE = "personal-full";
const SINGLE_FILE_INLINE_MAX_BYTES = 200 * 1024;
const PACK_TOTAL_INLINE_TARGET_MAX_BYTES = 5 * 1024 * 1024;
const CHUNK_TARGET_MAX_BYTES = 750 * 1024;

const SAFE_TEXT_EXTENSIONS = new Set([
  ".md",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".sh",
  ".yml",
  ".yaml",
  ".toml",
  ".txt",
]);

const EXCLUDED_DIRECTORY_REASONS = new Map<string, string>([
  [".git", "git internals"],
  ["node_modules", "dependency directory"],
  ["dist", "generated output directory"],
  ["build", "generated output directory"],
  ["coverage", "coverage output directory"],
  [".mcp-runtime", "runtime state directory"],
  [".superpowers", "local helper assets"],
]);

const EXCLUDED_PATH_REASONS = new Map<string, string>([
  [".orchestrator/runs", "orchestrator run artifacts"],
  [".orchestrator/repo-visibility", "visibility pack output directory"],
  ["cloudflared/config.yml", "sensitive local config"],
]);

const BLOCKED_PATH_REASONS = new Map<string, string>([
  ["cloudflared/tunnel-token.txt", "secret path"],
  ["cloudflared/credentials.json", "secret path"],
]);

const SENSITIVE_SUFFIX_REASONS = new Map<string, string>([
  [".pem", "secret path"],
  [".key", "secret path"],
  [".p12", "secret path"],
  [".pfx", "secret path"],
  [".sqlite", "database file"],
  [".db", "database file"],
  [".dump", "dump file"],
  [".zip", "archive file"],
]);

const SENSITIVE_BASENAME_REASONS = new Map<string, string>([
  [".npmrc", "secret path"],
  [".pypirc", "secret path"],
  [".netrc", "secret path"],
  ["id_rsa", "secret path"],
  ["id_ed25519", "secret path"],
]);

export interface CreateRepoVisibilityPackInput {
  rootPath: string;
  mode: string;
  outputPath?: string;
  now?: () => Date;
}

export interface RepoVisibilityArtifactPaths {
  repoTruth: string;
  repoTree: string;
  safeFilesIndex: string;
  bootstrapSummary: string;
  excludedFiles: string;
  sensitivePathsBlocked: string;
  contextParts: string[];
}

export interface CreateRepoVisibilityPackResult {
  rootPath: string;
  mode: string;
  outputPath: string;
  artifacts: RepoVisibilityArtifactPaths;
}

interface RepoTruth {
  branch: string;
  head: string;
  originMain: string;
  observationCompleteness: "COMPLETE" | "PARTIAL";
  cleanliness: "CLEAN" | "DIRTY" | "UNKNOWN";
  headStability: "STABLE" | "CHANGED" | "UNKNOWN";
  comparisonRefStability: "STABLE" | "CHANGED" | "UNKNOWN";
  alignment: "EQUAL" | "DIFFERENT" | "UNKNOWN";
  trackedSection: ProjectedSection;
  stagedSection: ProjectedSection;
  untrackedSection: ProjectedSection;
}

interface IndexedEntry {
  path: string;
  kind: "included" | "excluded" | "blocked";
  reason: string;
  size_bytes: number | null;
  content_type: "text" | "directory" | "binary" | "unknown";
  chunk: string | null;
}

interface IncludedFile {
  path: string;
  sizeBytes: number;
  markdown: string;
}

interface ScanState {
  repoTreeLines: string[];
  indexEntries: IndexedEntry[];
  includedFiles: IncludedFile[];
  excludedLines: string[];
  blockedLines: string[];
  totalInlineBytes: number;
}

function formatTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
}

function normalizeRelative(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

async function ensureOutputDoesNotExist(filePath: string): Promise<void> {
  try {
    await fs.stat(filePath);
    throw new Error(`Output artifact already exists: ${filePath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

async function collectRepoTruth(rootPath: string): Promise<RepoTruth> {
  const snapshot = await observeReadonlyGit({ rootPath, comparisonRef: "origin/main" });
  const projection = projectReadonlyGitSnapshot(snapshot);
  const scalar = (result: typeof snapshot.branch): string => result.semanticOutputUsable && result.semanticOutcome === "RESOLVED" ? result.stdout.toString("utf8").trim() || "UNAVAILABLE" : "UNAVAILABLE";
  const branch = scalar(snapshot.branch), head = scalar(snapshot.headBefore), originMain = scalar(snapshot.comparisonBefore);
  const statusRecords = snapshot.status.records;
  const untrackedLines=projection.status.lines.filter((_,index)=>statusRecords?.[index]?.indexStatus==="?"&&statusRecords[index]?.worktreeStatus==="?");
  const untrackedSection: ProjectedSection = projection.status.state === "COMPLETE_WITH_RECORDS" && untrackedLines.length === 0 ? {...projection.status,state:"COMPLETE_EMPTY",lines:[]} : {...projection.status,lines:untrackedLines};

  return {
    branch, head, originMain, observationCompleteness: snapshot.completeness, cleanliness: snapshot.cleanliness, headStability: snapshot.headStability, comparisonRefStability: snapshot.comparisonRefStability, alignment:snapshot.alignment,
    trackedSection:projection.unstagedDiff,
    stagedSection:projection.stagedDiff,
    untrackedSection,
  };
}

function isExactOrNested(relativePath: string, candidate: string): boolean {
  return relativePath === candidate || relativePath.startsWith(`${candidate}/`);
}

function classifyStaticPath(relativePath: string, isDirectory: boolean): {
  kind: "excluded" | "blocked" | null;
  reason: string | null;
} {
  const basename = path.posix.basename(relativePath);

  for (const [candidate, reason] of BLOCKED_PATH_REASONS.entries()) {
    if (isExactOrNested(relativePath, candidate)) {
      return { kind: "blocked", reason };
    }
  }

  for (const [candidate, reason] of EXCLUDED_PATH_REASONS.entries()) {
    if (isExactOrNested(relativePath, candidate)) {
      return { kind: "excluded", reason };
    }
  }

  if (isDirectory) {
    for (const [candidate, reason] of EXCLUDED_DIRECTORY_REASONS.entries()) {
      if (relativePath === candidate) {
        return { kind: "excluded", reason };
      }
    }
  }

  if (basename.startsWith(".env")) {
    return { kind: "blocked", reason: "secret path" };
  }

  if (SENSITIVE_BASENAME_REASONS.has(basename)) {
    return { kind: "blocked", reason: SENSITIVE_BASENAME_REASONS.get(basename) ?? "secret path" };
  }

  for (const [suffix, reason] of SENSITIVE_SUFFIX_REASONS.entries()) {
    if (relativePath.endsWith(suffix)) {
      return { kind: "blocked", reason };
    }
  }

  return { kind: null, reason: null };
}

function isSafeTextLike(relativePath: string): boolean {
  const basename = path.posix.basename(relativePath);
  if (basename === "package.json" || basename === "tsconfig.json" || basename.startsWith("README")) {
    return true;
  }

  return SAFE_TEXT_EXTENSIONS.has(path.posix.extname(relativePath));
}

function buildBulletList(items: string[], fallback: string): string[] {
  if (items.length === 0) {
    return [`- ${fallback}`];
  }

  return items.map(item => `- ${item}`);
}

function buildObservationSection(section: ProjectedSection, emptyText: string): string[] {
  if (section.state === "COMPLETE_EMPTY") return [`- ${emptyText}`];
  if (section.state === "COMPLETE_WITH_RECORDS") return section.lines.map(line => `- ${line}`);
  return [`- Observation ${section.state.toLowerCase()}.`, ...section.commandStatus.map(line => `  - ${line}`)];
}

function createEmptyScanState(): ScanState {
  return {
    repoTreeLines: ["# Repo Tree", ""],
    indexEntries: [],
    includedFiles: [],
    excludedLines: ["# Excluded Files", ""],
    blockedLines: ["# Sensitive Paths Blocked", ""],
    totalInlineBytes: 0,
  };
}

async function readInlineCandidate(
  absolutePath: string,
  relativePath: string,
): Promise<{ kind: "included"; file: IncludedFile } | { kind: "excluded" | "blocked"; reason: string; sizeBytes: number; contentType: IndexedEntry["content_type"] }> {
  const buffer = await fs.readFile(absolutePath);
  const sizeBytes = buffer.byteLength;

  if (sizeBytes > SINGLE_FILE_INLINE_MAX_BYTES) {
    return {
      kind: "excluded",
      reason: `oversized file exceeds ${SINGLE_FILE_INLINE_MAX_BYTES} bytes`,
      sizeBytes,
      contentType: "text",
    };
  }

  if (buffer.includes(0)) {
    return {
      kind: "excluded",
      reason: "binary file",
      sizeBytes,
      contentType: "binary",
    };
  }

  const content = buffer.toString("utf8");
  const markdown = [`## File: ${relativePath}`, "```text", content.replace(/\s+$/u, ""), "```", ""].join("\n");

  return {
    kind: "included",
    file: {
      path: relativePath,
      sizeBytes,
      markdown,
    },
  };
}

function addIndexEntry(
  state: ScanState,
  entry: IndexedEntry,
): void {
  state.indexEntries.push(entry);
}

async function walkRepo(
  rootPath: string,
  currentAbsolutePath: string,
  currentRelativePath: string,
  state: ScanState,
): Promise<void> {
  const entries = await fs.readdir(currentAbsolutePath, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    const relativePath = currentRelativePath
      ? normalizeRelative(path.posix.join(currentRelativePath, entry.name))
      : normalizeRelative(entry.name);
    const absolutePath = path.join(currentAbsolutePath, entry.name);

    if (entry.isSymbolicLink()) {
      const resolvedPath = await fs.realpath(absolutePath).catch(() => "");
      const relativeResolved = path.relative(rootPath, resolvedPath);
      const escapesRoot = relativeResolved.startsWith("..") || path.isAbsolute(relativeResolved);
      const reason = escapesRoot ? "symlink escapes repo root" : "symlink skipped";
      state.repoTreeLines.push(`- ${relativePath} [blocked: ${reason}]`);
      state.blockedLines.push(`- ${relativePath} — blocked: ${reason}`);
      addIndexEntry(state, {
        path: relativePath,
        kind: "blocked",
        reason,
        size_bytes: null,
        content_type: "unknown",
        chunk: null,
      });
      continue;
    }

    const classification = classifyStaticPath(relativePath, entry.isDirectory());
    if (classification.kind === "excluded") {
      const suffix = entry.isDirectory() ? "/" : "";
      state.repoTreeLines.push(`- ${relativePath}${suffix} [excluded: ${classification.reason}]`);
      state.excludedLines.push(`- ${relativePath}${suffix} — excluded: ${classification.reason}`);
      addIndexEntry(state, {
        path: `${relativePath}${suffix}`,
        kind: "excluded",
        reason: classification.reason ?? "excluded",
        size_bytes: null,
        content_type: entry.isDirectory() ? "directory" : "unknown",
        chunk: null,
      });
      continue;
    }

    if (classification.kind === "blocked") {
      state.repoTreeLines.push(`- ${relativePath} [blocked: ${classification.reason}]`);
      state.blockedLines.push(`- ${relativePath} — blocked: ${classification.reason}`);
      addIndexEntry(state, {
        path: relativePath,
        kind: "blocked",
        reason: classification.reason ?? "blocked",
        size_bytes: null,
        content_type: entry.isDirectory() ? "directory" : "unknown",
        chunk: null,
      });
      continue;
    }

    if (entry.isDirectory()) {
      state.repoTreeLines.push(`- ${relativePath}/`);
      await walkRepo(rootPath, absolutePath, relativePath, state);
      continue;
    }

    if (!isSafeTextLike(relativePath)) {
      state.repoTreeLines.push(`- ${relativePath} [excluded: unsupported file type]`);
      state.excludedLines.push(`- ${relativePath} — excluded: unsupported file type`);
      addIndexEntry(state, {
        path: relativePath,
        kind: "excluded",
        reason: "unsupported file type",
        size_bytes: null,
        content_type: "unknown",
        chunk: null,
      });
      continue;
    }

    const inlineCandidate = await readInlineCandidate(absolutePath, relativePath);
    if (inlineCandidate.kind !== "included") {
      state.repoTreeLines.push(`- ${relativePath} [${inlineCandidate.kind}: ${inlineCandidate.reason}]`);
      if (inlineCandidate.kind === "blocked") {
        state.blockedLines.push(`- ${relativePath} — blocked: ${inlineCandidate.reason}`);
      } else {
        state.excludedLines.push(`- ${relativePath} — excluded: ${inlineCandidate.reason}`);
      }
      addIndexEntry(state, {
        path: relativePath,
        kind: inlineCandidate.kind,
        reason: inlineCandidate.reason,
        size_bytes: inlineCandidate.sizeBytes,
        content_type: inlineCandidate.contentType,
        chunk: null,
      });
      continue;
    }

    const markdownBytes = Buffer.byteLength(inlineCandidate.file.markdown, "utf8");
    if (state.totalInlineBytes + markdownBytes > PACK_TOTAL_INLINE_TARGET_MAX_BYTES) {
      state.repoTreeLines.push(`- ${relativePath} [excluded: pack total inline limit reached]`);
      state.excludedLines.push(`- ${relativePath} — excluded: pack total inline limit reached`);
      addIndexEntry(state, {
        path: relativePath,
        kind: "excluded",
        reason: "pack total inline limit reached",
        size_bytes: inlineCandidate.file.sizeBytes,
        content_type: "text",
        chunk: null,
      });
      continue;
    }

    state.totalInlineBytes += markdownBytes;
    state.repoTreeLines.push(`- ${relativePath} [included]`);
    state.includedFiles.push(inlineCandidate.file);
    addIndexEntry(state, {
      path: relativePath,
      kind: "included",
      reason: "included",
      size_bytes: inlineCandidate.file.sizeBytes,
      content_type: "text",
      chunk: null,
    });
  }
}

function assignChunks(state: ScanState): { fileName: string; content: string }[] {
  const parts: { fileName: string; content: string }[] = [];
  let currentPartNumber = 1;
  let currentLines = ["# Full Repo Context", ""];
  let currentBytes = Buffer.byteLength(currentLines.join("\n"), "utf8");

  const indexedByPath = new Map(state.indexEntries.map(entry => [entry.path, entry]));

  for (const includedFile of state.includedFiles) {
    const blockBytes = Buffer.byteLength(includedFile.markdown, "utf8");
    if (currentBytes > 0 && currentBytes + blockBytes > CHUNK_TARGET_MAX_BYTES && currentLines.length > 2) {
      parts.push({
        fileName: `full-repo-context-part-${String(currentPartNumber).padStart(3, "0")}.md`,
        content: currentLines.join("\n"),
      });
      currentPartNumber += 1;
      currentLines = ["# Full Repo Context", ""];
      currentBytes = Buffer.byteLength(currentLines.join("\n"), "utf8");
    }

    currentLines.push(includedFile.markdown);
    currentBytes += blockBytes;

    const entry = indexedByPath.get(includedFile.path);
    if (entry) {
      entry.chunk = `full-repo-context-part-${String(currentPartNumber).padStart(3, "0")}.md`;
    }
  }

  if (currentLines.length > 2) {
    parts.push({
      fileName: `full-repo-context-part-${String(currentPartNumber).padStart(3, "0")}.md`,
      content: currentLines.join("\n"),
    });
  }

  return parts;
}

function buildRepoTruthMarkdown(rootPath: string, mode: string, repoTruth: RepoTruth): string {
  return [
    "# Repo Truth",
    "",
    `root: ${rootPath}`,
    `mode: ${mode}`,
    "",
    "## Git",
    `branch: ${repoTruth.branch}`,
    `HEAD: ${repoTruth.head}`,
    `origin/main: ${repoTruth.originMain}`,
    "",
    "## Observation Status",
    `repository_observation_completeness: ${repoTruth.observationCompleteness}`,
    `repository_cleanliness: ${repoTruth.cleanliness}`,
    `commit_anchor_stability: ${repoTruth.headStability}`,
    `comparison_ref_stability: ${repoTruth.comparisonRefStability}`,
    `alignment: ${repoTruth.alignment}`,
    "",
    "## Tracked Dirty",
    ...buildObservationSection(repoTruth.trackedSection, "NONE"),
    "",
    "## Staged",
    ...buildObservationSection(repoTruth.stagedSection, "NONE"),
    "",
    "## Untracked",
    ...buildObservationSection(repoTruth.untrackedSection, "NONE"),
    "",
    "## Non-Authorization Boundary",
    "This repo visibility pack is read context only.",
    "It does not authorize implementation.",
    "Secret, credential, and token material must remain blocked or excluded rather than inlined.",
    "Codex still owns live repo truth and execution.",
    "",
  ].join("\n");
}

function buildSafeFilesIndexJson(state: ScanState, mode: string, rootPath: string): string {
  return `${JSON.stringify(
    {
      root: rootPath,
      mode,
      limits: {
        single_file_inline_max_bytes: SINGLE_FILE_INLINE_MAX_BYTES,
        pack_total_inline_target_max_bytes: PACK_TOTAL_INLINE_TARGET_MAX_BYTES,
        chunk_target_max_bytes: CHUNK_TARGET_MAX_BYTES,
      },
      files: state.indexEntries,
    },
    null,
    2,
  )}\n`;
}

function buildBootstrapSummaryMarkdown(
  rootPath: string,
  mode: string,
  repoTruth: RepoTruth,
  state: ScanState,
  contextParts: { fileName: string; content: string }[],
): string {
  const includedCount = state.indexEntries.filter(entry => entry.kind === "included").length;
  const excludedCount = state.indexEntries.filter(entry => entry.kind === "excluded").length;
  const blockedCount = state.indexEntries.filter(entry => entry.kind === "blocked").length;

  return [
    "# Repo Visibility Bootstrap Summary",
    "",
    `root: ${rootPath}`,
    `mode: ${mode}`,
    "",
    "## Repo Truth Summary",
    `branch: ${repoTruth.branch}`,
    `HEAD: ${repoTruth.head}`,
    `origin/main: ${repoTruth.originMain}`,
    "",
    "## Pack Summary",
    `included_files: ${includedCount}`,
    `excluded_entries: ${excludedCount}`,
    `blocked_sensitive_paths: ${blockedCount}`,
    "",
    "## Context Parts",
    ...buildBulletList(
      contextParts.map(part => part.fileName),
      "No inline context parts were generated.",
    ),
    "",
    "## Non-Authorization Boundary",
    "This repo visibility pack is read context only.",
    "It does not authorize implementation.",
    "Secret, credential, and token material must remain blocked or excluded rather than inlined.",
    "Codex still owns live repo truth and execution.",
    "",
  ].join("\n");
}

function resolveDefaultOutputPath(rootPath: string, now: Date): string {
  return path.join(rootPath, ".orchestrator", "repo-visibility", formatTimestamp(now));
}

export async function createRepoVisibilityPack(
  input: CreateRepoVisibilityPackInput,
): Promise<CreateRepoVisibilityPackResult> {
  if (input.mode !== SUPPORTED_MODE) {
    throw new Error(`Unsupported mode: ${input.mode}`);
  }

  const rootPath = path.resolve(input.rootPath);
  const rootStat = await fs.stat(rootPath).catch(() => null);
  if (!rootStat?.isDirectory()) {
    throw new Error(`Root path does not exist or is not a directory: ${rootPath}`);
  }

  const now = input.now?.() ?? new Date();
  const outputPath = path.resolve(input.outputPath ?? resolveDefaultOutputPath(rootPath, now));

  await ensureOutputDoesNotExist(outputPath);

  const repoTruth = await collectRepoTruth(rootPath);
  const scanState = createEmptyScanState();
  await walkRepo(rootPath, rootPath, "", scanState);
  const contextParts = assignChunks(scanState);

  await fs.mkdir(outputPath, { recursive: true });

  const repoTruthPath = path.join(outputPath, "repo-truth.md");
  const repoTreePath = path.join(outputPath, "repo-tree.txt");
  const safeFilesIndexPath = path.join(outputPath, "safe-files-index.json");
  const excludedFilesPath = path.join(outputPath, "excluded-files.md");
  const sensitivePathsBlockedPath = path.join(outputPath, "sensitive-paths-blocked.md");
  const bootstrapSummaryPath = path.join(outputPath, "bootstrap-summary.md");

  await Promise.all([
    fs.writeFile(repoTruthPath, buildRepoTruthMarkdown(rootPath, input.mode, repoTruth), "utf8"),
    fs.writeFile(repoTreePath, `${scanState.repoTreeLines.join("\n")}\n`, "utf8"),
    fs.writeFile(safeFilesIndexPath, buildSafeFilesIndexJson(scanState, input.mode, rootPath), "utf8"),
    fs.writeFile(excludedFilesPath, `${scanState.excludedLines.join("\n")}\n`, "utf8"),
    fs.writeFile(sensitivePathsBlockedPath, `${scanState.blockedLines.join("\n")}\n`, "utf8"),
    fs.writeFile(
      bootstrapSummaryPath,
      buildBootstrapSummaryMarkdown(rootPath, input.mode, repoTruth, scanState, contextParts),
      "utf8",
    ),
    ...contextParts.map(part => fs.writeFile(path.join(outputPath, part.fileName), part.content, "utf8")),
  ]);

  return {
    rootPath,
    mode: input.mode,
    outputPath,
    artifacts: {
      repoTruth: repoTruthPath,
      repoTree: repoTreePath,
      safeFilesIndex: safeFilesIndexPath,
      bootstrapSummary: bootstrapSummaryPath,
      excludedFiles: excludedFilesPath,
      sensitivePathsBlocked: sensitivePathsBlockedPath,
      contextParts: contextParts.map(part => path.join(outputPath, part.fileName)),
    },
  };
}
