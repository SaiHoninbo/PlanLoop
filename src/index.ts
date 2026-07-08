import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import type { Server as HttpServer } from "node:http";
import { pathToFileURL } from "node:url";
import { parseConfig } from "./config.js";
import { createPolicyContext } from "./policy.js";
import {
  buildHealthPayload,
  buildStatusPayload,
  SERVER_NAME,
  SERVER_VERSION,
} from "./status.js";
import { registerListDirTool } from "./tools/listDir.js";
import { registerReadFileTool } from "./tools/readFile.js";
import { registerSearchTextTool } from "./tools/searchText.js";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderReadonlyConsole(policyContext: Awaited<ReturnType<typeof createPolicyContext>>): string {
  const status = buildStatusPayload(policyContext);
  const summaryItems = [
    ["Mode", status.mode],
    ["Server", `${status.server.name} ${status.server.version}`],
    ["Active profile", status.active_profile.name],
    ["Root label", status.active_profile.root_label],
    ["MCP path", status.transport.mcp_path],
    ["Max file bytes", String(status.limits.max_file_bytes)],
    ["Max output bytes", String(status.limits.max_output_bytes)],
    ["Max search results", String(status.limits.max_search_results)],
    ["Max query length", String(status.limits.max_query_length)],
    ["Root exists", String(status.audit.root_exists)],
    ["Root is directory", String(status.audit.root_is_directory)],
    ["Realpath resolved", String(status.audit.root_realpath_resolved)],
    ["Deny pattern count", String(status.audit.deny_pattern_count)],
  ];

  const listItems = summaryItems
    .map(([label, value]) => {
      return `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`;
    })
    .join("");

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    "  <title>Readonly Operator Console</title>",
    "  <style>",
    "    :root { color-scheme: light; }",
    "    body { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin: 0; background: #f5f1e8; color: #1c1917; }",
    "    main { max-width: 880px; margin: 0 auto; padding: 40px 24px 56px; }",
    "    h1 { font-size: 2rem; margin-bottom: 0.25rem; }",
    "    p { line-height: 1.6; }",
    "    .panel { background: #fffdf8; border: 1px solid #d6d3d1; border-radius: 16px; padding: 20px; margin-top: 24px; box-shadow: 0 8px 24px rgba(28, 25, 23, 0.08); }",
    "    ul { padding-left: 20px; }",
    "    li { margin: 8px 0; }",
    "    code { background: #292524; color: #fafaf9; padding: 2px 6px; border-radius: 6px; }",
    "  </style>",
    "</head>",
    "<body>",
    "  <main>",
    "    <h1>Readonly Operator Console</h1>",
    "    <p>Localhost-only, readonly, metadata-only operator surface. No execution authority, no approval authority, and no root management authority.</p>",
    '    <section class="panel">',
    "      <h2>Status Summary</h2>",
    `      <ul>${listItems}</ul>`,
    "    </section>",
    '    <section class="panel">',
    "      <h2>Safety Boundary</h2>",
    "      <p>This surface summarizes existing readonly server context only. It must not expose raw root paths, realpath strings, mutable config, secrets, or root-management controls.</p>",
    "    </section>",
    '    <section class="panel">',
    "      <h2>Next Gate Guidance</h2>",
    "      <p>Human approval and a separate execution gate remain required for any mutating work. Use <code>/status</code> for machine-readable metadata and <code>/health</code> for liveness checks.</p>",
    "    </section>",
    "  </main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function buildMcpServer(policyContext: Awaited<ReturnType<typeof createPolicyContext>>): McpServer {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        logging: {},
      },
    },
  );

  registerListDirTool(server, policyContext);
  registerReadFileTool(server, policyContext);
  registerSearchTextTool(server, policyContext);

  return server;
}

export function createReadonlyApp(
  policyContext: Awaited<ReturnType<typeof createPolicyContext>>,
) {
  const { config } = policyContext;
  const localhostHosts = ["127.0.0.1", "localhost", "[::1]"];
  const allowedHosts = [...new Set([...localhostHosts, ...config.allowedHosts])];
  const app = createMcpExpressApp({ host: config.host, allowedHosts });

  app.get("/", (_req: Request, res: Response) => {
    res.type("html").send(renderReadonlyConsole(policyContext));
  });

  app.get("/health", (_req: Request, res: Response) => {
    res.json(buildHealthPayload(policyContext));
  });

  app.get("/status", (_req: Request, res: Response) => {
    res.json(buildStatusPayload(policyContext));
  });

  app.post(config.mcpPath, async (req: Request, res: Response) => {
    const server = buildMcpServer(policyContext);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : "Internal server error",
          },
          id: null,
        });
      }
    } finally {
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
    }
  });

  app.get(config.mcpPath, (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed.",
      },
      id: null,
    });
  });

  app.delete(config.mcpPath, (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed.",
      },
      id: null,
    });
  });

  return app;
}

async function main(): Promise<void> {
  const config = parseConfig(process.argv.slice(2));
  const policyContext = await createPolicyContext(config);
  const app = createReadonlyApp(policyContext);

  const httpServer = await new Promise<HttpServer>((resolve, reject) => {
    const server = app.listen(config.port, config.host, () => {
      console.log(
        `readonly-filesystem-mcp listening on http://${config.host}:${config.port}${config.mcpPath}`,
      );
      console.log(`health endpoint: http://${config.host}:${config.port}/health`);
      console.log(`root: ${policyContext.rootPath}`);
      resolve(server);
    });

    server.once("error", reject);
  });

  const shutdown = () => {
    httpServer.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
