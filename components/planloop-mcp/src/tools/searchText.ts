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
  isBinaryBuffer,
  isDeniedRelativePath,
  parseScopedPath,
  requireRepositoryAlias,
  resolveScopedPath,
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
import {
  assertSourceAvailable,
  sourceAuthorityError,
  sourceAuthorityFor,
  sourceAuthoritySchema,
  sourceScopeSchema,
  type SourceAuthorityEnvelope,
} from "../repositorySourceAuthority.js";

const searchTextInputSchema = z.object({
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
      }),
    ),
    total_matches: z.number(),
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

  let current = preview;
  while (
    Buffer.byteLength(current, "utf8") > context.config.maxPreviewBytesPerMatch
  ) {
    current = current.slice(0, Math.max(0, current.length - 64));
  }

  return `${current}...[truncated]`;
}

function enforceSearchOutputBudget(
  query: string,
  matches: SearchMatchRecord[],
  context: PolicyContext,
  state: ToolState,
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
      total_matches: matches.length,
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
    total_matches: matches.length,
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

    const buffer = await fs.readFile(absolutePath);
    if (isBinaryBuffer(buffer)) {
      continue;
    }

    const content = buffer.toString("utf8");
    const lines = content.split(/\r?\n/u);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const column = lines[lineIndex].indexOf(query);
      if (column !== -1) {
        matches.push({
          path: formatScopedPath(context, root.alias, relativePath),
          line: lineIndex + 1,
          // ripgrep reports 1-based UTF-8 byte columns; mirror that in the
          // filesystem fallback instead of returning a UTF-16 string index.
          column: Buffer.byteLength(lines[lineIndex].slice(0, column), "utf8") + 1,
          preview: lines[lineIndex],
        });
      }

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
      const buffer = await fs.readFile(scope.realPath);
      if (!isBinaryBuffer(buffer)) {
        const lines = buffer.toString("utf8").split(/\r?\n/u);
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
          const column = lines[lineIndex].indexOf(query);
          if (column !== -1) {
            matches.push({
              path: formatScopedPath(context, root.alias, relativePath),
              line: lineIndex + 1,
              column: Buffer.byteLength(lines[lineIndex].slice(0, column), "utf8") + 1,
              preview: lines[lineIndex],
            });
          }
        }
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
        const matches =
          (await runRipgrep(normalizedQuery, scope, context, state, parsedScope.root)) ??
          (await fallbackSearch(normalizedQuery, scope, context, state, parsedScope.root));

        const budgetedData = enforceSearchOutputBudget(
          normalizedQuery,
          matches.slice(0, context.config.maxSearchResults),
          context,
          state,
        );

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

        const text = truncateText(
          JSON.stringify(output, null, 2),
          context.config.maxOutputBytes,
          state,
        );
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
