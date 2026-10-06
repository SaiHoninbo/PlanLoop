import type { FastifyInstance, FastifyRequest } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import type { NativeHumanAuthRuntime } from "./nativeHumanAuthService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";
import {
  batchDeleteProjectCards,
  createProject,
  createProjectCard,
  listProjectCards,
  listProjects,
  type BatchDeleteProjectCardsReadback,
} from "./projectsService.js";
import {
  PROJECTS_INTERACTIVE_SURFACE_DOMAIN,
  PROJECTS_INTERACTIVE_SURFACE_HTML,
  PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE,
  PROJECTS_INTERACTIVE_SURFACE_URI,
} from "./projectsInteractiveSurface.js";

const MCP_PATH = "/mcp";
const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";
const MAX_BEARER_BYTES = 8_192;
const MAX_MCP_BODY_BYTES = 256 * 1024;
const MAX_CONCURRENT_MCP_REQUESTS = 32;
const MCP_REQUEST_TIMEOUT_MS = 5_000;
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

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

const projectListInput = z.object({ workspaceId: uuid, limit: listLimit }).strict();
const projectCreateInput = z.object({ workspaceId: uuid, name: boundedText }).strict();
const cardListInput = z.object({ projectId: uuid, workspaceId: uuid, limit: listLimit }).strict();
const cardCreateInput = z.object({ projectId: uuid, workspaceId: uuid, title: boundedText }).strict();
const batchDeleteInput = z.object({ projectId: uuid, workspaceId: uuid, cardIds: z.array(uuid).min(1).max(100) }).strict().superRefine((value, context) => {
  if (new Set(value.cardIds).size !== value.cardIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["cardIds"], message: "cardIds must not contain duplicates" });
  }
});

const projectsListOutput = z.object({ projects: z.array(projectSchema).max(100) });
const projectCreateOutput = z.object({ project: projectSchema });
const cardsListOutput = z.object({ cards: z.array(cardSchema).max(100) });
const cardCreateOutput = z.object({ card: cardSchema });
const batchDeleteOutput = z.object({ projectId: uuid, workspaceId: uuid, deletedCount: z.number().int().min(1).max(100), cardIds: z.array(uuid).max(100) });

const PROJECTS_TOOL_SECURITY_SCHEMES = [{ type: "oauth2", scopes: ["openid", "profile"] }] as const;
const toolMeta = {
  ui: { resourceUri: PROJECTS_INTERACTIVE_SURFACE_URI },
  "openai/outputTemplate": PROJECTS_INTERACTIVE_SURFACE_URI,
  securitySchemes: PROJECTS_TOOL_SECURITY_SCHEMES,
} as const;

export interface ProjectsMcpDependencies {
  projectsPrisma?: PrismaClient;
  nativeHumanAuth?: NativeHumanAuthRuntime;
  resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<{
    membershipActive: boolean;
    role: string;
    membershipId?: string | null;
    userId?: string | null;
  }>;
  projectsMcpPublicOrigin?: string;
  projectsMcpAllowedHosts?: string[];
  projectsMcpOauthScopes?: string[];
}

function parseBearer(raw: string | string[] | undefined): string {
  if (Array.isArray(raw) || typeof raw !== "string" || !/^Bearer\s+\S+$/u.test(raw) || Buffer.byteLength(raw, "utf8") > MAX_BEARER_BYTES) {
    throw new CloudDomainError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return raw.slice(raw.indexOf(" ") + 1).trim();
}

function normalizedOrigin(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
    if ((url.protocol !== "https:" && !loopbackHttp) || url.username || url.password || url.search || url.hash || (url.pathname !== "" && url.pathname !== "/")) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function safeIssuer(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return undefined;
    return url.toString().replace(/\/$/u, "");
  } catch {
    return undefined;
  }
}

function mapHttpStatusToProjectsError(status: number): string {
  if (status === 401) return "AUTH_REQUIRED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT";
  if (status >= 500) return "CLOUD_UNAVAILABLE";
  return "CLOUD_REQUEST_FAILED";
}

function projectsToolError(error: unknown): string {
  if (error instanceof CloudDomainError) return mapHttpStatusToProjectsError(error.httpStatus);
  if (error instanceof z.ZodError) return "CLOUD_REQUEST_FAILED";
  // The legacy REST adapter maps an unclassified Projects API 400 to this
  // stable wire code. Keep the tool-level error envelope byte-compatible.
  return "CLOUD_REQUEST_FAILED";
}

function errorResult(error: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: projectsToolError(error) }) }],
    isError: true as const,
  };
}

async function userForWorkspace(identity: ValidatedCloudIdentity, workspaceId: string, dependencies: ProjectsMcpDependencies): Promise<string> {
  const membership = await dependencies.resolveMembership(identity, workspaceId);
  if (!membership.membershipActive || !membership.userId) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
  }
  return membership.userId;
}

function registerToolMetadata(readOnly: boolean, destructive: boolean, idempotent?: boolean) {
  return {
    securitySchemes: [{ type: "oauth2", scopes: ["openid", "profile"] }],
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: destructive,
      ...(idempotent === undefined ? {} : { idempotentHint: idempotent }),
      openWorldHint: false,
    },
    _meta: toolMeta,
  };
}

function registerProjectsResource(server: McpServer): void {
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
  server.registerResource("planloop-projects", PROJECTS_INTERACTIVE_SURFACE_URI, resourceMeta, async uri => ({
    contents: [{ uri: uri.href, mimeType: PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE, text: PROJECTS_INTERACTIVE_SURFACE_HTML, _meta: resourceMeta._meta }],
  }));
}

function registerProjectsTools(server: McpServer, identity: ValidatedCloudIdentity, dependencies: ProjectsMcpDependencies): void {
  server.registerTool("projects_list", {
    description: "Use this when you need to resolve the available Cloud-authoritative Projects in a workspace before working on Cards.",
    inputSchema: projectListInput,
    outputSchema: projectsListOutput,
    ...registerToolMetadata(true, false, true),
  }, async ({ workspaceId, limit }) => {
    try {
      const actorUserId = await userForWorkspace(identity, workspaceId, dependencies);
      if (!dependencies.projectsPrisma) throw new CloudDomainError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
      return { structuredContent: { projects: await listProjects(dependencies.projectsPrisma, { organizationId: identity.organizationId, workspaceId, actorUserId, limit }) }, content: [{ type: "text", text: "Projects loaded." }] };
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("project_create", {
    description: "Create a Project in Cloud for the requested workspace.",
    inputSchema: projectCreateInput,
    outputSchema: projectCreateOutput,
    ...registerToolMetadata(false, false),
  }, async ({ workspaceId, name }) => {
    try {
      const actorUserId = await userForWorkspace(identity, workspaceId, dependencies);
      if (!dependencies.projectsPrisma) throw new CloudDomainError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
      return { structuredContent: { project: await createProject(dependencies.projectsPrisma, { organizationId: identity.organizationId, workspaceId, actorUserId, name }) }, content: [{ type: "text", text: "Project created." }] };
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("project_cards_list", {
    description: "Use this to read the current non-deleted Cards before modifying a Project and again afterward to verify authoritative Cloud state.",
    inputSchema: cardListInput,
    outputSchema: cardsListOutput,
    ...registerToolMetadata(true, false, true),
  }, async ({ projectId, workspaceId, limit }) => {
    try {
      const actorUserId = await userForWorkspace(identity, workspaceId, dependencies);
      if (!dependencies.projectsPrisma) throw new CloudDomainError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
      return { structuredContent: { cards: await listProjectCards(dependencies.projectsPrisma, { organizationId: identity.organizationId, workspaceId, actorUserId, projectId, limit }) }, content: [{ type: "text", text: "Cards loaded." }] };
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("project_card_create", {
    description: "Use this to create one Card in a Cloud-authoritative Project. Call it repeatedly in the same user task when several Cards are needed.",
    inputSchema: cardCreateInput,
    outputSchema: cardCreateOutput,
    ...registerToolMetadata(false, false),
  }, async ({ projectId, workspaceId, title }) => {
    try {
      const actorUserId = await userForWorkspace(identity, workspaceId, dependencies);
      if (!dependencies.projectsPrisma) throw new CloudDomainError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
      return { structuredContent: { card: await createProjectCard(dependencies.projectsPrisma, { organizationId: identity.organizationId, workspaceId, actorUserId, projectId, title }) }, content: [{ type: "text", text: "Card created." }] };
    } catch (error) { return errorResult(error); }
  });

  server.registerTool("project_cards_batch_delete", {
    description: "Use this to soft-delete multiple confirmed obsolete or duplicate Cards atomically in Cloud when authorization permits. Pass exact Card IDs returned by project_cards_list; do not delete by title guesses.",
    inputSchema: batchDeleteInput,
    outputSchema: batchDeleteOutput,
    ...registerToolMetadata(false, true),
  }, async ({ projectId, workspaceId, cardIds }) => {
    try {
      const actorUserId = await userForWorkspace(identity, workspaceId, dependencies);
      if (!dependencies.projectsPrisma) throw new CloudDomainError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
      const result: BatchDeleteProjectCardsReadback = await batchDeleteProjectCards(dependencies.projectsPrisma, { organizationId: identity.organizationId, workspaceId, actorUserId, projectId, cardIds });
      return { structuredContent: { ...result }, content: [{ type: "text", text: "Cards deleted." }] };
    } catch (error) { return errorResult(error); }
  });
}

export function normalizeProjectsToolsListWireBody(body: string): string {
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
          ? { ...(tool as Record<string, unknown>), securitySchemes: PROJECTS_TOOL_SECURITY_SCHEMES }
          : tool),
      },
    };
  };
  const normalizeJson = (json: string): string => {
    try { return JSON.stringify(normalize(JSON.parse(json))); } catch { return json; }
  };
  if (body.includes("data:")) return body.replace(/^(data:\s*)(\{[^\r\n]*\})(\r?)$/gmu, (_match, prefix: string, json: string, carriageReturn: string) => `${prefix}${normalizeJson(json)}${carriageReturn}`);
  return normalizeJson(body);
}

async function withNormalizedToolsListResponse(requestBody: unknown, response: ServerResponse, run: () => Promise<void>): Promise<void> {
  if (!requestBody || typeof requestBody !== "object" || Array.isArray(requestBody) || (requestBody as { method?: unknown }).method !== "tools/list") {
    await run();
    return;
  }
  const originalWrite = response.write.bind(response);
  const originalEnd = response.end.bind(response);
  const originalWriteHead = response.writeHead.bind(response);
  let pending = "";
  const transform = (chunk: unknown, final: boolean): Buffer => {
    if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
      pending += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : Buffer.from(chunk as string | Uint8Array).toString("utf8");
    }
    const boundary = final ? pending.length : pending.lastIndexOf("\n") + 1;
    if (!boundary) return Buffer.alloc(0);
    const ready = pending.slice(0, boundary);
    pending = pending.slice(boundary);
    return Buffer.from(normalizeProjectsToolsListWireBody(ready), "utf8");
  };
  response.write = ((chunk: unknown, ...args: unknown[]) => {
    const rewritten = transform(chunk, false);
    if (rewritten.length === 0) {
      const callback = args.find(argument => typeof argument === "function");
      if (typeof callback === "function") queueMicrotask(callback as () => void);
      return true;
    }
    return originalWrite(rewritten, ...args as [any]);
  }) as typeof response.write;
  response.writeHead = ((statusCode: number, ...args: unknown[]) => {
    response.removeHeader("content-length");
    const sanitized = args.map(argument => {
      if (!argument || typeof argument !== "object" || Array.isArray(argument)) return argument;
      const headers = { ...(argument as Record<string, unknown>) };
      for (const key of Object.keys(headers)) if (key.toLowerCase() === "content-length") delete headers[key];
      return headers;
    });
    return originalWriteHead(statusCode, ...sanitized as [any]);
  }) as typeof response.writeHead;
  response.end = ((chunk?: unknown, ...args: unknown[]) => {
    const rewritten = transform(chunk, true);
    response.write = originalWrite as typeof response.write;
    response.end = originalEnd as typeof response.end;
    response.writeHead = originalWriteHead as typeof response.writeHead;
    return originalEnd(rewritten, ...args as [any]);
  }) as typeof response.end;
  await run();
}

function allowedHostnames(dependencies: ProjectsMcpDependencies, publicOrigin: string | undefined): string[] {
  const values = [
    ...LOOPBACK_HOSTS,
    ...(publicOrigin ? [new URL(publicOrigin).hostname] : []),
    ...(dependencies.projectsMcpAllowedHosts ?? []),
  ];
  return [...new Set(values.map(value => value.trim().toLowerCase()).filter(Boolean))];
}

function hostHeaderError(host: string | string[] | undefined, allowedHosts: string[]): string | undefined {
  if (typeof host !== "string" || !host) return "Missing Host header";
  let hostname: string;
  try { hostname = new URL(`http://${host}`).hostname.toLowerCase(); }
  catch { return "Invalid Host header"; }
  return allowedHosts.includes(hostname) ? undefined : "Invalid Host";
}

function authorizationMetadata(dependencies: ProjectsMcpDependencies): { issuer: string; resource: string; metadataUri: string; scopes: string[] } | undefined {
  const issuer = safeIssuer(dependencies.nativeHumanAuth?.config.issuer);
  const publicOrigin = normalizedOrigin(dependencies.projectsMcpPublicOrigin);
  if (!issuer || !publicOrigin) return undefined;
  return {
    issuer,
    resource: `${publicOrigin}${MCP_PATH}`,
    metadataUri: `${publicOrigin}${RESOURCE_METADATA_PATH}`,
    scopes: dependencies.projectsMcpOauthScopes?.length ? dependencies.projectsMcpOauthScopes : ["openid", "profile"],
  };
}

function wwwAuthenticateChallenge(metadata: ReturnType<typeof authorizationMetadata>): string {
  if (!metadata) return 'Bearer realm="planloop-projects"';
  return `Bearer realm="planloop-projects", resource_metadata="${metadata.metadataUri}"`;
}

function transportError(error: unknown): { status: number; code: string } {
  if (error instanceof CloudDomainError) return { status: error.httpStatus, code: mapHttpStatusToProjectsError(error.httpStatus) };
  return { status: 500, code: "PROJECTS_MCP_UNAVAILABLE" };
}

export function registerProjectsMcpRoutes(
  app: FastifyInstance,
  dependencies: ProjectsMcpDependencies,
  authenticateHumanBearer: (request: FastifyRequest, expectedAudience?: string) => Promise<ValidatedCloudIdentity>,
): void {
  const configuredMcpClient = dependencies.nativeHumanAuth?.config.chatgptMcpClient;
  if (configuredMcpClient) {
    const publicOrigin = normalizedOrigin(dependencies.projectsMcpPublicOrigin);
    const expectedResource = publicOrigin ? `${publicOrigin}${MCP_PATH}` : undefined;
    if (!expectedResource || configuredMcpClient.resource !== expectedResource) {
      throw new Error("ChatGPT MCP OAuth resource must equal the published MCP resource URI");
    }
  }
  const metadata = authorizationMetadata(dependencies);
  const allowedHosts = allowedHostnames(dependencies, normalizedOrigin(dependencies.projectsMcpPublicOrigin));
  let activeRequests = 0;

  const protectedResourceMetadata = async (_request: unknown, reply: { code(status: number): any; send(payload: unknown): any }) => {
    if (!metadata) return reply.code(503).send({ error: "OAUTH_NOT_CONFIGURED" });
    return reply.send({
      resource: metadata.resource,
      authorization_servers: [metadata.issuer],
      scopes_supported: metadata.scopes,
      bearer_methods_supported: ["header"],
    });
  };
  app.get("/.well-known/oauth-protected-resource", protectedResourceMetadata as never);
  app.get(RESOURCE_METADATA_PATH, protectedResourceMetadata as never);

  app.options(MCP_PATH, async (_request, reply) => reply.code(204).send());
  app.get(MCP_PATH, async (_request, reply) => reply.code(405).send({ error: "METHOD_NOT_ALLOWED" }));
  app.delete(MCP_PATH, async (_request, reply) => reply.code(405).send({ error: "METHOD_NOT_ALLOWED" }));
  app.post(MCP_PATH, { bodyLimit: MAX_MCP_BODY_BYTES }, async (request, reply) => {
    const hostError = hostHeaderError(request.headers.host, allowedHosts);
    if (hostError) {
      return reply.code(403).send({ jsonrpc: "2.0", error: { code: -32000, message: hostError }, id: null });
    }
    if (activeRequests >= MAX_CONCURRENT_MCP_REQUESTS) {
      return reply.header("retry-after", "1").code(503).send({ error: "MCP_BUSY" });
    }

    activeRequests += 1;
    const rawRequest: IncomingMessage = request.raw;
    const rawResponse = reply.raw;
    let server: McpServer | undefined;
    let transport: StreamableHTTPServerTransport | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let hijacked = false;
    let closePromise: Promise<void> | undefined;
    const closeMcp = (): Promise<void> => {
      if (closePromise) return closePromise;
      closePromise = Promise.allSettled([
        Promise.resolve().then(() => transport?.close()),
        Promise.resolve().then(() => server?.close()),
      ]).then(() => undefined);
      return closePromise;
    };

    try {
      parseBearer(request.headers.authorization);
      const expectedAudience = configuredMcpClient?.resource ?? dependencies.nativeHumanAuth?.config.audience;
      const identity = await authenticateHumanBearer(request, expectedAudience);

      const mcpServer = new McpServer({ name: "planloop-projects", version: "1.0.0" }, { capabilities: { logging: {} } });
      server = mcpServer;
      registerProjectsResource(mcpServer);
      registerProjectsTools(mcpServer, identity, dependencies);
      const mcpTransport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      transport = mcpTransport;
      rawResponse.once("close", () => { void closeMcp(); });
      rawRequest.once("aborted", () => { void closeMcp(); });

      // Keep Fastify's normal error response available until setup succeeds.
      reply.hijack();
      hijacked = true;
      timeout = setTimeout(() => {
        if (rawResponse.writableEnded || rawResponse.destroyed) return;
        if (!rawResponse.headersSent) {
          rawResponse.statusCode = 503;
          rawResponse.setHeader("content-type", "application/json; charset=utf-8");
          rawResponse.end(JSON.stringify({ error: "CLOUD_TIMEOUT" }));
        } else {
          rawResponse.destroy();
        }
        void closeMcp();
      }, MCP_REQUEST_TIMEOUT_MS);
      timeout.unref?.();

      await mcpServer.connect(mcpTransport);
      await withNormalizedToolsListResponse(request.body, rawResponse, () => mcpTransport.handleRequest(rawRequest, rawResponse, request.body));
    } catch (error) {
      const mapped = transportError(error);
      if (!hijacked) {
        if (mapped.code === "AUTH_REQUIRED") {
          reply.header("www-authenticate", wwwAuthenticateChallenge(metadata));
        }
        reply.code(mapped.status).send({ error: mapped.code });
      } else if (!rawResponse.headersSent && !rawResponse.writableEnded) {
        rawResponse.statusCode = mapped.status;
        rawResponse.setHeader("content-type", "application/json; charset=utf-8");
        if (mapped.code === "AUTH_REQUIRED") {
          rawResponse.setHeader("www-authenticate", wwwAuthenticateChallenge(metadata));
        }
        rawResponse.end(JSON.stringify({ error: mapped.code }));
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      activeRequests -= 1;
      await closeMcp();
    }
  });
}
