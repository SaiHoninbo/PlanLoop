import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext } from "../policy.js";
import { PolicyError } from "../policy.js";

const listRepositoriesInputSchema = z.object({});
const resolveRepositoryInputSchema = z.object({ query: z.string().min(1).max(128) });
const repositorySchema = z.object({
  repository_alias: z.string(),
  logical_repository_id: z.string(),
  status: z.string(),
  workspace_id: z.string(),
  device_id: z.string(),
  synonyms: z.array(z.string()),
  display_name: z.string(),
});
const outputSchema = z.object({
  tool: z.enum(["list_repositories", "resolve_repository"]),
  repositories: z.array(repositorySchema),
  selected_repository: repositorySchema.nullable(),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
});

type RepositorySummary = z.infer<typeof repositorySchema>;

async function summaries(context: PolicyContext): Promise<RepositorySummary[]> {
  const exchange = context.discoveryExchange;
  if (!exchange) throw new PolicyError("REPOSITORY_DISCOVERY_REQUIRED", "Cloud-validated repository discovery is required.");
  if (Date.parse(exchange.authority.expiresAt) <= Date.now() || Date.parse(exchange.projection.expiresAt) <= Date.now()) {
    throw new PolicyError("REPOSITORY_DISCOVERY_EXPIRED", "Repository discovery authority has expired.");
  }
  return exchange.projection.repositories
    .map(repository => ({
      repository_alias: repository.canonicalAlias,
      logical_repository_id: repository.logicalRepositoryId,
      status: "ACTIVE",
      workspace_id: exchange.projection.workspaceId,
      device_id: exchange.projection.deviceId,
      synonyms: [...repository.synonyms],
      display_name: repository.displayName,
    }))
    .sort((left, right) => left.repository_alias.localeCompare(right.repository_alias));
}

export function registerRepositorySelectionTools(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "list_repositories",
    {
      description: "List safe metadata for device-declared repositories. No filesystem paths are returned.",
      inputSchema: listRepositoriesInputSchema,
      outputSchema,
    },
    async () => {
      try {
        const repositories = await summaries(context);
        const output = { tool: "list_repositories" as const, repositories, selected_repository: null, errors: [] };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        const envelope = { code: error instanceof PolicyError ? error.code : "REPOSITORY_MAPPING_UNAVAILABLE", message: error instanceof Error ? error.message : "Repository metadata is unavailable." };
        const output = { tool: "list_repositories" as const, repositories: [], selected_repository: null, errors: [envelope] };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output, isError: true };
      }
    },
  );

  server.registerTool(
    "resolve_repository",
    {
      description: "Resolve an explicit repository alias or logical repository id using safe metadata only.",
      inputSchema: resolveRepositoryInputSchema,
      outputSchema,
    },
    async ({ query }) => {
      try {
        const repositories = await summaries(context);
        const normalized = query.trim().toLowerCase();
        const matches = repositories.filter(repository =>
          repository.repository_alias.toLowerCase() === normalized ||
          repository.logical_repository_id.toLowerCase() === normalized ||
          repository.display_name.toLowerCase() === normalized ||
          repository.synonyms.some(synonym => synonym.toLowerCase() === normalized),
        );
        if (matches.length === 0) throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "No declared repository matches the query.");
        if (matches.length !== 1) throw new PolicyError("REPOSITORY_ALIAS_AMBIGUOUS", "The repository query is ambiguous.");
        const output = { tool: "resolve_repository" as const, repositories, selected_repository: matches[0], errors: [] };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        const envelope = { code: error instanceof PolicyError ? error.code : "REPOSITORY_MAPPING_UNAVAILABLE", message: error instanceof Error ? error.message : "Repository metadata is unavailable." };
        const output = { tool: "resolve_repository" as const, repositories: [], selected_repository: null, errors: [envelope] };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output, isError: true };
      }
    },
  );
}
