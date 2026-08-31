import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext } from "../policy.js";
import { PolicyError } from "../policy.js";
import {
  assertSourceAvailable,
  sourceAuthorityError,
  sourceAuthorityFor,
  sourceAuthoritySchema,
  sourceScopeSchema,
  type SourceAuthorityEnvelope,
} from "../repositorySourceAuthority.js";

const listRepositoriesInputSchema = z.object({}).strict();
const resolveRepositoryInputSchema = z.object({ query: z.string().min(1).max(128), source_scope: sourceScopeSchema.optional() }).strict();
const repositorySchema = z.object({
  repository_alias: z.string(),
  logical_repository_id: z.string().optional(),
  status: z.string(),
  workspace_id: z.string().optional(),
  device_id: z.string().optional(),
  synonyms: z.array(z.string()).optional(),
  display_name: z.string().optional(),
});
const outputSchema = z.object({
  tool: z.enum(["list_repositories", "resolve_repository"]),
  repositories: z.array(repositorySchema),
  selected_repository: repositorySchema.nullable(),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
  source_authority: sourceAuthoritySchema,
});

type RepositorySummary = z.infer<typeof repositorySchema>;

function localSummary(context: PolicyContext, query: string): RepositorySummary | undefined {
  const normalized = query.trim().toLowerCase();
  if (context.serverMode === "controlled_readonly") {
    const canonicalAlias = context.repositoryAlias?.trim().toLowerCase();
    if (!canonicalAlias || canonicalAlias !== normalized) return undefined;
    return { repository_alias: context.repositoryAlias!, status: "ACTIVE" };
  }
  const root = context.roots.find(candidate => candidate.alias === candidate.alias.toLowerCase() && candidate.alias === normalized);
  if (!root) return undefined;
  // Deliberately expose only the configured alias. Logical IDs, remotes, HEAD,
  // and Goal bindings are not locally authoritative and must not be synthesized.
  return { repository_alias: root.alias, status: "ACTIVE" };
}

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
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, undefined);
      try {
        sourceAuthority = sourceAuthorityFor(context, { legacyDiscovery: true });
        assertSourceAvailable(sourceAuthority);
        const repositories = await summaries(context);
        const output = { tool: "list_repositories" as const, repositories, selected_repository: null, errors: [], source_authority: sourceAuthority };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        if (error instanceof PolicyError && (error.code === "REPOSITORY_DISCOVERY_REQUIRED" || error.code === "REPOSITORY_DISCOVERY_EXPIRED")) {
          sourceAuthority = { ...sourceAuthority, resolved_source: "UNRESOLVED", resolution: "BINDING_REQUIRED", authority_class: "NONE", cloud_authoritative: false, requested_sources_satisfied: false, available_sources: [] };
        }
        const envelope = { code: error instanceof PolicyError ? error.code : "REPOSITORY_MAPPING_UNAVAILABLE", message: error instanceof Error ? error.message : "Repository metadata is unavailable." };
        const output = { tool: "list_repositories" as const, repositories: [], selected_repository: null, errors: [envelope], source_authority: sourceAuthority };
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
    async ({ query, source_scope }) => {
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, source_scope);
      try {
        sourceAuthority = sourceAuthorityFor(context, { requestedScope: source_scope, legacyDiscovery: source_scope === undefined });
        assertSourceAvailable(sourceAuthority);
        if (source_scope !== undefined) {
          const selected = localSummary(context, query);
          if (!selected) throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "No configured local repository alias matches the query.");
          const output = {
            tool: "resolve_repository" as const,
            repositories: [],
            selected_repository: selected,
            errors: [],
            source_authority: sourceAuthority,
          };
          return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
        }
        const repositories = await summaries(context);
        const normalized = query.trim().toLowerCase();
        const matches = repositories.filter(repository =>
          repository.repository_alias.toLowerCase() === normalized ||
          repository.logical_repository_id?.toLowerCase() === normalized ||
          repository.display_name?.toLowerCase() === normalized ||
          repository.synonyms?.some(synonym => synonym.toLowerCase() === normalized),
        );
        if (matches.length === 0) throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "No declared repository matches the query.");
        if (matches.length !== 1) throw new PolicyError("REPOSITORY_ALIAS_AMBIGUOUS", "The repository query is ambiguous.");
        const output = { tool: "resolve_repository" as const, repositories, selected_repository: matches[0], errors: [], source_authority: sourceAuthority };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        if (error instanceof PolicyError && (error.code === "REPOSITORY_DISCOVERY_REQUIRED" || error.code === "REPOSITORY_DISCOVERY_EXPIRED")) {
          sourceAuthority = { ...sourceAuthority, resolved_source: "UNRESOLVED", resolution: "BINDING_REQUIRED", authority_class: "NONE", cloud_authoritative: false, requested_sources_satisfied: false, available_sources: [] };
        }
        const envelope = { code: error instanceof PolicyError ? error.code : "REPOSITORY_MAPPING_UNAVAILABLE", message: error instanceof Error ? error.message : "Repository metadata is unavailable." };
        const output = { tool: "resolve_repository" as const, repositories: [], selected_repository: null, errors: [envelope], source_authority: sourceAuthority };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output, isError: true };
      }
    },
  );
}
