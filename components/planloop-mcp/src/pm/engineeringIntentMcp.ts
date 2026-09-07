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
  "planloop_engineering_intent_create",
  "planloop_engineering_intent_revision_append",
] as const;
export const ENGINEERING_INTENT_DEFAULT_OAUTH_SCOPES = ["openid", "profile"] as const;
export function buildEngineeringIntentToolSecuritySchemes(scopes: readonly string[] = ENGINEERING_INTENT_DEFAULT_OAUTH_SCOPES): Array<{ type: "oauth2"; scopes: string[] }> {
  return [{ type: "oauth2", scopes: [...scopes] }];
}
export const ENGINEERING_INTENT_TOOL_SECURITY_SCHEMES = buildEngineeringIntentToolSecuritySchemes();

const uuid = z.string().uuid();
const intentId = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/iu);
const createInput = z.object({ organizationId: uuid, workspaceId: uuid, payload: z.unknown(), payloadDigest: digest }).strict();
const appendInput = z.object({ intentId, organizationId: uuid, workspaceId: uuid, expectedCurrentRevision: z.number().int().positive(), payload: z.unknown(), payloadDigest: digest }).strict();
const output = z.object({ pm_context: z.unknown() }).strict();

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

function metadata(idempotent: boolean, scopes?: readonly string[]) {
  const securitySchemes = buildEngineeringIntentToolSecuritySchemes(scopes);
  return {
    securitySchemes,
    annotations: {
      readOnlyHint: false,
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
  server.registerTool("planloop_engineering_intent_create", {
    description: "Create a typed Engineering Intent revision 1 in PlanLoop Cloud. Cloud validates tenant membership, canonical payload digest, lifecycle state, and returns authoritative PM context; this does not authorize Goal execution.",
    inputSchema: createInput,
    outputSchema: output,
    ...metadata(false, context.oauthScopes),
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
    ...metadata(false, context.oauthScopes),
  }, async ({ intentId, organizationId, workspaceId, expectedCurrentRevision, payload, payloadDigest }) => {
    try {
      const request: EngineeringIntentRevisionAppendRequest = { intentId, organizationId, workspaceId, expectedCurrentRevision, payload, payloadDigest };
      return { structuredContent: { pm_context: await requireClient(context).appendRevision(context.bearer, request) }, content: [{ type: "text", text: "Engineering Intent revision appended in Cloud." }] };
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
