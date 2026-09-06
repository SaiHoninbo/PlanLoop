import * as z from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ProjectsCloudClient,
  ProjectsCloudError,
  type ProjectBatchDeleteRecord,
  type ProjectCardRecord,
  type ProjectRecord,
} from "./projectsCloudClient.js";
import { PROJECTS_INTERACTIVE_SURFACE_HTML, PROJECTS_INTERACTIVE_SURFACE_DOMAIN, PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE, PROJECTS_INTERACTIVE_SURFACE_URI } from "../apps/projectsInteractiveSurface.js";

export const PROJECTS_MCP_PATH = "/projects/mcp";
export const PROJECTS_TOOL_NAMES = [
  "projects_list",
  "project_create",
  "project_cards_list",
  "project_card_create",
  "project_cards_batch_delete",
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

type ProjectsServerContext = { cloudClient?: ProjectsCloudClient; bearer: string };

function safeErrorResponse(error: unknown): { content: [{ type: "text"; text: string }]; isError: true } {
  const code = error instanceof ProjectsCloudError ? error.code : "PROJECTS_CLOUD_UNAVAILABLE";
  return { content: [{ type: "text", text: JSON.stringify({ error: code }) }], isError: true };
}

function requireClient(context: ProjectsServerContext): ProjectsCloudClient {
  if (!context.cloudClient) throw new ProjectsCloudError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
  return context.cloudClient;
}

function registerToolMetadata(readOnly: boolean, destructive: boolean, idempotent?: boolean) {
  return {
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: destructive,
      ...(idempotent === undefined ? {} : { idempotentHint: idempotent }),
      openWorldHint: false,
    },
    _meta: toolMeta,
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
    description: "List Cloud-authoritative Projects in the requested workspace.",
    inputSchema: projectListInput,
    outputSchema: projectsListOutput,
    ...registerToolMetadata(true, false, true),
  }, async ({ workspaceId, limit }) => {
    try { return { structuredContent: { projects: await requireClient(context).listProjects(context.bearer, workspaceId, limit) }, content: [{ type: "text", text: "Projects loaded." }] }; }
    catch (error) { return safeErrorResponse(error); }
  });

  server.registerTool("project_create", {
    description: "Create a Project in Cloud for the requested workspace.",
    inputSchema: projectCreateInput,
    outputSchema: projectCreateOutput,
    ...registerToolMetadata(false, false),
  }, async ({ workspaceId, name }) => {
    try { return { structuredContent: { project: await requireClient(context).createProject(context.bearer, workspaceId, name) }, content: [{ type: "text", text: "Project created." }] }; }
    catch (error) { return safeErrorResponse(error); }
  });

  server.registerTool("project_cards_list", {
    description: "List non-deleted Cards for a Cloud-authoritative Project.",
    inputSchema: cardListInput,
    outputSchema: cardsListOutput,
    ...registerToolMetadata(true, false, true),
  }, async ({ projectId, workspaceId, limit }) => {
    try { return { structuredContent: { cards: await requireClient(context).listProjectCards(context.bearer, projectId, workspaceId, limit) }, content: [{ type: "text", text: "Cards loaded." }] }; }
    catch (error) { return safeErrorResponse(error); }
  });

  server.registerTool("project_card_create", {
    description: "Create a Card in a Cloud-authoritative Project.",
    inputSchema: cardCreateInput,
    outputSchema: cardCreateOutput,
    ...registerToolMetadata(false, false),
  }, async ({ projectId, workspaceId, title }) => {
    try { return { structuredContent: { card: await requireClient(context).createProjectCard(context.bearer, projectId, workspaceId, title) }, content: [{ type: "text", text: "Card created." }] }; }
    catch (error) { return safeErrorResponse(error); }
  });

  server.registerTool("project_cards_batch_delete", {
    description: "Soft-delete selected Cards atomically in Cloud.",
    inputSchema: batchDeleteInput,
    outputSchema: batchDeleteOutput,
    ...registerToolMetadata(false, true),
  }, async ({ projectId, workspaceId, cardIds }) => {
    try {
      const result: ProjectBatchDeleteRecord = await requireClient(context).batchDeleteProjectCards(context.bearer, projectId, workspaceId, cardIds);
      return { structuredContent: { ...result }, content: [{ type: "text", text: "Cards deleted." }] };
    } catch (error) { return safeErrorResponse(error); }
  });
}

export function buildProjectsMcpServer(context: ProjectsServerContext): McpServer {
  const server = new McpServer({ name: "planloop-projects", version: "1.0.0" }, { capabilities: { logging: {} } });
  registerProjectsResource(server);
  registerProjectsTools(server, context);
  return server;
}

export function parseProjectsBearer(raw: string | string[] | undefined): string {
  if (Array.isArray(raw) || typeof raw !== "string" || !/^Bearer\s+\S+$/u.test(raw) || Buffer.byteLength(raw, "utf8") > 8192) {
    throw new ProjectsCloudError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return raw;
}

export type { ProjectRecord, ProjectCardRecord };
