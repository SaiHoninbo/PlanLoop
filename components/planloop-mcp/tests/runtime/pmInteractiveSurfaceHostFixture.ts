import fs from "node:fs";
import fsPromises from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parseConfig } from "../../src/config.js";
import { createReadonlyApp } from "../../src/index.js";
import { createPolicyContext } from "../../src/policy.js";
import {
  PM_INTERACTIVE_SURFACE_MIME_TYPE,
  PM_INTERACTIVE_SURFACE_URI,
} from "../../src/apps/pmInteractiveSurface.js";

export const PM_SURFACE_ALLOWED_TOOLS = [
  "list_repositories",
  "planloop_goal_state_get",
  "planloop_project_state_get",
  "planloop_implementation_gap_get",
  "planloop_review_packet_get",
  "planloop_runs_list",
  "planloop_run_get",
  "planloop_genesis_admission_intent_prepare",
  "planloop_context_get",
] as const;

export type PmSurfaceAllowedTool = typeof PM_SURFACE_ALLOWED_TOOLS[number];

export interface McpEnvelope {
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
  [key: string]: unknown;
}
export interface ResourceReadback {
  listedResource: Record<string, unknown>;
  content: Record<string, unknown>;
  html: string;
  listedEnvelope: McpEnvelope;
  readEnvelope: McpEnvelope;
}

export interface DisposableMcpRuntime {
  baseUrl: string;
  call(method: string, params: Record<string, unknown>, id?: number): Promise<McpEnvelope>;
  callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export interface BrowserCapability {
  playwright: Record<string, unknown>;
  chromium: {
    launch(options: Record<string, unknown>): Promise<any>;
  };
  executablePath: string;
  browserName: "chrome" | "edge";
  donorPackagePath: string;
}

export interface BrowserCapabilityFailure {
  classification: "DEPENDENCY_CAPABILITY_GATE" | "BROWSER_CAPABILITY_GATE";
  blocker: string;
  searched: string[];
}

export type BrowserCapabilityResult = BrowserCapability | BrowserCapabilityFailure;

export interface HostRunResult {
  browserName: BrowserCapability["browserName"];
  executablePath: string;
  page: any;
  context: any;
  browser: any;
  observedToolCalls: string[];
  externalRequestsObserved: string[];
  getHostMessages(): Promise<Array<Record<string, unknown>>>;
  dispatchToolResult(payload: Record<string, unknown>): Promise<void>;
  frame(): any;
  close(): Promise<void>;
}

const LOCAL_BROWSER_PATHS: Array<{ name: BrowserCapability["browserName"]; path: string }> = [
  { name: "chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
  { name: "edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
];

function parseMcpBody(body: string): McpEnvelope {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as McpEnvelope;
  } catch {
    // Legacy MCP responses are SSE even for one-shot requests.
  }
  const events = body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try {
      const parsed = JSON.parse(line.slice(5).trim()) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? [parsed as McpEnvelope] : [];
    } catch {
      return [];
    }
  });
  const last = events.at(-1);
  if (!last) throw new Error("MCP response did not contain a JSON envelope.");
  return last;
}

async function postMcp(baseUrl: string, request: Record<string, unknown>): Promise<McpEnvelope> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });
  const body = await response.text();
  const envelope = parseMcpBody(body);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`MCP ${request.method ?? "request"} failed with HTTP ${response.status}: ${JSON.stringify(envelope)}`);
  }
  return envelope;
}

export async function createDisposableMcpRuntime(): Promise<DisposableMcpRuntime> {
  const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), "planloop-pm-runtime-"));
  const config = parseConfig(["--root", root, "--port", "8787"]);
  const app = createReadonlyApp(await createPolicyContext(config), { modernRuntimeEnabled: false });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address !== "object") {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fsPromises.rm(root, { recursive: true, force: true });
    throw new Error("Disposable MCP runtime did not expose a loopback address.");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  let closed = false;
  return {
    baseUrl,
    call: async (method, params, id = 1) => await postMcp(baseUrl, { jsonrpc: "2.0", id, method, params }),
    callTool: async (name, args) => {
      const envelope = await postMcp(baseUrl, {
        jsonrpc: "2.0",
        id: 100,
        method: "tools/call",
        params: { name, arguments: args },
      });
      if (envelope.error) return envelope;
      const result = envelope.result;
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new Error(`MCP tools/call ${name} returned no result envelope.`);
      }
      return result;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise<void>(resolve => server.close(() => resolve()));
      await fsPromises.rm(root, { recursive: true, force: true });
    },
  };
}

export async function readPmInteractiveSurface(runtime: DisposableMcpRuntime): Promise<ResourceReadback> {
  const listedEnvelope = await runtime.call("resources/list", {});
  const resources = (listedEnvelope.result?.resources as Array<Record<string, unknown>> | undefined) ?? [];
  const listedResource = resources.find(resource => resource.uri === PM_INTERACTIVE_SURFACE_URI);
  if (!listedResource) throw new Error(`MCP resources/list did not include ${PM_INTERACTIVE_SURFACE_URI}.`);
  const readEnvelope = await runtime.call("resources/read", { uri: PM_INTERACTIVE_SURFACE_URI }, 2);
  const contents = (readEnvelope.result?.contents as Array<Record<string, unknown>> | undefined) ?? [];
  const content = contents.find(item => item.uri === PM_INTERACTIVE_SURFACE_URI);
  if (!content || typeof content.text !== "string") throw new Error("MCP resources/read did not return HTML text for the PM surface.");
  if (content.mimeType !== PM_INTERACTIVE_SURFACE_MIME_TYPE) throw new Error("MCP resource MIME type changed.");
  return { listedResource, content, html: content.text, listedEnvelope, readEnvelope };
}

export async function resolveExistingBrowserCapability(repoRoot: string): Promise<BrowserCapabilityResult> {
  const donorPackagePath = path.resolve(repoRoot, "apps/browser-extension/node_modules/playwright");
  const packageJsonPath = path.join(donorPackagePath, "package.json");
  if (!fs.existsSync(packageJsonPath)) {
    return {
      classification: "DEPENDENCY_CAPABILITY_GATE",
      blocker: "Existing donor Playwright package is not available at the approved local path.",
      searched: [donorPackagePath, path.join(repoRoot, "apps/browser-extension/node_modules/.bin/playwright")],
    };
  }
  let playwright: Record<string, unknown>;
  try {
    playwright = await import(pathToFileURL(path.join(donorPackagePath, "index.mjs")).href) as unknown as Record<string, unknown>;
  } catch (error) {
    return {
      classification: "DEPENDENCY_CAPABILITY_GATE",
      blocker: `Existing donor Playwright package could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      searched: [donorPackagePath],
    };
  }
  const chromium = playwright.chromium as BrowserCapability["chromium"] | undefined;
  if (!chromium || typeof chromium.launch !== "function") {
    return {
      classification: "DEPENDENCY_CAPABILITY_GATE",
      blocker: "Existing donor Playwright package has no Chromium browser type.",
      searched: [donorPackagePath],
    };
  }
  const executable = LOCAL_BROWSER_PATHS.find(candidate => {
    try {
      fs.accessSync(candidate.path, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!executable) {
    return {
      classification: "BROWSER_CAPABILITY_GATE",
      blocker: "No approved existing system Chrome or Edge executable is available.",
      searched: LOCAL_BROWSER_PATHS.map(candidate => candidate.path),
    };
  }
  return {
    playwright,
    chromium,
    executablePath: executable.path,
    browserName: executable.name,
    donorPackagePath,
  };
}

export async function launchPmSurfaceHost(
  capability: BrowserCapability,
  runtime: DisposableMcpRuntime,
  resource: ResourceReadback,
): Promise<HostRunResult> {
  const browser = await capability.chromium.launch({ executablePath: capability.executablePath, headless: true });
  const context = await browser.newContext();
  const observedToolCalls: string[] = [];
  const externalRequestsObserved: string[] = [];
  await context.exposeFunction("__pmHostCallTool", async (name: string, args: Record<string, unknown>) => {
    if (!PM_SURFACE_ALLOWED_TOOLS.includes(name as PmSurfaceAllowedTool)) throw new Error(`Host rejected unknown tool: ${name}`);
    observedToolCalls.push(name);
    return await runtime.callTool(name, args);
  });
  const page = await context.newPage();
  page.on("request", (request: any) => {
    const url = String(request.url());
    if (/^https?:\/\//i.test(url) && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/)/i.test(url)) externalRequestsObserved.push(url);
  });
  const safeHtmlLiteral = JSON.stringify(resource.html).replace(/</g, "\\u003c");
  await page.setContent(`<!doctype html><html><body><iframe id="pm-surface" title="PlanLoop PM surface"></iframe><script>
    window.__pmHostMessages = [];
    window.__pmDispatchToolResult = payload => {
      const frame = document.getElementById("pm-surface");
      frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: payload }, "*");
    };
    window.addEventListener("message", async event => {
      const message = event.data;
      if (!message || message.jsonrpc !== "2.0") return;
      window.__pmHostMessages.push({ method: message.method, id: message.id, params: message.params });
      if (message.method === "ui/initialize") {
        event.source.postMessage({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2026-01-26", capabilities: {} } }, "*");
      } else if (message.method === "tools/call") {
        try {
          const result = await window.__pmHostCallTool(message.params.name, message.params.arguments || {});
          const requestId = message.id;
          const params = result && typeof result === "object" && !Array.isArray(result) && "error" in result
            ? { _meta: { requestId }, name: message.params.name, error: (result as any).error }
            : { _meta: { requestId }, name: message.params.name, result };
          event.source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*");
        } catch (error) {
          event.source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: message.id }, name: message.params.name, error: { code: "HOST_TOOL_CALL_FAILED", message: String(error) } } }, "*");
        }
      } else if (message.method === "ui/resource-teardown" && message.id !== undefined) {
        event.source.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
      }
    });
    document.getElementById("pm-surface").srcdoc = ${safeHtmlLiteral};
  </script></body></html>`);
  await page.waitForFunction(() => Array.isArray((window as any).__pmHostMessages) && (window as any).__pmHostMessages.some((item: any) => item.method === "ui/notifications/initialized"));
  return {
    browserName: capability.browserName,
    executablePath: capability.executablePath,
    page,
    context,
    browser,
    observedToolCalls,
    externalRequestsObserved,
    getHostMessages: async () => await page.evaluate(() => ((window as any).__pmHostMessages ?? []) as Array<Record<string, unknown>>),
    dispatchToolResult: async payload => await page.evaluate((value: Record<string, unknown>) => (window as any).__pmDispatchToolResult(value), payload),
    frame: () => page.frames().find((candidate: any) => candidate !== page.mainFrame()),
    close: async () => {
      await context.close();
      await browser.close();
    },
  };
}
