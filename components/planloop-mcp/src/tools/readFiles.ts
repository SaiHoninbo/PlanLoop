import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { projectBoundedText } from "../boundedTextRead.js";
import type { DeferredReadTextFileResult, PolicyContext, ReadTextFileResult, ResolvedPath } from "../policy.js";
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
import { outputModeForRead, readResponseModeSchema, summarizeTextFile } from "../readResponseMode.js";
import { observeReadAnchors, type ReadObservationAnchors } from "../orchestrator/readonlyGitObservation.js";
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
  response_mode: readResponseModeSchema.optional().describe("Optional per-file response mode: full content (default), complete-source digest only, deterministic metadata summary, or metadata only. Metadata only skips reading/hashing bytes and reports integrity as unavailable."),
  expected_content_digest: z.string().regex(/^[a-f0-9]{64}$/iu).optional(),
}).strict();

export const readFilesInputSchema = z.object({
  repository_alias: z.string().optional(),
  source_scope: sourceScopeSchema.optional(),
  /** Reuse one identical text projection within this batch response. */
  deduplicate_content: z.boolean().optional().describe("When true, identical returned text projections in this batch share one content field; duplicate items point to the first item by content_reference_index while keeping their own path and source digest."),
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
      file_read_completed_at: z.string().nullable().describe("Completion time for this file's descriptor-backed read and full-source hash."),
      content_mode: z.enum(["FULL_CONTENT", "TARGETED_CONTENT", "DIGEST_ONLY", "STRUCTURED_SUMMARY", "METADATA_ONLY", "CONTENT_REFERENCE"]).optional(),
      content_included: z.boolean().optional(),
      content_reference_index: z.number().int().nonnegative().optional(),
      summary: z.object({
        kind: z.literal("DETERMINISTIC_TEXT_METADATA"),
        byte_length: z.number(),
        line_count: z.number(),
        file_extension: z.string().nullable(),
      }).nullable().optional(),
      byte_length: z.number(),
      returned_byte_length: z.number(),
      full_source_content_digest: z.string().nullable(),
      digest_basis: z.enum(["COMPLETE_SOURCE_BYTES", "UNAVAILABLE"]),
      returned_projection_digest: z.string().nullable(),
      observed_at: z.string().describe("Time the shared post-read Git observation started; each file_read_completed_at is recorded separately."),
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
        observed_at: z.string().describe("Start time of the shared post-read Git observation; this does not define a cross-file snapshot."),
        scope: z.enum(["FILE_AFTER_READ", "BATCH_AFTER_READ", "UNAVAILABLE"]),
        observation_id: z.string().nullable(),
        observation_coherence: z.enum(["COHERENT", "PARTIAL", "NOT_PROVEN"]),
        git_probe_status: z.enum(["COMPLETE", "TIMED_OUT", "FAILED", "NOT_A_REPOSITORY", "NOT_ATTEMPTED", "NOT_REQUESTED"]),
        head_anchor: z.string().nullable(),
        status_digest: z.string().nullable(),
        status_digest_scope: z.enum(["TRACKED_ONLY", "UNAVAILABLE"]),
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
  file_read_completed_at: string | null;
  content_mode?: "FULL_CONTENT" | "TARGETED_CONTENT" | "DIGEST_ONLY" | "STRUCTURED_SUMMARY" | "METADATA_ONLY" | "CONTENT_REFERENCE";
  content_included?: boolean;
  content_reference_index?: number;
  summary?: { kind: "DETERMINISTIC_TEXT_METADATA"; byte_length: number; line_count: number; file_extension: string | null } | null;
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
    scope: "FILE_AFTER_READ" | "BATCH_AFTER_READ" | "UNAVAILABLE";
    observation_id: string | null;
    observation_coherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
    git_probe_status: "COMPLETE" | "TIMED_OUT" | "FAILED" | "NOT_A_REPOSITORY" | "NOT_ATTEMPTED" | "NOT_REQUESTED";
    head_anchor: string | null;
    status_digest: string | null;
    status_digest_scope: "TRACKED_ONLY" | "UNAVAILABLE";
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
    file_read_completed_at: null,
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
      scope: "UNAVAILABLE",
      observation_id: null,
      observation_coherence: "NOT_PROVEN",
      git_probe_status: "NOT_ATTEMPTED",
      head_anchor: null,
      status_digest: null,
      status_digest_scope: "UNAVAILABLE",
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

function rangeForReturnedContent(
  sourceRange: ReadFilesItemResult["range"],
  content: string,
): ReadFilesItemResult["range"] {
  if (!sourceRange) return null;
  if (content.length === 0 || sourceRange.returned_start_line === null) {
    return { ...sourceRange, returned_start_line: null, returned_end_line: null };
  }
  const separators = content.match(/\r\n|\r|\n/gu)?.length ?? 0;
  const endsWithSeparator = /(?:\r\n|\r|\n)$/u.test(content);
  const lineCount = separators + (endsWithSeparator ? 0 : 1);
  return {
    ...sourceRange,
    returned_start_line: sourceRange.returned_start_line,
    returned_end_line: sourceRange.returned_start_line + Math.max(0, lineCount - 1),
  };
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

export type ReadFilesObservationMode = "FILE_AFTER_READ" | "BATCH_AFTER_READ";

export function registerReadFilesTool(
  server: McpServer,
  context: PolicyContext,
  observeBatch: typeof observeReadAnchors = observeReadAnchors,
  observationMode: ReadFilesObservationMode = "BATCH_AFTER_READ",
): void {
  server.registerTool(
    "read_files",
    {
      description: observationMode === "BATCH_AFTER_READ"
        ? "Read a bounded batch of safe text files from one allowlisted repository root. Per-file response modes reduce returned content; deduplicate_content shares identical projections only within this batch. Git evidence is observed once after successful file reads and does not claim a point-in-time filesystem snapshot."
        : "Read a bounded batch of safe text files from one allowlisted repository root, with a separate after-read Git observation for each file.",
      inputSchema: readFilesInputSchema,
      outputSchema: readFilesOutputSchema,
    },
    async ({ repository_alias, source_scope, requests, deduplicate_content }) => {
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
        const chainReadCache = new Map<string, Promise<ReadTextFileResult | DeferredReadTextFileResult>>();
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
              const mode = item.response_mode ?? "full";
              const targeted = item.start_line !== undefined || item.max_lines !== undefined || item.max_bytes !== undefined || item.preview === true;
              if (mode !== "full" && targeted) {
                throw new PolicyError("response_mode_conflicts_with_range", "digest, summary, and metadata modes describe the complete file; use full mode with range fields for targeted content.");
              }
              if (mode === "metadata") {
                if (item.expected_content_digest !== undefined) {
                  throw new PolicyError("response_mode_requires_content_digest", "metadata mode cannot verify expected_content_digest because it does not read file bytes.");
                }
                const observedAt = new Date().toISOString();
                const notProvenIdentity = { status: "NOT_PROVEN" as const, path_digest: null, device: null, inode: null };
                return {
                  requested_path: item.relative_path,
                  path: formatScopedPath(context, resolved.alias, resolved.relativePath),
                  content: "",
                  file_read_completed_at: null,
                  content_mode: "METADATA_ONLY",
                  content_included: false,
                  summary: null,
                  byte_length: resolved.stat.size,
                  returned_byte_length: 0,
                  full_source_content_digest: null,
                  digest_basis: "UNAVAILABLE",
                  returned_projection_digest: null,
                  observed_at: observedAt,
                  observation_id: null,
                  head_anchor: null,
                  status_digest: null,
                  worktree_identity: notProvenIdentity,
                  truncated: false,
                  range: null,
                  returned_range: null,
                  read_observation: {
                    observed_at: observedAt,
                    scope: "UNAVAILABLE",
                    observation_id: null,
                    observation_coherence: "NOT_PROVEN",
                    git_probe_status: "NOT_ATTEMPTED",
                    head_anchor: null,
                    status_digest: null,
                    status_digest_scope: "UNAVAILABLE",
                    worktree_identity: notProvenIdentity,
                  },
                  warnings: [{ code: "metadata_only_integrity_unavailable", message: "No file bytes were read; content digest and read coherence are unavailable." }],
                  errors: [],
                };
              }
            let readResultPromise = chainReadCache.get(resolved.realPath);
            if (!readResultPromise) {
              // Every read_files item has a hard 16 KiB projection ceiling,
              // so a source slightly larger than the ordinary whole-file
              // limit can be inspected without widening the response budget.
              readResultPromise = observationMode === "BATCH_AFTER_READ"
                ? readTextFile(context, resolved, { allowBoundedLargeFile: true, deferReadObservation: true })
                : readTextFile(context, resolved, { allowBoundedLargeFile: true, observeGitStatus: true });
              chainReadCache.set(resolved.realPath, readResultPromise);
            }
            const readResult = await readResultPromise;
            if (item.expected_content_digest !== undefined && item.expected_content_digest.toLowerCase() !== readResult.fullSourceContentDigest) {
              throw new PolicyError("OBSERVATION_DRIFT", "The file content no longer matches the prior search observation.");
            }
              const includesContent = mode === "full";
              const maxBytes = Math.min(
              item.max_bytes ?? DEFAULT_ITEM_MAX_BYTES,
              item.preview === true ? context.config.readPreviewBytes : HARD_ITEM_MAX_BYTES,
            );
              const projection = includesContent ? projectBoundedText(readResult.content, {
                startLine: item.start_line,
                maxLines: item.max_lines,
                maxBytes,
              }) : undefined;
              const content = projection?.content ?? "";
              const warnings: WarningEnvelope[] = projection?.truncated
              ? [{ code: "bounded_read_truncated", message: `Read projection capped at ${maxBytes} bytes or the requested line range.` }]
              : [];
            if (readResult.readObservation) {
              warnings.push({
                code: "repository_state_not_observed",
                message: "This file read is not a full repository snapshot: its Git observation is limited to HEAD and tracked status, omits untracked paths, and may be unavailable. A null status_digest does not mean CLEAN; use repo_git_snapshot_get for a complete fresh Git snapshot.",
              });
            }
            const observation = readResult.readObservation ?? {
              observedAt: readResult.fileReadCompletedAt,
              scope: "BATCH_AFTER_READ" as const,
              gitProbeStatus: "NOT_REQUESTED" as const,
              headAnchor: null,
              statusDigest: null,
              statusDigestScope: "UNAVAILABLE" as const,
              observationId: null,
              observationCoherence: "NOT_PROVEN" as const,
              worktreeIdentity: { status: "NOT_PROVEN" as const, pathDigest: null, device: null, inode: null },
            };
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
            const contentMode = item.response_mode === undefined ? undefined : outputModeForRead(mode, targeted);
            const summary = mode === "summary" ? summarizeTextFile(resolved.relativePath, readResult.byteLength, readResult.content) : undefined;
            return {
              requested_path: item.relative_path,
              path: formatScopedPath(context, resolved.alias, resolved.relativePath),
                content,
                file_read_completed_at: readResult.fileReadCompletedAt,
                ...(contentMode ? { content_mode: contentMode, content_included: includesContent, summary: summary ?? null } : {}),
              byte_length: readResult.byteLength,
                returned_byte_length: projection?.returnedByteLength ?? 0,
              full_source_content_digest: readResult.fullSourceContentDigest,
              digest_basis: readResult.digestBasis,
                returned_projection_digest: includesContent ? sha256Text(content) : null,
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
                truncated: projection?.truncated ?? false,
                range: projection ? asRange(projection) : null,
                returned_range: projection ? asRange(projection) : null,
              read_observation: {
                observed_at: observation.observedAt,
                scope: observation.scope,
                observation_id: observation.observationId,
                observation_coherence: observation.observationCoherence,
                git_probe_status: observation.gitProbeStatus,
                head_anchor: observation.headAnchor,
                status_digest: observation.statusDigest,
                  status_digest_scope: observation.statusDigestScope,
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

        // One post-read Git anchor is shared by this batch. File bytes and
        // hashes remain per-file and descriptor-backed; this is not a
        // point-in-time snapshot of those reads.
        const observedItemIndexes = items.flatMap((item, index) =>
          item.file_read_completed_at !== null && item.errors.length === 0 ? [index] : []);
        if (observationMode === "BATCH_AFTER_READ" && observedItemIndexes.length > 0) {
          const resolved = prepared[observedItemIndexes[0]!]?.resolved;
          const rootPath = resolved
            ? context.rootByAlias.get(resolved.alias)?.rootRealPath ?? context.rootRealPath
            : context.rootRealPath;
          let batchObservation: ReadObservationAnchors;
          let batchObservationFailed = false;
          try {
            batchObservation = await observeBatch(rootPath, "BATCH_AFTER_READ");
          } catch {
            batchObservationFailed = true;
            batchObservation = {
              observedAt: new Date().toISOString(),
              scope: "BATCH_AFTER_READ",
              gitProbeStatus: "FAILED",
              headAnchor: null,
              statusDigest: null,
              statusDigestScope: "UNAVAILABLE",
              observationId: null,
              observationCoherence: "NOT_PROVEN",
              worktreeIdentity: { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null },
            };
          }
          const identity = batchObservation.worktreeIdentity;
          for (const index of observedItemIndexes) {
            const item = items[index]!;
            const warnings: WarningEnvelope[] = [
              ...item.warnings,
              ...(batchObservationFailed || batchObservation.observationCoherence === "PARTIAL"
                ? [{ code: "batch_git_observation_incomplete", message: "File bytes and hashes are valid, but the one post-read Git observation was incomplete." }]
                : []),
              ...(batchObservation.gitProbeStatus === "NOT_REQUESTED" || batchObservation.gitProbeStatus === "NOT_A_REPOSITORY"
                ? [{ code: "repository_state_not_observed", message: "File bytes and hashes are valid, but this source has no Git repository state to observe; this is not a CLEAN claim." }]
                : []),
            ];
            items[index] = {
              ...item,
              observed_at: batchObservation.observedAt,
              observation_id: batchObservation.observationId,
              head_anchor: batchObservation.headAnchor,
              status_digest: batchObservation.statusDigest,
              worktree_identity: {
                status: identity.status,
                path_digest: identity.pathDigest,
                device: identity.device,
                inode: identity.inode,
              },
              read_observation: {
                observed_at: batchObservation.observedAt,
                scope: "BATCH_AFTER_READ",
                observation_id: batchObservation.observationId,
                observation_coherence: batchObservation.observationCoherence,
                git_probe_status: batchObservation.gitProbeStatus,
                head_anchor: batchObservation.headAnchor,
                status_digest: batchObservation.statusDigest,
                status_digest_scope: batchObservation.statusDigestScope,
                worktree_identity: {
                  status: identity.status,
                  path_digest: identity.pathDigest,
                  device: identity.device,
                  inode: identity.inode,
                },
              },
              warnings,
            };
          }
        }

        if (deduplicate_content === true) {
          const firstProjectionByDigest = new Map<string, Array<{ index: number; content: string }>>();
          for (const [index, item] of items.entries()) {
            const request = requests[index];
            if (!request || (request.response_mode ?? "full") !== "full" || item.content.length === 0 || item.errors.length > 0) continue;
            const targeted = request.start_line !== undefined || request.max_lines !== undefined || request.max_bytes !== undefined || request.preview === true;
            const digest = item.returned_projection_digest;
            if (!digest) continue;
            const matches = firstProjectionByDigest.get(digest) ?? [];
            const duplicate = matches.find(candidate => candidate.content === item.content);
            if (duplicate) {
              items[index] = {
                ...item,
                content: "",
                content_mode: "CONTENT_REFERENCE",
                content_included: false,
                content_reference_index: duplicate.index,
                returned_byte_length: 0,
              };
              continue;
            }
            matches.push({ index, content: item.content });
            firstProjectionByDigest.set(digest, matches);
            items[index] = {
              ...item,
              content_mode: outputModeForRead("full", targeted),
              content_included: true,
            };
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
              returned_range: rangeForReturnedContent(result.returned_range, content),
              truncated: result.truncated || content.length < result.content.length,
            };
            if (Buffer.byteLength(JSON.stringify(makeEnvelope([...boundedItems, trialResult])), "utf8") <= aggregateBudget) {
              fitted = trialResult;
              low = mid + 1;
            } else high = mid - 1;
          }
          boundedItems.push(fitted ?? budgetErrorItem(item));
        }
        if (deduplicate_content === true) {
          for (let index = 0; index < boundedItems.length; index += 1) {
            const item = boundedItems[index]!;
            if (item.content_reference_index === undefined) continue;
            const reference = boundedItems[item.content_reference_index];
            if (!reference || reference.content_reference_index !== undefined || reference.errors.length > 0 || reference.content.length === 0) {
              boundedItems[index] = budgetErrorItem(requests[index]!);
              continue;
            }
            boundedItems[index] = {
              ...item,
              returned_projection_digest: reference.returned_projection_digest,
              truncated: reference.truncated,
              // Source positions belong to this item's source, even when its
              // returned text projection is shared with another file.
              returned_range: rangeForReturnedContent(item.returned_range, reference.content),
            };
          }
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
