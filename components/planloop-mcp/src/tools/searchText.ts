import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  PolicyContext,
  ResolvedPath,
  RootPolicyContext,
  ToolState,
} from "../policy.js";
import {
  PolicyError,
  createToolState,
  formatScopedPath,
  isDeniedRelativePath,
  parseScopedPath,
  requireRepositoryAlias,
  resolveScopedPath,
  readTextFile,
  MAX_BOUNDED_READ_SOURCE_BYTES,
  scopePathForRepositoryAlias,
  toErrorEnvelope,
  truncateText,
  ripgrepDenyGlobArgs,
} from "../policy.js";
import type {
  SearchMatchRecord,
  SearchResultRecord,
  ToolEnvelope,
} from "../types.js";
import { CODEX_CONFIG_DIAGNOSTICS_ALIAS, isCodexDiagnosticsReference } from "../codexConfigDiagnostics.js";
import {
  assertSourceAvailable,
  sourceAuthorityError,
  sourceAuthorityFor,
  sourceAuthoritySchema,
  sourceScopeSchema,
  type SourceAuthorityEnvelope,
} from "../repositorySourceAuthority.js";

export const searchTextInputSchema = z.object({
  repository_alias: z.string().optional(),
  query: z.string(),
  relative_path: z.string().optional().default(""),
  source_scope: sourceScopeSchema.optional(),
}).strict();

const searchTextOutputSchema = z.object({
  tool: z.literal("search_text"),
  root_label: z.string(),
  path_scope: z.string(),
  truncated: z.boolean(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
  source_authority: sourceAuthoritySchema,
  data: z.object({
    query: z.string(),
    matches: z.array(
      z.object({
        path: z.string(),
        line: z.number(),
        column: z.number(),
        preview: z.string(),
        content_digest: z.string().nullable().optional(),
        digest_basis: z.enum(["COMPLETE_SOURCE_BYTES", "UNAVAILABLE"]).optional(),
        observed_at: z.string().optional(),
      }),
    ),
    total_matches: z.number(),
    scope_complete: z.boolean(),
    scope_content_identity: z.enum(["PROVEN", "PARTIAL", "NOT_PROVEN"]),
    scope_content_digest: z.string().regex(/^[a-f0-9]{64}$/iu).nullable(),
    observed_at: z.string().nullable(),
  }),
});

const SEARCH_DEADLINE_MS = 5_000;
const SEARCH_KILL_GRACE_MS = 250;
const FALLBACK_MAX_VISITED_ENTRIES = 10_000;
const FALLBACK_MAX_DEPTH = 32;

interface FallbackSearchBudget {
  visitedEntries: number;
  deadlineAt: number;
}

function validateQuery(query: string, context: PolicyContext): string {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new PolicyError("empty_query", "search_text query must not be empty.");
  }

  if (trimmed.length > context.config.maxQueryLength) {
    throw new PolicyError(
      "query_too_long",
      `search_text query exceeds max length of ${context.config.maxQueryLength}.`,
    );
  }

  return trimmed;
}

function parseRgOutput(stdout: string): SearchMatchRecord[] {
  return stdout
    .split("\n")
    .filter(Boolean)
    .map(line => {
      const [filePath, lineNo, columnNo, ...rest] = line.split(":");
      return {
        path: filePath,
        line: Number(lineNo),
        column: Number(columnNo),
        preview: rest.join(":"),
      };
    })
    .filter(match => Number.isFinite(match.line) && Number.isFinite(match.column));
}

function matchesFromText(
  content: string,
  query: string,
  context: PolicyContext,
  root: RootPolicyContext,
  relativePath: string,
  state: ToolState,
  identity?: { digest: string; observedAt: string },
): { matches: SearchMatchRecord[]; totalMatches: number } {
  const matches: SearchMatchRecord[] = [];
  let totalMatches = 0;
  let lineStart = 0;
  let lineNumber = 1;
  const addLine = (line: string): void => {
    const column = line.indexOf(query);
    if (column === -1) return;
    totalMatches += 1;
    if (matches.length >= context.config.maxSearchResults) return;
    matches.push({
      path: formatScopedPath(context, root.alias, relativePath),
      line: lineNumber,
      // ripgrep reports 1-based UTF-8 byte columns; mirror that in the
      // filesystem path so a later read can address the same match.
      column: Buffer.byteLength(line.slice(0, column), "utf8") + 1,
      preview: truncatePreview(line, context, state),
      ...(identity
        ? {
            content_digest: identity.digest,
            digest_basis: "COMPLETE_SOURCE_BYTES" as const,
            observed_at: identity.observedAt,
          }
        : {}),
    });
  };
  // Walk line boundaries without allocating a second full-file array. A
  // bounded single-file search can inspect up to the segmented-source limit,
  // while retaining only the configured number of previews.
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== "\n" && content[index] !== "\r") continue;
    addLine(content.slice(lineStart, index));
    if (content[index] === "\r" && content[index + 1] === "\n") index += 1;
    lineStart = index + 1;
    lineNumber += 1;
  }
  if (lineStart < content.length) addLine(content.slice(lineStart));
  return { matches, totalMatches };
}

async function searchSingleFileSnapshot(
  scope: ResolvedPath,
  context: PolicyContext,
  root: RootPolicyContext,
  query: string,
  state: ToolState,
): Promise<{ matches: SearchMatchRecord[]; totalMatches: number; observedAt: string; contentDigest: string; readable: true }> {
  const read = await readTextFile(context, scope, {
    allowBoundedLargeFile: scope.stat.size <= MAX_BOUNDED_READ_SOURCE_BYTES,
  });
  const relativePath = path
    .relative(root.rootRealPath, scope.realPath)
    .replaceAll(path.sep, "/");
  const matched = matchesFromText(
    read.content,
    query,
    context,
    root,
    relativePath,
    state,
    { digest: read.fullSourceContentDigest, observedAt: read.readObservation.observedAt },
  );
  return {
    matches: matched.matches,
    totalMatches: matched.totalMatches,
    observedAt: read.readObservation.observedAt,
    contentDigest: read.fullSourceContentDigest,
    readable: true,
  };
}

function scopeRealPathForRipgrep(scope: ResolvedPath, root: RootPolicyContext): string {
  return scope.relativePath === "." ? root.rootRealPath : scope.realPath;
}

function formatRipgrepMaxFilesize(bytes: number): string {
  if (bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)}M`;
  }

  if (bytes % 1024 === 0) {
    return `${bytes / 1024}K`;
  }

  return String(bytes);
}

function truncatePreview(
  preview: string,
  context: PolicyContext,
  state: ToolState,
): string {
  if (Buffer.byteLength(preview, "utf8") <= context.config.maxPreviewBytesPerMatch) {
    return preview;
  }

  state.truncated = true;
  state.warnings.push({
    code: "truncated_match_preview",
    message: `Match preview truncated to ${context.config.maxPreviewBytesPerMatch} bytes.`,
  });
  const marker = "...[truncated]";
  const source = Buffer.from(preview, "utf8");
  const markerBytes = Buffer.byteLength(marker, "utf8");
  const prefixLimit = Math.max(0, context.config.maxPreviewBytesPerMatch - markerBytes);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let end = Math.min(prefixLimit, source.length); end >= 0; end -= 1) {
    try {
      const prefix = decoder.decode(source.subarray(0, end));
      const candidate = `${prefix}${marker}`;
      if (Buffer.byteLength(candidate, "utf8") <= context.config.maxPreviewBytesPerMatch) return candidate;
    } catch {
      // Move back to a valid UTF-8 boundary.
    }
  }
  return markerBytes <= context.config.maxPreviewBytesPerMatch
    ? marker
    : decoder.decode(Buffer.from(marker, "utf8").subarray(0, context.config.maxPreviewBytesPerMatch));
}

function enforceSearchOutputBudget(
  query: string,
  matches: SearchMatchRecord[],
  context: PolicyContext,
  state: ToolState,
  totalMatches = matches.length,
): SearchResultRecord {
  const accepted: SearchMatchRecord[] = [];

  for (const match of matches) {
    const candidate: SearchMatchRecord = {
      ...match,
      preview: truncatePreview(match.preview, context, state),
    };

    const trial: SearchResultRecord = {
      query,
      matches: [...accepted, candidate],
      total_matches: totalMatches,
      // Reserve the final provenance fields while selecting matches so the
      // structured-content budget cannot be exceeded merely by appending
      // scope identity after the loop.
      scope_complete: false,
      scope_content_identity: "NOT_PROVEN",
      // Reserve the maximum serialized digest width even when the final
      // scope is a directory or an unavailable binary file.
      scope_content_digest: "0".repeat(64),
      observed_at: null,
    };

    if (
      Buffer.byteLength(JSON.stringify(trial), "utf8") >
      context.config.maxStructuredContentBytes
    ) {
      state.truncated = true;
      state.warnings.push({
        code: "structured_content_budget",
        message: `Structured content capped at ${context.config.maxStructuredContentBytes} bytes.`,
      });
      break;
    }

    accepted.push(candidate);
  }

  return {
    query,
    matches: accepted,
    total_matches: totalMatches,
  };
}

/** Attach a content-sensitive identity to each matched canonical path.  The
 * search engine remains bounded and readonly; the identity read is only a
 * follow-up observation used to prevent a later read from consuming stale
 * search evidence.
 */
async function attachMatchIdentities(
  matches: SearchMatchRecord[],
): Promise<{ matches: SearchMatchRecord[]; observedAt: string | null }> {
  // A digest is decision-grade only when it was produced from the exact bytes
  // that the search loop inspected.  ripgrep does not return a content
  // snapshot, so its matches remain explicitly unavailable instead of being
  // relabeled with a later, potentially different read.
  const observedAt = matches.find(match => match.observed_at)?.observed_at ?? null;
  return {
    matches: matches.map(match => {
      return match.content_digest
        ? match
        : { ...match, content_digest: null, digest_basis: "UNAVAILABLE" as const };
    }),
    observedAt,
  };
}

async function runRipgrep(
  query: string,
  scope: ResolvedPath,
  context: PolicyContext,
  state: ToolState,
  root: RootPolicyContext,
): Promise<SearchMatchRecord[] | null> {
  const executablePath = context.searchEngine.executablePath;
  if (context.searchEngine.kind !== "ripgrep" || !executablePath) {
    state.warnings.push({
      code: "rg_unavailable",
      message: "ripgrep not found; using filesystem fallback search.",
    });
    return null;
  }

  const args = [
    "--line-number",
    "--column",
    "--with-filename",
    "--hidden",
    "--fixed-strings",
    "--no-config",
    "--max-count",
    String(context.config.maxSearchResults),
    "--max-filesize",
    formatRipgrepMaxFilesize(context.config.maxFileBytes),
    ...ripgrepDenyGlobArgs(),
    "--",
    query,
    scopeRealPathForRipgrep(scope, root),
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(executablePath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const capturedLines: string[] = [];
    const captureByteLimit = Math.max(context.config.maxStructuredContentBytes * 2, 8_192);
    let capturedBytes = 0;
    let pending = "";
    let stderr = "";
    let terminatedForBudget = false;
    let terminatedForTimeout = false;
    let killTimer: NodeJS.Timeout | undefined;

    const deadlineTimer = setTimeout(() => {
      if (terminatedForBudget || terminatedForTimeout) return;
      terminatedForTimeout = true;
      state.truncated = true;
      state.warnings.push({
        code: "search_timeout",
        message: `Search stopped after the ${SEARCH_DEADLINE_MS}ms request deadline.`,
      });
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), SEARCH_KILL_GRACE_MS);
    }, SEARCH_DEADLINE_MS);

    const markTruncated = () => {
      if (!state.warnings.some(warning => warning.code === "max_search_results")) {
        state.warnings.push({
          code: "max_search_results",
          message: `Search capped at ${context.config.maxSearchResults} results.`,
        });
      }
      state.truncated = true;
    };

    const stopForBudget = () => {
      if (terminatedForBudget) return;
      terminatedForBudget = true;
      markTruncated();
      child.kill("SIGTERM");
    };

    const acceptLine = (line: string) => {
      if (!line) return;
      const lineBytes = Buffer.byteLength(line, "utf8") + 1;
      if (capturedLines.length >= context.config.maxSearchResults || capturedBytes + lineBytes > captureByteLimit) {
        stopForBudget();
        return;
      }
      capturedLines.push(line);
      capturedBytes += lineBytes;
      if (capturedLines.length >= context.config.maxSearchResults) stopForBudget();
    };

    child.stdout.on("data", chunk => {
      if (terminatedForBudget) return;
      pending += chunk.toString("utf8");
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        acceptLine(line);
        if (terminatedForBudget) break;
      }
      if (Buffer.byteLength(pending, "utf8") > captureByteLimit) stopForBudget();
    });

    child.stderr.on("data", chunk => {
      if (Buffer.byteLength(stderr, "utf8") < 8_192) {
        stderr += chunk.toString("utf8").slice(0, 8_192 - Buffer.byteLength(stderr, "utf8"));
      }
    });

    child.on("error", error => {
      clearTimeout(deadlineTimer);
      if (killTimer) clearTimeout(killTimer);
      reject(error);
    });
    child.on("close", code => {
      clearTimeout(deadlineTimer);
      if (killTimer) clearTimeout(killTimer);
      if (!terminatedForBudget && pending) acceptLine(pending);
      if (code === 0 || code === 1 || terminatedForBudget || terminatedForTimeout) {
        const matches = parseRgOutput(capturedLines.join("\n")).map(match => ({
          ...match,
          path: formatScopedPath(context, root.alias, (() => {
            const absoluteMatchPath = path.isAbsolute(match.path)
              ? match.path
              : path.resolve(process.cwd(), match.path);
            return (
              path.relative(root.rootRealPath, absoluteMatchPath).replaceAll(path.sep, "/") ||
              "."
            );
          })()),
        }));
        resolve(matches);
        return;
      }

      reject(
        new Error(stderr.trim() || `ripgrep exited with unexpected status ${code}`),
      );
    });
  });
}

async function fallbackSearchDirectory(
  directory: string,
  context: PolicyContext,
  root: RootPolicyContext,
  query: string,
  state: ToolState,
  matches: SearchMatchRecord[],
  budget: FallbackSearchBudget,
  depth: number,
): Promise<void> {
  if (matches.length >= context.config.maxSearchResults) {
    return;
  }

  if (depth > FALLBACK_MAX_DEPTH || Date.now() >= budget.deadlineAt || budget.visitedEntries >= FALLBACK_MAX_VISITED_ENTRIES) {
    state.truncated = true;
    if (!state.warnings.some(warning => warning.code === "search_work_budget")) {
      state.warnings.push({
        code: "search_work_budget",
        message: "Filesystem fallback search stopped at its bounded traversal budget.",
      });
    }
    return;
  }

  const entries = await fs.opendir(directory);
  for await (const entry of entries) {
    budget.visitedEntries += 1;
    if (Date.now() >= budget.deadlineAt || budget.visitedEntries > FALLBACK_MAX_VISITED_ENTRIES) {
      state.truncated = true;
      if (!state.warnings.some(warning => warning.code === "search_work_budget")) {
        state.warnings.push({ code: "search_work_budget", message: "Filesystem fallback search stopped at its bounded traversal budget." });
      }
      return;
    }
    if (matches.length >= context.config.maxSearchResults) {
      state.truncated = true;
      state.warnings.push({
        code: "max_search_results",
        message: `Search capped at ${context.config.maxSearchResults} results.`,
      });
      return;
    }

    const absolutePath = path.join(directory, entry.name);
    const relativePath = path
      .relative(root.rootRealPath, absolutePath)
      .replaceAll(path.sep, "/");

    if (isDeniedRelativePath(context, relativePath)) {
      continue;
    }

    if (entry.isSymbolicLink()) {
      try {
        const realPath = await fs.realpath(absolutePath);
        const relativeToRoot = path.relative(root.rootRealPath, realPath);
        if (relativeToRoot === ".." || relativeToRoot.startsWith(`..${path.sep}`)) {
          continue;
        }
      } catch {
        continue;
      }
    }

    if (entry.isDirectory()) {
      await fallbackSearchDirectory(absolutePath, context, root, query, state, matches, budget, depth + 1);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const stat = await fs.stat(absolutePath);
    if (stat.size > context.config.maxFileBytes) {
      continue;
    }

    let readResult: Awaited<ReturnType<typeof readTextFile>>;
    try {
      readResult = await readTextFile(context, {
        alias: root.alias,
        rootLabel: root.rootLabel,
        absolutePath,
        realPath: absolutePath,
        relativePath,
        stat,
      });
    } catch (error) {
      if (error instanceof PolicyError && error.code === "binary_file") continue;
      throw error;
    }
    const fileMatches = matchesFromText(
      readResult.content,
      query,
      context,
      root,
      relativePath,
      state,
      { digest: readResult.fullSourceContentDigest, observedAt: readResult.readObservation.observedAt },
    );
    matches.push(...fileMatches.matches);

    if (matches.length >= context.config.maxSearchResults) {
      state.truncated = true;
      state.warnings.push({
        code: "max_search_results",
        message: `Search capped at ${context.config.maxSearchResults} results.`,
      });
      return;
    }
  }
}

async function fallbackSearch(
  query: string,
  scope: ResolvedPath,
  context: PolicyContext,
  state: ToolState,
  root: RootPolicyContext,
): Promise<SearchMatchRecord[]> {
  const matches: SearchMatchRecord[] = [];

  if (scope.stat.isFile()) {
    const relativePath = path
      .relative(root.rootRealPath, scope.realPath)
      .replaceAll(path.sep, "/");
    if (!isDeniedRelativePath(context, relativePath) && scope.stat.size <= context.config.maxFileBytes) {
      try {
        const snapshot = await searchSingleFileSnapshot(scope, context, root, query, state);
        matches.push(...snapshot.matches);
      } catch (error) {
        if (!(error instanceof PolicyError && error.code === "binary_file")) throw error;
      }
    }
    return matches.slice(0, context.config.maxSearchResults);
  }

  await fallbackSearchDirectory(
    scope.realPath,
    context,
    root,
    query,
    state,
    matches,
    { visitedEntries: 0, deadlineAt: Date.now() + SEARCH_DEADLINE_MS },
    0,
  );
  return matches;
}

export function registerSearchTextTool(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "search_text",
    {
      description: "Search safe text files under the allowlisted root.",
      inputSchema: searchTextInputSchema,
      outputSchema: searchTextOutputSchema,
    },
    async ({ repository_alias, query, relative_path, source_scope }) => {
      const state = createToolState();
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, source_scope);

      try {
        if (!context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS) && isCodexDiagnosticsReference(repository_alias, relative_path ?? "")) {
          throw new PolicyError("codex_diagnostics_read_file_only", "Masked Codex config diagnostics cannot be searched.");
        }
        sourceAuthority = sourceAuthorityFor(context, { requestedScope: source_scope });
        assertSourceAvailable(sourceAuthority);
        if (sourceAuthority.resolution === "PARTIAL") {
          state.warnings.push({ code: "remote_provider_unavailable", message: "Remote repository observation is unavailable; returning local data only." });
        }
        requireRepositoryAlias(context, repository_alias);
        const normalizedQuery = validateQuery(query, context);
        const rawScope = relative_path ?? "";
        const scopeInput = scopePathForRepositoryAlias(context, repository_alias, rawScope);
        const parsedScope = parseScopedPath(context, scopeInput);
        if (parsedScope.virtualRoot) {
          throw new PolicyError(
            "missing_root_alias",
            "Multi-root paths must start with a configured root alias.",
          );
        }
        const scope = await resolveScopedPath(context, scopeInput);
        const pathScope = formatScopedPath(
          context,
          parsedScope.root.alias,
          scope.relativePath,
        );
        let matches: SearchMatchRecord[];
        let exactTotalMatches: number | undefined;
        let scopeComplete = false;
        let scopeContentIdentity: "PROVEN" | "PARTIAL" | "NOT_PROVEN" = "NOT_PROVEN";
        let scopeContentDigest: string | null = null;
        let observedAt: string | null = null;
        if (scope.stat.isFile()) {
          // A single-file search uses one descriptor-backed snapshot for both
          // matching and hashing. This is the only path that can honestly
          // claim a complete scope identity, including zero hits.
          const snapshot = await searchSingleFileSnapshot(scope, context, parsedScope.root, normalizedQuery, state).catch(error => {
            if (error instanceof PolicyError && error.code === "binary_file") {
              return { matches: [], totalMatches: 0, observedAt: null, contentDigest: null, readable: false as const };
            }
            throw error;
          });
          matches = snapshot.matches;
          exactTotalMatches = snapshot.totalMatches;
          scopeContentDigest = snapshot.contentDigest;
          observedAt = snapshot.observedAt;
          if (snapshot.totalMatches > context.config.maxSearchResults) {
            state.truncated = true;
            state.warnings.push({
              code: "max_search_results",
              message: `Search capped at ${context.config.maxSearchResults} results.`,
            });
            matches = matches.slice(0, context.config.maxSearchResults);
          }
          scopeComplete = snapshot.readable && !state.truncated;
          scopeContentIdentity = scopeComplete ? "PROVEN" : snapshot.readable ? "PARTIAL" : "NOT_PROVEN";
        } else {
          matches =
            (await runRipgrep(normalizedQuery, scope, context, state, parsedScope.root)) ??
            (await fallbackSearch(normalizedQuery, scope, context, state, parsedScope.root));
          const identified = await attachMatchIdentities(matches.slice(0, context.config.maxSearchResults));
          matches = identified.matches;
          observedAt = identified.observedAt;
          if (matches.some(match => match.content_digest)) {
            scopeContentIdentity = "PARTIAL";
          }
        }

        state.warnings.push({
          code: "repository_state_not_observed",
          message: "search_text completeness describes content scope only; HEAD and repository-wide Git status are not collected. Use repo_git_snapshot_get for a complete fresh Git snapshot.",
        });
        const budgetedData = enforceSearchOutputBudget(
          normalizedQuery,
          matches,
          context,
          state,
          exactTotalMatches ?? matches.length,
        );
        if (state.truncated && scopeComplete) {
          scopeComplete = false;
          scopeContentIdentity = scopeContentIdentity === "PROVEN" ? "PARTIAL" : scopeContentIdentity;
        }
        budgetedData.scope_complete = scopeComplete;
        budgetedData.scope_content_identity = scopeContentIdentity;
        budgetedData.scope_content_digest = scopeContentDigest;
        budgetedData.observed_at = observedAt;

        const output: ToolEnvelope<SearchResultRecord> = {
          tool: "search_text",
          root_label: context.config.rootLabel,
          path_scope: pathScope,
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: budgetedData,
        };

        const unboundedText = JSON.stringify(output, null, 2);
        if (Buffer.byteLength(unboundedText, "utf8") > context.config.maxOutputBytes && output.data.scope_complete) {
          output.data.scope_complete = false;
          output.data.scope_content_identity = output.data.scope_content_identity === "PROVEN" ? "PARTIAL" : output.data.scope_content_identity;
          output.data.scope_content_digest = null;
        }
        const text = truncateText(JSON.stringify(output, null, 2), context.config.maxOutputBytes, state);
        output.truncated = state.truncated;
        output.warnings = state.warnings;

        return {
          content: [{ type: "text", text }],
          structuredContent: output,
        };
      } catch (error) {
        state.errors.push(toErrorEnvelope(error));
        const output: ToolEnvelope<SearchResultRecord> = {
          tool: "search_text",
          root_label: context.config.rootLabel,
          path_scope: relative_path || ".",
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: {
            query,
            matches: [],
            total_matches: 0,
            scope_complete: false,
            scope_content_identity: "NOT_PROVEN",
            scope_content_digest: null,
            observed_at: null,
          },
        };

        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
          isError: true,
        };
      }
    },
  );
}
