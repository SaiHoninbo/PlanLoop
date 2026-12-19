import { createMcpExpressApp } from "@modelcontextprotocol/express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import type { Server as HttpServer } from "node:http";
import { EngineeringIntentCloudClient, EngineeringIntentCloudError } from "./pm/engineeringIntentCloudClient.js";
import { mountEngineeringIntentRoutes } from "./pm/engineeringIntentHttp.js";
import { registerEngineeringIntentTools, type EngineeringIntentMcpContext } from "./pm/engineeringIntentMcp.js";
import { registerExecutionRecoveryReadbackTool, registerManagedRepositoryTools } from "./tools/managedRepositoryMcp.js";
import { MANAGED_REPOSITORY_TOOLS } from "@planloop/shared-contracts";
import { PM_INTENT_OAUTH_SCOPE, WORKSPACE_MCP_OAUTH_SCOPE, resolveEngineeringIntentMcpOAuth, type EngineeringIntentMcpOAuthConfig } from "./pm/engineeringIntentOAuth.js";
import {
  createModernProtocolHandler,
  isModernProtocolRequest,
  validateProtocolVersionHeader,
  writeProtocolVersionHeaderError,
} from "./modernProtocolAdapter.js";
import { buildModernProjectsMcpServer, buildProjectsMcpServer, normalizeProjectsToolsListWireBody, parseProjectsBearer } from "./projects/projectsMcp.js";
import { ProjectsCloudClient, ProjectsCloudError, type ProjectsCloudClientOptions } from "./projects/projectsCloudClient.js";
import { MCP_EXPRESS_JSON_LIMIT, MCP_MAX_REQUEST_BODY_BYTES } from "./mcpRequestLimits.js";

/** Configuration for the standalone Projects product runtime.
 *
 * This deliberately has no root, repository, policy, or control-plane fields:
 * the Projects lane is Cloud-authoritative and must not inherit filesystem or
 * engineering authority from createReadonlyApp().
 */
export interface ProjectsRuntimeConfig {
  host: string;
  port: number;
  publicOrigin: string;
  /**
   * Runtime profile.  The cloud_native profile is the deployable remote MCP
   * surface; it deliberately has no relationship to the local 8787/8888
   * lanes used by the legacy filesystem runtime.
   */
  profile?: "local" | "cloud_native";
  authMode?: ProjectsAuthMode;
  allowedHosts?: string[];
  cloudClient?: ProjectsCloudClient;
  projectsCloudUrl?: string;
  projectsCloudTimeoutMs?: number;
  oauthIssuer?: string;
  oauthScopes?: string[];
  engineeringIntentMcpOAuth?: EngineeringIntentMcpOAuthConfig;
}

export interface ProjectsRuntimeDependencies {
  cloudClient?: ProjectsCloudClient;
  engineeringIntentCloudClient?: EngineeringIntentCloudClient;
}

export type ProjectsAuthMode = "direct_bearer" | "cloudflare_access";

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8790;
const DEFAULT_AUTH_MODE: ProjectsAuthMode = "direct_bearer";
const MAX_ACCESS_ASSERTION_BYTES = 8_192;
export const PROJECTS_RUNTIME_MCP_PATH = "/mcp";
export const PROJECTS_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

function envInteger(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function parseCloudOrigin(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("PLANLOOP_PROJECTS_CLOUD_URL must be an absolute HTTPS origin."); }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
  if ((url.protocol !== "https:" && !loopbackHttp) || url.username || url.password || url.search || url.hash || (url.pathname !== "" && url.pathname !== "/")) {
    throw new Error("PLANLOOP_PROJECTS_CLOUD_URL must be a credential-free HTTPS origin (or loopback HTTP origin).");
  }
  return url.origin;
}

function parseIssuer(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("PLANLOOP_PROJECTS_OAUTH_ISSUER must be an absolute HTTPS origin."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("PLANLOOP_PROJECTS_OAUTH_ISSUER must be a credential-free HTTPS origin.");
  }
  return url.origin;
}

function parseAuthMode(raw: string | undefined): ProjectsAuthMode {
  if (!raw || raw === "direct_bearer") return "direct_bearer";
  if (raw === "cloudflare_access") return "cloudflare_access";
  throw new Error("PLANLOOP_PROJECTS_AUTH_MODE must be direct_bearer or cloudflare_access.");
}

function parsePublicOrigin(raw: string | undefined, host: string, port: number): string {
  const value = raw ?? (LOOPBACK_HOSTS.includes(host) ? `http://${host}:${port}` : undefined);
  if (!value) throw new Error("PLANLOOP_PROJECTS_PUBLIC_ORIGIN is required for non-loopback Projects runtime binds.");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("PLANLOOP_PROJECTS_PUBLIC_ORIGIN must be an absolute origin."); }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
  if ((url.protocol !== "https:" && !loopbackHttp) || url.username || url.password || url.search || url.hash || (url.pathname !== "" && url.pathname !== "/")) {
    throw new Error("PLANLOOP_PROJECTS_PUBLIC_ORIGIN must be a credential-free HTTPS origin (or loopback HTTP origin).");
  }
  url.pathname = "";
  return url.origin;
}

export function parseProjectsRuntimeConfig(argv: string[] = process.argv.slice(2)): ProjectsRuntimeConfig {
  let profile: "local" | "cloud_native" = process.env.PLANLOOP_MCP_RUNTIME_PROFILE?.trim() === "cloud_native" ? "cloud_native" : "local";
  let host = process.env.PLANLOOP_PROJECTS_HOST?.trim() || (profile === "cloud_native" ? process.env.HOST?.trim() || "0.0.0.0" : DEFAULT_HOST);
  let port = profile === "cloud_native"
    ? envInteger("PLANLOOP_PROJECTS_PORT", envInteger("PORT", 8080, 1, 65_535), 1, 65_535)
    : envInteger("PLANLOOP_PROJECTS_PORT", DEFAULT_PORT, 1, 65_535);
  let publicOrigin = process.env.PLANLOOP_PROJECTS_PUBLIC_ORIGIN?.trim();
  const allowedHosts = (process.env.PLANLOOP_PROJECTS_ALLOWED_HOSTS ?? "")
    .split(",").map(value => value.trim()).filter(Boolean);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--cloud-native") {
      profile = "cloud_native";
      host = process.env.PLANLOOP_PROJECTS_HOST?.trim() || process.env.HOST?.trim() || "0.0.0.0";
      if (!process.env.PLANLOOP_PROJECTS_PORT && process.env.PORT) port = envInteger("PORT", 8080, 1, 65_535);
    } else if (token === "--host") host = argv[++index] ?? "";
    else if (token === "--port") {
      const raw = argv[++index];
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 1 || value > 65_535) throw new Error(`Invalid --port value: ${raw}`);
      port = value;
    } else if (token === "--public-origin") publicOrigin = argv[++index] ?? "";
    else if (token === "--allowed-host") allowedHosts.push(argv[++index] ?? "");
    else if (token !== "--unsafe-allow-public-bind") throw new Error(`Unknown argument: ${token}`);
  }
  if (!host) throw new Error("Missing value for --host");
  const loopback = LOOPBACK_HOSTS.includes(host);
  if (!loopback && profile !== "cloud_native" && !argv.includes("--unsafe-allow-public-bind")) {
    throw new Error("Refusing to bind the Projects runtime publicly without --unsafe-allow-public-bind.");
  }
  const authMode = parseAuthMode(process.env.PLANLOOP_PROJECTS_AUTH_MODE);
  if (profile === "cloud_native" && authMode !== "direct_bearer") {
    throw new Error("Cloud-native MCP runtime accepts PlanLoop bearer auth only; Cloudflare Access is not a product user-auth path.");
  }
  const projectsCloudUrl = parseCloudOrigin(process.env.PLANLOOP_PROJECTS_CLOUD_URL ?? process.env.MCP_PROJECTS_CLOUD_URL ?? (profile === "cloud_native" ? process.env.PLANLOOP_CLOUD_URL : undefined));
  if (profile === "cloud_native" && !projectsCloudUrl) {
    throw new Error("Cloud-native MCP runtime requires PLANLOOP_PROJECTS_CLOUD_URL or PLANLOOP_CLOUD_URL.");
  }
  const pmConfigured = [process.env.MCP_PM_PUBLIC_ORIGIN, process.env.MCP_PM_OAUTH_ISSUER, process.env.MCP_PM_OAUTH_SCOPES]
    .some(value => Boolean(value?.trim()));
  return {
    host,
    port,
    publicOrigin: parsePublicOrigin(publicOrigin, host, port),
    profile,
    authMode,
    allowedHosts,
    projectsCloudUrl,
    projectsCloudTimeoutMs: envInteger("PLANLOOP_PROJECTS_CLOUD_TIMEOUT_MS", 5_000, 100, 30_000),
    oauthIssuer: parseIssuer(process.env.PLANLOOP_PROJECTS_OAUTH_ISSUER),
    oauthScopes: (process.env.PLANLOOP_PROJECTS_OAUTH_SCOPES ?? "openid profile").split(/\s+/u).filter(Boolean),
    engineeringIntentMcpOAuth: profile === "cloud_native" && pmConfigured
      ? resolveEngineeringIntentMcpOAuth({ host, port }, {
          ...process.env,
          MCP_PM_OAUTH_SCOPES: process.env.MCP_PM_OAUTH_SCOPES ?? PM_INTENT_OAUTH_SCOPE,
        })
      : undefined,
  };
}

function parseCloudflareAccessAssertion(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : undefined) : raw;
  const assertion = typeof value === "string" ? value.trim() : "";
  if (
    !assertion || assertion.includes(",") || Buffer.byteLength(assertion, "utf8") > MAX_ACCESS_ASSERTION_BYTES ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(assertion)
  ) {
    throw new ProjectsCloudError("AUTH_REQUIRED", "A Cloudflare Access assertion is required.", 401);
  }
  return `Bearer ${assertion}`;
}

function buildProjectsCloudClient(config: ProjectsRuntimeConfig, dependencies: ProjectsRuntimeDependencies): ProjectsCloudClient | undefined {
  if (config.cloudClient) return config.cloudClient;
  if (dependencies.cloudClient) return dependencies.cloudClient;
  if (!config.projectsCloudUrl) return undefined;
  const options: ProjectsCloudClientOptions = {
    baseUrl: config.projectsCloudUrl,
    timeoutMs: config.projectsCloudTimeoutMs,
  };
  return new ProjectsCloudClient(options);
}

async function handleProjectsMcpRequest(req: Request, res: Response, run: () => Promise<void>, scopes?: readonly string[]): Promise<void> {
  if (!req.body || typeof req.body !== "object" || (req.body as { method?: unknown }).method !== "tools/list") {
    await run();
    return;
  }
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);
  const originalWriteHead = res.writeHead.bind(res);
  const chunks: Buffer[] = [];
  const capture = (chunk: unknown): void => {
    if (chunk === undefined || chunk === null) return;
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string | Uint8Array));
  };
  res.write = ((chunk: unknown) => { capture(chunk); return true; }) as typeof res.write;
  res.writeHead = ((statusCode: number, ...args: unknown[]) => {
    res.removeHeader("content-length");
    const sanitized = args.map(argument => {
      if (!argument || typeof argument !== "object" || Array.isArray(argument)) return argument;
      const headers = { ...(argument as Record<string, unknown>) };
      for (const key of Object.keys(headers)) if (key.toLowerCase() === "content-length") delete headers[key];
      return headers;
    });
    return originalWriteHead(statusCode, ...sanitized as [any]);
  }) as typeof res.writeHead;
  res.end = ((chunk?: unknown) => {
    capture(chunk);
    res.write = originalWrite as typeof res.write;
    res.end = originalEnd as typeof res.end;
    res.writeHead = originalWriteHead as typeof res.writeHead;
    const raw = Buffer.concat(chunks).toString("utf8");
    const normalized = normalizeProjectsToolsListWireBody(raw, scopes);
    return originalEnd(Buffer.from(normalized, "utf8"));
  }) as typeof res.end;
  await run();
}

/**
 * Build the standalone Cloud-authoritative Projects MCP app and the optional
 * PM surface for the cloud-native profile.
 *
 * There is intentionally no createPolicyContext(), filesystem root, console,
 * control-plane exchange, or engineering MCP registry in this function.
 */
export function createProjectsApp(config: ProjectsRuntimeConfig, dependencies: ProjectsRuntimeDependencies = {}) {
  const cloudClient = buildProjectsCloudClient(config, dependencies);
  const authMode = config.authMode ?? DEFAULT_AUTH_MODE;
  if (config.profile === "cloud_native" && authMode !== "direct_bearer") {
    throw new Error("Cloud-native MCP runtime accepts PlanLoop bearer auth only.");
  }
  const workspaceMcp = config.oauthScopes?.includes(WORKSPACE_MCP_OAUTH_SCOPE) ?? false;
  if (workspaceMcp && (config.profile !== "cloud_native" || config.oauthScopes?.length !== 1
      || !config.projectsCloudUrl || config.oauthIssuer !== config.projectsCloudUrl
      || !config.publicOrigin.startsWith("https://"))) {
    throw new Error("Workspace MCP must use the configured PlanLoop Cloud issuer and one HTTPS MCP resource.");
  }
  const pmOAuth = config.profile === "cloud_native" ? config.engineeringIntentMcpOAuth : undefined;
  const pmClient = config.projectsCloudUrl && (pmOAuth || workspaceMcp)
    ? dependencies.engineeringIntentCloudClient
      ?? new EngineeringIntentCloudClient({ baseUrl: config.projectsCloudUrl, timeoutMs: config.projectsCloudTimeoutMs })
    : undefined;
  const publicHostname = new URL(config.publicOrigin).hostname;
  const legacyPmHostname = pmOAuth && workspaceMcp ? new URL(pmOAuth.publicOrigin).hostname : publicHostname;
  const allowedHosts = [...new Set([...LOOPBACK_HOSTS, publicHostname, legacyPmHostname, ...(config.allowedHosts ?? [])])];
  const app = createMcpExpressApp({ host: config.host, allowedHosts, jsonLimit: MCP_EXPRESS_JSON_LIMIT });
  const resourceUri = `${config.publicOrigin}${PROJECTS_RUNTIME_MCP_PATH}`;
  const resourceMetadataUri = `${config.publicOrigin}${PROJECTS_RESOURCE_METADATA_PATH}`;

  if (pmOAuth) {
    const oauth = pmOAuth;
    const cloudUrl = config.projectsCloudUrl;
    if (!cloudUrl || new URL(oauth.oauthIssuer).origin !== cloudUrl) {
      throw new Error("PM OAuth issuer must belong to the configured PlanLoop Cloud origin.");
    }
    if ((!workspaceMcp && oauth.publicOrigin !== config.publicOrigin) || !oauth.publicOrigin.startsWith("https://")) {
      throw new Error("PM public origin must match the cloud-native MCP HTTPS origin.");
    }
    if (oauth.oauthScopes.length !== 1 || oauth.oauthScopes[0] !== PM_INTENT_OAUTH_SCOPE) {
      throw new Error(`Cloud-native PM requires the ${PM_INTENT_OAUTH_SCOPE} scope.`);
    }
    if (!pmClient) throw new Error("PlanLoop Cloud PM client is not configured.");
    mountEngineeringIntentRoutes(app, {
      cloudClient: pmClient,
      oauth,
      readWorkspaceContext: bearer => pmClient.readWorkspaceContext(bearer),
    });
  }

  app.get("/health", (_req: Request, res: Response) => {
    res.json({
      status: "ok",
      service: config.profile === "cloud_native" ? "planloop-cloud-native-mcp" : "planloop-projects",
      endpoint: PROJECTS_RUNTIME_MCP_PATH,
      toolCount: workspaceMcp ? 11 + MANAGED_REPOSITORY_TOOLS.length : 5,
      ...(config.profile === "cloud_native" ? { profile: "cloud_native" } : {}),
    });
  });

  const protectedResourceMetadata = (req: Request, res: Response) => {
    if (!config.oauthIssuer) {
      res.status(503).json({ error: "OAUTH_NOT_CONFIGURED" });
      return;
    }
    res.json({
      resource: resourceUri,
      authorization_servers: [config.oauthIssuer],
      scopes_supported: config.oauthScopes ?? ["openid", "profile"],
      bearer_methods_supported: ["header"],
    });
  };
  app.get("/.well-known/oauth-protected-resource", protectedResourceMetadata);
  app.get("/.well-known/oauth-protected-resource/mcp", protectedResourceMetadata);

  app.post(PROJECTS_RUNTIME_MCP_PATH, async (req: Request, res: Response) => {
    try {
      const bearer = authMode === "cloudflare_access"
        ? parseCloudflareAccessAssertion(req.headers["cf-access-jwt-assertion"])
        : parseProjectsBearer(req.headers.authorization);
      if (!cloudClient) throw new ProjectsCloudError("CLOUD_UNAVAILABLE", "Projects Cloud is not configured.", 503);
      const scopes = workspaceMcp ? [WORKSPACE_MCP_OAUTH_SCOPE] : undefined;
      let pmContext: EngineeringIntentMcpContext | undefined;
      if (workspaceMcp) {
        if (!pmClient) throw new ProjectsCloudError("CLOUD_UNAVAILABLE", "PlanLoop Cloud is not configured.", 503);
        const workspaceContext = await pmClient.readWorkspaceContext(bearer, true);
        pmContext = {
          cloudClient: pmClient,
          bearer,
          resourceMetadataUri,
          oauthScopes: scopes,
          workspaceContext,
          cloudNativeWorkspaceMcp: config.profile === "cloud_native" && workspaceMcp,
        };
      } else {
        await cloudClient.validateHumanIdentity(bearer);
      }
      const context = { cloudClient, bearer, resourceMetadataUri, oauthScopes: scopes };
      const registerWorkspaceTools = (server: McpServer) => {
        if (!pmContext || !pmClient) return;
        registerEngineeringIntentTools(server, pmContext);
        registerManagedRepositoryTools(server, pmClient, bearer);
        registerExecutionRecoveryReadbackTool(server, pmClient, bearer);
      };
      if (config.profile === "cloud_native") {
        const version = validateProtocolVersionHeader(req.headers["mcp-protocol-version"]);
        if (!version.valid) {
          writeProtocolVersionHeaderError(res, version);
          return;
        }
        if (version.value === "2026-07-28" && req.headers["mcp-session-id"] !== undefined) {
          writeProtocolVersionHeaderError(res, {
            valid: false, code: -32602, reason: "malformed",
            message: "MCP 2026-07-28 requests must not carry a protocol session identifier.",
          });
          return;
        }
        if (await isModernProtocolRequest(req, req.body)) {
          const handler = createModernProtocolHandler(context, (requestContext) => {
            const server = buildModernProjectsMcpServer(requestContext);
            registerWorkspaceTools(server as unknown as McpServer);
            return server;
          });
          await handleProjectsMcpRequest(req, res, () => handler.handle(req, res, req.body), scopes);
          return;
        }
      }

      const server = buildProjectsMcpServer(context);
      registerWorkspaceTools(server);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
      });
      res.on("close", () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await handleProjectsMcpRequest(req, res, async () => await transport.handleRequest(req, res, req.body), scopes);
    } catch (error) {
      if (res.headersSent) return;
      const known = error instanceof ProjectsCloudError || error instanceof EngineeringIntentCloudError;
      const isAuth = known && error.code === "AUTH_REQUIRED";
      if (isAuth) {
        const metadata = config.oauthIssuer ? `, resource_metadata="${resourceMetadataUri}"` : "";
        res.setHeader("www-authenticate", `Bearer realm="planloop-projects"${metadata}`);
      }
      const cloudUnavailable = known && (error.code === "CLOUD_UNAVAILABLE" || error.code === "CLOUD_TIMEOUT");
      const status = cloudUnavailable ? 503 : known ? error.httpStatus : 500;
      const code = known ? error.code : "PROJECTS_MCP_UNAVAILABLE";
      res.status(status).json({ error: code });
    }
  });

  app.options(PROJECTS_RUNTIME_MCP_PATH, (_req: Request, res: Response) => res.status(204).end());
  app.get(PROJECTS_RUNTIME_MCP_PATH, (_req: Request, res: Response) => res.status(405).json({ error: "METHOD_NOT_ALLOWED" }));
  app.delete(PROJECTS_RUNTIME_MCP_PATH, (_req: Request, res: Response) => res.status(405).json({ error: "METHOD_NOT_ALLOWED" }));
  return app;
}

async function main(): Promise<void> {
  const config = parseProjectsRuntimeConfig();
  const app = createProjectsApp(config);
  const httpServer = await new Promise<HttpServer>((resolve, reject) => {
    const server = app.listen(config.port, config.host, () => {
      console.log(`planloop-projects listening on http://${config.host}:${config.port}${PROJECTS_RUNTIME_MCP_PATH}`);
      console.log(`health endpoint: http://${config.host}:${config.port}/health`);
      resolve(server);
    });
    server.once("error", reject);
  });
  const shutdown = () => { httpServer.close(() => process.exit(0)); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url) {
  main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
}
