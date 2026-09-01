import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { projectBoundedText } from "../boundedTextRead.js";
import type { PolicyContext } from "../policy.js";
import {
  PolicyError,
  createToolState,
  formatScopedPath,
  isMultiRoot,
  requireRepositoryAlias,
  readTextFile,
  normalizeRelativePath,
  resolveScopedPath,
  scopePathForRepositoryAlias,
  toErrorEnvelope,
} from "../policy.js";
import type { ErrorEnvelope, ToolEnvelope, WarningEnvelope } from "../types.js";
import {
  assertSourceAvailable,
  sourceAuthorityError,
  sourceAuthorityFor,
  sourceAuthoritySchema,
  sourceScopeSchema,
  type SourceAuthorityEnvelope,
} from "../repositorySourceAuthority.js";

const DEFAULT_ITEM_MAX_BYTES = 8 * 1024;
const HARD_ITEM_MAX_BYTES = 16 * 1024;
const MAX_REQUESTS = 8;
const AGGREGATE_RESERVE_BYTES = 4 * 1024;

const readFilesItemSchema = z.object({
  relative_path: z.string(),
  start_line: z.number().int().positive().optional(),
  max_lines: z.number().int().positive().optional(),
  max_bytes: z.number().int().positive().optional(),
  preview: z.boolean().optional(),
}).strict();

const readFilesInputSchema = z.object({
  repository_alias: z.string().optional(),
  source_scope: sourceScopeSchema.optional(),
  requests: z.array(readFilesItemSchema).min(1).max(MAX_REQUESTS),
}).strict();

const readFilesOutputSchema = z.object({
  tool: z.literal("read_files"),
  root_label: z.string(),
  path_scope: z.string(),
  truncated: z.boolean(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
  source_authority: sourceAuthoritySchema,
  data: z.object({
    items: z.array(z.object({
      requested_path: z.string(),
      path: z.string(),
      content: z.string(),
      byte_length: z.number(),
      returned_byte_length: z.number(),
      truncated: z.boolean(),
      range: z.object({
        requested_start_line: z.number().nullable(),
        requested_max_lines: z.number().nullable(),
        returned_start_line: z.number().nullable(),
        returned_end_line: z.number().nullable(),
      }).nullable(),
      warnings: z.array(z.object({ code: z.string(), message: z.string() })),
      errors: z.array(z.object({ code: z.string(), message: z.string() })),
    })),
  }),
});

type ReadFilesItem = z.infer<typeof readFilesItemSchema>;
type ReadFilesItemResult = {
  requested_path: string;
  path: string;
  content: string;
  byte_length: number;
  returned_byte_length: number;
  truncated: boolean;
  range: {
    requested_start_line: number | null;
    requested_max_lines: number | null;
    returned_start_line: number | null;
    returned_end_line: number | null;
  } | null;
  warnings: WarningEnvelope[];
  errors: ErrorEnvelope[];
};

function emptyItem(requestedPath: string, errors: ErrorEnvelope[] = []): ReadFilesItemResult {
  return {
    requested_path: requestedPath,
    path: requestedPath,
    content: "",
    byte_length: 0,
    returned_byte_length: 0,
    truncated: false,
    range: null,
    warnings: [],
    errors,
  };
}

function asRange(projection: ReturnType<typeof projectBoundedText>): ReadFilesItemResult["range"] {
  return projection.range
    ? {
        requested_start_line: projection.range.requestedStartLine,
        requested_max_lines: projection.range.requestedMaxLines,
        returned_start_line: projection.range.returnedStartLine,
        returned_end_line: projection.range.returnedEndLine,
      }
    : null;
}

function budgetErrorItem(item: ReadFilesItem): ReadFilesItemResult {
  return emptyItem(item.relative_path, [{
    code: "structured_content_budget",
    message: "Batch output budget was exhausted before this item could be returned.",
  }]);
}

function assertOptionalPositiveInteger(value: unknown, name: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) <= 0)) {
    throw new PolicyError("invalid_argument", `${name} must be a positive integer.`);
  }
}

function utf8Prefix(input: string, maxBytes: number): string {
  const bytes = Buffer.from(input, "utf8");
  if (bytes.byteLength <= maxBytes) return input;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let end = Math.max(0, maxBytes); end >= 0; end -= 1) {
    try {
      return decoder.decode(bytes.subarray(0, end));
    } catch {
      // Drop a partial code point and retry.
    }
  }
  return "";
}

function inferBatchRepositoryAlias(
  context: PolicyContext,
  requestedAlias: string | undefined,
  requests: ReadFilesItem[],
): string | undefined {
  if (!isMultiRoot(context) || requestedAlias !== undefined) return requestedAlias;
  let inferred: string | undefined;
  for (const item of requests) {
    const normalized = normalizeRelativePath(item.relative_path);
    if (normalized === ".") {
      throw new PolicyError("missing_root_alias", "Multi-root paths must start with a configured root alias.");
    }
    const alias = normalized.split("/")[0]?.toLowerCase();
    if (!alias || !context.rootByAlias.has(alias)) {
      throw new PolicyError("unknown_root_alias", `Unknown root alias: ${alias ?? ""}`);
    }
    if (inferred === undefined) inferred = alias;
    if (inferred !== alias) {
      throw new PolicyError("REPOSITORY_ALIAS_MISMATCH", "All read_files items must use one repository binding.");
    }
  }
  return inferred;
}

export function registerReadFilesTool(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "read_files",
    {
      description: "Read a bounded batch of safe text files from one allowlisted repository root.",
      inputSchema: readFilesInputSchema,
      outputSchema: readFilesOutputSchema,
    },
    async ({ repository_alias, source_scope, requests }) => {
      const state = createToolState();
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, source_scope);
      try {
        if (!Array.isArray(requests) || requests.length < 1 || requests.length > MAX_REQUESTS) {
          throw new PolicyError("invalid_batch_size", `requests must contain between 1 and ${MAX_REQUESTS} items.`);
        }
        sourceAuthority = sourceAuthorityFor(context, { requestedScope: source_scope });
        assertSourceAvailable(sourceAuthority);
        if (sourceAuthority.resolution === "PARTIAL") {
          state.warnings.push({ code: "remote_provider_unavailable", message: "Remote repository observation is unavailable; returning local data only." });
        }
        const normalizedRepositoryAlias = requireRepositoryAlias(context, repository_alias);
        if (
          normalizedRepositoryAlias !== undefined &&
          isMultiRoot(context) &&
          !context.rootByAlias.has(normalizedRepositoryAlias)
        ) {
          throw new PolicyError(
            "REPOSITORY_ALIAS_NOT_FOUND",
            "repository_alias does not match a configured repository.",
          );
        }
        const batchRepositoryAlias = inferBatchRepositoryAlias(context, normalizedRepositoryAlias, requests);
        const items: ReadFilesItemResult[] = [];
        const aggregateBudget = Math.max(1_024, context.config.maxStructuredContentBytes - AGGREGATE_RESERVE_BYTES);
        const makeEnvelope = (candidateItems: ReadFilesItemResult[]) => ({
          tool: "read_files" as const,
          root_label: context.config.rootLabel,
          path_scope: ".",
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: { items: candidateItems },
        });
        for (const item of requests) {
          let result: ReadFilesItemResult;
          try {
            if (!item || typeof item.relative_path !== "string") {
              throw new PolicyError("invalid_argument", "relative_path is required.");
            }
            assertOptionalPositiveInteger(item.start_line, "start_line");
            assertOptionalPositiveInteger(item.max_lines, "max_lines");
            assertOptionalPositiveInteger(item.max_bytes, "max_bytes");
            if (item.relative_path.trim() === "" || item.relative_path.trim() === ".") {
              if (isMultiRoot(context)) {
                throw new PolicyError("missing_root_alias", "Multi-root paths must start with a configured root alias.");
              }
              throw new PolicyError("invalid_file_path", "read_files requires a file path; empty and '.' are not allowed.");
            }
            if (item.max_bytes !== undefined && item.max_bytes > HARD_ITEM_MAX_BYTES) {
              throw new PolicyError("max_bytes_exceeds_item_limit", `Each read_files item is capped at ${HARD_ITEM_MAX_BYTES} bytes.`);
            }
            const scopedInput = scopePathForRepositoryAlias(context, batchRepositoryAlias, item.relative_path);
            const resolved = await resolveScopedPath(context, scopedInput);
            if (!resolved.stat.isFile()) {
              throw new PolicyError("not_file", "Target path is not a regular file.");
            }
            const readResult = await readTextFile(context, resolved);
            const maxBytes = Math.min(
              item.max_bytes ?? DEFAULT_ITEM_MAX_BYTES,
              item.preview === true ? context.config.readPreviewBytes : HARD_ITEM_MAX_BYTES,
            );
            const projection = projectBoundedText(readResult.content, {
              startLine: item.start_line,
              maxLines: item.max_lines,
              maxBytes,
            });
            const warnings: WarningEnvelope[] = projection.truncated
              ? [{ code: "bounded_read_truncated", message: `Read projection capped at ${maxBytes} bytes or the requested line range.` }]
              : [];
            result = {
              requested_path: item.relative_path,
              path: formatScopedPath(context, resolved.alias, resolved.relativePath),
              content: projection.content,
              byte_length: readResult.byteLength,
              returned_byte_length: projection.returnedByteLength,
              truncated: projection.truncated,
              range: asRange(projection),
              warnings,
              errors: [],
            };
          } catch (error) {
            const requestedPath = item && typeof item === "object" && typeof item.relative_path === "string"
              ? item.relative_path
              : "";
            result = emptyItem(requestedPath, [toErrorEnvelope(error)]);
          }
          const candidate = [...items, result];
          if (Buffer.byteLength(JSON.stringify(makeEnvelope(candidate)), "utf8") > aggregateBudget) {
            state.truncated = true;
            if (!state.warnings.some(warning => warning.code === "structured_content_budget")) {
              state.warnings.push({ code: "structured_content_budget", message: `Batch output capped at ${context.config.maxStructuredContentBytes} bytes.` });
            }
            let low = 0;
            let high = Buffer.byteLength(result.content, "utf8");
            let fitted: ReadFilesItemResult | undefined;
            while (low <= high) {
              const mid = Math.floor((low + high) / 2);
              const content = utf8Prefix(result.content, mid);
              const trialResult: ReadFilesItemResult = {
                ...result,
                content,
                returned_byte_length: Buffer.byteLength(content, "utf8"),
                truncated: result.truncated || content.length < result.content.length,
              };
              if (Buffer.byteLength(JSON.stringify(makeEnvelope([...items, trialResult])), "utf8") <= aggregateBudget) {
                fitted = trialResult;
                low = mid + 1;
              } else {
                high = mid - 1;
              }
            }
            items.push(fitted ?? budgetErrorItem(item));
          } else {
            items.push(result);
          }
        }
        // The conservative reserve above accounts for the optional warning
        // envelope, so this remains within the public aggregate limit.
        if (Buffer.byteLength(JSON.stringify(makeEnvelope(items)), "utf8") > context.config.maxStructuredContentBytes) {
          state.truncated = true;
          if (!state.warnings.some(warning => warning.code === "structured_content_budget")) {
            state.warnings.push({ code: "structured_content_budget", message: `Batch output capped at ${context.config.maxStructuredContentBytes} bytes.` });
          }
          for (let index = items.length - 1; index >= 0 && Buffer.byteLength(JSON.stringify(makeEnvelope(items)), "utf8") > context.config.maxStructuredContentBytes; index -= 1) {
            const replacement = budgetErrorItem(requests[index]!);
            const currentSize = Buffer.byteLength(JSON.stringify(items[index]), "utf8");
            const replacementSize = Buffer.byteLength(JSON.stringify(replacement), "utf8");
            if (replacementSize < currentSize) items[index] = replacement;
            else items.splice(index, 1);
          }
        }
        const output: ToolEnvelope<{ items: ReadFilesItemResult[] }> = {
          tool: "read_files",
          root_label: context.config.rootLabel,
          path_scope: ".",
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: { items },
        };
        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
      } catch (error) {
        state.errors.push(toErrorEnvelope(error));
        const output: ToolEnvelope<{ items: ReadFilesItemResult[] }> = {
          tool: "read_files",
          root_label: context.config.rootLabel,
          path_scope: ".",
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: { items: [] },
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
