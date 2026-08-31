import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext } from "../policy.js";
import {
  PolicyError,
  createToolState,
  formatScopedPath,
  isMultiRoot,
  requireRepositoryAlias,
  readTextFile,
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

const readFileInputSchema = z.object({
  repository_alias: z.string().optional(),
  relative_path: z.string(),
  source_scope: sourceScopeSchema.optional(),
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
  }),
});

export function registerReadFileTool(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "read_file",
    {
      description: "Read a safe text file from the allowlisted root.",
      inputSchema: readFileInputSchema,
      outputSchema: readFileOutputSchema,
    },
    async ({ repository_alias, relative_path, source_scope }) => {
      const state = createToolState();
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, source_scope);

      try {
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

        const readResult = await readTextFile(context, resolved);
        const content = truncateText(
          readResult.content,
          context.config.maxOutputBytes,
          state,
        );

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
