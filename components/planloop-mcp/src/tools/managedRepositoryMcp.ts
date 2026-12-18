import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  MANAGED_REPOSITORY_TOOLS,
  type ManagedRepositoryTool,
} from "@planloop/shared-contracts";
import * as z from "zod";
import { EngineeringIntentCloudError, type EngineeringIntentCloudClient } from "../pm/engineeringIntentCloudClient.js";
import { WORKSPACE_MCP_OAUTH_SCOPE } from "../pm/engineeringIntentOAuth.js";
import { HUMAN_TOOL_TITLES, PHASE2_TOOL_ROUTING_GUIDANCE, READONLY_TOOL_ANNOTATIONS } from "../toolSurface.js";
import { engineeringWorkStatusInputSchema } from "./engineeringWorkStatus.js";
import { listDirInputSchema } from "./listDir.js";
import { readFileInputSchema } from "./readFile.js";
import { readFilesInputSchema } from "./readFiles.js";
import { repoGitSnapshotInputSchema } from "./repositoryGitSnapshot.js";
import { searchTextInputSchema } from "./searchText.js";

const inputs = {
  list_dir: listDirInputSchema.omit({ repository_alias: true, source_scope: true }),
  read_file: readFileInputSchema.omit({ repository_alias: true, source_scope: true }),
  read_files: readFilesInputSchema.omit({ repository_alias: true, source_scope: true }),
  search_text: searchTextInputSchema.omit({ repository_alias: true, source_scope: true }),
  repo_git_snapshot_get: repoGitSnapshotInputSchema.omit({ repository_alias: true }),
  planloop_engineering_work_status_get: engineeringWorkStatusInputSchema.omit({ repository_alias: true, workspace_id: true }),
} satisfies Record<ManagedRepositoryTool, z.ZodObject>;

const securitySchemes = [{ type: "oauth2", scopes: [WORKSPACE_MCP_OAUTH_SCOPE] }];

export function registerManagedRepositoryTools(
  server: McpServer,
  client: EngineeringIntentCloudClient,
  bearer: string,
): void {
  for (const tool of MANAGED_REPOSITORY_TOOLS) {
    server.registerTool(tool, {
      title: HUMAN_TOOL_TITLES[tool],
      description: `${PHASE2_TOOL_ROUTING_GUIDANCE[tool]} Requires the workspace ID and the alias of a repository already bound to an active PlanLoop Desktop Goal.`,
      inputSchema: z.strictObject({
        ...inputs[tool].shape,
        workspace_id: z.string().uuid(),
        repository_alias: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
      }),
      annotations: READONLY_TOOL_ANNOTATIONS,
      _meta: { securitySchemes },
    }, async ({ workspace_id, repository_alias, ...toolArguments }) => {
      try {
        return await client.callManagedRepositoryTool(bearer, {
          workspaceId: workspace_id, repositoryAlias: repository_alias, tool, arguments: toolArguments,
        });
      } catch (error) {
        const code = error instanceof EngineeringIntentCloudError ? error.code : "CLOUD_UNAVAILABLE";
        const diagnostic = error instanceof EngineeringIntentCloudError ? error.diagnostic : undefined;
        const status = error instanceof EngineeringIntentCloudError ? error.httpStatus : 503;
        const cleanupUnconfirmed = code === "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED"
          || diagnostic?.failureStage === "CAPABILITY_CLEANUP";
        const message = cleanupUnconfirmed
          ? "Cloud could not confirm cleanup of the managed-read capability."
          : code === "CONFLICT" || code === "CLOUD_UNAVAILABLE" || code === "NOT_FOUND"
            || (diagnostic !== undefined && [404, 409, 503].includes(status))
            ? "The selected repository needs an active Desktop Goal and a connected managed Tunnel."
            : "The repository read could not be authorized or completed.";
        const result = {
          error: code,
          message,
          ...(diagnostic ? { diagnostic: { requestId: diagnostic.requestId, failureStage: diagnostic.failureStage, httpStatus: diagnostic.httpStatus } } : {}),
        };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          ...(diagnostic ? { structuredContent: result } : {}),
          isError: true,
        };
      }
    });
  }
}
