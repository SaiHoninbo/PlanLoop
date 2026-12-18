import * as z from "zod";
import { McpServer as ModernMcpServer } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { GOAL_LIFECYCLE_STATUSES, GOAL_RUNTIME_DISPOSITIONS, PROVIDER_GOAL_STATES } from "@planloop/shared-contracts";
import {
  EngineeringIntentCloudClient,
  EngineeringIntentCloudError,
  acc2ShadowAttemptReportsReadbackSchema,
  goalAuthorityReadbackOutputSchema,
  type EngineeringIntentCreateRequest,
  type EngineeringIntentRevisionAppendRequest,
  type GoalLifecycleStatusReadback,
  type EngineeringIntentWorkspaceContext,
  type ManagedRepositoryAdmissionReadback,
  managedRepositoryAdmissionReadbackSchema,
  type GoalAuthorityReadbackResult,
  type Acc2ShadowAttemptReportsReadback,
} from "./engineeringIntentCloudClient.js";
import { buildPmIntentWwwAuthenticate, WORKSPACE_MCP_OAUTH_SCOPE } from "./engineeringIntentOAuth.js";
import { MCP_MAX_TOOL_INPUT_ELEMENTS } from "../mcpRequestLimits.js";

export const PM_INTENT_MCP_PATH = "/pm/mcp";
const serverInfo = { name: "planloop-engineering-intent", version: "1.0.0" };
export const ENGINEERING_INTENT_TOOL_NAMES = [
  "planloop_pm_context_get",
  "planloop_goal_lifecycle_get",
  "planloop_goal_authority_readback_get",
  "planloop_acc2_shadow_attempt_reports_get",
  "planloop_engineering_intent_create",
  "planloop_engineering_intent_revision_append",
] as const;
export const MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME = "planloop_managed_repository_admission_diagnose" as const;
export const CLOUD_NATIVE_ENGINEERING_INTENT_TOOL_NAMES = [
  ...ENGINEERING_INTENT_TOOL_NAMES,
  MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME,
] as const;
export const ENGINEERING_INTENT_DEFAULT_OAUTH_SCOPES = ["openid", "profile"] as const;
export function buildEngineeringIntentToolSecuritySchemes(scopes: readonly string[] = ENGINEERING_INTENT_DEFAULT_OAUTH_SCOPES): Array<{ type: "oauth2"; scopes: string[] }> {
  return [{ type: "oauth2", scopes: [...scopes] }];
}
export const ENGINEERING_INTENT_TOOL_SECURITY_SCHEMES = buildEngineeringIntentToolSecuritySchemes();

/**
 * The installed MCP SDK currently drops unknown top-level tool descriptor
 * fields during registration. Normalize the actual PM tools/list wire payload
 * so both OAuth declarations remain visible to a host without a dependency
 * bump. The caller supplies the request-scoped OAuth scopes used by the
 * server registration, keeping the top-level declaration and its _meta mirror
 * on one source of truth.
 */
export function normalizeEngineeringIntentToolsListWireBody(body: string, scopes: readonly string[] = ENGINEERING_INTENT_DEFAULT_OAUTH_SCOPES): string {
  const securitySchemes = buildEngineeringIntentToolSecuritySchemes(scopes);
  const normalize = (payload: unknown): unknown => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
    const envelope = payload as Record<string, unknown>;
    const result = envelope.result;
    if (!result || typeof result !== "object" || Array.isArray(result)) return payload;
    const tools = (result as Record<string, unknown>).tools;
    if (!Array.isArray(tools)) return payload;
    return {
      ...envelope,
      result: {
        ...(result as Record<string, unknown>),
        tools: tools.map(tool => {
          if (!tool || typeof tool !== "object" || Array.isArray(tool)) return tool;
          const descriptor = tool as Record<string, unknown>;
          const existingMeta = descriptor._meta;
          const meta = existingMeta && typeof existingMeta === "object" && !Array.isArray(existingMeta)
            ? existingMeta as Record<string, unknown>
            : {};
          return {
            ...descriptor,
            securitySchemes,
            _meta: { ...meta, securitySchemes },
          };
        }),
      },
    };
  };
  const normalizeJson = (json: string): string => {
    try { return JSON.stringify(normalize(JSON.parse(json))); } catch { return json; }
  };
  if (body.includes("data:")) {
    return body.replace(/^data:\s*(\{.*\})\s*$/gmu, (_match, json: string) => `data: ${normalizeJson(json)}`);
  }
  return normalizeJson(body);
}

const uuid = z.string().uuid();
const intentId = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/iu);
const contextGetInput = z.object({ intentId, workspaceId: uuid }).strict();
const goalLifecycleInput = z.object({ goalId: uuid, workspaceId: uuid }).strict();
const managedRepositoryAdmissionDiagnosticInput = z.object({ workspace_id: uuid, session_id: uuid, repository_alias: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u) }).strict();
const goalAuthorityReadbackInput = z.object({ sessionId: uuid, workspaceId: uuid }).strict();
const acc2ShadowAttemptReportsInput = z.object({
  goalId: uuid,
  sessionId: uuid,
  workspaceId: uuid,
  limit: z.number().int().min(1).max(64).optional(),
  beforeSequence: z.number().int().positive().optional(),
}).strict();
const createInput = z.object({ organizationId: uuid, workspaceId: uuid, payload: z.unknown(), payloadDigest: digest }).strict();
export const PLUGIN_PM_DRAFT_CREATE_INPUT_SCHEMA = createInput.extend({ repository_alias: z.string().trim().min(1).max(128) }).strict();
const appendInput = z.object({ intentId, organizationId: uuid, workspaceId: uuid, expectedCurrentRevision: z.number().int().positive(), payload: z.unknown(), payloadDigest: digest }).strict();
const output = z.object({ pm_context: z.unknown() }).strict();
export const PLUGIN_PM_DRAFT_CREATE_OUTPUT_SCHEMA = output;
const goalLifecycleOutput = z.object({
  goal_lifecycle: z.object({
    goalId: uuid,
    workspaceId: uuid,
    organizationId: uuid,
    codexGoalId: z.string().max(256).nullable(),
    goalStatus: z.enum(GOAL_LIFECYCLE_STATUSES),
    planloopDisposition: z.enum(GOAL_RUNTIME_DISPOSITIONS).nullable(),
    providerState: z.enum(PROVIDER_GOAL_STATES).nullable(),
  }).strict(),
  authority: z.literal("CLOUD_AUTHORITATIVE"),
  source: z.literal("CLOUD_CONTROL_PLANE"),
  executionAuthorized: z.literal(false),
}).strict();
const goalAuthorityReadbackOutput = z.object({
  readback: goalAuthorityReadbackOutputSchema,
  executionAuthorized: z.literal(false),
}).strict();
const acc2ShadowAttemptReportsOutput = z.object({
  readback: acc2ShadowAttemptReportsReadbackSchema,
  executionAuthorized: z.literal(false),
}).strict();
const workspaceContextOutput = z.object({
  authority: z.literal("CLOUD_AUTHORITATIVE"),
  source: z.literal("CLOUD_CONTROL_PLANE"),
  workspaces: z.array(z.object({
    organizationId: uuid,
    workspaceId: uuid,
    membershipId: uuid,
    role: z.string().min(1).max(64),
    displayName: z.string().min(1).max(256).nullable(),
  }).strict()).max(32),
  executionAuthorized: z.literal(false),
}).strict();
const intentContextOutput = z.object({
  kind: z.string(),
  version: z.number(),
  operatingContract: z.unknown(),
  identity: z.unknown(),
  intent: z.unknown(),
  goal: z.unknown(),
  baton: z.unknown(),
  nextAction: z.string(),
  responsibility: z.unknown(),
  unresolved: z.unknown(),
  provenance: z.unknown(),
  authority: z.object({ executionAuthorized: z.literal(false) }).strict(),
}).passthrough();
// MCP requires an object schema at the root. Cloud-native PM supports two
// existing response objects, selected by whether the caller supplies IDs.
const cloudNativeContextOutput = z.object({
  ...workspaceContextOutput.partial().shape,
  ...intentContextOutput.partial().shape,
  authority: z.union([workspaceContextOutput.shape.authority, intentContextOutput.shape.authority]),
}).passthrough().refine(
  value => workspaceContextOutput.safeParse(value).success || intentContextOutput.safeParse(value).success,
  "Expected Cloud workspace discovery or Engineering Intent context",
);

export type EngineeringIntentMcpContext = {
  cloudClient?: EngineeringIntentCloudClient;
  bearer: string;
  resourceMetadataUri?: string;
  oauthScopes?: readonly string[];
  workspaceContext?: EngineeringIntentWorkspaceContext;
  /** Explicit lane marker; legacy/local workspace contexts must never enable the managed-admission diagnostic. */
  cloudNativeWorkspaceMcp?: boolean;
  /** Request-scoped capability admission; absent means legacy/non-formal lane. */
  authorizeOperation?: (operation: string) => Promise<boolean> | boolean;
};

export const PLUGIN_PM_DRAFT_CREATE_TOOL_NAME = "planloop_engineering_intent_create" as const;
export const PLUGIN_PM_DRAFT_CREATE_OPERATION = "pm.planloop_engineering_intent_create" as const;
export const PLUGIN_PM_DRAFT_CREATE_METADATA = Object.freeze({
  name: PLUGIN_PM_DRAFT_CREATE_TOOL_NAME,
  title: "Create PlanLoop PM Draft",
  description: "Create one INTENT_DRAFT through the authenticated PlanLoopMCP session. Requires the existing Cloud-issued CLOUD_SYNC capability; Cloud independently validates the human identity and active workspace membership. Returns Cloud-authoritative PM readback and grants no Goal, Writer, or execution authority.",
  when_to_use: "Use only for an explicitly requested typed INTENT_DRAFT in the selected repository's active workspace.",
  annotations: Object.freeze({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }),
});

export interface PluginPmDraftCreateContext {
  readonly cloudClient?: EngineeringIntentCloudClient;
  /** Request-scoped native human bearer; never persist or log it. */
  readonly bearer: string;
  /** Evaluates the existing request-bound CLOUD_SYNC capability and repo/workspace binding. */
  readonly authorizeDraftCreate: (input: { repositoryAlias: string; workspaceId: string }) => Promise<boolean> | boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function requireClient(context: EngineeringIntentMcpContext): EngineeringIntentCloudClient {
  if (!context.cloudClient) throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "Engineering Intent Cloud is not configured.", 503);
  return context.cloudClient;
}

async function requireCapability(context: EngineeringIntentMcpContext, operation: string): Promise<void> {
  if (!context.authorizeOperation) return;
  if (!(await context.authorizeOperation(operation))) {
    throw new EngineeringIntentCloudError("FORBIDDEN", "The operation is not allowed by the authoritative capability policy.", 403);
  }
}

function safeErrorResponse(error: unknown, context: EngineeringIntentMcpContext): { content: [{ type: "text"; text: string }]; isError: true; _meta?: Record<string, unknown> } {
  const code = error instanceof EngineeringIntentCloudError ? error.code : "CLOUD_UNAVAILABLE";
  if (code !== "AUTH_REQUIRED" || !context.resourceMetadataUri) {
    return { content: [{ type: "text", text: JSON.stringify({ error: code }) }], isError: true };
  }
  return {
    content: [{ type: "text", text: JSON.stringify({ error: code }) }],
    isError: true,
    _meta: { "mcp/www_authenticate": [buildPmIntentWwwAuthenticate(context.resourceMetadataUri)] },
  };
}

function safePluginDraftError(code: string) {
  return { content: [{ type: "text" as const, text: JSON.stringify({ error: code }) }], isError: true as const };
}

function metadata(readOnly: boolean, idempotent: boolean, scopes?: readonly string[]) {
  const securitySchemes = buildEngineeringIntentToolSecuritySchemes(scopes);
  return {
    securitySchemes,
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: false,
      idempotentHint: idempotent,
      openWorldHint: false,
    },
    // Retain the compatibility mirror while the installed SDK serializes
    // security schemes differently across protocol versions.
    _meta: { securitySchemes },
  } as const;
}

export function registerEngineeringIntentTools(server: McpServer, context: EngineeringIntentMcpContext): void {
  server.registerTool("planloop_pm_context_get", {
    description: context.workspaceContext
      ? "Read your authorized PlanLoop workspaces with no arguments, or provide both intentId and workspaceId to read the Cloud-authoritative PM context for an existing Engineering Intent. This does not authorize Goal execution."
      : "Read the Cloud-authoritative Engineering Intent PM bootstrap for a workspace. This is a read-only projection for Web GPT PM session resume and write acknowledgement reconciliation; it does not authorize Goal execution.",
    inputSchema: context.workspaceContext ? contextGetInput.partial() : contextGetInput,
    outputSchema: context.workspaceContext ? cloudNativeContextOutput : intentContextOutput,
    ...metadata(true, true, context.oauthScopes),
  }, async ({ intentId, workspaceId }: Partial<z.infer<typeof contextGetInput>>): Promise<CallToolResult> => {
    try {
      await requireCapability(context, "pm.planloop_pm_context_get");
      if (intentId === undefined && workspaceId === undefined && context.workspaceContext) {
        return {
          structuredContent: context.workspaceContext,
          content: [{ type: "text", text: JSON.stringify(context.workspaceContext) }],
        };
      }
      if (intentId === undefined || workspaceId === undefined) {
        throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "Provide both intentId and workspaceId, or neither.", 400);
      }
      const bootstrap = await requireClient(context).readBootstrap(context.bearer, intentId, workspaceId);
      return { structuredContent: bootstrap as unknown as Record<string, unknown>, content: [{ type: "text", text: JSON.stringify(bootstrap) }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_goal_lifecycle_get", {
    description: "Read the persisted Cloud-authoritative lifecycle status for one exact Goal in an authorized workspace. Read-only; this does not authorize Goal execution or change lifecycle state.",
    inputSchema: goalLifecycleInput,
    outputSchema: goalLifecycleOutput,
    ...metadata(true, true, context.oauthScopes),
  }, async ({ goalId, workspaceId }) => {
    try {
      // Reuse the existing readonly PM-context capability; Cloud also validates workspace membership.
      await requireCapability(context, "pm.planloop_pm_context_get");
      const goalLifecycle: GoalLifecycleStatusReadback = await requireClient(context).readGoalLifecycle(context.bearer, goalId, workspaceId);
      const result = {
        goal_lifecycle: goalLifecycle,
        authority: "CLOUD_AUTHORITATIVE" as const,
        source: "CLOUD_CONTROL_PLANE" as const,
        executionAuthorized: false as const,
      };
      return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_goal_authority_readback_get", {
    description: "Read the owner/admin-scoped Cloud GoalRepoBinding and GoalVersion identity for one exact Session. The client strips the full contract payload; the result is read-only and explicitly carries no execution authorization.",
    inputSchema: goalAuthorityReadbackInput,
    outputSchema: goalAuthorityReadbackOutput,
    ...metadata(true, true, context.oauthScopes),
  }, async ({ sessionId, workspaceId }) => {
    try {
      // Reuse the existing read-only PM context capability. Cloud independently
      // enforces workspace_owner/workspace_admin on this exact Session readback.
      await requireCapability(context, "pm.planloop_pm_context_get");
      const result: GoalAuthorityReadbackResult = await requireClient(context).readGoalAuthority(context.bearer, sessionId, workspaceId);
      return { structuredContent: result as unknown as Record<string, unknown>, content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_acc2_shadow_attempt_reports_get", {
    description: "Read a bounded page of Cloud-persisted, registered-Device-signed ACC-2 Shadow attempt reports for the exact current Goal authority. Reports are historical metadata only: attempt attribution and all six gains remain NOT_PROVEN; this read grants no execution or verifier authority.",
    inputSchema: acc2ShadowAttemptReportsInput,
    outputSchema: acc2ShadowAttemptReportsOutput,
    ...metadata(true, true, context.oauthScopes),
  }, async ({ goalId, sessionId, workspaceId, limit, beforeSequence }) => {
    try {
      await requireCapability(context, "pm.planloop_pm_context_get");
      const result: { readback: Acc2ShadowAttemptReportsReadback; executionAuthorized: false } = await requireClient(context).readAcc2ShadowAttemptReports(
        context.bearer,
        { goalId, sessionId, workspaceId, ...(limit === undefined ? {} : { limit }), ...(beforeSequence === undefined ? {} : { beforeSequence }) },
      );
      return { structuredContent: result as unknown as Record<string, unknown>, content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_create", {
    description: "Create a typed Engineering Intent revision 1 in PlanLoop Cloud. Cloud validates tenant membership, canonical payload digest, lifecycle state, and returns authoritative PM context; this does not authorize Goal execution. To make a later Goal link eligible for automatic Desktop dispatch, include payload.requestedPaths as a non-empty list of at most 64 canonical repository-relative paths; Cloud binds the list to this immutable revision and Desktop checks it against the issued WriterLease.",
    inputSchema: createInput,
    outputSchema: output,
    ...metadata(false, false, context.oauthScopes),
  }, async ({ organizationId, workspaceId, payload, payloadDigest }) => {
    try {
      await requireCapability(context, "pm.planloop_engineering_intent_create");
      const request: EngineeringIntentCreateRequest = { organizationId, workspaceId, payload, payloadDigest };
      const pmContext = await requireClient(context).createIntent(context.bearer, request);
      return { structuredContent: { pm_context: pmContext }, content: [{ type: "text", text: JSON.stringify({ pm_context: pmContext }) }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_revision_append", {
    description: "Append one complete typed Engineering Intent revision using expectedCurrentRevision. Cloud performs optimistic concurrency, canonical digest, lifecycle validation, immutable history, audit evidence, and authoritative PM readback; this does not authorize Goal execution.",
    inputSchema: appendInput,
    outputSchema: output,
    ...metadata(false, false, context.oauthScopes),
  }, async ({ intentId, organizationId, workspaceId, expectedCurrentRevision, payload, payloadDigest }) => {
    try {
      await requireCapability(context, "pm.planloop_engineering_intent_revision_append");
      const request: EngineeringIntentRevisionAppendRequest = { intentId, organizationId, workspaceId, expectedCurrentRevision, payload, payloadDigest };
      const pmContext = await requireClient(context).appendRevision(context.bearer, request);
      return { structuredContent: { pm_context: pmContext }, content: [{ type: "text", text: JSON.stringify({ pm_context: pmContext }) }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  if (context.cloudNativeWorkspaceMcp === true && context.workspaceContext && context.oauthScopes?.includes(WORKSPACE_MCP_OAUTH_SCOPE)) {
    server.registerTool(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME, {
      description: "Read a bounded Cloud-authoritative diagnostic projection for one exact managed-repository admission. A cached workspace Owner/Admin role is only a fail-closed prefilter; Cloud independently rechecks current administration authority. Read-only: this operation does not issue a capability, refresh a lease, dispatch to Desktop, or change authority.",
      inputSchema: managedRepositoryAdmissionDiagnosticInput,
      outputSchema: managedRepositoryAdmissionReadbackSchema,
      ...metadata(true, true, context.oauthScopes),
    }, async ({ workspace_id, session_id, repository_alias }) => {
      try {
        const membership = context.workspaceContext?.workspaces.find(workspace => workspace.workspaceId === workspace_id);
        if (!membership || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
          throw new EngineeringIntentCloudError("FORBIDDEN", "Workspace administration is required for this diagnostic read.", 403);
        }
        const admission = await requireClient(context).readManagedRepositoryAdmissionDiagnostic(context.bearer, {
          workspaceId: workspace_id,
          sessionId: session_id,
          repositoryAlias: repository_alias,
        });
        return { structuredContent: admission as unknown as Record<string, unknown>, content: [{ type: "text", text: JSON.stringify(admission) }] };
      } catch (error) {
        return safeErrorResponse(error, context);
      }
    });
  }
}

/**
 * Adds a bounded INTENT_DRAFT create tool to the native OAuth /mcp request
 * as a separately annotated Cloud write surface. It neither creates a Goal
 * nor grants execution; request-scoped capability admission and Cloud human
 * membership validation are both required before the write occurs.
 */
export function registerPluginPmDraftCreateTool(server: McpServer, context: PluginPmDraftCreateContext): void {
  server.registerTool(PLUGIN_PM_DRAFT_CREATE_TOOL_NAME, {
    title: PLUGIN_PM_DRAFT_CREATE_METADATA.title,
    description: PLUGIN_PM_DRAFT_CREATE_METADATA.description,
    inputSchema: PLUGIN_PM_DRAFT_CREATE_INPUT_SCHEMA,
    outputSchema: PLUGIN_PM_DRAFT_CREATE_OUTPUT_SCHEMA,
    annotations: { ...PLUGIN_PM_DRAFT_CREATE_METADATA.annotations },
  }, async ({ repository_alias: repositoryAlias, organizationId, workspaceId, payload, payloadDigest }) => {
    if (!isRecord(payload) || payload.state !== "INTENT_DRAFT" || !isRecord(payload.revisionIdentity) || payload.revisionIdentity.revisionNumber !== 1) {
      return safePluginDraftError("PM_DRAFT_REQUIRED");
    }
    try {
      if (!(await context.authorizeDraftCreate({ repositoryAlias, workspaceId }))) return safePluginDraftError("FORBIDDEN");
      if (!context.cloudClient) throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "Engineering Intent Cloud is not configured.", 503);
      const pmContext = await context.cloudClient.createIntent(context.bearer, { organizationId, workspaceId, payload, payloadDigest });
      return {
        structuredContent: { pm_context: pmContext as unknown as Record<string, unknown> },
        content: [{ type: "text" as const, text: "Cloud-authoritative INTENT_DRAFT created and read back." }],
      };
    } catch (error) {
      const code = error instanceof EngineeringIntentCloudError ? error.code : "CLOUD_UNAVAILABLE";
      return safePluginDraftError(code);
    }
  });
}

export function buildEngineeringIntentMcpServer(context: EngineeringIntentMcpContext): McpServer {
  const server = new McpServer(serverInfo, { capabilities: { logging: {} }, maxToolInputElements: MCP_MAX_TOOL_INPUT_ELEMENTS });
  registerEngineeringIntentTools(server, context);
  return server;
}

export function buildModernEngineeringIntentMcpServer(context: EngineeringIntentMcpContext): ModernMcpServer {
  const server = new ModernMcpServer(serverInfo, { capabilities: { logging: {} }, maxToolInputElements: MCP_MAX_TOOL_INPUT_ELEMENTS });
  // Both SDKs accept the same Zod tool registrations and enforce the same handlers.
  registerEngineeringIntentTools(server as unknown as McpServer, context);
  return server;
}

export function parseEngineeringIntentBearer(raw: string | string[] | undefined): string {
  if (Array.isArray(raw) || typeof raw !== "string" || !/^Bearer\s+\S+$/u.test(raw) || Buffer.byteLength(raw, "utf8") > 8_192) {
    throw new EngineeringIntentCloudError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return raw;
}
