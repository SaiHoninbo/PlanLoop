import * as z from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  EngineeringIntentCloudClient,
  EngineeringIntentCloudError,
  type EngineeringIntentCreateRequest,
  type EngineeringIntentRevisionAppendRequest,
} from "./engineeringIntentCloudClient.js";
import { buildPmIntentWwwAuthenticate } from "./engineeringIntentOAuth.js";

export const PM_INTENT_MCP_PATH = "/pm/mcp";
export const ENGINEERING_INTENT_TOOL_NAMES = [
  "planloop_pm_context_get",
  "planloop_fresh_session_work_context_get",
  "planloop_engineering_intent_create",
  "planloop_engineering_intent_revision_append",
  "planloop_engineering_work_status_get",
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
const freshSessionWorkContextInput = z.object({ workspaceId: uuid.optional(), repositoryId: uuid.optional(), projectRef: intentId.optional() }).strict();
const createInput = z.object({ organizationId: uuid, workspaceId: uuid, payload: z.unknown(), payloadDigest: digest }).strict();
const appendInput = z.object({ intentId, organizationId: uuid, workspaceId: uuid, expectedCurrentRevision: z.number().int().positive(), payload: z.unknown(), payloadDigest: digest }).strict();
const output = z.object({ pm_context: z.unknown() }).strict();
const freshWorkStatusInput = z.object({
  session_id: uuid.optional(),
  repository_id: uuid.optional(),
  project_ref: intentId.optional(),
  intent_id: intentId.optional(),
  device_id: uuid.optional(),
  current_branch: z.string().trim().min(1).max(255).optional(),
  current_head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu).optional(),
  current_status_digest: digest.optional(),
}).strict();

export type EngineeringIntentMcpContext = {
  cloudClient?: EngineeringIntentCloudClient;
  bearer: string;
  resourceMetadataUri?: string;
  oauthScopes?: readonly string[];
};

function requireClient(context: EngineeringIntentMcpContext): EngineeringIntentCloudClient {
  if (!context.cloudClient) throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "Engineering Intent Cloud is not configured.", 503);
  return context.cloudClient;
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
      const bootstrap = await requireClient(context).readBootstrap(context.bearer, intentId, workspaceId);
      return { structuredContent: bootstrap as unknown as Record<string, unknown>, content: [{ type: "text", text: "Cloud-authoritative PM context read." }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_fresh_session_work_context_get", {
    description: "Resolve bounded Cloud Workspace, Repo, and Engineering Intent candidates for a newly opened PM session without requiring an existing Intent or ControlSession. Read-only; it never creates authority, rebinds a session, or authorizes execution.",
    inputSchema: freshSessionWorkContextInput,
    ...metadata(true, true, context.oauthScopes),
  }, async ({ workspaceId, repositoryId, projectRef }) => {
    try {
      const readback = await requireClient(context).readFreshSessionWorkContext(context.bearer, { workspaceId, repositoryId, projectRef });
      return { structuredContent: readback as unknown as Record<string, unknown>, content: [{ type: "text", text: "Cloud fresh-session work context read." }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_intent_create", {
    description: "Create a typed Engineering Intent revision 1 in PlanLoop Cloud. Cloud validates tenant membership, canonical payload digest, lifecycle state, and returns authoritative PM context; this does not authorize Goal execution.",
    inputSchema: createInput,
    outputSchema: output,
    ...metadata(false, false, context.oauthScopes),
  }, async ({ organizationId, workspaceId, payload, payloadDigest }) => {
    try {
      const request: EngineeringIntentCreateRequest = { organizationId, workspaceId, payload, payloadDigest };
      return { structuredContent: { pm_context: await requireClient(context).createIntent(context.bearer, request) }, content: [{ type: "text", text: "Engineering Intent created in Cloud." }] };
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
      const request: EngineeringIntentRevisionAppendRequest = { intentId, organizationId, workspaceId, expectedCurrentRevision, payload, payloadDigest };
      return { structuredContent: { pm_context: await requireClient(context).appendRevision(context.bearer, request) }, content: [{ type: "text", text: "Engineering Intent revision appended in Cloud." }] };
    } catch (error) {
      return safeErrorResponse(error, context);
    }
  });

  server.registerTool("planloop_engineering_work_status_get", {
    description: "Resolve the Cloud-authoritative WorkContext for a fresh GPT/Desktop session and, when an active session is supplied, read its bounded engineering work status. This is read-only, never creates an Intent, and never grants execution authority.",
    inputSchema: freshWorkStatusInput,
    ...metadata(true, true, context.oauthScopes),
  }, async ({ session_id, repository_id, project_ref, intent_id, device_id, current_branch, current_head, current_status_digest }) => {
    try {
      const workContext = await requireClient(context).resolveFreshSessionWorkContext(context.bearer, {
        ...(session_id ? { sessionId: session_id } : {}),
        ...(repository_id ? { repositoryId: repository_id } : {}),
        ...(project_ref ?? intent_id ? { projectRef: project_ref ?? intent_id } : {}),
      });
      let engineeringWorkStatus: Record<string, unknown> | null = null;
      if (workContext.resolution === "AUTO_BOUND" && workContext.workspaceId && workContext.selectedIntentId && workContext.sessionId) {
        engineeringWorkStatus = await requireClient(context).readEngineeringWorkStatus(context.bearer, {
          workspaceId: workContext.workspaceId,
          sessionId: workContext.sessionId,
          intentId: workContext.selectedIntentId,
          ...(device_id ? { deviceId: device_id } : {}),
          ...(current_branch ? { currentBranch: current_branch } : {}),
          ...(current_head ? { currentHead: current_head } : {}),
          ...(current_status_digest ? { currentStatusDigest: current_status_digest } : {}),
        });
      }
      return {
        structuredContent: { work_context: workContext, engineering_work_status: engineeringWorkStatus, executionAuthorized: false },
        content: [{ type: "text", text: "Cloud-authoritative fresh-session WorkContext read." }],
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
