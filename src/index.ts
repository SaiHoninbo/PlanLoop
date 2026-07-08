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
