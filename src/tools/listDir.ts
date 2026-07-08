import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext } from "../policy.js";
import {
  createToolState,
  formatScopedPath,
  isDeniedRelativePath,
  isMultiRoot,
  resolveScopedPath,
  safeReaddir,
  toErrorEnvelope,
} from "../policy.js";
import type { DirEntryRecord, ToolEnvelope } from "../types.js";

const listDirInputSchema = z.object({
  relative_path: z.string().default(""),
});

const listDirOutputSchema = z.object({
  tool: z.literal("list_dir"),
  root_label: z.string(),
  path_scope: z.string(),
  truncated: z.boolean(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
  data: z.object({
    entries: z.array(
      z.object({
        name: z.string(),
        type: z.enum(["file", "directory", "symlink", "other"]),
        size: z.number(),
        modified_at: z.string(),
      }),
    ),
  }),
});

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
  server.registerTool(
    "list_dir",
    {
      description: "List files and folders within the allowlisted root.",
      inputSchema: listDirInputSchema,
      outputSchema: listDirOutputSchema,
    },
    async ({ relative_path }) => {
      const state = createToolState();

      try {
        if (isMultiRoot(context) && (relative_path.trim() === "" || relative_path.trim() === ".")) {
          const output: ToolEnvelope<{ entries: DirEntryRecord[] }> = {
            tool: "list_dir",
            root_label: context.config.rootLabel,
            path_scope: ".",
            truncated: false,
            warnings: state.warnings,
            errors: state.errors,
            data: {
              entries: context.roots
                .map(rootContext => ({
                  name: rootContext.alias,
                  type: "directory" as const,
                  size: 0,
                  modified_at: new Date(0).toISOString(),
                }))
                .sort((left, right) => left.name.localeCompare(right.name)),
            },
          };

          return {
            content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
            structuredContent: output,
          };
        }

        const resolved = await resolveScopedPath(context, relative_path);
        const entries = await safeReaddir(context, resolved);

        const visibleEntries = entries.filter(dirent => {
          const childRelativePath =
            resolved.relativePath === "."
              ? dirent.name
              : `${resolved.relativePath}/${dirent.name}`;
          return !isDeniedRelativePath(context, childRelativePath);
        });

        if (visibleEntries.length !== entries.length) {
          state.warnings.push({
            code: "hidden_entries",
            message: "Some entries were hidden by deny patterns.",
          });
        }

        const records = await Promise.all(
          visibleEntries.map(async dirent => {
            const absolutePath = path.join(resolved.realPath, dirent.name);
            const stat = await fs.lstat(absolutePath);

            return {
              name: dirent.name,
              type: entryType(dirent),
              size: stat.size,
              modified_at: stat.mtime.toISOString(),
            } satisfies DirEntryRecord;
          }),
        );

        const output: ToolEnvelope<{ entries: DirEntryRecord[] }> = {
          tool: "list_dir",
          root_label: resolved.rootLabel,
          path_scope: formatScopedPath(context, resolved.alias, resolved.relativePath),
          truncated: state.truncated,
          warnings: state.warnings,
          errors: state.errors,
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
