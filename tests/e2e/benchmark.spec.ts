import { expect, test, chromium, type CDPSession } from "@playwright/test";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  BENCHMARK_CONDITIONS,
  type BenchmarkCondition,
  seededBenchmarkBlocks,
} from "../../src/benchmark/evidenceSchema.js";
import {
  createMainWorldInstrumentationInitScript,
  summarizeEventTiming,
  type EventTimingLike,
} from "../../src/benchmark/mainWorldInstrumentation.js";
import { classifyGate2Benchmark } from "../../src/benchmark/resultClassifier.js";
import { extractPlanloopTraceMetrics, type TraceEventLike } from "../../src/benchmark/traceMetrics.js";

type TraceEvent = TraceEventLike & { ts?: number; args?: { data?: { name?: string } } };

interface TrialEvidence {
  trialId: string;
  blockId: number;
  measured: boolean;
  condition: BenchmarkCondition;
  orderInBlock: number;
  valid: boolean;
  invalidReasons: string[];
  longTaskTotalDurationMs: number;
  longTaskCount: number;
  interactionP95Ms: number | null;
  styleLayoutPaintMs: number;
  restoreScrollDeltaPx: number | null;
  collapsedCount: number | null;
  extensionMetrics: ReturnType<typeof extractPlanloopTraceMetrics> | "NOT_APPLICABLE";
}

test.skip(process.env.PLANLOOP_BENCHMARK !== "1", "formal benchmark runs only through npm run benchmark");

function p95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? null;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] ?? 0 : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

async function finishTrace(cdp: CDPSession, tracePath: string): Promise<TraceEvent[]> {
  const completed = new Promise<{ stream: string }>(resolve => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.end");
  const { stream } = await completed;
  let raw = "";
  for (;;) {
    const chunk = await cdp.send("IO.read", { handle: stream });
    raw += chunk.data;
    if (chunk.eof) break;
  }
  await cdp.send("IO.close", { handle: stream });
  await fs.writeFile(tracePath, raw);
  return (JSON.parse(raw).traceEvents ?? []) as TraceEvent[];
}

function traceTotal(events: readonly TraceEvent[], names: readonly string[]): number {
  return events
    .filter(event => event.ph === "X" && typeof event.dur === "number" && event.name && names.includes(event.name))
    .reduce((total, event) => total + (event.dur ?? 0) / 1000, 0);
}

function fixtureHash(contents: string): string {
  return createHash("sha256").update(contents).digest("hex");
}

async function trial({
  runRoot,
  fixture,
  blockId,
  measured,
  condition,
  orderInBlock,
}: {
  runRoot: string;
  fixture: string;
  blockId: number;
  measured: boolean;
  condition: BenchmarkCondition;
  orderInBlock: number;
}): Promise<TrialEvidence> {
  const trialId = `${condition}-b${blockId}`;
  const invalidReasons: string[] = [];
  const userData = path.resolve("test-results", `benchmark-${trialId}-${Date.now()}`);
  const extensionPath = condition === "native_control" ? null : path.resolve(runRoot, "builds", condition);
  const context = await chromium.launchPersistentContext(userData, {
    channel: "chromium",
    headless: false,
    viewport: { width: 1440, height: 900 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: extensionPath ? [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, "--no-first-run", "--no-default-browser-check"] : ["--no-first-run", "--no-default-browser-check"],
  });
  const page = context.pages()[0] ?? await context.newPage();
  await page.addInitScript(createMainWorldInstrumentationInitScript());
  await page.route("https://chatgpt.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: fixture }));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing", transferMode: "ReturnAsStream" });
  await page.goto(`https://chatgpt.com/__planloop_fixture__/long-300plus?trial=${trialId}`);
  if (extensionPath) await page.locator("[data-planloop-companion-marker]").waitFor({ state: "attached", timeout: 5_000 });

  const collapsedCount = extensionPath ? await page.locator('[data-planloop-companion-collapsed-v1="true"]').count() : null;
  await page.locator("textarea").focus();
  for (let index = 0; index < 24; index += 1) {
    await page.keyboard.press(String.fromCharCode(65 + (index % 26)));
    await page.waitForTimeout(20);
  }
  for (let index = 0; index < 4; index += 1) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(20);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(20);
  }

  let restoreScrollDeltaPx: number | null = null;
  if (extensionPath) {
    const before = await page.evaluate(() => window.scrollY);
    const button = page.getByRole("button", { name: "恢復全部" });
    if (await button.count()) {
      await button.click();
      await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
      const after = await page.evaluate(() => window.scrollY);
      restoreScrollDeltaPx = Math.abs(after - before);
    }
  }

  const mainWorld = await page.evaluate(() => (window as Window & {
    __planloopMainWorldMetrics?: () => { eventTimingEntries: EventTimingLike[]; longTasks: { duration: number }[] };
  }).__planloopMainWorldMetrics?.() ?? { eventTimingEntries: [], longTasks: [] });
  const eventTiming = summarizeEventTiming(mainWorld.eventTimingEntries);
  if (eventTiming.result === "BLOCKED") invalidReasons.push(eventTiming.blockedSubtype ?? "BLOCKED_EVENT_TIMING_SAMPLE_INCOMPLETE");

  const tracePath = path.join(runRoot, "traces", `${trialId}.json`);
  const events = await finishTrace(cdp, tracePath);
  await context.close();

  return {
    trialId,
    blockId,
    measured,
    condition,
    orderInBlock,
    valid: invalidReasons.length === 0,
    invalidReasons,
    longTaskTotalDurationMs: mainWorld.longTasks.reduce((sum, entry) => sum + entry.duration, 0),
    longTaskCount: mainWorld.longTasks.length,
    interactionP95Ms: eventTiming.p95Ms,
    styleLayoutPaintMs: traceTotal(events, ["RecalculateStyles", "UpdateLayoutTree", "Layout", "Paint"]),
    restoreScrollDeltaPx,
    collapsedCount,
    extensionMetrics: condition === "native_control" ? "NOT_APPLICABLE" : extractPlanloopTraceMetrics(events),
  };
}

test("formal Gate 2 synthetic benchmark evidence", async () => {
  test.setTimeout(20 * 60_000);
  const runId = process.env.PLANLOOP_BENCHMARK_RUN_ID;
  if (!runId) throw Error("PLANLOOP_BENCHMARK_RUN_ID is required");
  const runRoot = path.resolve("benchmark-results", runId);
  await fs.mkdir(path.join(runRoot, "traces"), { recursive: true });
  const fixture = await fs.readFile(path.resolve("tests/fixtures/chatgpt/long-300plus.html"), "utf8");
  const trials: TrialEvidence[] = [];

  for (const block of seededBenchmarkBlocks()) {
    for (const [orderInBlock, condition] of block.order.entries()) {
      const evidence = await trial({ runRoot, fixture, blockId: block.blockId, measured: block.measured, condition, orderInBlock });
      trials.push(evidence);
      await fs.writeFile(path.join(runRoot, "raw-trials.json"), `${JSON.stringify(trials, null, 2)}\n`);
    }
  }

  const measured = trials.filter(item => item.measured);
  const invalid = measured.filter(item => !item.valid);
  const control = measured.filter(item => item.condition === "native_control");
  const candidate = measured.filter(item => item.condition === "retained_40");
  const controlLongMedian = median(control.map(item => item.longTaskTotalDurationMs));
  const retainedLongMedian = median(candidate.map(item => item.longTaskTotalDurationMs));
  const controlInteractionP95 = median(control.map(item => item.interactionP95Ms ?? Number.NaN).filter(Number.isFinite));
  const retainedInteractionP95 = median(candidate.map(item => item.interactionP95Ms ?? Number.NaN).filter(Number.isFinite));
  const longTaskImprovementPercent = controlLongMedian === 0 ? 0 : (controlLongMedian - retainedLongMedian) / controlLongMedian * 100;
  const interactionP95ImprovementPercent = controlInteractionP95 === 0 ? 0 : (controlInteractionP95 - retainedInteractionP95) / controlInteractionP95 * 100;
  const positiveBlocks = candidate.filter(item => {
    const paired = control.find(controlTrial => controlTrial.blockId === item.blockId);
    if (!paired || item.interactionP95Ms === null || paired.interactionP95Ms === null) return false;
    return paired.longTaskTotalDurationMs - item.longTaskTotalDurationMs > 5
      || paired.interactionP95Ms - item.interactionP95Ms > 2;
  }).length;
  const blockedReasons = [
    ...new Set(invalid.flatMap(item => item.invalidReasons)),
    ...(controlLongMedian === 0 ? ["BLOCKED_FIXTURE_NOT_STRESSFUL_ENOUGH"] : []),
  ];
  const classification = classifyGate2Benchmark({
    safetyContract: "pass",
    restoreContract: "pass",
    measurableImprovement: longTaskImprovementPercent >= 5 || interactionP95ImprovementPercent >= 5,
    longTaskImprovementPercent,
    interactionP95ImprovementPercent,
    positiveBlocks,
    totalBlocks: 10,
    regressions: [],
    blockedReasons,
  });
  const summary = {
    schemaVersion: "PLANLOOP_COMPANION_GATE2_BENCHMARK_EVIDENCE_V1",
    runId,
    fixtureSha256: fixtureHash(fixture),
    conditions: BENCHMARK_CONDITIONS,
    trialCounts: { total: trials.length, measured: measured.length, invalidMeasured: invalid.length },
    primaryComparison: { baseline: "native_control", candidate: "retained_40" },
    metrics: {
      controlLongMedian,
      retainedLongMedian,
      controlInteractionP95,
      retainedInteractionP95,
      longTaskImprovementPercent,
      interactionP95ImprovementPercent,
      positiveBlocks,
    },
    classification,
  };
  await fs.writeFile(path.join(runRoot, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  expect(measured).toHaveLength(40);
  expect(classification.result).not.toBe("BLOCKED");
});
