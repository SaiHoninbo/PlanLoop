import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext } from "../policy.js";
import { projectBoundedText } from "../boundedTextRead.js";
import {
  PolicyError,
  createToolState,
  formatScopedPath,
  isMultiRoot,
  requireRepositoryAlias,
  readTextFile,
  sha256Text,
  resolveScopedPath,
  scopePathForRepositoryAlias,
  toErrorEnvelope,
  truncateText,
} from "../policy.js";
import type { FileReadRecord, ToolEnvelope } from "../types.js";
import { CODEX_CONFIG_DIAGNOSTICS_ALIAS, CODEX_CONFIG_DIAGNOSTICS_FILE_NAME, isCodexDiagnosticsReference, loadCodexConfigDiagnosticBinding, readMaskedCodexConfig } from "../codexConfigDiagnostics.js";
import { outputModeForRead, readResponseModeSchema, summarizeTextFile } from "../readResponseMode.js";
import {
  assertSourceAvailable,
  sourceAuthorityError,
  sourceAuthorityFor,
  sourceAuthoritySchema,
  sourceScopeSchema,
  localMaskedFileDiagnosticAuthority,
  type SourceAuthorityEnvelope,
} from "../repositorySourceAuthority.js";

export const readFileInputSchema = z.object({
  repository_alias: z.string().optional(),
  relative_path: z.string(),
  source_scope: sourceScopeSchema.optional(),
  start_line: z.number().int().positive().optional(),
  max_lines: z.number().int().positive().optional(),
  max_bytes: z.number().int().positive().optional(),
  preview: z.boolean().optional(),
  /** Selects a smaller response without changing the read-only authority scope. */
  response_mode: readResponseModeSchema.optional().describe("Optional response size mode: full content (default), complete-source digest only, deterministic metadata summary, or metadata only. Metadata only does not read or hash file bytes and reports integrity as unavailable."),
  /** Optional content identity supplied by a prior search observation. */
  expected_content_digest: z.string().regex(/^[a-f0-9]{64}$/iu).optional(),
}).strict();

const readFileOutputSchema = z.object({
  tool: z.literal("read_file"),
  root_label: z.string(),
  path_scope: z.string(),
  truncated: z.boolean(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
  source_authority: sourceAuthoritySchema,
  data: z.object({
    path: z.string(),
    content: z.string(),
    content_mode: z.enum(["FULL_CONTENT", "TARGETED_CONTENT", "DIGEST_ONLY", "STRUCTURED_SUMMARY", "METADATA_ONLY"]).optional(),
    content_included: z.boolean().optional(),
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
      observed_at: z.string().describe("Time the file-read Git observation started; this is not a completed snapshot timestamp."),
      scope: z.enum(["FILE_AFTER_READ", "UNAVAILABLE"]),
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
  }),
});

function assertOptionalPositiveInteger(value: unknown, name: string): asserts value is number | undefined {
  if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) <= 0)) {
    throw new PolicyError("invalid_argument", `${name} must be a positive integer.`);
  }
}

function codexDiagnosticPath(relativePath: string, repositoryAlias?: string): boolean {
  const normalized = relativePath.trim().replaceAll("\\", "/");
  if (repositoryAlias === CODEX_CONFIG_DIAGNOSTICS_ALIAS) return normalized === CODEX_CONFIG_DIAGNOSTICS_FILE_NAME;
  return repositoryAlias === undefined && normalized === `${CODEX_CONFIG_DIAGNOSTICS_ALIAS}/${CODEX_CONFIG_DIAGNOSTICS_FILE_NAME}`;
}

function codexDiagnosticScope(): string {
  return `${CODEX_CONFIG_DIAGNOSTICS_ALIAS}/${CODEX_CONFIG_DIAGNOSTICS_FILE_NAME}`;
}

export function registerReadFileTool(server: McpServer, context: PolicyContext): void {
  const description = context.codexConfigDiagnosticsState === "VALID"
    ? "Read a safe text file from the allowlisted root. Use line ranges for targeted content or response_mode for smaller output. The approved codex_config_diagnostics/config.toml virtual path returns only masked setting presence and counts, never raw Codex setting values."
    : "Read a safe text file from the allowlisted root. Use line ranges for targeted content or response_mode for smaller output.";
  server.registerTool(
    "read_file",
    {
      description,
      inputSchema: readFileInputSchema,
      outputSchema: readFileOutputSchema,
    },
    async ({ repository_alias, relative_path, source_scope, start_line, max_lines, max_bytes, preview, response_mode, expected_content_digest }) => {
      const state = createToolState();
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, source_scope);

      try {
        assertOptionalPositiveInteger(start_line, "start_line");
        assertOptionalPositiveInteger(max_lines, "max_lines");
        assertOptionalPositiveInteger(max_bytes, "max_bytes");
        const codexDiagnosticRequested = !context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS) && isCodexDiagnosticsReference(repository_alias, relative_path);
        if (codexDiagnosticRequested && !codexDiagnosticPath(relative_path, repository_alias)) {
          throw new PolicyError("codex_diagnostics_scope_invalid", "The virtual Codex diagnostic exposes only the exact config.toml projection.");
        }
        if (codexDiagnosticRequested) {
          if (response_mode !== undefined && response_mode !== "full") {
            throw new PolicyError("codex_diagnostics_response_mode_unsupported", "The masked Codex diagnostics projection supports only its existing full masked response mode.");
          }
          sourceAuthority = localMaskedFileDiagnosticAuthority();
          if (source_scope !== undefined && source_scope !== "LOCAL_ONLY") {
            throw new PolicyError("codex_diagnostics_local_scope_required", "Masked Codex config diagnostics are available only from the explicit local file authorization.");
          }
          if (context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS)) {
            throw new PolicyError("codex_diagnostics_unavailable", "The reserved masked diagnostic alias conflicts with a configured root alias.");
          }
          const currentBinding = await loadCodexConfigDiagnosticBinding(context.config.codexConfigDiagnosticsFile);
          if (!currentBinding.binding || currentBinding.state !== "VALID") {
            throw new PolicyError("codex_diagnostics_unavailable", "No valid explicit file-level authorization exists for masked Codex config diagnostics.");
          }
          if (expected_content_digest !== undefined) {
            throw new PolicyError("codex_diagnostics_digest_unavailable", "A raw source content digest is not available for masked Codex diagnostics.");
          }
          let diagnostic;
          try {
            diagnostic = await readMaskedCodexConfig(currentBinding.binding);
          } catch (error) {
            const code = error instanceof Error && error.message === "CODEX_CONFIG_IDENTITY_CHANGED"
              ? "codex_diagnostics_identity_changed"
              : error instanceof Error && error.message === "CODEX_CONFIG_CHANGED_DURING_READ"
                ? "codex_diagnostics_observation_drift"
                : "codex_diagnostics_read_unavailable";
            throw new PolicyError(code, "The authorized Codex config file could not be safely revalidated; no settings content was returned.");
          }
          const boundedRequest = start_line !== undefined || max_lines !== undefined || max_bytes !== undefined || preview === true;
          const effectiveMaxBytes = Math.min(
            context.config.maxOutputBytes,
            max_bytes ?? context.config.maxOutputBytes,
            preview === true ? context.config.readPreviewBytes : context.config.maxOutputBytes,
          );
          const projection = boundedRequest
            ? projectBoundedText(diagnostic.content, { startLine: start_line, maxLines: max_lines, maxBytes: effectiveMaxBytes })
            : undefined;
          const content = projection?.content ?? diagnostic.content;
          const returnedByteLength = Buffer.byteLength(content, "utf8");
          if (projection?.truncated) {
            state.truncated = true;
            state.warnings.push({ code: "bounded_read_truncated", message: `Masked diagnostic projection capped at ${effectiveMaxBytes} bytes or the requested line range.` });
          }
          state.warnings.push({
            code: "codex_config_values_masked",
            message: "Only allowlisted setting presence and redacted counts are returned; raw TOML values and contents are never exposed.",
          });
          state.warnings.push({
            code: "repository_state_not_observed",
            message: "This masked content read verifies the authorized file identity but does not observe HEAD or repository-wide Git status; null status_digest is unobserved, not CLEAN. Use repo_git_snapshot_get for a complete fresh Git snapshot.",
          });
          const emptyRange = { requested_start_line: null, requested_max_lines: null, returned_start_line: null, returned_end_line: null };
          const range = projection?.range ? {
            requested_start_line: projection.range.requestedStartLine,
            requested_max_lines: projection.range.requestedMaxLines,
            returned_start_line: projection.range.returnedStartLine,
            returned_end_line: projection.range.returnedEndLine,
          } : boundedRequest ? emptyRange : null;
          const worktreeIdentity = {
            status: "NOT_PROVEN" as const,
            path_digest: diagnostic.pathDigest,
            device: diagnostic.filesystemDeviceId,
            inode: diagnostic.filesystemInode,
          };
          const output: ToolEnvelope<FileReadRecord> = {
            tool: "read_file",
            root_label: "CODEX_CONFIG_DIAGNOSTICS",
            path_scope: codexDiagnosticScope(),
            truncated: state.truncated,
            warnings: state.warnings,
            errors: state.errors,
            source_authority: sourceAuthority,
            data: {
              path: CODEX_CONFIG_DIAGNOSTICS_FILE_NAME,
              content,
              byte_length: diagnostic.byteLength,
              returned_byte_length: returnedByteLength,
              full_source_content_digest: null,
              digest_basis: "UNAVAILABLE",
              returned_projection_digest: sha256Text(content),
              observed_at: diagnostic.observedAt,
              observation_id: diagnostic.observationId,
              head_anchor: null,
              status_digest: null,
              worktree_identity: worktreeIdentity,
              range,
              returned_range: range,
              read_observation: {
                observed_at: diagnostic.observedAt,
                scope: "UNAVAILABLE",
                observation_id: diagnostic.observationId,
                observation_coherence: "PARTIAL",
                git_probe_status: "NOT_REQUESTED",
                head_anchor: null,
                status_digest: null,
                status_digest_scope: "UNAVAILABLE",
                worktree_identity: worktreeIdentity,
              },
            },
          };
          return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }], structuredContent: output };
        }
        sourceAuthority = sourceAuthorityFor(context, { requestedScope: source_scope });
        assertSourceAvailable(sourceAuthority);
        if (sourceAuthority.resolution === "PARTIAL") {
          state.warnings.push({ code: "remote_provider_unavailable", message: "Remote repository observation is unavailable; returning local data only." });
        }
        requireRepositoryAlias(context, repository_alias);
        if (relative_path.trim() === "" || relative_path.trim() === ".") {
          if (isMultiRoot(context)) {
            throw new PolicyError(
              "missing_root_alias",
              "Multi-root paths must start with a configured root alias.",
            );
          }
          throw new PolicyError(
            "invalid_file_path",
            'read_file requires a file path; "" and "." are not allowed.',
          );
        }

        const scopedInput = scopePathForRepositoryAlias(context, repository_alias, relative_path);
        const resolved = await resolveScopedPath(context, scopedInput);
        if (!resolved.stat.isFile()) {
          throw new PolicyError("not_file", "Target path is not a regular file.");
        }

        const mode = response_mode ?? "full";
        const metadataOnly = mode === "metadata";
        const boundedRequest = start_line !== undefined || max_lines !== undefined || max_bytes !== undefined || preview === true;
        if (mode !== "full" && boundedRequest) {
          throw new PolicyError("response_mode_conflicts_with_range", "digest, summary, and metadata modes describe the complete file; use full mode with range fields for targeted content.");
        }
        if (metadataOnly && expected_content_digest !== undefined) {
          throw new PolicyError("response_mode_requires_content_digest", "metadata mode cannot verify expected_content_digest because it does not read file bytes.");
        }
        if (boundedRequest && max_bytes !== undefined && max_bytes > context.config.maxOutputBytes) {
          throw new PolicyError(
            "max_bytes_exceeds_output_limit",
            `max_bytes cannot exceed ${context.config.maxOutputBytes} bytes.`,
          );
        }
        const effectiveMaxBytes = Math.min(
          context.config.maxOutputBytes,
          max_bytes ?? context.config.maxOutputBytes,
          preview === true ? context.config.readPreviewBytes : context.config.maxOutputBytes,
        );
        // Large sources are allowed only for a bounded projection and remain
        // capped by the policy's separate source and response limits.
        const readResult = metadataOnly ? undefined : await readTextFile(context, resolved, {
          allowBoundedLargeFile: boundedRequest,
          observeGitStatus: true,
        });
        if (expected_content_digest !== undefined && expected_content_digest.toLowerCase() !== readResult?.fullSourceContentDigest) {
          throw new PolicyError("OBSERVATION_DRIFT", "The file content no longer matches the prior search observation.");
        }
        if (readResult?.readObservation.gitProbeStatus === "TIMED_OUT") {
          state.warnings.push({
            code: "git_probe_timeout",
            message: "File content was read under path and descriptor checks, but a bounded Git HEAD/status probe timed out; worktree coherence is partial.",
          });
        } else if (readResult?.readObservation.gitProbeStatus === "FAILED") {
          state.warnings.push({
            code: "git_probe_failed",
            message: "File content was read under path and descriptor checks, but a Git HEAD/status probe failed; worktree coherence is partial.",
          });
        }
        if (readResult) {
          state.warnings.push({
            code: "repository_state_not_observed",
          message: "This file read is not a full repository snapshot: its Git observation is limited to HEAD and tracked status, omits untracked paths, and may be unavailable. A null status_digest does not mean CLEAN; use repo_git_snapshot_get for a complete fresh Git snapshot.",
          });
        }
        const includesContent = mode === "full";
        let content = includesContent ? readResult?.content ?? "" : "";
        let returnedByteLength = Buffer.byteLength(content, "utf8");
        let range: {
          requested_start_line: number | null;
          requested_max_lines: number | null;
          returned_start_line: number | null;
          returned_end_line: number | null;
        } | null = null;

        if (boundedRequest) {
          const projection = projectBoundedText(readResult?.content ?? "", {
            startLine: start_line,
            maxLines: max_lines,
            maxBytes: effectiveMaxBytes,
          });
          content = projection.content;
          returnedByteLength = projection.returnedByteLength;
          range = projection.range
            ? {
                requested_start_line: projection.range.requestedStartLine,
                requested_max_lines: projection.range.requestedMaxLines,
                returned_start_line: projection.range.returnedStartLine,
                returned_end_line: projection.range.returnedEndLine,
              }
            : null;
          if (projection.truncated) {
            state.truncated = true;
            state.warnings.push({
              code: "bounded_read_truncated",
              message: `Read projection capped at ${effectiveMaxBytes} bytes or the requested line range.`,
            });
          }
        } else {
          if (includesContent) {
            content = truncateText(content, context.config.maxOutputBytes, state);
            returnedByteLength = Buffer.byteLength(content, "utf8");
          }
        }

        if (metadataOnly) {
          state.warnings.push({ code: "metadata_only_integrity_unavailable", message: "No file bytes were read; content digest and read coherence are unavailable." });
        }
        const observedAt = readResult?.readObservation.observedAt ?? new Date().toISOString();
        const contentMode = response_mode === undefined ? undefined : outputModeForRead(mode, boundedRequest);
        const summary = mode === "summary" && readResult
          ? summarizeTextFile(resolved.relativePath, readResult.byteLength, readResult.content)
          : undefined;
        const unprovenIdentity = { status: "NOT_PROVEN" as const, path_digest: null, device: null, inode: null };
        const readObservation = readResult?.readObservation;

        const output: ToolEnvelope<FileReadRecord> = {
          tool: "read_file",
          root_label: resolved.rootLabel,
          path_scope: formatScopedPath(context, resolved.alias, resolved.relativePath),
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: {
            path: formatScopedPath(context, resolved.alias, resolved.relativePath),
            content,
            ...(contentMode ? { content_mode: contentMode, content_included: includesContent, summary: summary ?? null } : {}),
            byte_length: readResult?.byteLength ?? resolved.stat.size,
            returned_byte_length: returnedByteLength,
            full_source_content_digest: readResult?.fullSourceContentDigest ?? null,
            digest_basis: readResult?.digestBasis ?? "UNAVAILABLE",
            returned_projection_digest: includesContent ? sha256Text(content) : null,
            observed_at: observedAt,
            observation_id: readObservation?.observationId ?? null,
            head_anchor: readObservation?.headAnchor ?? null,
            status_digest: readObservation?.statusDigest ?? null,
            worktree_identity: {
              status: readObservation?.worktreeIdentity.status ?? unprovenIdentity.status,
              path_digest: readObservation?.worktreeIdentity.pathDigest ?? unprovenIdentity.path_digest,
              device: readObservation?.worktreeIdentity.device ?? unprovenIdentity.device,
              inode: readObservation?.worktreeIdentity.inode ?? unprovenIdentity.inode,
            },
            range,
            returned_range: range,
            read_observation: {
              observed_at: readObservation?.observedAt ?? observedAt,
              scope: readObservation?.scope === "FILE_AFTER_READ" ? "FILE_AFTER_READ" : "UNAVAILABLE",
              observation_id: readObservation?.observationId ?? null,
              observation_coherence: readObservation?.observationCoherence ?? "NOT_PROVEN",
              git_probe_status: readObservation?.gitProbeStatus ?? "NOT_REQUESTED",
              head_anchor: readObservation?.headAnchor ?? null,
              status_digest: readObservation?.statusDigest ?? null,
              status_digest_scope: readObservation?.statusDigestScope ?? "UNAVAILABLE",
              worktree_identity: {
                status: readObservation?.worktreeIdentity.status ?? unprovenIdentity.status,
                path_digest: readObservation?.worktreeIdentity.pathDigest ?? unprovenIdentity.path_digest,
                device: readObservation?.worktreeIdentity.device ?? unprovenIdentity.device,
                inode: readObservation?.worktreeIdentity.inode ?? unprovenIdentity.inode,
              },
            },
          },
        };

        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
      } catch (error) {
        state.errors.push(toErrorEnvelope(error));
        const output: ToolEnvelope<FileReadRecord> = {
          tool: "read_file",
          root_label: context.config.rootLabel,
          path_scope: relative_path || ".",
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: {
            path: relative_path || ".",
            content: "",
            ...(response_mode !== undefined ? { content_mode: outputModeForRead(response_mode, false), content_included: false, summary: null } : {}),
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
