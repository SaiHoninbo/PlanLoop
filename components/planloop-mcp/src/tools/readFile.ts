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
import {
  assertSourceAvailable,
  sourceAuthorityError,
  sourceAuthorityFor,
  sourceAuthoritySchema,
  sourceScopeSchema,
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
      observed_at: z.string(),
      observation_id: z.string().nullable(),
      observation_coherence: z.enum(["COHERENT", "PARTIAL", "NOT_PROVEN"]),
      git_probe_status: z.enum(["COMPLETE", "TIMED_OUT", "FAILED", "NOT_A_REPOSITORY", "NOT_ATTEMPTED"]),
      head_anchor: z.string().nullable(),
      status_digest: z.string().nullable(),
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

export function registerReadFileTool(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "read_file",
    {
      description: "Read a safe text file from the allowlisted root.",
      inputSchema: readFileInputSchema,
      outputSchema: readFileOutputSchema,
    },
    async ({ repository_alias, relative_path, source_scope, start_line, max_lines, max_bytes, preview, expected_content_digest }) => {
      const state = createToolState();
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, source_scope);

      try {
        assertOptionalPositiveInteger(start_line, "start_line");
        assertOptionalPositiveInteger(max_lines, "max_lines");
        assertOptionalPositiveInteger(max_bytes, "max_bytes");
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

        const boundedRequest = start_line !== undefined || max_lines !== undefined || max_bytes !== undefined || preview === true;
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
        // Large files remain unreadable through an unbounded request. Explicit
        // range/preview requests may inspect a larger but still hard-bounded
        // source; the returned projection remains capped by maxOutputBytes.
        const readResult = await readTextFile(context, resolved, { allowBoundedLargeFile: boundedRequest });
        if (expected_content_digest !== undefined && expected_content_digest.toLowerCase() !== readResult.fullSourceContentDigest) {
          throw new PolicyError("OBSERVATION_DRIFT", "The file content no longer matches the prior search observation.");
        }
        if (readResult.readObservation.gitProbeStatus === "TIMED_OUT") {
          state.warnings.push({
            code: "git_probe_timeout",
            message: "File content was read under path and descriptor checks, but a bounded Git HEAD/status probe timed out; worktree coherence is partial.",
          });
        } else if (readResult.readObservation.gitProbeStatus === "FAILED") {
          state.warnings.push({
            code: "git_probe_failed",
            message: "File content was read under path and descriptor checks, but a Git HEAD/status probe failed; worktree coherence is partial.",
          });
        }
        let content = readResult.content;
        let returnedByteLength = Buffer.byteLength(content, "utf8");
        let range: {
          requested_start_line: number | null;
          requested_max_lines: number | null;
          returned_start_line: number | null;
          returned_end_line: number | null;
        } | null = null;

        if (boundedRequest) {
          const projection = projectBoundedText(readResult.content, {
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
          content = truncateText(content, context.config.maxOutputBytes, state);
          returnedByteLength = Buffer.byteLength(content, "utf8");
        }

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
            byte_length: readResult.byteLength,
            returned_byte_length: returnedByteLength,
            full_source_content_digest: readResult.fullSourceContentDigest,
            digest_basis: readResult.digestBasis,
            returned_projection_digest: sha256Text(content),
            observed_at: readResult.readObservation.observedAt,
            observation_id: readResult.readObservation.observationId,
            head_anchor: readResult.readObservation.headAnchor,
            status_digest: readResult.readObservation.statusDigest,
            worktree_identity: {
              status: readResult.readObservation.worktreeIdentity.status,
              path_digest: readResult.readObservation.worktreeIdentity.pathDigest,
              device: readResult.readObservation.worktreeIdentity.device,
              inode: readResult.readObservation.worktreeIdentity.inode,
            },
            range,
            returned_range: range,
            read_observation: {
              observed_at: readResult.readObservation.observedAt,
              observation_id: readResult.readObservation.observationId,
              observation_coherence: readResult.readObservation.observationCoherence,
              git_probe_status: readResult.readObservation.gitProbeStatus,
              head_anchor: readResult.readObservation.headAnchor,
              status_digest: readResult.readObservation.statusDigest,
              worktree_identity: {
                status: readResult.readObservation.worktreeIdentity.status,
                path_digest: readResult.readObservation.worktreeIdentity.pathDigest,
                device: readResult.readObservation.worktreeIdentity.device,
                inode: readResult.readObservation.worktreeIdentity.inode,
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
              observation_id: null,
              observation_coherence: "NOT_PROVEN",
              git_probe_status: "NOT_ATTEMPTED",
              head_anchor: null,
              status_digest: null,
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
