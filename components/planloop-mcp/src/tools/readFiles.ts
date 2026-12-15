import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { projectBoundedText } from "../boundedTextRead.js";
import type { PolicyContext, ResolvedPath } from "../policy.js";
import {
  PolicyError,
  MAX_BOUNDED_READ_SOURCE_BYTES,
  createToolState,
  formatScopedPath,
  isMultiRoot,
  requireRepositoryAlias,
  readTextFile,
  sha256Text,
  normalizeRelativePath,
  resolveScopedPath,
  scopePathForRepositoryAlias,
  toErrorEnvelope,
} from "../policy.js";
import type { ErrorEnvelope, ToolEnvelope, WarningEnvelope } from "../types.js";
import { CODEX_CONFIG_DIAGNOSTICS_ALIAS, isCodexDiagnosticsReference } from "../codexConfigDiagnostics.js";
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
const MAX_CONCURRENT_READS = 4;
const MAX_IN_FLIGHT_BYTES = 32 * 1024;

const readFilesItemSchema = z.object({
  relative_path: z.string(),
  start_line: z.number().int().positive().optional(),
  max_lines: z.number().int().positive().optional(),
  max_bytes: z.number().int().positive().optional(),
  preview: z.boolean().optional(),
  expected_content_digest: z.string().regex(/^[a-f0-9]{64}$/iu).optional(),
}).strict();

export const readFilesInputSchema = z.object({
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
      full_source_content_digest: z.string().nullable(),
      digest_basis: z.enum(["COMPLETE_SOURCE_BYTES", "UNAVAILABLE"]),
      returned_projection_digest: z.string().nullable(),
      observed_at: z.string(),
      observation_id: z.string().nullable(),
      head_anchor: z.string().nullable(),
      status_digest: z.string().nullable(),
      worktree_identity: z.object({
        status: z.enum(["PROVEN", "PARTIAL", "NOT_PROVEN"]),
        path_digest: z.string().nullable(),
        device: z.string().nullable(),
        inode: z.string().nullable(),
      }),
      truncated: z.boolean(),
      range: z.object({
        requested_start_line: z.number().nullable(),
        requested_max_lines: z.number().nullable(),
        returned_start_line: z.number().nullable(),
        returned_end_line: z.number().nullable(),
      }).nullable(),
      returned_range: z.object({
        requested_start_line: z.number().nullable(),
        requested_max_lines: z.number().nullable(),
        returned_start_line: z.number().nullable(),
        returned_end_line: z.number().nullable(),
      }).nullable(),
      read_observation: z.object({
        observed_at: z.string(),
        observation_id: z.string().nullable(),
        observation_coherence: z.enum(["COHERENT", "PARTIAL", "NOT_PROVEN"]),
        git_probe_status: z.enum(["COMPLETE", "TIMED_OUT", "FAILED", "NOT_A_REPOSITORY", "NOT_ATTEMPTED", "NOT_REQUESTED"]),
        head_anchor: z.string().nullable(),
        status_digest: z.string().nullable(),
        worktree_identity: z.object({
          status: z.enum(["PROVEN", "PARTIAL", "NOT_PROVEN"]),
          path_digest: z.string().nullable(),
          device: z.string().nullable(),
          inode: z.string().nullable(),
        }),
      }),
      warnings: z.array(z.object({ code: z.string(), message: z.string() })),
      errors: z.array(z.object({ code: z.string(), message: z.string() })),
    })),
  }),
});

type ReadFilesItem = z.infer<typeof readFilesItemSchema>;
type PreparedRead = {
  item: ReadFilesItem;
  resolved?: ResolvedPath;
  error?: unknown;
};
type ReadFilesItemResult = {
  requested_path: string;
  path: string;
  content: string;
  byte_length: number;
  returned_byte_length: number;
  full_source_content_digest: string | null;
  digest_basis: "COMPLETE_SOURCE_BYTES" | "UNAVAILABLE";
  returned_projection_digest: string | null;
  observed_at: string;
  observation_id: string | null;
  head_anchor: string | null;
  status_digest: string | null;
  worktree_identity: {
    status: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
    path_digest: string | null;
    device: string | null;
    inode: string | null;
  };
  truncated: boolean;
  range: {
    requested_start_line: number | null;
    requested_max_lines: number | null;
    returned_start_line: number | null;
    returned_end_line: number | null;
  } | null;
  returned_range: ReadFilesItemResult["range"];
  read_observation: {
    observed_at: string;
    observation_id: string | null;
    observation_coherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
    git_probe_status: "COMPLETE" | "TIMED_OUT" | "FAILED" | "NOT_A_REPOSITORY" | "NOT_ATTEMPTED" | "NOT_REQUESTED";
    head_anchor: string | null;
    status_digest: string | null;
    worktree_identity: {
      status: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
      path_digest: string | null;
      device: string | null;
      inode: string | null;
    };
  };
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
    full_source_content_digest: null,
    digest_basis: "UNAVAILABLE",
    returned_projection_digest: null,
    observed_at: new Date().toISOString(),
    observation_id: null,
    head_anchor: null,
    status_digest: null,
    worktree_identity: { status: "NOT_PROVEN", path_digest: null, device: null, inode: null },
    truncated: false,
    range: null,
    returned_range: null,
    read_observation: {
      observed_at: new Date().toISOString(),
      observation_id: null,
      observation_coherence: "NOT_PROVEN",
      git_probe_status: "NOT_ATTEMPTED",
      head_anchor: null,
      status_digest: null,
      worktree_identity: { status: "NOT_PROVEN", path_digest: null, device: null, inode: null },
    },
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
        if (!context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS) &&
          (isCodexDiagnosticsReference(repository_alias, "") || requests.some(request => isCodexDiagnosticsReference(undefined, request.relative_path)))) {
          throw new PolicyError("codex_diagnostics_read_file_only", "Masked Codex config diagnostics are available only through the exact read_file projection.");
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
        const items: ReadFilesItemResult[] = Array.from({ length: requests.length }, () => emptyItem(""));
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
        // Evidence-chain scoped reuse only.  Nothing is persisted across MCP
        // calls, and the canonical path remains the cache key after policy
        // resolution, so repeated batch items do not reread or rehash bytes.
        const chainReadCache = new Map<string, ReturnType<typeof readTextFile>>();
        // Resolve and validate every path before launching a read.  The
        // scheduler can then reserve the resolved source byte length rather
        // than a smaller response projection, which makes the in-flight byte
        // bound describe the buffers that readTextFile actually allocates.
        const prepareRead = async (item: ReadFilesItem): Promise<PreparedRead> => {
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
            if (!resolved.stat.isFile()) throw new PolicyError("not_file", "Target path is not a regular file.");
            return { item, resolved };
          } catch (error) {
            return { item, error };
          }
        };
        const prepared = await Promise.all(requests.map(prepareRead));
        const readOne = async (preparedRead: PreparedRead): Promise<ReadFilesItemResult> => {
          const item = preparedRead.item;
          try {
            if (preparedRead.error !== undefined) throw preparedRead.error;
            const resolved = preparedRead.resolved;
            if (!resolved) throw new PolicyError("not_found", "Path could not be resolved.");
            let readResultPromise = chainReadCache.get(resolved.realPath);
            if (!readResultPromise) {
              // Every read_files item has a hard 16 KiB projection ceiling,
              // so a source slightly larger than the ordinary whole-file
              // limit can be inspected without widening the response budget.
              readResultPromise = readTextFile(context, resolved, { allowBoundedLargeFile: true });
              chainReadCache.set(resolved.realPath, readResultPromise);
            }
            const readResult = await readResultPromise;
            if (item.expected_content_digest !== undefined && item.expected_content_digest.toLowerCase() !== readResult.fullSourceContentDigest) {
              throw new PolicyError("OBSERVATION_DRIFT", "The file content no longer matches the prior search observation.");
            }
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
            warnings.push({
              code: "repository_state_not_observed",
              message: "This content read verifies file bytes and worktree path but does not observe HEAD or repository-wide Git status; null status_digest is unobserved, not CLEAN. Use repo_git_snapshot_get for a complete fresh Git snapshot.",
            });
            const observation = readResult.readObservation;
            if (observation.gitProbeStatus === "TIMED_OUT") {
              warnings.push({
                code: "git_probe_timeout",
                message: "File content was read under path and descriptor checks, but a bounded Git HEAD/status probe timed out; worktree coherence is partial.",
              });
            } else if (observation.gitProbeStatus === "FAILED") {
              warnings.push({
                code: "git_probe_failed",
                message: "File content was read under path and descriptor checks, but a Git HEAD/status probe failed; worktree coherence is partial.",
              });
            }
            return {
              requested_path: item.relative_path,
              path: formatScopedPath(context, resolved.alias, resolved.relativePath),
              content: projection.content,
              byte_length: readResult.byteLength,
              returned_byte_length: projection.returnedByteLength,
              full_source_content_digest: readResult.fullSourceContentDigest,
              digest_basis: readResult.digestBasis,
              returned_projection_digest: sha256Text(projection.content),
              observed_at: observation.observedAt,
              observation_id: observation.observationId,
              head_anchor: observation.headAnchor,
              status_digest: observation.statusDigest,
              worktree_identity: {
                status: observation.worktreeIdentity.status,
                path_digest: observation.worktreeIdentity.pathDigest,
                device: observation.worktreeIdentity.device,
                inode: observation.worktreeIdentity.inode,
              },
              truncated: projection.truncated,
              range: asRange(projection),
              returned_range: asRange(projection),
              read_observation: {
                observed_at: observation.observedAt,
                observation_id: observation.observationId,
                observation_coherence: observation.observationCoherence,
                git_probe_status: observation.gitProbeStatus,
                head_anchor: observation.headAnchor,
                status_digest: observation.statusDigest,
                worktree_identity: {
                  status: observation.worktreeIdentity.status,
                  path_digest: observation.worktreeIdentity.pathDigest,
                  device: observation.worktreeIdentity.device,
                  inode: observation.worktreeIdentity.inode,
                },
              },
              warnings,
              errors: [],
            };
          } catch (error) {
            const requestedPath = item && typeof item === "object" && typeof item.relative_path === "string" ? item.relative_path : "";
            return emptyItem(requestedPath, [toErrorEnvelope(error)]);
          }
        };

        // Use a bounded worker scheduler.  Completion order is intentionally
        // irrelevant: results are stored by original request index, while the
        // byte reservation prevents unbounded buffers in flight.
        const pending = prepared.map((_, index) => index);
        const active = new Set<Promise<void>>();
        let inFlightBytes = 0;
        // A complete source buffer is retained until its projection has been
        // produced.  The effective bound therefore must accommodate one
        // configured maximum-size file; the smaller baseline still limits
        // concurrency for ordinary files.
        const maxInFlightBytes = Math.max(MAX_IN_FLIGHT_BYTES, context.config.maxFileBytes);
        const reserveFor = (entry: PreparedRead): number => Math.max(
          1,
          Math.min(
            Math.max(context.config.maxFileBytes, MAX_BOUNDED_READ_SOURCE_BYTES),
            entry.resolved?.stat.size ?? 1,
          ),
        );
        const launch = (index: number): Promise<void> => {
          const entry = prepared[index]!;
          const reservation = reserveFor(entry);
          inFlightBytes += reservation;
          const task = readOne(entry)
            .then(result => { items[index] = result; })
            .finally(() => { inFlightBytes -= reservation; });
          return task;
        };
        while (pending.length > 0 || active.size > 0) {
          while (pending.length > 0 && active.size < MAX_CONCURRENT_READS) {
            const nextIndex = pending[0]!;
            const reservation = reserveFor(prepared[nextIndex]!);
            if (active.size > 0 && inFlightBytes + reservation > maxInFlightBytes) break;
            pending.shift();
            const task = launch(nextIndex);
            active.add(task);
            void task.then(() => active.delete(task), () => active.delete(task));
          }
          if (active.size > 0) await Promise.race(active);
          else if (pending.length > 0) {
            // A single bounded projection may read one source up to the
            // segmented-source ceiling. Run that item alone if it exceeds the
            // ordinary in-flight budget; never overlap another large source.
            const nextIndex = pending.shift()!;
            const task = launch(nextIndex);
            active.add(task);
            void task.then(() => active.delete(task), () => active.delete(task));
          }
        }

        // Apply aggregate response budgeting after all items have completed so
        // the original request order and per-item error semantics are stable.
        const boundedItems: ReadFilesItemResult[] = [];
        for (const [index, result] of items.entries()) {
          const item = requests[index]!;
          const candidate = [...boundedItems, result];
          if (Buffer.byteLength(JSON.stringify(makeEnvelope(candidate)), "utf8") <= aggregateBudget) {
            boundedItems.push(result);
            continue;
          }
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
              returned_projection_digest: sha256Text(content),
              truncated: result.truncated || content.length < result.content.length,
            };
            if (Buffer.byteLength(JSON.stringify(makeEnvelope([...boundedItems, trialResult])), "utf8") <= aggregateBudget) {
              fitted = trialResult;
              low = mid + 1;
            } else high = mid - 1;
          }
          boundedItems.push(fitted ?? budgetErrorItem(item));
        }
        items.splice(0, items.length, ...boundedItems);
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
