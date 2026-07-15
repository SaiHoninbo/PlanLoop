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
  normalizeRelativePath,
  parseScopedPath,
  resolveScopedPath,
  toErrorEnvelope,
  truncateText,
} from "../policy.js";
import type {
  SearchMatchRecord,
  SearchResultRecord,
  ToolEnvelope,
} from "../types.js";

const searchTextInputSchema = z.object({
  query: z.string(),
  relative_path: z.string().optional().default(""),
});

const searchTextOutputSchema = z.object({
  tool: z.literal("search_text"),
  root_label: z.string(),
  path_scope: z.string(),
  truncated: z.boolean(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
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

async function commandExists(command: string): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn("which", [command]);
    child.on("close", code => resolve(code === 0));
    child.on("error", () => resolve(false));
  });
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
  const hasRg = await commandExists("rg");
  if (!hasRg) {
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
    "--max-count",
    String(context.config.maxSearchResults),
    "--max-filesize",
    formatRipgrepMaxFilesize(context.config.maxFileBytes),
    "--glob",
    "!.env",
    "--glob",
    "!.env.*",
    "--glob",
    "!*.pem",
    "--glob",
    "!*.key",
    "--glob",
    "!id_rsa",
    "--glob",
    "!.git",
    "--glob",
    "!.git/**",
    "--glob",
    "!node_modules",
    "--glob",
    "!node_modules/**",
    "--glob",
    "!dist",
    "--glob",
    "!dist/**",
    "--glob",
    "!build",
    "--glob",
    "!build/**",
    "--glob",
    "!.next",
    "--glob",
    "!.next/**",
    query,
    scopeRealPathForRipgrep(scope, root),
  ];

  return new Promise((resolve, reject) => {
    const child = spawn("rg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", chunk => {
      stdout += chunk.toString("utf8");
    });

    child.stderr.on("data", chunk => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", reject);
    child.on("close", code => {
      if (code === 0 || code === 1) {
        const matches = parseRgOutput(stdout).map(match => ({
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
): Promise<void> {
  if (matches.length >= context.config.maxSearchResults) {
    return;
  }

  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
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
      .relative(root.rootPath, absolutePath)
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
      await fallbackSearchDirectory(absolutePath, context, root, query, state, matches);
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
          column: column + 1,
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
      .relative(root.rootPath, scope.absolutePath)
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
              column: column + 1,
              preview: lines[lineIndex],
            });
          }
        }
      }
    }
    return matches.slice(0, context.config.maxSearchResults);
  }

  await fallbackSearchDirectory(scope.realPath, context, root, query, state, matches);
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
    async ({ query, relative_path }) => {
      const state = createToolState();

      try {
        const normalizedQuery = validateQuery(query, context);
        const rawScope = relative_path ?? "";
        const scopeInput = normalizeRelativePath(rawScope);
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
