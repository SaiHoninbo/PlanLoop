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
import { canonicalPathDigest, type ProjectTargetRecord } from "../projectDiscovery.js";

const listRepositoriesInputSchema = z.object({ source_scope: sourceScopeSchema.optional() }).strict();
const resolveRepositoryInputSchema = z.object({ query: z.string().min(1).max(128), source_scope: sourceScopeSchema.optional() }).strict();
const repositorySchema = z.object({
  repository_alias: z.string(),
  logical_repository_id: z.string().optional(),
  status: z.string(),
  workspace_id: z.string().optional(),
  device_id: z.string().optional(),
  synonyms: z.array(z.string()).optional(),
  display_name: z.string().optional(),
  target_kind: z.literal("repository").optional(),
});
const outputSchema = z.object({
  tool: z.enum(["list_repositories", "resolve_repository"]),
  repositories: z.array(repositorySchema),
  selected_repository: repositorySchema.nullable(),
  errors: z.array(z.object({ code: z.string(), message: z.string() })),
  source_authority: sourceAuthoritySchema,
});

type RepositorySummary = z.infer<typeof repositorySchema>;

function targetForRoot(context: PolicyContext, rootPath: string): ProjectTargetRecord | undefined {
  const targets = context.projectTargets?.targets;
  if (!targets) return undefined;
  const digest = canonicalPathDigest(rootPath);
  return targets.find(target => target.canonical_path_digest === digest && target.status === "ACTIVE");
}

/**
 * Return the locally declared repositories using the same project-target
 * eligibility policy as list_repositories and resolve_repository.
 *
 * Filesystem tools use this helper as a gate rather than maintaining a second
 * interpretation of the project-target sidecar.
 */
export function localRepositories(context: PolicyContext): RepositorySummary[] {
  if (context.projectTargetsState === "INVALID") {
    throw new PolicyError("PROJECT_TARGETS_INVALID", "Local project classification metadata is invalid; repository discovery is unavailable.");
  }
  if (context.serverMode === "controlled_readonly") {
    return context.repositoryAlias ? [{ repository_alias: context.repositoryAlias, status: "ACTIVE", target_kind: "repository" }] : [];
  }
  const metadataConfigured = context.projectTargetsState === "VALID";
  const candidates: Array<RepositorySummary | undefined> = context.roots.map(root => {
      const target = targetForRoot(context, root.rootRealPath);
      const rootContext = context.rootByAlias.get(root.alias);
      if (rootContext?.gitRootStatus !== "REPOSITORY") return undefined;
      if (metadataConfigured && (!target || target.kind !== "repository")) return undefined;
      return {
        repository_alias: root.alias,
        status: "ACTIVE" as const,
        ...(target?.display_name ? { display_name: target.display_name } : {}),
        target_kind: "repository" as const,
      };
    });
  return candidates
    .filter((item): item is RepositorySummary => item !== undefined)
    .sort((a, b) => a.repository_alias.localeCompare(b.repository_alias));
}

function localSummary(context: PolicyContext, query: string): RepositorySummary | undefined {
  const normalized = query.trim().toLowerCase();
  if (context.serverMode === "controlled_readonly") {
    const canonicalAlias = context.repositoryAlias?.trim().toLowerCase();
    if (!canonicalAlias || canonicalAlias !== normalized) return undefined;
    return { repository_alias: context.repositoryAlias!, status: "ACTIVE", target_kind: "repository" };
  }
  const summary = localRepositories(context).find(candidate => candidate.repository_alias.toLowerCase() === normalized || candidate.display_name?.toLowerCase() === normalized);
  return summary;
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
    async ({ source_scope }) => {
      let sourceAuthority: SourceAuthorityEnvelope = sourceAuthorityError(context, undefined);
      try {
        sourceAuthority = sourceAuthorityFor(context, { requestedScope: source_scope, legacyDiscovery: source_scope === undefined });
        assertSourceAvailable(sourceAuthority);
        const repositories = source_scope === "LOCAL_ONLY" ? localRepositories(context) : await summaries(context);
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
        const repositories = source_scope === "LOCAL_ONLY" ? localRepositories(context) : await summaries(context);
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
