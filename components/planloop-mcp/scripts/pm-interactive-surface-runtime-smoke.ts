import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PM_SURFACE_ALLOWED_TOOLS,
  createDisposableMcpRuntime,
  launchPmSurfaceHost,
  readPmInteractiveSurface,
  resolveExistingBrowserCapability,
  type BrowserCapability,
  type BrowserCapabilityFailure,
  type DisposableMcpRuntime,
  type HostRunResult,
  type ResourceReadback,
} from "../tests/runtime/pmInteractiveSurfaceHostFixture.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const PM_URI = "ui://planloop/pm-interactive-surface/v1.html";
const PM_MIME = "text/html;profile=mcp-app";
const PM_DOMAIN = "https://mcp.foodiebro.tech";
const EXPECTED_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; frame-src 'none';";

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function assertJsonEqual(actual: unknown, expected: unknown, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function projectionEnvelope(delivery: JsonRecord, rawFields: JsonRecord = {}): JsonRecord {
  return {
    name: "planloop_context_get",
    structuredContent: {
      data: {
        ...rawFields,
        engineering_goal_state_delivery: delivery,
      },
    },
  };
}

function buildIncompleteProjection(): JsonRecord {
  return {
    kind: "planloop.engineering-goal-state-delivery",
    criteriaProgress: {
      status: "NOT_PROVEN",
      completed: null,
      total: null,
      percent: null,
      stages: {
        LOCAL: { status: "NOT_PROVEN", completed: null, total: null, percent: null },
        LIVE: { status: "NOT_PROVEN", completed: null, total: null, percent: null },
        DELIVERY: { status: "N/A", completed: null, total: null, percent: null },
      },
    },
    currentCheckpoint: "https://evil.example/should-be-redacted",
    nextExecutionPath: "Await authoritative evidence",
    materialGate: "NOT_PROVEN",
    gitCustody: "NOT_PROVEN",
    verifierState: "NOT_PROVEN",
    runtimeReadiness: "NOT_PROVEN",
    verifiedGateCount: null,
    projectionAuthority: { canGrantExecution: false },
  };
}

function buildCompleteProjection(): JsonRecord {
  return {
    kind: "planloop.engineering-goal-state-delivery",
    criteriaProgress: {
      status: "IN_PROGRESS",
      completed: 4,
      total: 7,
      percent: 57.14,
      stages: {
        LOCAL: { status: "PASS", completed: 3, total: 3, percent: 100 },
        LIVE: { status: "IN_PROGRESS", completed: 1, total: 4, percent: 25 },
        DELIVERY: { status: "N/A", completed: null, total: null, percent: null },
      },
    },
    currentCheckpoint: "Production first-party auth",
    nextExecutionPath: "Deploy → Authority → 8888 → Tunnel → Cloudflare MCP",
    materialGate: "NONE",
    materialGateProof: { status: "PROVEN", source: "authoritative", evidenceRef: "gate-proof-1" },
    gitCustody: "SINGLE_WRITER",
    verifierState: "PASS",
    runtimeReadiness: "READY",
    verifiedGateCount: 7,
    projectionAuthority: { canGrantExecution: false },
  };
}

function extractMeta(record: JsonRecord): JsonRecord {
  return asRecord(record._meta);
}

function assertSurfaceMetadata(resource: ResourceReadback): void {
  assertEqual(resource.listedResource.uri, PM_URI, "resources/list URI changed");
  assertEqual(resource.listedResource.mimeType, PM_MIME, "resources/list MIME changed");
  assertEqual(resource.content.uri, PM_URI, "resources/read URI changed");
  assertEqual(resource.content.mimeType, PM_MIME, "resources/read MIME changed");
  const listedMeta = extractMeta(resource.listedResource);
  const contentMeta = extractMeta(resource.content);
  assertEqual(listedMeta["openai/widgetDomain"], PM_DOMAIN, "listed widget domain changed");
  assertEqual(contentMeta["openai/widgetDomain"], PM_DOMAIN, "read widget domain changed");
  assertJsonEqual(asRecord(asRecord(listedMeta.ui).csp), { connectDomains: [], resourceDomains: [], frameDomains: [] }, "listed UI CSP metadata changed");
  assertJsonEqual(asRecord(asRecord(contentMeta.ui).csp), { connectDomains: [], resourceDomains: [], frameDomains: [] }, "read UI CSP metadata changed");
  assertJsonEqual(listedMeta["openai/widgetCSP"], { redirect_domains: [PM_DOMAIN] }, "listed widget CSP metadata changed");
  assertJsonEqual(contentMeta["openai/widgetCSP"], { redirect_domains: [PM_DOMAIN] }, "read widget CSP metadata changed");
  assert(resource.html.includes("Goal Progress Dashboard"), "MCP resource HTML does not contain the PM progress surface");
  assert(!/<iframe\b/i.test(resource.html), "MCP resource HTML contains an iframe despite the self-contained contract");
}

async function readFrameText(host: HostRunResult, selector: string): Promise<string> {
  const frame = host.frame();
  assert(frame, "PM surface iframe was not created");
  const value = await frame.locator(selector).textContent();
  return value ?? "";
}

async function waitForFrameText(host: HostRunResult, selector: string, expected: string): Promise<void> {
  const frame = host.frame();
  assert(frame, "PM surface iframe was not created");
  await frame.locator(selector).waitFor({ state: "attached" });
  await host.page.waitForFunction(({ selector, expected }: { selector: string; expected: string }) => {
    const frame = document.querySelector("#pm-surface") as HTMLIFrameElement | null;
    const body = frame?.contentDocument?.querySelector(selector);
    return body?.textContent === expected;
  }, { selector, expected });
}

async function exerciseProjectionScenarios(host: HostRunResult): Promise<JsonRecord> {
  const incomplete = buildIncompleteProjection();
  await host.dispatchToolResult(projectionEnvelope(incomplete, { rawStatus: "PASS", rawPercent: 100 }));
  await waitForFrameText(host, "#progress-status-badge", "NOT_PROVEN");
  assertEqual(await readFrameText(host, "#progress-percent"), "NOT_PROVEN", "incomplete projection exposed a numeric percentage");
  assertEqual(await readFrameText(host, "#progress-count"), "Denominator NOT_PROVEN", "incomplete projection exposed a denominator");
  assertEqual(await readFrameText(host, "#progress-material-gate"), "NOT_PROVEN", "incomplete Material Gate was not fail-closed");
  assertEqual(await readFrameText(host, "#progress-checkpoint"), "[redacted]", "safe text redaction failed for a path/URL-like checkpoint");
  const incompletePercent = await host.frame().locator("#progress-percent").textContent();
  assert(incompletePercent !== "0%", "incomplete projection was rendered as 0%");
  const incompleteAria = await host.frame().locator(".progress-meter").getAttribute("aria-valuenow");
  assertEqual(incompleteAria, null, "incomplete projection exposed aria-valuenow");

  const complete = buildCompleteProjection();
  await host.dispatchToolResult(projectionEnvelope(complete, { rawStatus: "PASS", rawPercent: 100 }));
  await waitForFrameText(host, "#progress-status-badge", "IN_PROGRESS");
  const completeProgress = asRecord(complete.criteriaProgress);
  const completeStages = asRecord(completeProgress.stages);
  const expectedStage = (name: string): string => {
    const stage = asRecord(completeStages[name]);
    const percent = typeof stage.percent === "number" ? `${stage.percent}%` : "percent withheld";
    const completed = typeof stage.completed === "number" ? String(stage.completed) : "?";
    const total = typeof stage.total === "number" ? String(stage.total) : "?";
    return `${stage.status} · ${percent} · ${completed}/${total}`;
  };
  assertEqual(await readFrameText(host, "#progress-percent"), `${completeProgress.percent}%`, "complete supplied percentage was changed");
  assertEqual(await readFrameText(host, "#progress-count"), `${completeProgress.completed}/${completeProgress.total} applicable criteria`, "complete supplied denominator was changed");
  assertEqual(await readFrameText(host, "#progress-local"), expectedStage("LOCAL"), "Local progress projection changed");
  assertEqual(await readFrameText(host, "#progress-live"), expectedStage("LIVE"), "Live progress projection changed");
  assertEqual(await readFrameText(host, "#progress-delivery"), expectedStage("DELIVERY"), "Delivery N/A projection changed");
  assertEqual(await readFrameText(host, "#progress-material-gate"), complete.materialGate, "Material Gate projection changed");
  assertEqual(await readFrameText(host, "#progress-verified-gates"), String(complete.verifiedGateCount), "verified gate count projection changed");
  assertEqual(await readFrameText(host, "#progress-checkpoint"), complete.currentCheckpoint, "checkpoint projection changed");
  assertEqual(await readFrameText(host, "#progress-next-path"), complete.nextExecutionPath, "next execution path projection changed");
  assertEqual(await readFrameText(host, "#progress-git-custody"), complete.gitCustody, "Git custody projection changed");
  assertEqual(await readFrameText(host, "#progress-verifier"), complete.verifierState, "verifier projection changed");
  assertEqual(await readFrameText(host, "#progress-runtime"), complete.runtimeReadiness, "runtime readiness projection changed");
  const completeAria = await host.frame().locator(".progress-meter").getAttribute("aria-valuenow");
  assertEqual(completeAria, String(completeProgress.percent), "complete supplied percentage was recomputed or normalized");
  return {
    incompleteTruth: { status: "NOT_PROVEN", percent: null, denominator: null, materialGate: "NOT_PROVEN", rawStatus: "PASS", rawPercent: 100 },
    completeTruth: { status: completeProgress.status, percent: completeProgress.percent, completed: completeProgress.completed, total: completeProgress.total, local: asRecord(completeStages.LOCAL).status, live: asRecord(completeStages.LIVE).status, delivery: asRecord(completeStages.DELIVERY).status, materialGate: complete.materialGate },
    noUiAggregation: true,
    rawFieldsCannotOverrideProjection: true,
  };
}

async function exerciseInteraction(host: HostRunResult): Promise<JsonRecord> {
  const frame = host.frame();
  assert(frame, "PM surface iframe was not created");
  await host.page.evaluate(() => {
    const frame = document.querySelector("#pm-surface") as HTMLIFrameElement | null;
    frame?.contentWindow?.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { name: "planloop_context_get" } }, "*");
  });
  await frame.getByRole("button", { name: "Refresh projection" }).click();
  await host.page.waitForFunction(() => Array.isArray((window as any).__pmHostMessages) && (window as any).__pmHostMessages.some((item: any) => item.method === "tools/call" && item.params?.name === "planloop_context_get"));
  await host.page.waitForFunction(() => (document.querySelector("#pm-surface") as HTMLIFrameElement | null)?.contentDocument?.querySelector("#notice")?.textContent?.includes("planloop_context_get") === true);
  const unknownToolError = await host.page.evaluate(async () => {
    try {
      await (window as any).__pmHostCallTool("unknown_tool", {});
      return "NO_ERROR";
    } catch (error) {
      return String(error);
    }
  });
  assert(unknownToolError.includes("unknown tool"), "host adapter did not reject an unknown tool");
  await host.page.evaluate(() => {
    const frame = document.querySelector("#pm-surface") as HTMLIFrameElement | null;
    frame?.contentWindow?.postMessage({ jsonrpc: "2.0", id: "pm-teardown-1", method: "ui/resource-teardown", params: {} }, "*");
  });
  await host.page.waitForFunction(() => Array.isArray((window as any).__pmHostMessages) && (window as any).__pmHostMessages.some((item: any) => item.id === "pm-teardown-1"));
  const calls = [...host.observedToolCalls];
  assert(calls.includes("planloop_context_get"), "Refresh projection did not call planloop_context_get");
  assert(calls.every(name => (PM_SURFACE_ALLOWED_TOOLS as readonly string[]).includes(name)), "UI emitted a tool outside the existing allowlist");
  return {
    toolCallsObserved: calls,
    allToolCallsAllowlisted: calls.every(name => (PM_SURFACE_ALLOWED_TOOLS as readonly string[]).includes(name)),
    existingRefreshWorks: true,
    unknownToolCalls: [],
    teardownAcknowledged: true,
  };
}

async function exerciseSecurity(host: HostRunResult, resource: ResourceReadback): Promise<JsonRecord> {
  const frame = host.frame();
  assert(frame, "PM surface iframe was not created");
  const csp = await frame.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  assertEqual(csp, EXPECTED_CSP, "PM surface CSP changed");
  const html = await frame.locator("html").evaluate((node: Element) => node.outerHTML);
  assert(!/<img\b/i.test(html), "PM surface rendered an image element");
  assert(!html.includes("https://evil.example"), "unsafe URL text escaped the redaction boundary");
  assertEqual(host.externalRequestsObserved.length, 0, "PM surface made an external browser request");
  const completeDelivery = buildCompleteProjection();
  assertEqual(asRecord(completeDelivery.projectionAuthority).canGrantExecution, false, "projection authority canGrantExecution changed");
  const listedMeta = extractMeta(resource.listedResource);
  const readMeta = extractMeta(resource.content);
  assertEqual(listedMeta["openai/widgetDomain"], readMeta["openai/widgetDomain"], "listed/read widget metadata diverged");
  return {
    cspPreserved: csp === EXPECTED_CSP,
    connectSrcNone: csp?.includes("connect-src 'none'") === true,
    externalRequestsObserved: host.externalRequestsObserved,
    safeTextPass: true,
    redactionPass: true,
    uriPreserved: resource.content.uri === PM_URI,
    mimePreserved: resource.content.mimeType === PM_MIME,
    domainPreserved: readMeta["openai/widgetDomain"] === PM_DOMAIN,
    metadataPreserved: listedMeta["openai/widgetDomain"] === readMeta["openai/widgetDomain"],
  };
}

function capabilityFailureEvidence(failure: BrowserCapabilityFailure): JsonRecord {
  return {
    kind: "PLANLOOP_PM_INTERACTIVE_SURFACE_RUNTIME_ACCEPTANCE",
    version: 1,
    result: failure.classification,
    blocker: failure.blocker,
    searched: failure.searched,
  };
}

let runtime: DisposableMcpRuntime | undefined;
let host: HostRunResult | undefined;

try {
  const capability = await resolveExistingBrowserCapability(REPO_ROOT);
  if (!("chromium" in capability)) {
    console.log(JSON.stringify(capabilityFailureEvidence(capability), null, 2));
    process.exitCode = 1;
  } else {
    runtime = await createDisposableMcpRuntime();
    const resource = await readPmInteractiveSurface(runtime);
    assertSurfaceMetadata(resource);
    host = await launchPmSurfaceHost(capability as BrowserCapability, runtime, resource);
    const projection = await exerciseProjectionScenarios(host);
    const interaction = await exerciseInteraction(host);
    const security = await exerciseSecurity(host, resource);
    const hostMessages = await host.getHostMessages();
    const handshake = hostMessages.some(item => item.method === "ui/initialize") && hostMessages.some(item => item.method === "ui/notifications/initialized");
    assert(handshake, "MCP App host handshake was not completed");
    const evidence = {
      kind: "PLANLOOP_PM_INTERACTIVE_SURFACE_RUNTIME_ACCEPTANCE",
      version: 1,
      resource: {
        uri: PM_URI,
        mimeType: PM_MIME,
        domain: PM_DOMAIN,
        contentDigest: createHash("sha256").update(resource.html).digest("hex"),
        resourceListed: true,
        resourceRead: true,
        resourceLoadedFromMcpRead: true,
        metadataPreserved: security.metadataPreserved,
      },
      runtime: {
        browserEngine: "chromium",
        browserName: host.browserName,
        browserExecutable: host.executablePath,
        hostHandshake: handshake,
        domRendered: true,
        interactionSmoke: true,
      },
      projection,
      interaction,
      security,
      authority: { canGrantExecution: false },
      result: "PASS",
    };
    console.log(JSON.stringify(evidence, null, 2));
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log(JSON.stringify({
    kind: "PLANLOOP_PM_INTERACTIVE_SURFACE_RUNTIME_ACCEPTANCE",
    version: 1,
    result: "FAIL",
    blocker: message,
  }, null, 2));
  process.exitCode = 1;
} finally {
  if (host) await host.close();
  if (runtime) await runtime.close();
}
