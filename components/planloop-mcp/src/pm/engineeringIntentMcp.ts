import * as z from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { engineeringIntentDigest, parseEngineeringIntentV2 } from "@planloop/shared-contracts";
import {
  EngineeringIntentCloudClient,
  EngineeringIntentCloudError,
  type EngineeringIntentCreateRequest,
  type EngineeringIntentGoalVersionActivateRequest,
  type EngineeringIntentGoalLinkForExecutionRequest,
  type EngineeringIntentGoalLinkRequest,
  type EngineeringIntentGoalVersionCreateRequest,
  type EngineeringIntentRevisionAppendRequest,
} from "./engineeringIntentCloudClient.js";
import { buildPmIntentWwwAuthenticate } from "./engineeringIntentOAuth.js";

export const PM_INTENT_MCP_PATH = "/pm/mcp";
export const ENGINEERING_INTENT_TOOL_NAMES = [
  "planloop_pm_context_get",
  "planloop_engineering_intent_create",
  "planloop_engineering_intent_revision_append",
  "planloop_engineering_intent_goal_version_create",
  "planloop_engineering_intent_goal_version_activate",
  "planloop_engineering_intent_goal_link",
  "planloop_engineering_intent_goal_link_for_execution",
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
const createInput = z.object({ organizationId: uuid, workspaceId: uuid, payload: z.unknown(), payloadDigest: digest }).strict();
const provenDonorAdmissionInput = z.object({ profile: z.unknown(), decisions: z.array(z.unknown()).max(256) }).strict();
const appendInput = z.object({
  intentId,
  organizationId: uuid,
  workspaceId: uuid,
  expectedCurrentRevision: z.number().int().positive(),
  payload: z.unknown(),
  payloadDigest: digest,
  /** Optional explicit PM admission applied before the same existing revision append. */
  provenDonorAdmission: provenDonorAdmissionInput.optional(),
}).strict();
const output = z.object({ pm_context: z.unknown() }).strict();
const goalVersionCreateInput = z.object({
  intentId,
  organizationId: uuid,
  workspaceId: uuid,
  expectedCurrentRevision: z.number().int().positive(),
  goalId: uuid,
}).strict();
const goalVersionOutput = z.object({ goal_version: z.unknown(), pm_context: z.unknown() }).strict();
const goalVersionActivateInput = z.object({
  intentId,
  workspaceId: uuid,
  expectedCurrentRevision: z.number().int().positive(),
  goalId: uuid,
  goalVersionId: uuid,
  changeReason: z.string().trim().min(1),
  diffDigest: digest,
  evidenceValidityImpact: z.string().trim().min(1),
  planInvalidationAssessment: z.string().trim().min(1),
}).strict();
const goalVersionActivateOutput = z.object({
  goal_version_transition: z.object({ goalVersionId: uuid, status: z.literal("ACTIVE") }).strict(),
  pm_context: z.unknown(),
}).strict();
const goalLinkInput = goalVersionCreateInput;
const goalLinkForExecutionInput = goalVersionCreateInput.extend({
  requestedPaths: z.array(z.string().min(1).max(4_096)).min(1).max(64),
}).strict();
const executionJobOutput = z.object({
  jobId: uuid,
  organizationId: uuid,
  workspaceId: uuid,
  intentId,
  intentRevisionId: uuid,
  goalId: uuid,
  goalVersionId: uuid,
  repositoryBindingId: uuid,
  repositoryId: uuid,
  targetDeviceId: uuid,
  status: z.string().min(1),
}).strict();
const goalLinkExecutionOutput = z.object({
  execution_job: executionJobOutput,
  pm_context: z.unknown(),
}).strict();

export type EngineeringIntentMcpContext = {
  cloudClient?: EngineeringIntentCloudClient;
  bearer: string;
  resourceMetadataUri?: string;
  oauthScopes?: readonly string[];
  /** Request-scoped capability admission; absent means legacy/non-formal lane. */
  authorizeOperation?: (operation: string) => Promise<boolean> | boolean;
};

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
    description: "Read the Cloud-authoritative Engineering Intent PM bootstrap for a workspace. This is a read-only projection for Web GPT PM session resume and write acknowledgement reconciliation; it does not authorize Goal execution.",
    inputSchema: contextGetInput,
    ...metadata(true, true, context.oauthScopes),
  }, async ({ intentId, workspaceId }) => {
    try {
      await requireCapability(context, "pm.planloop_pm_context_get");
      const bootstrap = await requireClient(context).readBootstrap(context.bearer, intentId, workspaceId);
      return { structuredContent: bootstrap as unknown as Record<string, unknown>, content: [{ type: "text", text: "Cloud-authoritative PM context read." }] };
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
      return { structuredContent: { pm_context: await requireClient(context).createIntent(context.bearer, request) }, content: [{ type: "text", text: "Engineering Intent created in Cloud." }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_revision_append", {
    description: "Append one complete typed Engineering Intent revision using expectedCurrentRevision. Optional provenDonorAdmission requires an explicit ACCEPT or REJECT for every candidate in the pinned profile; ACCEPT also requires targetSemanticId, finalStatement, semanticClass, and closureBlocking. Cloud validates candidate coverage and profile binding inside the existing revision transaction; donor evidence and donor statements remain provenance-only. This does not authorize Goal execution.",
    inputSchema: appendInput,
    outputSchema: output,
    ...metadata(false, false, context.oauthScopes),
  }, async ({ intentId, organizationId, workspaceId, expectedCurrentRevision, payload, payloadDigest, provenDonorAdmission }) => {
    try {
      await requireCapability(context, "pm.planloop_engineering_intent_revision_append");
      let request: EngineeringIntentRevisionAppendRequest;
      if (provenDonorAdmission) {
        let revisionDraft: ReturnType<typeof parseEngineeringIntentV2>;
        try {
          revisionDraft = parseEngineeringIntentV2(payload);
          if (engineeringIntentDigest(revisionDraft) !== payloadDigest.toLowerCase()) throw new Error("revision draft digest mismatch");
        } catch {
          throw new EngineeringIntentCloudError("INTENT_PAYLOAD_INVALID", "Engineering Intent V2 revision draft or its digest is invalid.", 400);
        }
        request = {
          intentId,
          organizationId,
          workspaceId,
          expectedCurrentRevision,
          payload: revisionDraft,
          payloadDigest: engineeringIntentDigest(revisionDraft),
          provenDonorAdmission,
        };
      } else {
        request = { intentId, organizationId, workspaceId, expectedCurrentRevision, payload, payloadDigest };
      }
      return { structuredContent: { pm_context: await requireClient(context).appendRevision(context.bearer, request) }, content: [{ type: "text", text: "Engineering Intent revision appended in Cloud." }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_goal_version_create", {
    description: "Ask PlanLoop Cloud to compile the authoritative current EngineeringIntent V2 revision and create or reuse its exact GoalVersion as DRAFT. The MCP caller sends identifiers and expectedCurrentRevision only; it never constructs GoalContractV2. DRAFT creation does not activate the version or authorize execution.",
    inputSchema: goalVersionCreateInput,
    outputSchema: goalVersionOutput,
    ...metadata(false, true, context.oauthScopes),
  }, async ({ intentId, organizationId, workspaceId, expectedCurrentRevision, goalId }) => {
    try {
      await requireCapability(context, "pm.planloop_engineering_intent_goal_version_create");
      const request: EngineeringIntentGoalVersionCreateRequest = { intentId, organizationId, workspaceId, expectedCurrentRevision, goalId };
      const result = await requireClient(context).createGoalVersionFromIntent(context.bearer, request);
      return {
        structuredContent: { goal_version: result.goalVersion, pm_context: result.pmContext },
        content: [{ type: "text", text: "Cloud-authoritative GoalVersion draft created or reused." }],
      };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_goal_version_activate", {
    description: "Activate the exact DRAFT GoalVersion through PlanLoop Cloud's existing transition route. Cloud remains authoritative for contract digest, predecessor, promotion authority, and the single-ACTIVE rule. This caller sends no GoalContract, does not create an execution job, and requires the requested current INTENT_READY revision to match Cloud readback before and after the transition.",
    inputSchema: goalVersionActivateInput,
    outputSchema: goalVersionActivateOutput,
    ...metadata(false, false, context.oauthScopes),
  }, async ({ intentId, workspaceId, expectedCurrentRevision, goalId, goalVersionId, changeReason, diffDigest, evidenceValidityImpact, planInvalidationAssessment }) => {
    try {
      await requireCapability(context, "pm.planloop_engineering_intent_goal_version_activate");
      const request: EngineeringIntentGoalVersionActivateRequest = {
        intentId,
        workspaceId,
        expectedCurrentRevision,
        goalId,
        goalVersionId,
        changeReason,
        diffDigest,
        evidenceValidityImpact,
        planInvalidationAssessment,
      };
      const result = await requireClient(context).activateGoalVersion(context.bearer, request);
      return {
        structuredContent: {
          goal_version_transition: result.transition,
          pm_context: result.pmContext as unknown as Record<string, unknown>,
        },
        content: [{ type: "text", text: "Cloud-authoritative GoalVersion activation was confirmed." }],
      };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_goal_link", {
    description: "Ask PlanLoop Cloud to admit and link the exact current EngineeringIntent revision to its matching ACTIVE GoalVersion, then verify the Cloud PM bootstrap readback. The caller sends identifiers and expectedCurrentRevision only; it does not compile the contract, activate a DRAFT, or require a Desktop execution target.",
    inputSchema: goalLinkInput,
    outputSchema: output,
    ...metadata(false, true, context.oauthScopes),
  }, async ({ intentId, organizationId, workspaceId, expectedCurrentRevision, goalId }) => {
    try {
      await requireCapability(context, "pm.planloop_engineering_intent_goal_link");
      const request: EngineeringIntentGoalLinkRequest = { intentId, organizationId, workspaceId, expectedCurrentRevision, goalId };
      const pmContext = await requireClient(context).linkGoalFromIntent(context.bearer, request);
      return { structuredContent: { pm_context: pmContext as unknown as Record<string, unknown> }, content: [{ type: "text", text: "Cloud-authoritative Engineering Intent to Goal linkage was confirmed." }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_goal_link_for_execution", {
    description: "Ask PlanLoop Cloud to link the exact current Engineering Intent revision to its matching ACTIVE GoalVersion and create or reuse one pending EngineeringExecutionJob for exactly one active actor-owned Desktop session and current repository binding. Pass requestedPaths exactly as bound to the current Intent revision. This only materializes a pending job; it does not issue a WriterLease or execute work.",
    inputSchema: goalLinkForExecutionInput,
    outputSchema: goalLinkExecutionOutput,
    ...metadata(false, true, context.oauthScopes),
  }, async ({ intentId, organizationId, workspaceId, expectedCurrentRevision, goalId, requestedPaths }) => {
    try {
      await requireCapability(context, "pm.planloop_engineering_intent_goal_link_for_execution");
      const request: EngineeringIntentGoalLinkForExecutionRequest = { intentId, organizationId, workspaceId, expectedCurrentRevision, goalId, requestedPaths };
      const result = await requireClient(context).linkGoalForExecution(context.bearer, request);
      return {
        structuredContent: {
          execution_job: result.executionJob,
          pm_context: result.pmContext as unknown as Record<string, unknown>,
        },
        content: [{ type: "text", text: "Cloud-authoritative Goal linkage and pending execution job were confirmed." }],
      };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });
}

export function buildEngineeringIntentMcpServer(context: EngineeringIntentMcpContext): McpServer {
  const server = new McpServer({ name: "planloop-engineering-intent", version: "1.0.0" }, { capabilities: { logging: {} } });
  registerEngineeringIntentTools(server, context);
  return server;
}

export function parseEngineeringIntentBearer(raw: string | string[] | undefined): string {
  if (Array.isArray(raw) || typeof raw !== "string" || !/^Bearer\s+\S+$/u.test(raw) || Buffer.byteLength(raw, "utf8") > 8_192) {
    throw new EngineeringIntentCloudError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return raw;
}
