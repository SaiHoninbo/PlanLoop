import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext } from "../policy.js";
import {
  PolicyError,
  createToolState,
  formatScopedPath,
  isDeniedRelativePath,
  isMultiRoot,
  requireRepositoryAlias,
  resolveScopedPath,
  scopePathForRepositoryAlias,
  toErrorEnvelope,
} from "../policy.js";
import type { DirEntryRecord, ToolEnvelope } from "../types.js";
import {
  assertSourceAvailable,
  sourceAuthorityError,
  sourceAuthorityFor,
  sourceAuthoritySchema,
  sourceScopeSchema,
  localMaskedFileDiagnosticAuthority,
  type SourceAuthorityEnvelope,
} from "../repositorySourceAuthority.js";
import { canonicalPathDigest } from "../projectDiscovery.js";
import { CODEX_CONFIG_DIAGNOSTICS_ALIAS, CODEX_CONFIG_DIAGNOSTICS_FILE_NAME, loadCodexConfigDiagnosticBinding } from "../codexConfigDiagnostics.js";

const listDirInputSchema = z.object({
  repository_alias: z.string().optional(),
  relative_path: z.string().default(""),
  source_scope: sourceScopeSchema.optional(),
}).strict();

const listDirOutputSchema = z.object({
  tool: z.literal("list_dir"),
  root_label: z.string(),
  path_scope: z.string(),
  truncated: z.boolean(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
  source_authority: sourceAuthoritySchema,
  data: z.object({
    entries: z.array(
      z.object({
        name: z.string(),
        type: z.enum(["file", "directory", "symlink", "other"]),
        size: z.number(),
        modified_at: z.string(),
        project: z.string().optional(),
        target_kind: z.enum(["repository", "evidence", "directory", "excluded"]).optional(),
        display_name: z.string().optional(),
      }),
    ),
  }),
});

const MAX_DIRECTORY_ENTRIES = 500;

function isCodexDiagnosticsListing(repositoryAlias: string | undefined, relativePath: string): boolean {
  const normalized = relativePath.trim().replaceAll("\\", "/");
  return repositoryAlias === CODEX_CONFIG_DIAGNOSTICS_ALIAS
    ? normalized === "" || normalized === "."
    : repositoryAlias === undefined && normalized === CODEX_CONFIG_DIAGNOSTICS_ALIAS;
}

function entryType(dirent: Dirent): DirEntryRecord["type"] {
  if (dirent.isDirectory()) {
    return "directory";
  }
  if (dirent.isFile()) {
    return "file";
  }
  if (dirent.isSymbolicLink()) {
    return "symlink";
  }
  return "other";
}

export function registerListDirTool(server: McpServer, context: PolicyContext): void {
  const description = context.codexConfigDiagnosticsState === "VALID"
    ? "List files and folders within an allowlisted root. The virtual codex_config_diagnostics alias lists only config.toml metadata when the owner has explicitly approved the exact file."
    : "List files and folders within the allowlisted root.";
  server.registerTool(
    "list_dir",
    {
      description,
      inputSchema: listDirInputSchema,
      outputSchema: listDirOutputSchema,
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
        if (!context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS) && isCodexDiagnosticsListing(repository_alias, relative_path)) {
          sourceAuthority = localMaskedFileDiagnosticAuthority();
          if (source_scope !== undefined && source_scope !== "LOCAL_ONLY") {
            throw new PolicyError("codex_diagnostics_local_scope_required", "Masked Codex config diagnostics are available only from explicit local file authorization.");
          }
          if (context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS) || context.codexConfigDiagnosticsState !== "VALID") {
            throw new PolicyError("codex_diagnostics_unavailable", "No valid explicit file-level authorization exists for masked Codex config diagnostics.");
          }
          const currentBinding = await loadCodexConfigDiagnosticBinding(context.config.codexConfigDiagnosticsFile);
          if (!currentBinding.binding || currentBinding.state !== "VALID") throw new PolicyError("codex_diagnostics_unavailable", "The explicit masked diagnostic authorization is no longer valid.");
          const output: ToolEnvelope<{ entries: DirEntryRecord[] }> = {
            tool: "list_dir",
            root_label: "CODEX_CONFIG_DIAGNOSTICS",
            path_scope: CODEX_CONFIG_DIAGNOSTICS_ALIAS,
            truncated: false,
            warnings: [{ code: "codex_config_values_masked", message: "Only one exact config.toml file is available through the masked diagnostic view; no .codex directory contents are listed." }],
            errors: [],
            source_authority: sourceAuthority,
            data: { entries: [{ name: CODEX_CONFIG_DIAGNOSTICS_FILE_NAME, type: "file", size: 0, modified_at: currentBinding.binding.approvedAt }] },
          };
          return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }], structuredContent: output };
        }
        requireRepositoryAlias(context, repository_alias);
        const scopedInput = scopePathForRepositoryAlias(context, repository_alias, relative_path);
        if (isMultiRoot(context) && repository_alias === undefined && (relative_path.trim() === "" || relative_path.trim() === ".")) {
          const currentDiagnosticBinding = context.codexConfigDiagnosticsState === "VALID" && !context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS)
            ? await loadCodexConfigDiagnosticBinding(context.config.codexConfigDiagnosticsFile)
            : { state: "ABSENT" as const };
          const output: ToolEnvelope<{ entries: DirEntryRecord[] }> = {
            tool: "list_dir",
            root_label: context.config.rootLabel,
            path_scope: ".",
            truncated: false,
            warnings: state.warnings,
            errors: state.errors,
            source_authority: sourceAuthority,
            data: {
              entries: [
                ...context.roots
                .map(rootContext => {
                  const target = context.projectTargets?.targets.find(candidate => candidate.canonical_path_digest === canonicalPathDigest(rootContext.rootRealPath) && candidate.status === "ACTIVE");
                  return {
                    name: rootContext.alias,
                    type: "directory" as const,
                    size: 0,
                    modified_at: new Date(0).toISOString(),
                    ...(target?.project_identity ? { project: target.project_identity } : {}),
                    ...(target?.kind ? { target_kind: target.kind } : {}),
                    ...(target?.display_name ? { display_name: target.display_name } : {}),
                  } satisfies DirEntryRecord;
                })
                .sort((left, right) => left.name.localeCompare(right.name)),
                ...(currentDiagnosticBinding.binding && currentDiagnosticBinding.state === "VALID"
                  ? [{ name: CODEX_CONFIG_DIAGNOSTICS_ALIAS, type: "directory" as const, size: 0, modified_at: currentDiagnosticBinding.binding.approvedAt, display_name: "Codex config diagnostics (masked)" }]
                  : []),
              ],
            },
          };

          return {
            content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
            structuredContent: output,
          };
        }

        const resolved = await resolveScopedPath(context, scopedInput);
        const records: DirEntryRecord[] = [];
        const structuredBudget = Math.max(1_024, Math.min(context.config.maxStructuredContentBytes, context.config.maxOutputBytes) - 4_096);
        let recordBytes = 0;
        let hidden = false;
        const directory = await fs.opendir(resolved.realPath);
        for await (const dirent of directory) {
          const childRelativePath = resolved.relativePath === "." ? dirent.name : `${resolved.relativePath}/${dirent.name}`;
          if (isDeniedRelativePath(context, childRelativePath)) {
            hidden = true;
            continue;
          }
          if (records.length >= MAX_DIRECTORY_ENTRIES) {
            state.truncated = true;
            state.warnings.push({ code: "max_directory_entries", message: `Directory listing capped at ${MAX_DIRECTORY_ENTRIES} entries.` });
            break;
          }
          const absolutePath = path.join(resolved.realPath, dirent.name);
          const stat = await fs.lstat(absolutePath);
          const record = { name: dirent.name, type: entryType(dirent), size: stat.size, modified_at: stat.mtime.toISOString() } satisfies DirEntryRecord;
          const nextBytes = Buffer.byteLength(JSON.stringify(record), "utf8") + 1;
          if (recordBytes + nextBytes > structuredBudget) {
            state.truncated = true;
            state.warnings.push({ code: "structured_content_budget", message: `Directory output capped at ${context.config.maxStructuredContentBytes} bytes.` });
            break;
          }
          records.push(record);
          recordBytes += nextBytes;
        }

        if (resolved.relativePath === "." && context.codexConfigDiagnosticsState === "VALID" &&
          !records.some(record => record.name === CODEX_CONFIG_DIAGNOSTICS_ALIAS)) {
          const currentBinding = await loadCodexConfigDiagnosticBinding(context.config.codexConfigDiagnosticsFile);
          if (currentBinding.binding && currentBinding.state === "VALID") {
            records.push({
              name: CODEX_CONFIG_DIAGNOSTICS_ALIAS,
              type: "directory",
              size: 0,
              modified_at: currentBinding.binding.approvedAt,
              display_name: "Codex config diagnostics (masked)",
            });
          }
        }

        if (hidden) state.warnings.push({ code: "hidden_entries", message: "Some entries were hidden by deny patterns." });

        const output: ToolEnvelope<{ entries: DirEntryRecord[] }> = {
          tool: "list_dir",
          root_label: resolved.rootLabel,
          path_scope: formatScopedPath(context, resolved.alias, resolved.relativePath),
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: {
            entries: records.sort((left, right) => left.name.localeCompare(right.name)),
          },
        };

        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
      } catch (error) {
        state.errors.push(toErrorEnvelope(error));
        const output: ToolEnvelope<{ entries: DirEntryRecord[] }> = {
          tool: "list_dir",
          root_label: context.config.rootLabel,
          path_scope: relative_path || ".",
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
          source_authority: sourceAuthority,
          data: { entries: [] },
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
