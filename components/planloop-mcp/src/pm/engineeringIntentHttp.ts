import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Express, Request, Response } from "express";
import { MCP_MAX_REQUEST_BODY_BYTES } from "../mcpRequestLimits.js";
import { isModernProtocolRequest, validateProtocolVersionHeader, writeProtocolVersionHeaderError } from "../modernProtocolAdapter.js";
import { EngineeringIntentCloudError, type EngineeringIntentWorkspaceContext } from "./engineeringIntentCloudClient.js";
import {
  buildEngineeringIntentMcpServer,
  buildModernEngineeringIntentMcpServer,
  normalizeEngineeringIntentToolsListWireBody,
  parseEngineeringIntentBearer,
  PM_INTENT_MCP_PATH,
  type EngineeringIntentMcpContext,
} from "./engineeringIntentMcp.js";
import {
  buildPmIntentHttpWwwAuthenticate,
  buildPmIntentResourceMetadata,
  buildPmIntentResourceMetadataUri,
  PM_INTENT_RESOURCE_METADATA_PATH,
  type EngineeringIntentMcpOAuthConfig,
} from "./engineeringIntentOAuth.js";

async function handleEngineeringIntentToolsListRequest(
  req: Request,
  res: Response,
  oauthScopes: readonly string[] | undefined,
  run: () => Promise<void>,
): Promise<void> {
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
    const normalized = normalizeEngineeringIntentToolsListWireBody(raw, oauthScopes);
    return originalEnd(Buffer.from(normalized, "utf8"));
  }) as typeof res.end;
  await run();
}

type EngineeringIntentRouteOptions = Pick<EngineeringIntentMcpContext, "cloudClient" | "authorizeOperation"> & {
  oauth?: EngineeringIntentMcpOAuthConfig;
  readWorkspaceContext?: (bearer: string) => Promise<EngineeringIntentWorkspaceContext>;
};

export function mountEngineeringIntentRoutes(
  app: Express,
  { cloudClient, oauth, authorizeOperation, readWorkspaceContext }: EngineeringIntentRouteOptions,
): void {
  const resourceMetadataUri = oauth && buildPmIntentResourceMetadataUri(oauth);
  app.get(PM_INTENT_RESOURCE_METADATA_PATH, (_req: Request, res: Response) => {
    if (!oauth) {
      res.status(503).json({ error: "OAUTH_NOT_CONFIGURED" });
      return;
    }
    res.json(buildPmIntentResourceMetadata(oauth));
  });

  // Engineering Intent writes are an independent, human-bearer-authenticated
  // PM lane. Each request gets a separate transport and Cloud bearer.
  app.post(PM_INTENT_MCP_PATH, async (req: Request, res: Response) => {
    try {
      const bearer = parseEngineeringIntentBearer(req.headers.authorization);
      const workspaceContext = await readWorkspaceContext?.(bearer);
      const context: EngineeringIntentMcpContext = {
        cloudClient,
        bearer,
        resourceMetadataUri,
        oauthScopes: oauth?.oauthScopes,
        workspaceContext,
        authorizeOperation,
      };

      // The Cloud-native PM endpoint has both transport versions. The local
      // PM route keeps its existing SDK and authentication behavior.
      if (readWorkspaceContext) {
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
          const handler = createMcpHandler(() => buildModernEngineeringIntentMcpServer(context), {
            legacy: "reject", responseMode: "json", maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
          });
          const handle = toNodeHandler(handler, { maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES });
          try {
            await handleEngineeringIntentToolsListRequest(req, res, oauth?.oauthScopes, () => handle(req, res, req.body));
          } finally {
            await handler.close();
          }
          return;
        }
      }

      const server = buildEngineeringIntentMcpServer(context);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
      });
      res.on("close", () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await handleEngineeringIntentToolsListRequest(req, res, oauth?.oauthScopes, async () => await transport.handleRequest(req, res, req.body));
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof EngineeringIntentCloudError && error.code === "AUTH_REQUIRED" && resourceMetadataUri) {
        res.setHeader("www-authenticate", buildPmIntentHttpWwwAuthenticate(resourceMetadataUri));
      }
      const status = error instanceof EngineeringIntentCloudError ? error.httpStatus : 500;
      const code = error instanceof EngineeringIntentCloudError ? error.code : "ENGINEERING_INTENT_MCP_UNAVAILABLE";
      res.status(status).json({ error: code });
    }
  });

  app.options(PM_INTENT_MCP_PATH, (_req: Request, res: Response) => {
    res.status(204).end();
  });

  app.get(PM_INTENT_MCP_PATH, (_req: Request, res: Response) => {
    res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  });

  app.delete(PM_INTENT_MCP_PATH, (_req: Request, res: Response) => {
    res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  });
}
