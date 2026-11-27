import * as z from "zod";
import { McpServer as ModernMcpServer } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ProjectsCloudClient,
  ProjectsCloudError,
  type ProjectBatchDeleteRecord,
  type ProjectCardRecord,
  type ProjectRecord,
} from "./projectsCloudClient.js";
import { PROJECTS_INTERACTIVE_SURFACE_HTML, PROJECTS_INTERACTIVE_SURFACE_DOMAIN, PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE, PROJECTS_INTERACTIVE_SURFACE_URI } from "../apps/projectsInteractiveSurface.js";
import { MCP_MAX_TOOL_INPUT_ELEMENTS } from "../mcpRequestLimits.js";

export const PROJECTS_MCP_PATH = "/projects/mcp";
const serverInfo = { name: "planloop-projects", version: "1.0.0" };
export const PROJECTS_TOOL_NAMES = [
  "projects_list",
  "project_create",
  "project_cards_list",
  "project_card_create",
  "project_cards_batch_delete",
] as const;

export const PROJECTS_TOOL_SECURITY_SCHEMES = [
  { type: "oauth2", scopes: ["openid", "profile"] },
] as const;

const uuid = z.string().uuid();
const boundedText = z.string().trim().min(1).max(120);
const listLimit = z.number().int().min(1).max(100).default(50);

const projectSchema = z.object({
  id: uuid,
  organizationId: uuid,
  workspaceId: uuid,
  name: z.string().min(1).max(120),
  createdByUserId: uuid,
  createdAt: z.string(),
  updatedAt: z.string(),
});
const cardSchema = z.object({
  id: uuid,
  organizationId: uuid,
  workspaceId: uuid,
  projectId: uuid,
  title: z.string().min(1).max(120),
  createdByUserId: uuid,
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
});
const toolMeta = {
  ui: { resourceUri: PROJECTS_INTERACTIVE_SURFACE_URI },
  "openai/outputTemplate": PROJECTS_INTERACTIVE_SURFACE_URI,
  // The installed MCP SDK version does not yet serialize top-level
  // securitySchemes; retain the Apps SDK compatibility mirror in _meta.
  securitySchemes: PROJECTS_TOOL_SECURITY_SCHEMES,
} as const;

const projectListInput = z.object({ workspaceId: uuid, limit: listLimit }).strict();
const projectCreateInput = z.object({ workspaceId: uuid, name: boundedText }).strict();
const cardListInput = z.object({ projectId: uuid, workspaceId: uuid, limit: listLimit }).strict();
const cardCreateInput = z.object({ projectId: uuid, workspaceId: uuid, title: boundedText }).strict();
const batchDeleteInput = z.object({ projectId: uuid, workspaceId: uuid, cardIds: z.array(uuid).min(1).max(100) }).strict().superRefine((value, context) => {
  if (new Set(value.cardIds).size !== value.cardIds.length) context.addIssue({ code: z.ZodIssueCode.custom, path: ["cardIds"], message: "cardIds must not contain duplicates" });
});

const projectsListOutput = z.object({ projects: z.array(projectSchema).max(100) });
const projectCreateOutput = z.object({ project: projectSchema });
const cardsListOutput = z.object({ cards: z.array(cardSchema).max(100) });
const cardCreateOutput = z.object({ card: cardSchema });
const batchDeleteOutput = z.object({ projectId: uuid, workspaceId: uuid, deletedCount: z.number().int().min(1).max(100), cardIds: z.array(uuid).max(100) });

export type ProjectsServerContext = {
  cloudClient?: ProjectsCloudClient;
  bearer: string;
  resourceMetadataUri?: string;
  oauthScopes?: readonly string[];
  /** Request-scoped capability admission; absent means legacy/non-formal lane. */
  authorizeOperation?: (operation: string) => Promise<boolean> | boolean;
};

function safeErrorResponse(error: unknown, context: ProjectsServerContext): { content: [{ type: "text"; text: string }]; isError: true; _meta?: Record<string, unknown> } {
  const code = error instanceof ProjectsCloudError ? error.code : "PROJECTS_CLOUD_UNAVAILABLE";
  if (code !== "AUTH_REQUIRED" || !context.resourceMetadataUri) {
    return { content: [{ type: "text", text: JSON.stringify({ error: code }) }], isError: true };
  }
  return {
    content: [{ type: "text", text: JSON.stringify({ error: code }) }],
    isError: true,
    _meta: {
      "mcp/www_authenticate": [
        `Bearer resource_metadata="${context.resourceMetadataUri}", error="invalid_token", error_description="Authentication is required"`,
      ],
    },
  };
}

function requireClient(context: ProjectsServerContext): ProjectsCloudClient {
  if (!context.cloudClient) throw new ProjectsCloudError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
  return context.cloudClient;
}

async function requireCapability(context: ProjectsServerContext, operation: string): Promise<void> {
  if (!context.authorizeOperation) return;
  if (!(await context.authorizeOperation(operation))) {
    throw new ProjectsCloudError("FORBIDDEN", "The operation is not allowed by the authoritative capability policy.", 403);
  }
}

function registerToolMetadata(context: ProjectsServerContext, readOnly: boolean, destructive: boolean, idempotent?: boolean) {
  const securitySchemes = context.oauthScopes
    ? [{ type: "oauth2", scopes: [...context.oauthScopes] }]
    : PROJECTS_TOOL_SECURITY_SCHEMES;
  return {
    securitySchemes,
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: destructive,
      ...(idempotent === undefined ? {} : { idempotentHint: idempotent }),
      openWorldHint: false,
    },
    _meta: { ...toolMeta, securitySchemes },
  };
}

export function registerProjectsResource(server: McpServer): void {
  const resourceMeta = {
    title: "Projects",
    description: "Cloud-authoritative Projects and Cards workspace.",
    mimeType: PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE,
    _meta: {
      "openai/widgetDescription": "A stateful Projects and Cards workspace backed by PlanLoop Cloud.",
      "openai/widgetDomain": PROJECTS_INTERACTIVE_SURFACE_DOMAIN,
      ui: {
        resourceUri: PROJECTS_INTERACTIVE_SURFACE_URI,
        prefersBorder: true,
        domain: PROJECTS_INTERACTIVE_SURFACE_DOMAIN,
        csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
      },
      "openai/widgetCSP": { redirect_domains: [PROJECTS_INTERACTIVE_SURFACE_DOMAIN] },
    },
  };
  server.registerResource(
    "planloop-projects",
    PROJECTS_INTERACTIVE_SURFACE_URI,
    resourceMeta,
    async uri => ({
      contents: [{
        uri: uri.href,
        mimeType: PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE,
        text: PROJECTS_INTERACTIVE_SURFACE_HTML,
        _meta: resourceMeta._meta,
      }],
    }),
  );
}

export function registerProjectsTools(server: McpServer, context: ProjectsServerContext): void {
  server.registerTool("projects_list", {
    description: "Use this when you need to resolve the available Cloud-authoritative Projects in a workspace before working on Cards.",
    inputSchema: projectListInput,
    outputSchema: projectsListOutput,
    ...registerToolMetadata(context, true, false, true),
  }, async ({ workspaceId, limit }) => {
    try { await requireCapability(context, "projects.projects_list"); return { structuredContent: { projects: await requireClient(context).listProjects(context.bearer, workspaceId, limit) }, content: [{ type: "text", text: "Projects loaded." }] }; }
    catch (error) { return safeErrorResponse(error, context); }
  });

  server.registerTool("project_create", {
    description: "Create a Project in Cloud for the requested workspace.",
    inputSchema: projectCreateInput,
    outputSchema: projectCreateOutput,
    ...registerToolMetadata(context, false, false),
  }, async ({ workspaceId, name }) => {
    try { await requireCapability(context, "projects.project_create"); return { structuredContent: { project: await requireClient(context).createProject(context.bearer, workspaceId, name) }, content: [{ type: "text", text: "Project created." }] }; }
    catch (error) { return safeErrorResponse(error, context); }
  });

  server.registerTool("project_cards_list", {
    description: "Use this to read the current non-deleted Cards before modifying a Project and again afterward to verify authoritative Cloud state.",
    inputSchema: cardListInput,
    outputSchema: cardsListOutput,
    ...registerToolMetadata(context, true, false, true),
  }, async ({ projectId, workspaceId, limit }) => {
    try { await requireCapability(context, "projects.project_cards_list"); return { structuredContent: { cards: await requireClient(context).listProjectCards(context.bearer, projectId, workspaceId, limit) }, content: [{ type: "text", text: "Cards loaded." }] }; }
    catch (error) { return safeErrorResponse(error, context); }
  });

  server.registerTool("project_card_create", {
    description: "Use this to create one Card in a Cloud-authoritative Project. Call it repeatedly in the same user task when several Cards are needed.",
    inputSchema: cardCreateInput,
    outputSchema: cardCreateOutput,
    ...registerToolMetadata(context, false, false),
  }, async ({ projectId, workspaceId, title }) => {
    try { await requireCapability(context, "projects.project_card_create"); return { structuredContent: { card: await requireClient(context).createProjectCard(context.bearer, projectId, workspaceId, title) }, content: [{ type: "text", text: "Card created." }] }; }
    catch (error) { return safeErrorResponse(error, context); }
  });

  server.registerTool("project_cards_batch_delete", {
    description: "Use this to soft-delete multiple confirmed obsolete or duplicate Cards atomically in Cloud when authorization permits. Pass exact Card IDs returned by project_cards_list; do not delete by title guesses.",
    inputSchema: batchDeleteInput,
    outputSchema: batchDeleteOutput,
    ...registerToolMetadata(context, false, true),
  }, async ({ projectId, workspaceId, cardIds }) => {
    try {
      await requireCapability(context, "projects.project_cards_batch_delete");
      const result: ProjectBatchDeleteRecord = await requireClient(context).batchDeleteProjectCards(context.bearer, projectId, workspaceId, cardIds);
      return { structuredContent: { ...result }, content: [{ type: "text", text: "Cards deleted." }] };
    } catch (error) { return safeErrorResponse(error, context); }
  });
}

/**
 * The installed MCP SDK currently drops unknown top-level tool descriptor
 * fields during registration. Normalize the actual tools/list wire payload so
 * ChatGPT receives the Apps SDK OAuth declaration without a dependency bump.
 */
export function normalizeProjectsToolsListWireBody(body: string, scopes?: readonly string[]): string {
  const securitySchemes = scopes ? [{ type: "oauth2", scopes: [...scopes] }] : PROJECTS_TOOL_SECURITY_SCHEMES;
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
        tools: tools.map(tool => tool && typeof tool === "object" && !Array.isArray(tool)
          ? { ...(tool as Record<string, unknown>), securitySchemes }
          : tool),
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

export function buildProjectsMcpServer(context: ProjectsServerContext): McpServer {
  const server = new McpServer(serverInfo, { capabilities: { logging: {} }, maxToolInputElements: MCP_MAX_TOOL_INPUT_ELEMENTS });
  registerProjectsResource(server);
  registerProjectsTools(server, context);
  return server;
}

export function buildModernProjectsMcpServer(context: ProjectsServerContext): ModernMcpServer {
  const server = new ModernMcpServer(serverInfo, { capabilities: { logging: {} }, maxToolInputElements: MCP_MAX_TOOL_INPUT_ELEMENTS });
  // Both SDKs support these Zod tool and static resource registrations.
  const registry = server as unknown as McpServer;
  registerProjectsResource(registry);
  registerProjectsTools(registry, context);
  return server;
}

export function parseProjectsBearer(raw: string | string[] | undefined): string {
  if (Array.isArray(raw) || typeof raw !== "string" || !/^Bearer\s+\S+$/u.test(raw) || Buffer.byteLength(raw, "utf8") > 8192) {
    throw new ProjectsCloudError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return raw;
}

export type { ProjectRecord, ProjectCardRecord };
