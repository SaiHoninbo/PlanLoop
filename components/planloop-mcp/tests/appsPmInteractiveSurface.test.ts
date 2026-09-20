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
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Goal Progress Dashboard/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Formal MCP lane \(8888\)/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Legacy diagnostic lane \(8787\)/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /Runtime fallback/);
  assert.match(PM_INTERACTIVE_SURFACE_HTML, /criteriaProgress/);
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
  const ids = ["notice", "repo-choice", "repo-status", "goal-state", "goal-status", "state-list", "progress-status-badge", "progress-percent", "progress-count", "progress-meter-fill", "progress-local", "progress-live", "progress-delivery", "progress-checkpoint", "progress-next-path", "progress-material-gate", "progress-git-custody", "progress-verifier", "progress-runtime", "progress-formal-classification", "progress-legacy-classification", "progress-runtime-fallback", "progress-verified-gates", "progress-reality-state", "progress-reality-next-action", "progress-reality-blockers", "progress-reality-can-grant-execution", "progress-status", "vclt-list", "evidence-list", "review-list", "run-choice"];
  const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode()])) as Record<string, FakeNode>;
  const buttons = ["repositories", "context", "goal", "state", "runs", "evidence", "run", "review"].map(action => new FakeNode({ "data-action": action }));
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
  // Tool-input and an unbound result cannot admit repository state.
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { name: "list_repositories" } });
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { tool: "list_repositories", repositories: [{ repository_alias: "planloop", display_name: "PlanLoop", status: "ACTIVE" }] } } });
  assert.equal(nodes["repo-choice"].children.length, 0);
  buttons.find(button => button.getAttribute("data-action") === "repositories")?.dispatch("click");
  const repositoryCall = messages.at(-1);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: repositoryCall?.id }, result: { structuredContent: { tool: "list_repositories", repositories: [{ repository_alias: "planloop", display_name: "PlanLoop", status: "ACTIVE" }] } } } });
  assert.match(nodes["repo-choice"].children[0]?.textContent ?? "", /PlanLoop — planloop — ACTIVE/);
  assert.equal(nodes["repo-choice"].value, "planloop");
  buttons.find(button => button.getAttribute("data-action") === "context")?.dispatch("click");
  const contextCall = messages.at(-1);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: contextCall?.id }, result: { structuredContent: { tool: "planloop_context_get", data: { engineering_goal_state_delivery: {
    kind: "planloop.engineering-goal-state-delivery",
    criteriaProgress: {
      status: "IN_PROGRESS", completed: 1, total: 2, percent: 50,
      stages: {
        LOCAL: { status: "PASS", completed: 1, total: 1, percent: 100 },
        LIVE: { status: "IN_PROGRESS", completed: 0, total: 1, percent: 0 },
        DELIVERY: { status: "N/A", completed: null, total: null, percent: null },
      },
    },
    currentCheckpoint: "EXECUTION",
    nextExecutionPath: "CONTINUE_ALLOWED",
    materialGate: "NOT_PROVEN",
    gitCustody: "NOT_PROVEN",
    verifierState: "PROVEN",
    runtimeReadiness: "NOT_PROVEN",
    runtimeSelection: {
      formal: { classification: "NOT_PROVEN", formalEligible: false, fallbackAllowed: false },
      legacyDiagnostic: { classification: "LEGACY_DIAGNOSTIC", formalEligible: false, fallbackAllowed: false },
      fallbackAllowed: false,
    },
    verifiedGateCount: null,
    engineeringRealityGovernance: {
      state: "PARTIAL",
      nextAction: "PM_DECISION_REQUIRED",
      blockers: ["CLAIM_EVIDENCE_NOT_PROVEN"],
      projectionAuthority: { canGrantExecution: false },
    },
  } } } } } });
  assert.equal(nodes["progress-status-badge"].textContent, "IN_PROGRESS");
  assert.equal(nodes["progress-percent"].textContent, "50%");
  assert.equal(nodes["progress-count"].textContent, "1/2 applicable criteria");
  assert.match(nodes["progress-local"].textContent, /PASS · 100% · 1\/1/);
  assert.match(nodes["progress-live"].textContent, /IN_PROGRESS · 0% · 0\/1/);
  assert.match(nodes["progress-delivery"].textContent, /N\/A · percent withheld/);
  assert.equal(nodes["progress-formal-classification"].textContent, "NOT_PROVEN");
  assert.equal(nodes["progress-legacy-classification"].textContent, "LEGACY_DIAGNOSTIC");
  assert.equal(nodes["progress-runtime-fallback"].textContent, "FORBIDDEN");
  assert.equal(nodes["progress-material-gate"].textContent, "NOT_PROVEN");
  assert.equal(nodes["progress-checkpoint"].textContent, "EXECUTION");
  assert.equal(nodes["progress-reality-state"].textContent, "PARTIAL");
  assert.equal(nodes["progress-reality-next-action"].textContent, "PM_DECISION_REQUIRED");
  assert.equal(nodes["progress-reality-blockers"].textContent, "CLAIM_EVIDENCE_NOT_PROVEN");
  assert.equal(nodes["progress-reality-can-grant-execution"].textContent, "false");
  buttons.find(button => button.getAttribute("data-action") === "goal")?.dispatch("click");
  assert.equal(JSON.stringify(messages.at(-1)?.params), JSON.stringify({ name: "planloop_goal_state_get", arguments: { repository_alias: "planloop" } }));
  const goalCall = messages.at(-1);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { name: "vclt_readback", structuredContent: { data: { vclt: { contractVersion: "VCLT_V1", totalMs: 1 } } } } });
  assert.equal(nodes["vclt-list"].children.length, 0);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: goalCall?.id }, result: { structuredContent: { tool: "planloop_goal_state_get", data: { state: "NOT_MATERIALIZED", authority: "NOT_PROVEN", goal_id: null, vclt: { contractVersion: "VCLT_V1", totalMs: null, totalClassification: "UNAVAILABLE", totalProvenance: "UNAVAILABLE", largestBottleneck: { stage: "CLOSEOUT_TRANSITION", durationMs: 2000, sharePercent: 66.67 }, avoidableLatencyMs: 60000, avoidableLatencyClassification: "DERIVED", evidenceFreshness: { status: "FRESH" }, stages: [{ stage: "EXECUTION", durationMs: 2000, classification: "DERIVED" }] } } } } } });
  const vcltText = nodes["vclt-list"].children.map(child => child.children[1]?.textContent ?? "").join(" ");
  assert.match(vcltText, /UNAVAILABLE|2s|FRESH/);
  assert.doesNotMatch(vcltText, /66\.67%|1m/);
  const fullStage = (stage: string, minute: number) => ({ stage, startedAt: `2026-09-07T00:${String(minute).padStart(2, "0")}:00.000Z`, completedAt: `2026-09-07T00:${String(minute + 1).padStart(2, "0")}:00.000Z`, durationMs: 60000, classification: "DERIVED" });
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { name: "vclt_readback", structuredContent: { data: { vclt: { contractVersion: "VCLT_V1", goalStartedAt: "2026-09-07T00:00:00.000Z", verifiedCapabilityAt: "2026-09-07T00:07:00.000Z", totalMs: 420000, totalClassification: "DERIVED", totalProvenance: "PROVEN", largestBottleneck: { stage: "CLOSEOUT_TRANSITION", durationMs: 360000, sharePercent: 85.71 }, avoidableLatencyMs: 60000, avoidableLatencyClassification: "DERIVED", evidenceFreshness: { status: "FRESH" }, unavailableStages: [], stages: [fullStage("ADMISSION_CONTEXT", 0), fullStage("EXECUTION", 1), fullStage("TEST_BUILD", 2), fullStage("REPAIR", 3), fullStage("INDEPENDENT_VERIFICATION", 4), fullStage("PM_ACCEPTANCE", 6), fullStage("CLOSEOUT_TRANSITION", 7)] } } } } });
  const correctedVcltText = nodes["vclt-list"].children.map(child => child.children[1]?.textContent ?? "").join(" ");
  assert.match(correctedVcltText, /lifecycle coverage incomplete|UNAVAILABLE/);
  assert.doesNotMatch(correctedVcltText, /85\.71%/);
  assert.match(nodes["state-list"].children[0]?.children[1]?.textContent ?? "", /NOT_MATERIALIZED/);
  buttons.find(button => button.getAttribute("data-action") === "state")?.dispatch("click");
  const stateCall = messages.at(-1);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: stateCall?.id }, result: { structuredContent: { tool: "planloop_project_state_get", data: { state: "PROVEN", run_count: 1, latest_run_id: "run-1", authority: "NOT_PROVEN" } } } } });
  assert.match(nodes["state-list"].children.map(child => child.children[1]?.textContent ?? "").join(" "), /PROVEN/);
  buttons.find(button => button.getAttribute("data-action") === "runs")?.dispatch("click");
  const runsCall = messages.at(-1);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: runsCall?.id }, result: { structuredContent: { tool: "planloop_runs_list", data: { runs: [{ run_id: "run-1", status: "PROVEN" }] } } } } });
  assert.ok(nodes["evidence-list"].children.length > 0);
  assert.match(nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /run-1/);
  buttons.find(button => button.getAttribute("data-action") === "runs")?.dispatch("click");
  const secondRunsCall = messages.at(-1);
  send({ jsonrpc: "2.0", id: secondRunsCall?.id, result: { structuredContent: { tool: "planloop_runs_list", data: { runs: [{ run_id: "run-2", status: "PROVEN" }] } } } });
  assert.match(nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /run-2/);
  buttons.find(button => button.getAttribute("data-action") === "evidence")?.dispatch("click");
  const evidenceCall = messages.at(-1);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: evidenceCall?.id }, result: { structuredContent: { tool: "planloop_implementation_gap_get", data: { chain: [{ stage: "tests", state: "PROVEN", message: "prefix \/Users\/boss\/secret" }] } } } } });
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
  const repositoryCall = messages.at(-1);
  send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: repositoryCall?.id }, result: { structuredContent: { tool: "list_repositories", repositories: [
    { repository_alias: "foreign", display_name: "Foreign", status: "ACTIVE" },
    { repository_alias: "planloop", display_name: "PlanLoop", status: "ACTIVE" },
  ] } } } });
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

test("PM exact binding hostile matrix remains fail-closed", async () => {
  class FakeNode {
    textContent = "";
    className = "";
    value = "";
    children: FakeNode[] = [];
    disabled = false;
    checked = false;
    indeterminate = false;
    private listeners: Record<string, (event: { target: FakeNode; key?: string }) => void> = {};
    constructor(private readonly attrs: Record<string, string> = {}) {}
    addEventListener(type: string, callback: (event: { target: FakeNode; key?: string }) => void): void { this.listeners[type] = callback; }
    getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
    setAttribute(name: string, value: string): void { this.attrs[name] = value; }
    dispatch(type: string, extra: { key?: string } = {}): void { this.listeners[type]?.({ target: this, ...extra }); }
    replaceChildren(...children: FakeNode[]): void { this.children = children; }
    append(...children: FakeNode[]): void { this.children.push(...children); }
  }
  const ids = ["notice", "repo-choice", "repo-status", "goal-state", "goal-status", "state-list", "vclt-list", "evidence-list", "review-list", "run-choice", "projects-list", "projects-selected-count", "projects-delete", "projects-select-all", "project-card-title", "projects-status"];
  const actions = ["repositories", "context", "goal", "state", "runs", "evidence", "run", "review", "projects-add", "projects-delete", "projects-fullscreen"];
  const boot = (callTool?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) => {
    const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode()])) as Record<string, FakeNode>;
    const buttons = actions.map(action => new FakeNode({ "data-action": action }));
    const messages: Array<Record<string, unknown>> = [];
    const parent = { postMessage(message: Record<string, unknown>): void { messages.push(message); } };
    const listeners: Record<string, (event: { source: unknown; data: unknown }) => void> = {};
    const timers: Array<() => void> = [];
    const window = { parent, ...(callTool ? { openai: { callTool } } : {}), addEventListener(type: string, callback: (event: { source: unknown; data: unknown }) => void): void { listeners[type] = callback; } };
    const document = { getElementById(id: string): FakeNode | undefined { return nodes[id]; }, createElement(): FakeNode { return new FakeNode(); }, querySelectorAll(selector: string): FakeNode[] { return selector === "button[data-action]" ? buttons : []; } };
    const inlineScript = PM_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
    assert.ok(inlineScript);
    vm.runInNewContext(inlineScript, { window, document, Promise, setTimeout(callback: () => void): (() => void) { timers.push(callback); return callback; }, clearTimeout(): void {} });
    const send = (data: unknown): void => listeners.message?.({ source: parent, data });
    const button = (action: string): FakeNode => buttons.find(item => item.getAttribute("data-action") === action)!;
    const id = (): string => String(messages.at(-1)?.id ?? "");
    const result = (tool: string, data: Record<string, unknown> = {}): Record<string, unknown> => ({ structuredContent: { tool, data } });
    const notify = (requestId: string, payload: Record<string, unknown>): void => send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId }, result: payload } });
    return { nodes, messages, send, button, id, result, notify, timers };
  };
  const surface = boot();
  const start = (action: string): string => { surface.button(action).dispatch("click"); return surface.id(); };
  // 1–2: same-tool run/review requests bind correctly under reverse order.
  const runs = start("runs");
  surface.notify(runs, surface.result("planloop_runs_list", { runs: [{ run_id: "run-A" }, { run_id: "run-B" }] }));
  const runA = start("run");
  surface.nodes["run-choice"].value = "run-B"; surface.nodes["run-choice"].dispatch("change");
  const runB = start("run");
  surface.notify(runB, surface.result("planloop_run_get", { run_id: "run-B" }));
  assert.match(surface.nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /run-B/);
  surface.notify(runA, surface.result("planloop_run_get", { run_id: "run-A" }));
  assert.match(surface.nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /run-A/);
  const reviewB = start("review");
  surface.nodes["run-choice"].value = "run-A"; surface.nodes["run-choice"].dispatch("change");
  const reviewA = start("review");
  surface.notify(reviewA, surface.result("planloop_review_packet_get", { run_id: "run-A" }));
  surface.notify(reviewB, surface.result("planloop_review_packet_get", { run_id: "run-B" }));
  assert.match(surface.nodes["review-list"].children[0]?.children[1]?.textContent ?? "", /run-B/);
  // 3–5: run/review self-identity and tool self-identity mismatches fail closed.
  surface.nodes["run-choice"].value = "run-A"; surface.nodes["run-choice"].dispatch("change");
  const badRun = start("run"); surface.notify(badRun, surface.result("planloop_run_get", { run_id: "run-B" })); assert.match(surface.nodes.notice.textContent, /MISMATCHED/);
  const badReview = start("review"); surface.notify(badReview, surface.result("planloop_review_packet_get", { run_id: "run-B" })); assert.match(surface.nodes.notice.textContent, /MISMATCHED/);
  const badTool = start("runs"); surface.notify(badTool, surface.result("planloop_project_state_get", { state: "PROVEN" })); assert.match(surface.nodes.notice.textContent, /MISMATCHED/);
  // 6–8: unknown, missing, and tool-input-only results are unbound.
  surface.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { _meta: { requestId: "unknown" }, result: surface.result("planloop_runs_list") } }); assert.match(surface.nodes.notice.textContent, /UNBOUND/);
  surface.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { result: surface.result("planloop_runs_list") } }); assert.match(surface.nodes.notice.textContent, /UNBOUND/);
  surface.send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { name: "planloop_runs_list" } }); surface.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { name: "planloop_runs_list", result: surface.result("planloop_runs_list") } }); assert.match(surface.nodes.notice.textContent, /UNBOUND/);
  // 9–11: valid, duplicate, and conflicting duplicate results.
  const valid = start("runs"); surface.notify(valid, surface.result("planloop_runs_list", { runs: [{ run_id: "valid" }] })); const evidence = surface.nodes["evidence-list"].children[0]?.children[1]?.textContent;
  surface.notify(valid, surface.result("planloop_runs_list", { runs: [{ run_id: "valid" }] })); assert.match(surface.nodes.notice.textContent, /STALE/);
  surface.notify(valid, surface.result("planloop_runs_list", { runs: [{ run_id: "conflict" }] })); assert.match(surface.nodes.notice.textContent, /STALE/); assert.equal(surface.nodes["evidence-list"].children[0]?.children[1]?.textContent, evidence);
  // 12–13: timeout and late timeout result.
  const timeout = start("runs"); surface.timers.at(-1)?.(); assert.match(surface.nodes.notice.textContent, /TIMEOUT/); surface.notify(timeout, surface.result("planloop_runs_list")); assert.match(surface.nodes.notice.textContent, /STALE/);
  // 14–15: teardown cancellation and late cancellation result.
  const cancelled = start("runs"); surface.send({ jsonrpc: "2.0", id: "teardown", method: "ui/resource-teardown" }); surface.notify(cancelled, surface.result("planloop_runs_list")); assert.match(surface.nodes.notice.textContent, /STALE/);
  // 16–17: direct JSON-RPC success/error use message.id.
  const directSuccess = start("runs"); surface.send({ jsonrpc: "2.0", id: directSuccess, result: surface.result("planloop_runs_list", { runs: [{ run_id: "direct" }] }) }); assert.match(surface.nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /direct/);
  const directError = start("runs"); surface.send({ jsonrpc: "2.0", id: directError, error: { code: "HOST_ERROR", message: "failed" } }); assert.match(surface.nodes.notice.textContent, /ERROR/);
  // 18–19: window.openai success/rejection retain synthetic IDs.
  const openai = boot(() => Promise.resolve({ structuredContent: { tool: "planloop_runs_list", data: { runs: [{ run_id: "openai" }] } } })); openai.button("runs").dispatch("click"); await Promise.resolve(); await Promise.resolve(); assert.match(openai.nodes["evidence-list"].children[0]?.children[1]?.textContent ?? "", /openai/);
  const rejected = boot(() => Promise.reject(new Error("rejected"))); rejected.button("runs").dispatch("click"); await Promise.resolve(); await Promise.resolve(); assert.match(rejected.nodes.notice.textContent, /ERROR/);
  // 20: cross-tool concurrency remains owned by each request.
  const goal = start("goal"); const state = start("state"); surface.notify(state, surface.result("planloop_project_state_get", { state: "STATE" })); surface.notify(goal, surface.result("planloop_goal_state_get", { state: "GOAL" })); assert.match(surface.nodes["goal-state"].textContent, /GOAL/); assert.match(surface.nodes["state-list"].children[0]?.children[1]?.textContent ?? "", /STATE/);
  // 21–22: unbound VCLT and Delivery-shaped payloads cannot mutate evidence.
  const vclt = surface.nodes["vclt-list"].children.map(item => item.textContent).join(" "); surface.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { name: "vclt_readback", structuredContent: { data: { vclt: { contractVersion: "VCLT_V1", totalMs: 1 } } } } }); surface.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { name: "delivery_readback", structuredContent: { data: { delivery: { state: "COMPLETE" } } } } }); assert.equal(surface.nodes["vclt-list"].children.map(item => item.textContent).join(" "), vclt);
});
