import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { MODERN_PROTOCOL_VERSION } from "../src/protocolAdapter.js";
import { createPolicyContext } from "../src/policy.js";
import {
  PM_INTERACTIVE_SURFACE_HTML,
  PM_INTERACTIVE_SURFACE_DOMAIN,
  PM_INTERACTIVE_SURFACE_MIME_TYPE,
  PM_INTERACTIVE_SURFACE_URI,
  PM_INTERACTIVE_SURFACE_GENESIS_HANDOFF_URL,
} from "../src/apps/pmInteractiveSurface.js";
import { GENESIS_ADMISSION_HANDOFF_HTML, GENESIS_ADMISSION_HANDOFF_PATH } from "../src/apps/genesisAdmissionHandoff.js";
import { fingerprintToolSurface, FROZEN_TOOL_NAMES } from "../src/toolSurface.js";

type RawResponse = { status: number; body: string };

async function post(baseUrl: string, payload: Record<string, unknown>, headers: Record<string, string> = {}): Promise<RawResponse> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.text() };
}

function events(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try {
      const value: unknown = JSON.parse(line.slice(5).trim());
      return value && typeof value === "object" && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

async function withApp<T>(run: (baseUrl: string) => Promise<T>, modernRuntimeEnabled = false): Promise<T> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-mcp-pm-ui-"));
  const config = parseConfig(["--root", root, "--port", "18887"]);
  const app = createReadonlyApp(await createPolicyContext(config), { modernRuntimeEnabled });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await run(baseUrl);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
}

const modernParams = { _meta: {
  "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
} };

test("PM surface resource is listed and readable on the legacy lane", async () => {
  await withApp(async baseUrl => {
    const listed = await post(baseUrl, { jsonrpc: "2.0", id: 1, method: "resources/list", params: {} });
    assert.equal(listed.status, 200);
    const list = events(listed.body)[0]?.result as { resources?: Array<Record<string, unknown>> } | undefined;
    const resource = list?.resources?.find(item => item.uri === PM_INTERACTIVE_SURFACE_URI);
    assert.ok(resource);
    assert.equal(resource.mimeType, PM_INTERACTIVE_SURFACE_MIME_TYPE);
    const listedMeta = resource._meta as { ui?: { domain?: string; csp?: { connectDomains?: unknown[]; resourceDomains?: unknown[]; frameDomains?: unknown[] } }; "openai/widgetDomain"?: string; "openai/widgetCSP"?: { redirect_domains?: string[] } } | undefined;
    assert.equal(listedMeta?.ui?.domain, PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.equal(listedMeta?.["openai/widgetDomain"], PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.deepEqual(listedMeta?.["openai/widgetCSP"]?.redirect_domains, [PM_INTERACTIVE_SURFACE_DOMAIN]);
    assert.equal(listedMeta?.ui?.csp?.connectDomains?.length, 0);

    const read = await post(baseUrl, { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: PM_INTERACTIVE_SURFACE_URI } });
    assert.equal(read.status, 200);
    const contents = (events(read.body)[0]?.result as { contents?: Array<Record<string, unknown>> } | undefined)?.contents ?? [];
    assert.equal(contents.length, 1);
    assert.equal(contents[0]?.mimeType, PM_INTERACTIVE_SURFACE_MIME_TYPE);
    assert.equal(contents[0]?.uri, PM_INTERACTIVE_SURFACE_URI);
    assert.equal(contents[0]?.text, PM_INTERACTIVE_SURFACE_HTML);
    const contentMeta = contents[0]?._meta as { ui?: { domain?: string; csp?: { connectDomains?: unknown[]; resourceDomains?: unknown[]; frameDomains?: unknown[] } }; "openai/widgetDomain"?: string; "openai/widgetCSP"?: { redirect_domains?: string[] } } | undefined;
    assert.equal(contentMeta?.ui?.domain, PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.equal(contentMeta?.["openai/widgetDomain"], PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.deepEqual(contentMeta?.["openai/widgetCSP"]?.redirect_domains, [PM_INTERACTIVE_SURFACE_DOMAIN]);
    assert.equal(listedMeta?.ui?.domain, contentMeta?.ui?.domain);
    assert.equal(contentMeta?.ui?.domain, contentMeta?.["openai/widgetDomain"]);
    assert.deepEqual(contentMeta?.ui?.csp, {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
    });
  });
});

test("PM surface resource is listed and readable on the modern lane", async () => {
  await withApp(async baseUrl => {
    const headers = { "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "resources/list" };
    const listed = await post(baseUrl, { jsonrpc: "2.0", id: 3, method: "resources/list", params: modernParams }, headers);
    assert.equal(listed.status, 200);
    const list = JSON.parse(listed.body) as { result?: { resources?: Array<Record<string, unknown>> } };
    const resource = list.result?.resources?.find(resource => resource.uri === PM_INTERACTIVE_SURFACE_URI);
    assert.ok(resource);
    assert.equal(resource.mimeType, PM_INTERACTIVE_SURFACE_MIME_TYPE);
    const listedMeta = resource._meta as { ui?: { domain?: string; csp?: { connectDomains?: unknown[]; resourceDomains?: unknown[]; frameDomains?: unknown[] } }; "openai/widgetDomain"?: string; "openai/widgetCSP"?: { redirect_domains?: string[] } } | undefined;
    assert.equal(listedMeta?.ui?.domain, PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.equal(listedMeta?.["openai/widgetDomain"], PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.deepEqual(listedMeta?.["openai/widgetCSP"]?.redirect_domains, [PM_INTERACTIVE_SURFACE_DOMAIN]);
    assert.deepEqual(listedMeta?.ui?.csp, {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
    });

    const readHeaders = { "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "resources/read", "mcp-name": PM_INTERACTIVE_SURFACE_URI };
    const read = await post(baseUrl, { jsonrpc: "2.0", id: 4, method: "resources/read", params: { ...modernParams, uri: PM_INTERACTIVE_SURFACE_URI } }, readHeaders);
    assert.equal(read.status, 200);
    const payload = JSON.parse(read.body) as { result?: { contents?: Array<Record<string, unknown>> } };
    assert.equal(payload.result?.contents?.[0]?.mimeType, PM_INTERACTIVE_SURFACE_MIME_TYPE);
    assert.equal(payload.result?.contents?.[0]?.uri, PM_INTERACTIVE_SURFACE_URI);
    assert.equal(payload.result?.contents?.[0]?.text, PM_INTERACTIVE_SURFACE_HTML);
    const contentMeta = payload.result?.contents?.[0]?._meta as { ui?: { domain?: string; csp?: { connectDomains?: unknown[]; resourceDomains?: unknown[]; frameDomains?: unknown[] } }; "openai/widgetDomain"?: string; "openai/widgetCSP"?: { redirect_domains?: string[] } } | undefined;
    assert.equal(contentMeta?.ui?.domain, PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.equal(contentMeta?.["openai/widgetDomain"], PM_INTERACTIVE_SURFACE_DOMAIN);
    assert.deepEqual(contentMeta?.["openai/widgetCSP"]?.redirect_domains, [PM_INTERACTIVE_SURFACE_DOMAIN]);
    assert.equal(listedMeta?.ui?.domain, contentMeta?.ui?.domain);
    assert.equal(contentMeta?.ui?.domain, contentMeta?.["openai/widgetDomain"]);
    assert.deepEqual(contentMeta?.ui?.csp, {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
    });
  }, true);
});

test("project-state and Genesis-intent tools bind the versioned PM surface and both lanes fingerprint it", async () => {
  await withApp(async baseUrl => {
    const legacy = await post(baseUrl, { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} });
    const modern = await post(baseUrl, { jsonrpc: "2.0", id: 6, method: "tools/list", params: modernParams }, {
      "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
      "mcp-method": "tools/list",
    });
    const legacyPayload = events(legacy.body)[0] ?? {};
    const modernPayload = JSON.parse(modern.body) as Record<string, unknown>;
    const legacyTools = (legacyPayload.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    const modernTools = (modernPayload.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.equal(legacyTools.length, FROZEN_TOOL_NAMES.length);
    assert.equal(modernTools.length, FROZEN_TOOL_NAMES.length);
    assert.deepEqual(fingerprintToolSurface(legacyPayload).digest, fingerprintToolSurface(modernPayload).digest);
    assert.deepEqual(fingerprintToolSurface(legacyPayload).toolNames, FROZEN_TOOL_NAMES);
    for (const tool of [...legacyTools, ...modernTools]) {
      const meta = tool._meta as { ui?: { resourceUri?: string }; "openai/outputTemplate"?: string } | undefined;
      if (tool.name === "planloop_project_state_get" || tool.name === "planloop_genesis_admission_intent_prepare") {
        assert.equal(meta?.ui?.resourceUri, PM_INTERACTIVE_SURFACE_URI);
        assert.equal(meta?.["openai/outputTemplate"], PM_INTERACTIVE_SURFACE_URI);
      } else {
        assert.equal(meta, undefined);
      }
    }
  }, true);
});

test("PM surface HTML is self-contained and uses safe text rendering", () => {
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Content-Security-Policy/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /default-src 'none'/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Repo Selector/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Goal Selector/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Current State Card/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Verified Capability Lead Time/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Evidence Drawer/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /PM Review Card/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Material Decision Card/);
  assert.doesNotMatch(PM_INTERACTIVE_SURFACE_HTML, /<iframe\b/i);
  assert.doesNotMatch(PM_INTERACTIVE_SURFACE_HTML, /file:\/\//i);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, new RegExp(PM_INTERACTIVE_SURFACE_GENESIS_HANDOFF_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /textContent/);
  assert.doesNotMatch(PM_INTERACTIVE_SURFACE_HTML, /innerHTML/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /NOT_MATERIALIZED \/ NOT_PROVEN/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /source_scope: "LOCAL_ONLY"/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /repository_alias/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /repositories/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /runs/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /chain/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /method: "ui\/initialize"/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /ui\/notifications\/initialized/);
  const inlineScript = PM_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
  assert.ok(inlineScript);
  assert.doesNotThrow(() => new Function(inlineScript));
});

test("stateless Genesis handoff route is explicit and does not call Cloud", async () => {
  await withApp(async baseUrl => {
    const response = await fetch(`${baseUrl}${GENESIS_ADMISSION_HANDOFF_PATH}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.equal(body, GENESIS_ADMISSION_HANDOFF_HTML);
    assert.match(body, /planloop:\/\/genesis\/admit/);
    assert.match(body, /window\.location\.hash/);
    assert.doesNotMatch(body, /window\.location\.search/);
    assert.match(body, /user-visible|explicit|Desktop/i);
    assert.doesNotMatch(body, /accessToken|capabilityToken|privateKey|authorization/i);
  });
});

test("inline UI projection renders bounded runs and evidence while redacting path-bearing values", () => {
  class FakeNode {
    textContent = "";
    className = "";
    value = "";
    children: FakeNode[] = [];
    private listeners: Record<string, (event: { target: FakeNode }) => void> = {};
    constructor(private readonly attributes: Record<string, string> = {}) {}
    addEventListener(type: string, callback: (event: { target: FakeNode }) => void): void { this.listeners[type] = callback; }
    getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
    dispatch(type: string): void { this.listeners[type]?.({ target: this }); }
    replaceChildren(...children: FakeNode[]): void { this.children = children; }
    append(...children: FakeNode[]): void { this.children.push(...children); }
  }
  const ids = ["notice", "repo-choice", "repo-status", "goal-state", "goal-status", "state-list", "vclt-list", "evidence-list", "review-list", "run-choice"];
  const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode()])) as Record<string, FakeNode>;
  const buttons = ["repositories", "goal", "state", "runs", "evidence", "run", "review"].map(action => new FakeNode({ "data-action": action }));
  const messages: Array<Record<string, unknown>> = [];
  const parent = { postMessage(message: Record<string, unknown>): void { messages.push(message); } };
  const listeners: Record<string, (event: { source: unknown; data: unknown }) => void> = {};
  const window = {
    parent,
    addEventListener(type: string, callback: (event: { source: unknown; data: unknown }) => void): void { listeners[type] = callback; },
  };
  const document = {
    getElementById(id: string): FakeNode | undefined { return nodes[id]; },
    createElement(): FakeNode { return new FakeNode(); },
    querySelectorAll(selector: string): FakeNode[] { return selector === "button[data-action]" ? buttons : []; },
  };
  const inlineScript = PM_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
  assert.ok(inlineScript);
  vm.runInNewContext(inlineScript, { window, document });
  const send = (data: unknown): void => listeners.message?.({ source: parent, data });
  const request = (action: string): string => {
    const button = buttons.find(candidate => candidate.getAttribute("data-action") === action);
    assert.ok(button);
    button.dispatch("click");
    const message = messages.at(-1);
    assert.equal(message?.method, "tools/call");
    return String(message?.id);
  };
  const notifyResult = (toolCallId: string, result: Record<string, unknown>, name?: string): void => {
    send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { toolCallId, ...(name ? { name } : {}), result } });
  };
  const repositoryRequestId = request("repositories");
  notifyResult(repositoryRequestId, { structuredContent: { repositories: [{ repository_alias: "planloop", display_name: "PlanLoop", status: "ACTIVE" }] } });
  assert.match(nodes["repo-choice"].children[0]?.textContent ?? "", /PlanLoop — planloop — ACTIVE/);
  assert.equal(nodes["repo-choice"].value, "planloop");
  const goalRequestId = request("goal");
  assert.equal(JSON.stringify(messages.at(-1)?.params), JSON.stringify({ name: "planloop_goal_state_get", arguments: { repository_alias: "planloop" } }));
  notifyResult(goalRequestId, { structuredContent: { data: { state: "NOT_MATERIALIZED", authority: "NOT_PROVEN", goal_id: null, vclt: { contractVersion: "VCLT_V1", totalMs: null, totalClassification: "UNAVAILABLE", totalProvenance: "UNAVAILABLE", largestBottleneck: { stage: "CLOSEOUT_TRANSITION", durationMs: 2000, sharePercent: 66.67 }, avoidableLatencyMs: 60000, avoidableLatencyClassification: "DERIVED", evidenceFreshness: { status: "FRESH" }, stages: [{ stage: "EXECUTION", durationMs: 2000, classification: "DERIVED" }] } } } });
  const vcltText = nodes["vclt-list"].children.map(child => child.children[1]?.textContent ?? "").join(" ");
  assert.match(vcltText, /UNAVAILABLE|2s|FRESH/);
  assert.doesNotMatch(vcltText, /66\.67%|1m/);
  const fullStage = (stage: string, minute: number) => ({ stage, startedAt: `2026-09-07T00:${String(minute).padStart(2, "0")}:00.000Z`, completedAt: `2026-09-07T00:${String(minute + 1).padStart(2, "0")}:00.000Z`, durationMs: 60000, classification: "DERIVED" });
  const fullVclt = { contractVersion: "VCLT_V1", goalStartedAt: "2026-09-07T00:00:00.000Z", verifiedCapabilityAt: "2026-09-07T00:07:00.000Z", totalMs: 420000, totalClassification: "DERIVED", totalProvenance: "PROVEN", largestBottleneck: { stage: "CLOSEOUT_TRANSITION", durationMs: 360000, sharePercent: 85.71 }, avoidableLatencyMs: 60000, avoidableLatencyClassification: "DERIVED", evidenceFreshness: { status: "FRESH" }, unavailableStages: [], stages: [fullStage("ADMISSION_CONTEXT", 0), fullStage("EXECUTION", 1), fullStage("TEST_BUILD", 2), fullStage("REPAIR", 3), fullStage("INDEPENDENT_VERIFICATION", 4), fullStage("PM_ACCEPTANCE", 6), fullStage("CLOSEOUT_TRANSITION", 7)] };
  const beforeUnboundVclt = nodes["vclt-list"].children.map(child => child.children[1]?.textContent ?? "").join(" ");
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { name: "vclt_readback", structuredContent: { data: { vclt: fullVclt } } } });
  assert.match(nodes["notice"].textContent, /Unbound readonly tool result ignored/);
  assert.equal(nodes["vclt-list"].children.map(child => child.children[1]?.textContent ?? "").join(" "), beforeUnboundVclt);
  const stateRequestId = request("state");
  const runsRequestId = request("runs");
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { toolCallId: stateRequestId, name: "planloop_runs_list", result: { structuredContent: { data: { runs: [{ run_id: "ignored", status: "IGNORED" }] } } } } });
  assert.match(nodes["notice"].textContent, /Mismatched readonly tool result ignored/);
  notifyResult(runsRequestId, { structuredContent: { data: { runs: [{ run_id: "run-1", status: "PROVEN" }] } } });
  assert.ok(nodes["evidence-list"].children.length > 0);
  assert.match(nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /run-1/);
  notifyResult(stateRequestId, { structuredContent: { data: { state: "PROVEN", run_count: 1, latest_run_id: "run-1", authority: "NOT_PROVEN", vclt: fullVclt } } });
  const correctedVcltText = nodes["vclt-list"].children.map(child => child.children[1]?.textContent ?? "").join(" ");
  assert.match(correctedVcltText, /lifecycle coverage incomplete|UNAVAILABLE/);
  assert.doesNotMatch(correctedVcltText, /85\.71%/);
  assert.match(nodes["state-list"].children.map(child => child.children[1]?.textContent ?? "").join(" "), /PROVEN/);
  send({ jsonrpc: "2.0", id: "pm-ui-unknown", result: { structuredContent: { data: { runs: [{ run_id: "ignored", status: "IGNORED" }] } } } });
  assert.match(nodes["notice"].textContent, /Unknown readonly tool result ignored/);
  const jsonRpcRunsRequestId = request("runs");
  send({ jsonrpc: "2.0", id: jsonRpcRunsRequestId, result: { structuredContent: { data: { runs: [{ run_id: "run-2", status: "PROVEN" }] } } } });
  assert.match(nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /run-2/);
  const evidenceRequestId = request("evidence");
  notifyResult(evidenceRequestId, { structuredContent: { data: { chain: [{ stage: "tests", state: "PROVEN", message: "prefix \/Users\/boss\/secret" }] } } });
  assert.ok(nodes["evidence-list"].children.length > 0);
  assert.match(nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /\[redacted\]/);
  assert.doesNotMatch(nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /\/Users\/boss\/secret/);
  nodes["repo-choice"].value = "foreign";
  nodes["repo-choice"].dispatch("change");
  const beforeForeignAction = messages.length;
  buttons.find(button => button.getAttribute("data-action") === "state")?.dispatch("click");
  assert.equal(messages.length, beforeForeignAction);
  assert.match(nodes["goal-state"].textContent, /NOT_PROVEN/);
});

test("PM surface binds window.openai results to the exact local request identity", async () => {
  class FakeNode {
    textContent = "";
    className = "";
    value = "";
    children: FakeNode[] = [];
    private listeners: Record<string, (event: { target: FakeNode }) => void> = {};
    constructor(private readonly attributes: Record<string, string> = {}) {}
    addEventListener(type: string, callback: (event: { target: FakeNode }) => void): void { this.listeners[type] = callback; }
    getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
    dispatch(type: string): void { this.listeners[type]?.({ target: this }); }
    replaceChildren(...children: FakeNode[]): void { this.children = children; }
    append(...children: FakeNode[]): void { this.children.push(...children); }
  }
  const ids = ["notice", "repo-choice", "repo-status", "goal-state", "goal-status", "state-list", "vclt-list", "evidence-list", "review-list", "run-choice"];
  const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode()])) as Record<string, FakeNode>;
  const buttons = ["repositories", "goal", "state", "runs", "evidence", "run", "review"].map(action => new FakeNode({ "data-action": action }));
  const messages: Array<Record<string, unknown>> = [];
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const parent = { postMessage(message: Record<string, unknown>): void { messages.push(message); } };
  const window = {
    parent,
    openai: {
      callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        calls.push({ name, args });
        return Promise.resolve({ structuredContent: { repositories: [{ repository_alias: "planloop", display_name: "PlanLoop", status: "ACTIVE" }] } });
      },
    },
    addEventListener(): void {},
  };
  const document = {
    getElementById(id: string): FakeNode | undefined { return nodes[id]; },
    createElement(): FakeNode { return new FakeNode(); },
    querySelectorAll(selector: string): FakeNode[] { return selector === "button[data-action]" ? buttons : []; },
  };
  const inlineScript = PM_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
  assert.ok(inlineScript);
  vm.runInNewContext(inlineScript, { window, document });
  buttons.find(button => button.getAttribute("data-action") === "repositories")?.dispatch("click");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.name, "list_repositories");
  assert.equal(calls[0]?.args.source_scope, "LOCAL_ONLY");
  assert.equal(nodes["repo-choice"].value, "planloop");
  const before = nodes["repo-choice"].children.map(child => child.textContent).join(" ");
  const listenerMessages = messages.filter(message => message.method === "tools/call");
  assert.equal(listenerMessages.length, 0);
  assert.ok(before.includes("PlanLoop — planloop — ACTIVE"));
});

test("PM surface defaults to the exact PlanLoop alias and blocks semantic calls for foreign selection", () => {
  class FakeNode {
    textContent = "";
    className = "";
    value = "";
    children: FakeNode[] = [];
    private listeners: Record<string, (event: { target: FakeNode }) => void> = {};
    constructor(private readonly attributes: Record<string, string> = {}) {}
    addEventListener(type: string, callback: (event: { target: FakeNode }) => void): void { this.listeners[type] = callback; }
    getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
    dispatch(type: string): void { this.listeners[type]?.({ target: this }); }
    replaceChildren(...children: FakeNode[]): void { this.children = children; }
    append(...children: FakeNode[]): void { this.children.push(...children); }
  }
  const ids = ["notice", "repo-choice", "repo-status", "goal-state", "goal-status", "state-list", "evidence-list", "review-list", "run-choice"];
  const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode()])) as Record<string, FakeNode>;
  const buttons = ["repositories", "goal", "state", "runs", "evidence", "run", "review"].map(action => new FakeNode({ "data-action": action }));
  const messages: Array<Record<string, unknown>> = [];
  const parent = { postMessage(message: Record<string, unknown>): void { messages.push(message); } };
  const listeners: Record<string, (event: { source: unknown; data: unknown }) => void> = {};
  const window = {
    parent,
    addEventListener(type: string, callback: (event: { source: unknown; data: unknown }) => void): void { listeners[type] = callback; },
  };
  const document = {
    getElementById(id: string): FakeNode | undefined { return nodes[id]; },
    createElement(): FakeNode { return new FakeNode(); },
    querySelectorAll(selector: string): FakeNode[] { return selector === "button[data-action]" ? buttons : []; },
  };
  const inlineScript = PM_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
  assert.ok(inlineScript);
  vm.runInNewContext(inlineScript, { window, document });
  const send = (data: unknown): void => listeners.message?.({ source: parent, data });
  buttons.find(button => button.getAttribute("data-action") === "repositories")?.dispatch("click");
  const repositoryRequest = String(messages.at(-1)?.id);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { toolCallId: repositoryRequest, name: "list_repositories", result: { repositories: [
    { repository_alias: "foreign", display_name: "Foreign", status: "ACTIVE" },
    { repository_alias: "planloop", display_name: "PlanLoop", status: "ACTIVE" },
  ] } } });
  assert.equal(nodes["repo-choice"].value, "planloop");
  buttons.find(button => button.getAttribute("data-action") === "runs")?.dispatch("click");
  assert.equal(JSON.stringify(messages.at(-1)?.params), JSON.stringify({ name: "planloop_runs_list", arguments: { repository_alias: "planloop", limit: 10 } }));
  nodes["repo-choice"].value = "foreign";
  nodes["repo-choice"].dispatch("change");
  const before = messages.length;
  buttons.find(button => button.getAttribute("data-action") === "goal")?.dispatch("click");
  assert.equal(messages.length, before);
  assert.match(nodes["goal-state"].textContent, /NOT_PROVEN/);
});

test("Genesis action only opens the allowlisted HTTPS handoff on explicit click", async () => {
  class FakeNode {
    textContent = "";
    className = "";
    value = "";
    children: FakeNode[] = [];
    private listeners: Record<string, (event: { target: FakeNode }) => void> = {};
    constructor(private readonly attributes: Record<string, string> = {}) {}
    addEventListener(type: string, callback: (event: { target: FakeNode }) => void): void { this.listeners[type] = callback; }
    getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
    dispatch(type: string): void { this.listeners[type]?.({ target: this }); }
    replaceChildren(...children: FakeNode[]): void { this.children = children; }
    append(...children: FakeNode[]): void { this.children.push(...children); }
  }
  const ids = ["notice", "repo-choice", "repo-status", "goal-state", "goal-status", "state-list", "evidence-list", "review-list", "run-choice", "genesis-status"];
  const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode()])) as Record<string, FakeNode>;
  const buttons = ["repositories", "goal", "state", "runs", "evidence", "run", "review", "genesis"].map(action => new FakeNode({ "data-action": action }));
  const parent = { postMessage(): void {} };
  const handoffs: Array<{ href: string }> = [];
  const intent = { version: 1, kind: "planloop.genesis-admission-intent", goalRef: "goal-1" };
  const window = {
    parent,
    openai: {
      toolOutput: { genesisAdmissionIntent: intent },
      openExternal(input: { href: string }): void { handoffs.push(input); },
    },
    addEventListener(): void {},
  };
  const document = {
    getElementById(id: string): FakeNode | undefined { return nodes[id]; },
    createElement(): FakeNode { return new FakeNode(); },
    querySelectorAll(selector: string): FakeNode[] { return selector === "button[data-action]" ? buttons : []; },
  };
  const inlineScript = PM_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
  assert.ok(inlineScript);
  vm.runInNewContext(inlineScript, { window, document, TextEncoder, btoa });
  assert.equal(handoffs.length, 0);
  buttons.find(button => button.getAttribute("data-action") === "genesis")?.dispatch("click");
  assert.equal(handoffs.length, 1);
  assert.ok(handoffs[0]?.href.startsWith(`${PM_INTERACTIVE_SURFACE_GENESIS_HANDOFF_URL}#intent=`));
  assert.doesNotMatch(handoffs[0]?.href ?? "", /token|secret|privateKey|authorization/i);
  await Promise.resolve();
  assert.match(nodes["genesis-status"].textContent, /Handoff opened/);
});

test("Projects prototype restores widget state and supports safe add, selection, batch delete, and fullscreen", async () => {
  class FakeNode {
    textContent = "";
    className = "";
    value = "";
    type = "";
    checked = false;
    disabled = false;
    indeterminate = false;
    children: FakeNode[] = [];
    private listeners: Record<string, (event: { target: FakeNode; key?: string }) => void> = {};
    constructor(private readonly attributes: Record<string, string> = {}) {}
    addEventListener(type: string, callback: (event: { target: FakeNode; key?: string }) => void): void { this.listeners[type] = callback; }
    getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
    setAttribute(name: string, value: string): void { this.attributes[name] = value; }
    dispatch(type: string, extra: { key?: string } = {}): void { this.listeners[type]?.({ target: this, ...extra }); }
    replaceChildren(...children: FakeNode[]): void { this.children = children; }
    append(...children: FakeNode[]): void { this.children.push(...children); }
  }
  const ids = ["notice", "projects-list", "projects-selected-count", "projects-delete", "projects-select-all", "project-card-title", "projects-status"];
  const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode()])) as Record<string, FakeNode>;
  const buttons = ["projects-add", "projects-delete", "projects-fullscreen"].map(action => new FakeNode({ "data-action": action }));
  const parent = { postMessage(): void {} };
  const persisted: Array<Record<string, unknown>> = [];
  const displayModes: Array<Record<string, string>> = [];
  const window = {
    parent,
    openai: {
      widgetState: { projectsPrototypeCards: [{ id: "restored-1", title: "<b>Card</b>", createdAt: 1 }] },
      setWidgetState(next: Record<string, unknown>): void { persisted.push(next); },
      requestDisplayMode(mode: Record<string, string>): void { displayModes.push(mode); },
    },
    addEventListener(): void {},
  };
  const document = {
    getElementById(id: string): FakeNode | undefined { return nodes[id]; },
    createElement(): FakeNode { return new FakeNode(); },
    querySelectorAll(selector: string): FakeNode[] { return selector === "button[data-action]" ? buttons : []; },
  };
  const inlineScript = PM_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
  assert.ok(inlineScript);
  vm.runInNewContext(inlineScript, { window, document });
  assert.equal(nodes["projects-list"].children.length, 1);
  assert.equal(nodes["projects-list"].children[0]?.children[1]?.textContent, "<b>Card</b>");

  nodes["project-card-title"].value = "   ";
  buttons.find(button => button.getAttribute("data-action") === "projects-add")?.dispatch("click");
  assert.equal(nodes["projects-list"].children.length, 1);
  assert.match(nodes["projects-status"].textContent, /空白標題/);

  nodes["project-card-title"].value = "<img src=x onerror=alert(1)>";
  buttons.find(button => button.getAttribute("data-action") === "projects-add")?.dispatch("click");
  assert.equal(nodes["projects-list"].children.length, 2);
  assert.equal(nodes["projects-list"].children[1]?.children[1]?.textContent, "<img src=x onerror=alert(1)>");
  assert.equal(persisted.at(-1)?.projectsPrototypeCards instanceof Array, true);

  const firstCheckbox = nodes["projects-list"].children[0]?.children[0];
  assert.ok(firstCheckbox);
  firstCheckbox.checked = true;
  firstCheckbox.dispatch("change");
  assert.equal(nodes["projects-selected-count"].textContent, "已選 1 張");
  assert.equal(nodes["projects-delete"].disabled, false);
  nodes["projects-select-all"].checked = true;
  nodes["projects-select-all"].dispatch("change");
  assert.equal(nodes["projects-selected-count"].textContent, "已選 2 張");
  buttons.find(button => button.getAttribute("data-action") === "projects-delete")?.dispatch("click");
  assert.equal(nodes["projects-list"].children[0]?.textContent, "目前沒有 Card。");
  assert.equal(nodes["projects-selected-count"].textContent, "已選 0 張");
  assert.equal(nodes["projects-delete"].disabled, true);

  buttons.find(button => button.getAttribute("data-action") === "projects-fullscreen")?.dispatch("click");
  await Promise.resolve();
  assert.equal(JSON.stringify(displayModes), JSON.stringify([{ mode: "fullscreen" }]));
});
