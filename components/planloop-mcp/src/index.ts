import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import type { Server as HttpServer } from "node:http";
import { pathToFileURL } from "node:url";
import { parseConfig } from "./config.js";
import {
  buildSafeDeviceRepoMappingsOverview,
} from "./deviceRepoMappings.js";
import { createControlledPolicyContext, createPolicyContext } from "./policy.js";
import { ControlledAuthorityError, parseCapabilityBearer } from "./controlledAuthority.js";
import { HttpControlPlaneClient, type ControlPlaneClient } from "./controlPlaneClient.js";
import {
  buildHealthPayload,
  buildStatusPayload,
  SERVER_NAME,
  SERVER_VERSION,
} from "./status.js";
import { activateApprovedStartupRoots } from "./startupRootActivation.js";
import {
  renderArtifactsPage,
  renderDecisionDebtPage,
  renderEvidencePage,
  renderGatesPage,
  renderRunDetailPage,
  renderRunsPage,
} from "./console/level1ReadonlyViewer.js";
import { registerListDirTool } from "./tools/listDir.js";
import { registerReadFileTool } from "./tools/readFile.js";
import { registerReviewSkillsTools } from "./tools/reviewSkills.js";
import { registerSearchTextTool } from "./tools/searchText.js";

const LOCALHOST_CONSOLE_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderMappingDetails(overview: Awaited<ReturnType<typeof buildSafeDeviceRepoMappingsOverview>>): string {
  if (!overview.configured) {
    return [
      '<aside class="detail-panel">',
      "  <h3>Local Device Repo Mappings</h3>",
      "  <p>Not configured. Device-local mapping metadata is currently unset.</p>",
      "</aside>",
    ].join("\n");
  }

  const metrics = [
    ["Configured", "yes"],
    ["Schema version", String(overview.schemaVersion ?? 1)],
    ["Total mappings", String(overview.totalMappings)],
    ["Active mappings", String(overview.activeMappings)],
    ["Issue mappings", String(overview.issueMappings)],
  ]
    .map(([label, value]) => `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`)
    .join("");

  const mappingRows =
    overview.mappings.length === 0
      ? "<li>No mappings declared.</li>"
      : overview.mappings
          .map(summary => {
            return [
              "<li>",
              `<strong>${escapeHtml(summary.alias)}</strong>`,
              `<div>logical repo: ${escapeHtml(summary.logicalRepoId)}</div>`,
              `<div>workspace: ${escapeHtml(summary.workspaceId)}</div>`,
              `<div>device: ${escapeHtml(summary.deviceId)}</div>`,
              `<div>effective status: ${escapeHtml(summary.status)}</div>`,
              `<div>path configured: ${escapeHtml(String(summary.pathConfigured))}</div>`,
              `<div>updated: ${escapeHtml(summary.updatedAt)}</div>`,
              "</li>",
            ].join("");
          })
          .join("");

  return [
    '<aside class="detail-panel">',
    "  <h3>Local Device Repo Mappings</h3>",
    "  <p>Safe local metadata only. Absolute paths and mapping-file paths remain hidden.</p>",
    `  <ul>${metrics}</ul>`,
    "  <h3>Declared Mappings</h3>",
    `  <ul>${mappingRows}</ul>`,
    "</aside>",
  ].join("\n");
}

async function renderReadonlyConsole(
  policyContext: Awaited<ReturnType<typeof createPolicyContext>>,
): Promise<string> {
  const status = buildStatusPayload(policyContext);
  const deviceRepoMappings = await buildSafeDeviceRepoMappingsOverview(
    policyContext.config.deviceRepoMappingsFile,
  );
  const modePills = [
    "Local only",
    "Readonly",
    "Metadata only",
  ];
  const routeItems = [
    ["Canonical route", "/console"],
    ["Compatibility route", "/"],
    ["Machine-readable status", "/status"],
    ["Liveness check", "/health"],
  ];
  const boundaryItems = [
    "Localhost-only surface",
    "Readonly mode only",
    "No execution authority",
    "No approval authority",
    "No root management controls",
  ];
  const nextGateItems = [
    "Use /status for machine-readable metadata",
    "Use /health for liveness checks",
    "Human approval remains required for mutating work",
    "A separate execution gate remains required before any file changes",
  ];
  const summaryItems = [
    ["Mode", status.mode],
    ["Server", `${status.server.name} ${status.server.version}`],
    ["Active profile", status.active_profile.name],
    ["Root label", status.active_profile.root_label],
  ];
  const telemetryItems = [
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
  const modePillMarkup = modePills
    .map(item => `<li>${escapeHtml(item)}</li>`)
    .join("");
  const summaryCards = summaryItems
    .map(([label, value]) => {
      return `          <div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
    })
    .join("\n");
  const telemetryList = telemetryItems
    .map(([label, value]) => {
      return `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`;
    })
    .join("");
  const routeList = routeItems
    .map(([label, value]) => {
      return `<li><strong>${escapeHtml(label)}:</strong> <code>${escapeHtml(value)}</code></li>`;
    })
    .join("");
  const boundaryList = boundaryItems
    .map(item => `<li>${escapeHtml(item)}</li>`)
    .join("");
  const nextGateList = nextGateItems
    .map(item => `<li>${escapeHtml(item)}</li>`)
    .join("");

  const mappingPanel = renderMappingDetails(deviceRepoMappings);

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    "  <title>Readonly Operator Console</title>",
    "  <style>",
    "    :root { color-scheme: light; }",
    "    * { box-sizing: border-box; }",
    "    body { font-family: \"Iowan Old Style\", \"Palatino Linotype\", serif; margin: 0; background: radial-gradient(circle at top, rgba(197, 167, 107, 0.18), transparent 32%), linear-gradient(180deg, #f6f2e9 0%, #ece3d2 100%); color: #1c1917; }",
    "    main { max-width: 1040px; margin: 0 auto; padding: 48px 24px 64px; }",
    "    .hero { display: grid; gap: 14px; margin-bottom: 24px; }",
    "    .eyebrow { margin: 0; font-size: 0.78rem; letter-spacing: 0.14em; text-transform: uppercase; color: #78716c; }",
    "    h1 { font-size: clamp(2.3rem, 4vw, 3.4rem); line-height: 1; margin: 0; }",
    "    .lede { max-width: 66ch; margin: 0; font-size: 1.04rem; line-height: 1.7; color: #44403c; }",
    "    .mode-pills { display: flex; flex-wrap: wrap; gap: 10px; padding: 0; margin: 0; list-style: none; }",
    "    .mode-pills li { margin: 0; padding: 8px 12px; border: 1px solid #d9ccb3; border-radius: 999px; background: rgba(255, 251, 242, 0.85); font-size: 0.9rem; color: #6b5c45; }",
    "    .notice { display: grid; gap: 8px; padding: 16px 18px; border-radius: 16px; border: 1px solid #dfd1b1; background: linear-gradient(180deg, rgba(255, 250, 240, 0.96) 0%, rgba(251, 243, 222, 0.96) 100%); box-shadow: 0 10px 24px rgba(120, 84, 24, 0.08); }",
    "    .notice strong { font-size: 0.98rem; color: #6b4f1d; }",
    "    .notice p { margin: 0; line-height: 1.6; color: #5b4c36; }",
    "    .layout { display: grid; gap: 20px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); align-items: start; }",
    "    .panel { background: rgba(255, 253, 248, 0.94); border: 1px solid #d6d3d1; border-radius: 18px; padding: 22px; box-shadow: 0 14px 34px rgba(28, 25, 23, 0.08); }",
    "    .panel h2 { margin-top: 0; margin-bottom: 12px; font-size: 1.2rem; }",
    "    .panel p { margin: 0 0 12px; line-height: 1.65; }",
    "    ul { padding-left: 20px; margin: 0; }",
    "    li { margin: 8px 0; line-height: 1.5; }",
    "    .summary { grid-column: 1 / -1; }",
    "    .summary-layout { display: grid; gap: 18px; grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.95fr); align-items: start; }",
    "    .status-grid { display: grid; gap: 14px 20px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); margin: 0; }",
    "    .status-grid div { padding: 14px 15px; background: linear-gradient(180deg, #faf6ee 0%, #f6f0e2 100%); border-radius: 12px; border: 1px solid #e7e0d0; }",
    "    .status-grid dt { font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.08em; color: #78716c; margin-bottom: 6px; }",
    "    .status-grid dd { margin: 0; font-size: 1.04rem; font-weight: 600; color: #1c1917; }",
    "    .detail-panel { padding: 16px 18px; border-radius: 14px; background: #f8f4eb; border: 1px solid #e6dcc9; }",
    "    .detail-panel h3 { margin: 0 0 10px; font-size: 0.98rem; text-transform: uppercase; letter-spacing: 0.08em; color: #6b5c45; }",
    "    .detail-panel ul { padding-left: 18px; }",
    "    .detail-panel li { margin: 7px 0; }",
    "    .checklist { list-style: none; padding-left: 0; }",
    "    .checklist li { position: relative; padding-left: 18px; }",
    "    .checklist li::before { content: ''; position: absolute; left: 0; top: 0.62em; width: 8px; height: 8px; border-radius: 50%; background: #b7791f; box-shadow: 0 0 0 3px rgba(183, 121, 31, 0.12); }",
    "    code { background: #292524; color: #fafaf9; padding: 2px 6px; border-radius: 6px; font-size: 0.92em; }",
    "    @media (max-width: 760px) { .summary-layout { grid-template-columns: 1fr; } }",
    "    @media (max-width: 640px) { main { padding: 32px 18px 44px; } .mode-pills li { width: 100%; text-align: center; } }",
    "  </style>",
    "</head>",
    "<body>",
    "  <main>",
    '    <section class="hero">',
    "      <p class=\"eyebrow\">Level 0 personal local console</p>",
    "      <h1>Readonly Operator Console</h1>",
    "      <p class=\"lede\">A localhost-only, metadata-only operator surface for reviewing current readonly server context. This page summarizes existing state without adding execution authority, approval authority, or root-management capability.</p>",
    `      <ul class="mode-pills">${modePillMarkup}</ul>`,
    '      <div class="notice">',
    "        <strong>Localhost-only review surface</strong>",
    "        <p><code>/console</code> is the canonical Level 0 route. <code>/</code> remains a compatibility route for the same readonly surface. Neither route adds control actions, root switching, or secret exposure.</p>",
    "      </div>",
    "    </section>",
    '    <div class="layout">',
    '      <section class="panel summary">',
    "        <h2>Status Summary</h2>",
    "        <p>Machine-readable metadata continues to come from <code>/status</code>. This page translates the same readonly context into an operator-readable review surface.</p>",
    '        <div class="summary-layout">',
    '          <dl class="status-grid">',
    summaryCards,
    "          </dl>",
    '          <aside class="detail-panel">',
    "            <h3>Transport and Limits</h3>",
    `            <ul>${telemetryList}</ul>`,
    "          </aside>",
    mappingPanel,
    "        </div>",
    "      </section>",
    '      <section class="panel">',
    "        <h2>Route Map</h2>",
    "        <p>The Level 0 operator surface stays intentionally narrow. Use the canonical route for direct review and the compatibility route only when older bookmarks or local habits still point to it.</p>",
    `        <ul>${routeList}</ul>`,
    "      </section>",
    '      <section class="panel">',
    "        <h2>Safety Boundary</h2>",
    "        <p>The current Level 0 boundary stays strictly readonly and localhost-only. This surface must not reveal raw root paths, realpath strings, mutable config, secrets, or root-management controls.</p>",
    `        <ul class="checklist">${boundaryList}</ul>`,
    "      </section>",
    '      <section class="panel">',
    "        <h2>Next Gate Guidance</h2>",
    "        <p>Operationally, this page is a handoff and review surface rather than a control plane.</p>",
    `        <ul class="checklist">${nextGateList}</ul>`,
    "      </section>",
    "    </div>",
    "  </main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function isLocalConsoleRequest(req: Request): boolean {
  return LOCALHOST_CONSOLE_HOSTS.has(req.hostname.toLowerCase());
}

async function sendReadonlyConsole(
  req: Request,
  res: Response,
  policyContext: Awaited<ReturnType<typeof createPolicyContext>>,
): Promise<void> {
  if (!isLocalConsoleRequest(req)) {
    res.status(404).type("text/plain").send("Not found.");
    return;
  }

  res.type("html").send(await renderReadonlyConsole(policyContext));
}

async function sendRenderedViewerPage(
  req: Request,
  res: Response,
  renderPage: () => Promise<{ statusCode: number; html: string }>,
): Promise<void> {
  if (!isLocalConsoleRequest(req)) {
    res.status(404).type("text/plain").send("Not found.");
    return;
  }

  const rendered = await renderPage();
  res.status(rendered.statusCode).type("html").send(rendered.html);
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
  registerReviewSkillsTools(server);
  registerSearchTextTool(server, policyContext);

  return server;
}

export interface ReadonlyAppDependencies {
  controlPlaneClient?: ControlPlaneClient;
}

export function createReadonlyApp(
  policyContext: Awaited<ReturnType<typeof createPolicyContext>>,
  dependencies: ReadonlyAppDependencies = {},
) {
  const { config } = policyContext;
  const controlPlaneClient = dependencies.controlPlaneClient ?? (
    config.controlPlaneUrl
      ? new HttpControlPlaneClient(config.controlPlaneUrl, config.controlPlaneTimeoutMs)
      : undefined
  );
  const localhostHosts = ["127.0.0.1", "localhost", "[::1]"];
  const allowedHosts = [...new Set([...localhostHosts, ...config.allowedHosts])];
  const app = createMcpExpressApp({ host: config.host, allowedHosts });

  app.get("/", async (req: Request, res: Response) => {
    await sendReadonlyConsole(req, res, policyContext);
  });

  app.get("/console", async (req: Request, res: Response) => {
    await sendReadonlyConsole(req, res, policyContext);
  });

  app.get("/console/runs", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderRunsPage());
  });

  app.get("/console/runs/:id", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(
      req,
      res,
      async () => await renderRunDetailPage(String(req.params.id ?? "")),
    );
  });

  app.get("/console/gates", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderGatesPage());
  });

  app.get("/console/artifacts", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderArtifactsPage());
  });

  app.get("/console/evidence", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderEvidencePage());
  });

  app.get("/console/decision-debt", async (req: Request, res: Response) => {
    await sendRenderedViewerPage(req, res, async () => await renderDecisionDebtPage());
  });

  app.get("/health", (_req: Request, res: Response) => {
    res.json(buildHealthPayload(policyContext));
  });

  app.get("/status", (_req: Request, res: Response) => {
    res.json(buildStatusPayload(policyContext));
  });

  app.post(config.mcpPath, async (req: Request, res: Response) => {
    let requestPolicyContext = policyContext;

    try {
      if (config.controlledMode) {
        if (!controlPlaneClient) {
          throw new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
        }
        const capability = parseCapabilityBearer(req.headers);
        const authority = await controlPlaneClient.introspectCapability(capability);
        requestPolicyContext = await createControlledPolicyContext(config, authority);
      }

      const server = buildMcpServer(requestPolicyContext);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
    } catch (error) {
      if (!res.headersSent) {
        if (error instanceof ControlledAuthorityError) {
          res.status(error.httpStatus).json({ error: error.code });
        } else {
          res.status(500).json({
            jsonrpc: "2.0",
            error: {
              code: -32603,
              message: "Internal server error",
            },
            id: null,
          });
        }
      }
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
  const config = await activateApprovedStartupRoots(parseConfig(process.argv.slice(2)));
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
