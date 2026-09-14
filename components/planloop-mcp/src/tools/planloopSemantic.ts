import * as z from "zod";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyContext, RootPolicyContext } from "../policy.js";
import { PolicyError, requireRepositoryAlias } from "../policy.js";
import {
  LocalArtifactSemanticProvider,
  type EvidenceState,
} from "../semantic/localArtifactSemanticProvider.js";
import { projectEngineeringContextMatrix } from "../semantic/engineeringContextMatrixProjection.js";
import { PM_INTERACTIVE_SURFACE_URI } from "../apps/pmInteractiveSurface.js";

const emptyInputSchema = z.object({
  repository_alias: z.string().optional(),
}).strict();
const contextInputSchema = z.object({
  repository_alias: z.string().optional(),
  intent_id: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u).optional(),
  workspace_id: z.string().uuid().optional(),
}).strict();
const limitInputSchema = z.object({
  repository_alias: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();
const runInputSchema = z.object({
  repository_alias: z.string().optional(),
  run_id: z.string().min(1).max(80),
}).strict();
const sourceChangeInputSchema = z.object({
  repository_alias: z.string().optional(),
  baseline_head: z.string().min(1).max(256).optional(),
  comparison_ref: z.string().min(1).max(256).optional(),
}).strict();
const errorSchema = z.object({ code: z.string(), message: z.string() });
const envelopeSchema = z.object({
  tool: z.string(),
  root_label: z.string(),
  path_scope: z.string(),
  source: z.literal("local_artifact_only"),
  authority: z.literal("NOT_PROVEN"),
  truncated: z.boolean(),
  warnings: z.array(errorSchema),
  errors: z.array(errorSchema),
  data: z.unknown(),
});

type SemanticToolName =
  | "planloop_context_get"
  | "planloop_runs_list"
  | "planloop_run_get"
  | "planloop_review_packet_get"
  | "planloop_goal_state_get"
  | "planloop_project_state_get"
  | "planloop_implementation_gap_get"
  | "planloop_source_change_summary_get";

interface SemanticEnvelope {
  [key: string]: unknown;
  tool: SemanticToolName;
  root_label: string;
  path_scope: string;
  source: "local_artifact_only";
  authority: "NOT_PROVEN";
  truncated: boolean;
  warnings: Array<{ code: string; message: string }>;
  errors: Array<{ code: string; message: string }>;
  data: unknown;
}

function response(output: SemanticEnvelope, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
    structuredContent: output,
    ...(isError ? { isError: true } : {}),
  };
}

function errorEnvelope(error: unknown): { code: string; message: string } {
  if (error instanceof PolicyError) return { code: error.code, message: "The semantic request was rejected by the local readonly policy." };
  return {
    code: "SEMANTIC_PROVIDER_ERROR",
    message: "Semantic projection is unavailable.",
  };
}

function providerFor(context: PolicyContext, root: RootPolicyContext): LocalArtifactSemanticProvider {
  return new LocalArtifactSemanticProvider({
    // Git/source observations cover the PlanLoop repository. Local semantic
    // artifacts belong to the nested MCP component and must not be looked up
    // relative to the repository root.
    repositoryRoot: root.rootRealPath,
    artifactRoot: path.join(root.rootRealPath, "components", "planloop-mcp"),
    authoritativeGoalReadback: context.authoritativeGoalReadback,
    rootLabel: root.rootLabel,
    maxOutputBytes: context.config.maxStructuredContentBytes,
    maxItems: Math.min(context.config.maxSearchResults, 100),
  });
}

function resolvePlanloopSemanticRoot(context: PolicyContext, alias: string | undefined): RootPolicyContext {
  const normalized = requireRepositoryAlias(context, alias);
  const planloopRoot = context.rootByAlias.get("planloop") ?? (
    context.serverMode === "controlled_readonly" && context.repositoryAlias === "planloop" && context.roots.length === 1
      ? context.roots[0]
      : undefined
  );
  if (!planloopRoot || (planloopRoot.rootLabel !== "PLANLOOP" && planloopRoot.rootLabel !== "BOUND_REPOSITORY")) {
    throw new PolicyError("REPOSITORY_CONTEXT_REQUIRED", "Semantic tools require the canonical PlanLoop root.");
  }
  if (context.roots.length > 1 && normalized === undefined) {
    throw new PolicyError("REPOSITORY_SELECTION_REQUIRED", "An explicit PlanLoop repository alias is required for a multi-root request.");
  }
  if (normalized !== undefined && normalized !== "planloop") {
    throw new PolicyError("REPOSITORY_ALIAS_NOT_FOUND", "Semantic tools are restricted to the configured PlanLoop root.");
  }
  return planloopRoot;
}

function success(
  tool: SemanticToolName,
  rootLabel: string,
  data: unknown,
): SemanticEnvelope {
  return {
    tool,
    root_label: rootLabel,
    path_scope: "semantic",
    source: "local_artifact_only",
    authority: "NOT_PROVEN",
    truncated: false,
    warnings: [],
    errors: [],
    data,
  };
}

function failure(
  tool: SemanticToolName,
  rootLabel: string,
  error: unknown,
): SemanticEnvelope {
  return {
    tool,
    root_label: rootLabel,
    path_scope: "semantic",
    source: "local_artifact_only",
    authority: "NOT_PROVEN",
    truncated: false,
    warnings: [],
    errors: [errorEnvelope(error)],
    data: null,
  };
}

function clampData(value: unknown, budget: number, depth = 0): { value: unknown; truncated: boolean } {
  if (budget <= 0) return { value: null, truncated: true };
  if (typeof value === "string") {
    if (Buffer.byteLength(value, "utf8") <= budget) return { value, truncated: false };
    let clipped = value;
    while (clipped.length > 0 && Buffer.byteLength(clipped, "utf8") > Math.max(0, budget - 3)) {
      clipped = clipped.slice(0, Math.max(0, clipped.length - 64));
    }
    return { value: `${clipped}…`, truncated: true };
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return { value, truncated: false };
  if (depth > 5) return { value: "[bounded]", truncated: true };
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    let truncated = false;
    for (const item of value) {
      const candidate = clampData(item, Math.max(64, Math.floor(budget / Math.max(1, result.length + 1))), depth + 1);
      const next = [...result, candidate.value];
      if (Buffer.byteLength(JSON.stringify(next), "utf8") > budget) {
        truncated = true;
        break;
      }
      result.push(candidate.value);
      truncated ||= candidate.truncated;
    }
    return { value: result, truncated };
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    let truncated = false;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const candidate = clampData(item, Math.max(64, Math.floor(budget / Math.max(1, Object.keys(result).length + 1))), depth + 1);
      const next = { ...result, [key]: candidate.value };
      if (Buffer.byteLength(JSON.stringify(next), "utf8") > budget) {
        truncated = true;
        break;
      }
      result[key] = candidate.value;
      truncated ||= candidate.truncated;
    }
    return { value: result, truncated };
  }
  return { value: "[bounded]", truncated: true };
}

function boundedData(provider: LocalArtifactSemanticProvider, data: unknown): { data: unknown; truncated: boolean } {
  const budget = Math.max(256, provider.maxOutputBytes - 1_024);
  const serialized = JSON.stringify(data);
  if (Buffer.byteLength(serialized, "utf8") <= budget) return { data, truncated: false };
  const clipped = clampData(data, budget);
  return { data: clipped.value, truncated: clipped.truncated };
}

async function invoke(
  context: PolicyContext,
  tool: SemanticToolName,
  alias: string | undefined,
  operation: (provider: LocalArtifactSemanticProvider) => Promise<unknown>,
) {
  let rootLabel = context.config.rootLabel;
  try {
    const root = resolvePlanloopSemanticRoot(context, alias);
    rootLabel = root.rootLabel;
    const provider = providerFor(context, root);
    const bounded = boundedData(provider, await operation(provider));
    return response({ ...success(tool, root.rootLabel, bounded.data), truncated: bounded.truncated, warnings: bounded.truncated ? [{ code: "truncated_output", message: "Semantic output was bounded to the configured limit." }] : [] });
  } catch (error) {
    return response(failure(tool, rootLabel, error), true);
  }
}

export function registerPlanloopSemanticTools(server: McpServer, context: PolicyContext): void {
  server.registerTool(
    "planloop_context_get",
    {
      description: "Get bounded local PlanLoop semantic context, or an explicitly requested nested Cloud PM bootstrap. Cloud PM data remains request-scoped and never grants execution permission.",
      inputSchema: contextInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, intent_id, workspace_id }) => {
      if (intent_id !== undefined || workspace_id !== undefined) {
        const rootLabel = context.config.rootLabel;
        if (!intent_id || !workspace_id || !context.authoritativePmBootstrap || context.authoritativePmBootstrap.intent.id !== intent_id) {
          return response(failure("planloop_context_get", rootLabel, new PolicyError("PM_BOOTSTRAP_UNAVAILABLE", "The request-scoped Cloud PM bootstrap is unavailable.")), true);
        }
        return response({
          ...success("planloop_context_get", rootLabel, {
            local_context: null,
            cloud_pm_context: context.authoritativePmBootstrap,
          }),
          warnings: [{ code: "cloud_pm_context_nested", message: "Cloud PM bootstrap is authoritative only inside the nested cloud_pm_context field; the MCP tool remains readonly and non-authoritative for execution." }],
        });
      }
      return invoke(context, "planloop_context_get", repository_alias, async provider => ({
        ...(await provider.context()),
        engineering_context_matrix: await projectEngineeringContextMatrix(provider, {
          runtime: { mcpReachable: true, localEngineeringServiceAvailable: true },
        }),
      }));
    },
  );

  server.registerTool(
    "planloop_runs_list",
    {
      description: "List bounded summaries of existing local PlanLoop orchestrator runs.",
      inputSchema: limitInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, limit }) => invoke(context, "planloop_runs_list", repository_alias, provider => provider.runsList(limit)),
  );

  server.registerTool(
    "planloop_run_get",
    {
      description: "Get one bounded local PlanLoop run summary and redacted boundary detail.",
      inputSchema: runInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, run_id }) => invoke(context, "planloop_run_get", repository_alias, async provider => {
      const result = await provider.runGet(run_id);
      if (!result) throw new PolicyError("RUN_NOT_FOUND", "The requested run artifact is unavailable.");
      return result;
    }),
  );

  server.registerTool(
    "planloop_review_packet_get",
    {
      description: "Get a bounded local PlanLoop review packet projection without authorizing execution or acceptance.",
      inputSchema: runInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, run_id }) => invoke(context, "planloop_review_packet_get", repository_alias, async provider => {
      const result = await provider.reviewPacketGet(run_id);
      if (!result) throw new PolicyError("REVIEW_PACKET_NOT_FOUND", "The requested review packet is unavailable.");
      return result;
    }),
  );

  server.registerTool(
    "planloop_goal_state_get",
    {
      description: "Project local artifacts into a fail-closed Goal state; it never synthesizes a Cloud Goal or binding.",
      inputSchema: emptyInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias }) => invoke(context, "planloop_goal_state_get", repository_alias, provider => provider.goalState()),
  );

  server.registerTool(
    "planloop_project_state_get",
    {
      description: "Get bounded project state derived from local PlanLoop artifacts only.",
      inputSchema: emptyInputSchema,
      outputSchema: envelopeSchema,
      _meta: {
        ui: { resourceUri: PM_INTERACTIVE_SURFACE_URI },
        "openai/outputTemplate": PM_INTERACTIVE_SURFACE_URI,
      },
    },
    async ({ repository_alias }) => invoke(context, "planloop_project_state_get", repository_alias, provider => provider.projectState()),
  );

  server.registerTool(
    "planloop_implementation_gap_get",
    {
      description: "Report an evidence-backed contract-to-runtime implementation gap map without inferring failure.",
      inputSchema: emptyInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias }) => invoke(context, "planloop_implementation_gap_get", repository_alias, provider => provider.implementationGap()),
  );

  server.registerTool(
    "planloop_source_change_summary_get",
    {
      description: "Compare local repository state only when an explicit baseline and comparison ref are supplied.",
      inputSchema: sourceChangeInputSchema,
      outputSchema: envelopeSchema,
    },
    async ({ repository_alias, baseline_head, comparison_ref }) => invoke(
      context,
      "planloop_source_change_summary_get",
      repository_alias,
      provider => provider.sourceChangeSummary({ baselineHead: baseline_head, comparisonRef: comparison_ref }),
    ),
  );
}

export const semanticToolNames: readonly SemanticToolName[] = [
  "planloop_context_get",
  "planloop_runs_list",
  "planloop_run_get",
  "planloop_review_packet_get",
  "planloop_goal_state_get",
  "planloop_project_state_get",
  "planloop_implementation_gap_get",
  "planloop_source_change_summary_get",
];

export type { EvidenceState };
