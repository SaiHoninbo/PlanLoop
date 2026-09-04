import { expect, test, chromium, type CDPSession } from "@playwright/test";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  classifyMeasurementRelock,
  type MeasurementRelockPhaseGuardrail,
} from "../../src/benchmark/resultClassifier.js";

type MeasurementCondition = "extension_no_collapse_control" | "retained_40_current_strategy";
type MeasurementPhase =
  | "bootstrap"
  | "initial_collapse"
  | "steady_state_input"
  | "steady_state_scroll"
  | "restore"
  | "integrity_assertions";
type TraceEvent = {
  name?: string;
  ph?: string;
  ts?: number;
  dur?: number;
  cat?: string;
  args?: { data?: { name?: string; message?: string } };
};
type MetricsPayload = {
  namespace: string;
  schema_version: number;
  embedded_build_hash: string;
  trial_id: string;
  condition: MeasurementCondition;
  measurement_relock: {
    identity: { trialId: string; condition: MeasurementCondition; buildHash: string };
    phaseManifest: {
      applicable: MeasurementPhase[];
      notApplicable: MeasurementPhase[];
      validation: "PASS";
    };
    input: {
      trustedInputEvents: number;
      samples: number[];
      overlappingInputMeasurements: number;
      unexpectedInputEvents: number;
    };
    phases: Record<MeasurementPhase, { start: number | null; end: number | null }>;
    valid: boolean;
    invalidReasons: string[];
  };
  observer_callback_count: number;
  observer_work_total_ms: number;
  collapse_duration_ms: number;
  restore_duration_ms: number;
};
type PhaseTotals = {
  runTaskTotalMs: number;
  longTaskTotalDurationMs: number;
  longTaskCount: number;
  recalculateStyleTotalMs: number;
  layoutTotalMs: number;
  paintTotalMs: number;
};
type TrialEvidence = {
  trialId: string;
  blockId: number;
  measured: boolean;
  condition: MeasurementCondition;
  orderInBlock: number;
  valid: boolean;
  invalidReasons: string[];
  inputToNextFrameP95Ms: number | null;
  playwrightRoundTripP95Ms: number | null;
  payload: MetricsPayload | null;
  phaseTotals: Record<string, PhaseTotals>;
  traceMarkerValidation: "PASS" | "FAIL";
};

const CONDITIONS: readonly MeasurementCondition[] = [
  "extension_no_collapse_control",
  "retained_40_current_strategy",
];
const COMPARABLE_PHASES: readonly MeasurementPhase[] = [
  "bootstrap",
  "steady_state_input",
  "steady_state_scroll",
];
const PHASE_MANIFESTS: Record<MeasurementCondition, { applicable: MeasurementPhase[]; notApplicable: MeasurementPhase[] }> = {
  extension_no_collapse_control: {
    applicable: ["bootstrap", "steady_state_input", "steady_state_scroll", "integrity_assertions"],
    notApplicable: ["initial_collapse", "restore"],
  },
  retained_40_current_strategy: {
    applicable: ["bootstrap", "initial_collapse", "steady_state_input", "steady_state_scroll", "restore", "integrity_assertions"],
    notApplicable: [],
  },
};
const TRACE_CATEGORIES = "devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing";
const MARKER_NAMESPACE = "planloop:g2m:v1";
const ALLOWED_TRACKED_INPUTS = [
  "docs/benchmark-protocol.md",
  "src/benchmark/evidenceSchema.ts",
  "src/benchmark/resultClassifier.ts",
  "src/content/chatgpt/benchmarkInstrumentation.ts",
  "src/content/chatgpt/index.ts",
  "tests/e2e/benchmark.spec.ts",
  "tests/unit/benchmarkInstrumentation.test.ts",
  "tests/unit/evidenceSchema.test.ts",
  "tests/unit/resultClassifier.test.ts",
] as const;

test.skip(process.env.PLANLOOP_MEASUREMENT_RELOCK !== "1", "measurement relock runs only through explicit gate env");
// The benchmark records its own CDP traces. Disable Playwright's automatic
// trace/artifact collector for the many manually-created persistent contexts.
// This keeps background relock runs from failing during artifact cleanup.
test.use({ trace: "off" });

function percentile95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? null;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] ?? 0 : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function sha256(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

async function sourceFingerprint(): Promise<{ aggregateHash: string; files: Record<string, string> }> {
  const entries: string[] = [];
  const files: Record<string, string> = {};
  for (const file of ALLOWED_TRACKED_INPUTS) {
    const content = await fs.readFile(path.resolve(file));
    const fileHash = sha256(content);
    files[file] = fileHash;
    entries.push(`${file}\0${fileHash}\n`);
  }
  entries.sort();
  return { aggregateHash: sha256(entries.join("")), files };
}

async function directoryFileHashes(root: string): Promise<Record<string, string>> {
  const names = (await fs.readdir(root)).sort();
  const hashes: Record<string, string> = {};
  for (const name of names) hashes[name] = sha256(await fs.readFile(path.join(root, name)));
  return hashes;
}

function seededOrder(blockId: number): MeasurementCondition[] {
  let state = 0;
  for (const char of `planloop-measurement-relock-v1:${blockId}`) state = (state * 33 + char.charCodeAt(0)) >>> 0;
  return state % 2 === 0 ? [...CONDITIONS] : [...CONDITIONS].reverse();
}

function eventMarkerName(event: TraceEvent): string | null {
  const candidates = [event.name, event.args?.data?.name, event.args?.data?.message];
  return candidates.find(candidate => candidate?.startsWith(MARKER_NAMESPACE)) ?? null;
}

function traceDurationMs(event: TraceEvent): number {
  return event.ph === "X" && typeof event.dur === "number" ? event.dur / 1000 : 0;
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

function validateTraceMarkers(events: readonly TraceEvent[], trialId: string, condition: MeasurementCondition): string[] {
  const reasons: string[] = [];
  const manifest = PHASE_MANIFESTS[condition];
  for (const phase of manifest.applicable) {
    for (const boundary of ["start", "end"] as const) {
      const count = events.filter(event => eventMarkerName(event) === `${MARKER_NAMESPACE}:${trialId}:${condition}:${phase}:${boundary}`).length;
      if (count !== 1) reasons.push(`marker_cardinality:${phase}:${boundary}:${count}`);
    }
    const measureName = `${MARKER_NAMESPACE}:${trialId}:${condition}:${phase}:measure`;
    const measureBegin = events.filter(event => eventMarkerName(event) === measureName && event.ph === "b").length;
    const measureEnd = events.filter(event => eventMarkerName(event) === measureName && event.ph === "e").length;
    if (measureBegin !== 1 || measureEnd !== 1) reasons.push(`marker_cardinality:${phase}:measure:${measureBegin}:${measureEnd}`);
  }
  for (const phase of manifest.notApplicable) {
    const prefix = `${MARKER_NAMESPACE}:${trialId}:${condition}:${phase}:`;
    if (events.some(event => eventMarkerName(event)?.startsWith(prefix))) reasons.push(`not_applicable_marker_present:${phase}`);
  }
  return reasons;
}

function phaseWindowFromTrace(events: readonly TraceEvent[], payload: MetricsPayload, phase: MeasurementPhase): { startTs: number; endTs: number } | null {
  const measureName = `${MARKER_NAMESPACE}:${payload.trial_id}:${payload.condition}:${phase}:measure`;
  const begin = events.find(event => eventMarkerName(event) === measureName && event.ph === "b" && typeof event.ts === "number");
  const end = events.find(event => eventMarkerName(event) === measureName && event.ph === "e" && typeof event.ts === "number");
  if (typeof begin?.ts !== "number" || typeof end?.ts !== "number" || end.ts <= begin.ts) return null;
  return { startTs: begin.ts, endTs: end.ts };
}

function phaseTotals(events: readonly TraceEvent[], payload: MetricsPayload): Record<string, PhaseTotals> {
  const totals: Record<string, PhaseTotals> = {};
  for (const phase of payload.measurement_relock.phaseManifest.applicable) {
    const window = phaseWindowFromTrace(events, payload, phase);
    const phaseEvents = window
      ? events.filter(event => typeof event.ts === "number" && event.ts >= window.startTs && event.ts <= window.endTs)
      : [];
    const runTaskDurations = phaseEvents
      .filter(event => event.name === "RunTask")
      .map(traceDurationMs)
      .filter(duration => duration > 0);
    totals[phase] = {
      runTaskTotalMs: runTaskDurations.reduce((sum, duration) => sum + duration, 0),
      longTaskTotalDurationMs: runTaskDurations.filter(duration => duration >= 50).reduce((sum, duration) => sum + duration, 0),
      longTaskCount: runTaskDurations.filter(duration => duration >= 50).length,
      recalculateStyleTotalMs: phaseEvents.filter(event => event.name === "RecalculateStyles").map(traceDurationMs).reduce((sum, duration) => sum + duration, 0),
      layoutTotalMs: phaseEvents.filter(event => event.name === "Layout").map(traceDurationMs).reduce((sum, duration) => sum + duration, 0),
      paintTotalMs: phaseEvents.filter(event => event.name === "Paint").map(traceDurationMs).reduce((sum, duration) => sum + duration, 0),
    };
  }
  return totals;
}

function parsePayload(text: string): MetricsPayload | null {
  try {
    const parsed = JSON.parse(text) as Partial<MetricsPayload>;
    return parsed.namespace === "planloop-companion" && parsed.schema_version === 1 && parsed.measurement_relock
      ? parsed as MetricsPayload
      : null;
  } catch {
    return null;
  }
}

async function launchMeasurementContext(userData: string, extensionPath: string) {
  const backgroundMode = process.env.PLANLOOP_BENCHMARK_BACKGROUND === "1";
  const launchOptions = {
    channel: "chromium" as const,
    headless: backgroundMode,
    viewport: { width: 1440, height: 900 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
    timeout: 30_000,
  };
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const attemptUserData = attempt === 0 ? userData : `${userData}-retry-${attempt}`;
    try {
      return await chromium.launchPersistentContext(attemptUserData, launchOptions);
    } catch (error) {
      lastError = error;
      await fs.rm(attemptUserData, { recursive: true, force: true });
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Unable to launch benchmark Chrome context");
}

async function trial({
  runRoot,
  frozenBuildRoot,
  fixture,
  blockId,
  measured,
  condition,
  orderInBlock,
}: {
  runRoot: string;
  frozenBuildRoot: string;
  fixture: string;
  blockId: number;
  measured: boolean;
  condition: MeasurementCondition;
  orderInBlock: number;
}): Promise<TrialEvidence> {
  const trialId = `${condition}-b${blockId}`;
  const invalidReasons: string[] = [];
  const extensionPath = path.resolve(frozenBuildRoot, condition);
  const payloads: MetricsPayload[] = [];
  const userData = path.resolve("test-results", `measurement-relock-${trialId}-${Date.now()}`);
  const context = await launchMeasurementContext(userData, extensionPath);
  const page = context.pages()[0] ?? await context.newPage();
  page.on("console", message => {
    const payload = parsePayload(message.text());
    if (payload) payloads.push(payload);
  });
  await page.route("https://chatgpt.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: fixture }));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Tracing.start", { categories: TRACE_CATEGORIES, transferMode: "ReturnAsStream" });
  await page.goto(`https://chatgpt.com/__planloop_fixture__/long-300plus?plc_trial_id=${trialId}&plc_condition=${condition}`);
  await page.locator("[data-planloop-companion-marker]").waitFor({ state: "attached", timeout: 5_000 });
  await page.locator("textarea").focus();
  const roundTripSamples: number[] = [];
  for (let index = 0; index < 50; index += 1) {
    const started = Date.now();
    await page.keyboard.press(String.fromCharCode(65 + (index % 26)));
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    roundTripSamples.push(Date.now() - started);
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  if (condition === "retained_40_current_strategy") {
    await page.locator("[data-planloop-floating-logo]").click();
    await page.getByRole("menuitem", { name: "恢復全部" }).click();
    await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  }
  await expect.poll(() => payloads.length, { timeout: 5_000 }).toBe(1);
  const tracePath = path.join(runRoot, "traces", `${trialId}.json`);
  const events = await finishTrace(cdp, tracePath);
  await context.close();

  const payload = payloads[0] ?? null;
  if (!payload) invalidReasons.push("missing_metrics_payload");
  else {
    if (payload.trial_id !== trialId) invalidReasons.push("trial_id_mismatch");
    if (payload.condition !== condition) invalidReasons.push("condition_mismatch");
    if (payload.embedded_build_hash !== payload.measurement_relock.identity.buildHash) invalidReasons.push("build_hash_mismatch");
    if (!payload.measurement_relock.valid) invalidReasons.push(...payload.measurement_relock.invalidReasons);
    const manifest = PHASE_MANIFESTS[condition];
    if (JSON.stringify(payload.measurement_relock.phaseManifest.applicable) !== JSON.stringify(manifest.applicable)) invalidReasons.push("applicable_phase_manifest_mismatch");
    if (JSON.stringify(payload.measurement_relock.phaseManifest.notApplicable) !== JSON.stringify(manifest.notApplicable)) invalidReasons.push("not_applicable_phase_manifest_mismatch");
    if (payload.measurement_relock.input.trustedInputEvents !== 50) invalidReasons.push("trusted_input_event_count");
    if (payload.measurement_relock.input.samples.length !== 50) invalidReasons.push("input_sample_count");
    if (payload.measurement_relock.input.overlappingInputMeasurements !== 0) invalidReasons.push("overlapping_input_measurements");
    if (payload.measurement_relock.input.unexpectedInputEvents !== 0) invalidReasons.push("unexpected_input_events");
  }
  const markerReasons = payload ? validateTraceMarkers(events, trialId, condition) : ["missing_payload_for_marker_validation"];
  invalidReasons.push(...markerReasons);

  return {
    trialId,
    blockId,
    measured,
    condition,
    orderInBlock,
    valid: invalidReasons.length === 0,
    invalidReasons,
    inputToNextFrameP95Ms: payload ? percentile95(payload.measurement_relock.input.samples) : null,
    playwrightRoundTripP95Ms: percentile95(roundTripSamples),
    payload,
    phaseTotals: payload ? phaseTotals(events, payload) : {},
    traceMarkerValidation: markerReasons.length === 0 ? "PASS" : "FAIL",
  };
}

function pairedDeltas(measured: readonly TrialEvidence[]): number[] {
  const control = measured.filter(trial => trial.condition === "extension_no_collapse_control");
  const candidate = measured.filter(trial => trial.condition === "retained_40_current_strategy");
  return candidate.flatMap(trial => {
    const paired = control.find(controlTrial => controlTrial.blockId === trial.blockId);
    if (!paired || paired.inputToNextFrameP95Ms === null || trial.inputToNextFrameP95Ms === null) return [];
    return [paired.inputToNextFrameP95Ms - trial.inputToNextFrameP95Ms];
  });
}

function comparablePhaseGuardrails(measured: readonly TrialEvidence[]): MeasurementRelockPhaseGuardrail[] {
  const metrics = [
    "runTaskTotalMs",
    "longTaskTotalDurationMs",
    "longTaskCount",
    "recalculateStyleTotalMs",
    "layoutTotalMs",
    "paintTotalMs",
  ] as const;
  const guardrails: MeasurementRelockPhaseGuardrail[] = [];
  for (const phase of COMPARABLE_PHASES) {
    for (const metric of metrics) {
      const controlMedian = median(measured
        .filter(trial => trial.condition === "extension_no_collapse_control")
        .map(trial => trial.phaseTotals[phase]?.[metric] ?? 0));
      const candidateMedian = median(measured
        .filter(trial => trial.condition === "retained_40_current_strategy")
        .map(trial => trial.phaseTotals[phase]?.[metric] ?? 0));
      const regressionPercent = controlMedian === 0
        ? (candidateMedian > 0 ? Number.POSITIVE_INFINITY : 0)
        : (candidateMedian - controlMedian) / controlMedian * 100;
      guardrails.push({ phase, metric, controlMedian, candidateMedian, regressionPercent });
    }
  }
  return guardrails;
}

function bootstrapLowerBound(deltas: readonly number[], iterations = 10_000): number {
  if (deltas.length === 0) return Number.NEGATIVE_INFINITY;
  let state = 0;
  for (const char of "planloop-measurement-relock-bootstrap-v1") state = (state * 33 + char.charCodeAt(0)) >>> 0;
  const samples: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let sum = 0;
    for (let index = 0; index < deltas.length; index += 1) {
      state = (1664525 * state + 1013904223) >>> 0;
      sum += deltas[state % deltas.length] ?? 0;
    }
    samples.push(sum / deltas.length);
  }
  samples.sort((left, right) => left - right);
  return samples[Math.floor(iterations * 0.025)] ?? Number.NEGATIVE_INFINITY;
}

test("measurement relock benchmark evidence", async () => {
  test.setTimeout(25 * 60_000);
  const runId = process.env.PLANLOOP_MEASUREMENT_RELOCK_RUN_ID;
  const frozenBuildRoot = process.env.PLANLOOP_FROZEN_BUILD_ROOT;
  if (!runId) throw Error("PLANLOOP_MEASUREMENT_RELOCK_RUN_ID is required");
  if (!frozenBuildRoot) throw Error("PLANLOOP_FROZEN_BUILD_ROOT is required");
  const smokeOnly = process.env.PLANLOOP_MEASUREMENT_RELOCK_SMOKE === "1";
  const runRoot = path.resolve("benchmark-results", runId);
  await fs.mkdir(path.join(runRoot, "traces"), { recursive: true });
  const fingerprintBeforeRun = await sourceFingerprint();
  const fixture = await fs.readFile(path.resolve("tests/fixtures/chatgpt/long-300plus.html"), "utf8");
  const trials: TrialEvidence[] = [];
  const blockCount = smokeOnly ? 1 : 13;
  for (let blockId = 0; blockId < blockCount; blockId += 1) {
    const measured = !smokeOnly && blockId >= 3;
    for (const [orderInBlock, condition] of seededOrder(blockId).entries()) {
      const evidence = await trial({ runRoot, frozenBuildRoot, fixture, blockId, measured, condition, orderInBlock });
      trials.push(evidence);
      await fs.writeFile(path.join(runRoot, "raw-trials.json"), `${JSON.stringify(trials, null, 2)}\n`);
    }
  }
  const invalid = trials.filter(trial => !trial.valid);
  if (smokeOnly) {
    const fingerprintAfterSmoke = await sourceFingerprint();
    const preflight = {
      schemaVersion: "PLANLOOP_COMPANION_MEASUREMENT_RELOCK_MARKER_PREFLIGHT_V1",
      runId,
      fixtureSha256: sha256(fixture),
      sourceFingerprintBeforeSmoke: fingerprintBeforeRun.aggregateHash,
      sourceFingerprintAfterSmoke: fingerprintAfterSmoke.aggregateHash,
      trialCounts: { total: trials.length, invalid: invalid.length },
      result: invalid.length === 0 && fingerprintBeforeRun.aggregateHash === fingerprintAfterSmoke.aggregateHash ? "PASS" : "BLOCKED_MEASUREMENT_MARKER_NOT_TRACE_VISIBLE",
      invalidReasons: [...new Set(invalid.flatMap(trial => trial.invalidReasons))],
    };
    await fs.writeFile(path.join(runRoot, "marker-integrity-preflight.json"), `${JSON.stringify(preflight, null, 2)}\n`);
    expect(preflight.result).toBe("PASS");
    return;
  }
  const measured = trials.filter(trial => trial.measured);
  const control = measured.filter(trial => trial.condition === "extension_no_collapse_control");
  const candidate = measured.filter(trial => trial.condition === "retained_40_current_strategy");
  const deltas = pairedDeltas(measured);
  const phaseGuardrails = comparablePhaseGuardrails(measured);
  const controlMedian = median(control.map(trial => trial.inputToNextFrameP95Ms ?? Number.NaN).filter(Number.isFinite));
  const candidateMedian = median(candidate.map(trial => trial.inputToNextFrameP95Ms ?? Number.NaN).filter(Number.isFinite));
  const improvementPercent = controlMedian === 0 ? 0 : (controlMedian - candidateMedian) / controlMedian * 100;
  const nonNegativeBlocks = deltas.filter(delta => delta >= 0).length;
  const negativeBlocks = deltas.filter(delta => delta < 0).length;
  const ciLower = bootstrapLowerBound(deltas);
  const invalidReasons = [...new Set(invalid.flatMap(trial => trial.invalidReasons))];
  const runValidity = measured.length === 20 && control.length === 10 && candidate.length === 10 && invalid.length === 0
    ? "PASS"
    : "BLOCKED_MEASUREMENT_EVIDENCE_INVALID";
  const fingerprintAfterRun = await sourceFingerprint();
  const fingerprintStable = fingerprintBeforeRun.aggregateHash === fingerprintAfterRun.aggregateHash;
  const classification = classifyMeasurementRelock({
    runValidity: runValidity === "PASS" && fingerprintStable ? "PASS" : "FAIL",
    ciLowerBoundMs: ciLower,
    nonNegativeBlocks,
    totalBlocks: 10,
    comparablePhaseGuardrails: phaseGuardrails,
    closeoutIntegrity: fingerprintStable ? "PASS" : "FAIL",
  });
  const buildRoot = path.resolve(process.env.PLANLOOP_FROZEN_BUILD_ROOT ?? "");
  const conditionBuildHashes = {
    extension_no_collapse_control: await directoryFileHashes(path.join(buildRoot, "extension_no_collapse_control")),
    retained_40_current_strategy: await directoryFileHashes(path.join(buildRoot, "retained_40_current_strategy")),
  };
  const summary = {
    schemaVersion: "PLANLOOP_COMPANION_MEASUREMENT_RELOCK_EVIDENCE_V1",
    runId,
    baselineRunId: "gate2-2026-07-11T14-20-23-729Z",
    fixtureSha256: sha256(fixture),
    conditions: CONDITIONS,
    trialCounts: { total: trials.length, measured: measured.length, invalidMeasured: invalid.length },
    primaryMetric: "INPUT_TO_NEXT_FRAME_PROXY",
    pairedDeltaFormula: "extension_no_collapse_control_trial_p95_minus_retained_40_current_strategy_trial_p95",
    metrics: {
      controlMedianInputToNextFrameP95Ms: controlMedian,
      retained40MedianInputToNextFrameP95Ms: candidateMedian,
      improvementPercent,
      nonNegativeBlocks,
      negativeBlocks,
      bootstrapIterations: 10_000,
      bootstrapLowerBound: ciLower,
    },
    sourceFingerprint: {
      beforeRun: fingerprintBeforeRun.aggregateHash,
      afterRun: fingerprintAfterRun.aggregateHash,
      allEqual: fingerprintStable,
    },
    conditionBuildHashes,
    phaseGuardrails,
    runValidity,
    primaryMetricResult: classification.primaryMetricResult,
    phaseGuardrailResult: classification.phaseGuardrailResult,
    strategyClassification: classification.strategyClassification,
    publicationReadiness: classification.publicationReadiness,
    invalidReasons,
    classificationReasons: classification.reasons,
  };
  await fs.writeFile(path.join(runRoot, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await fs.writeFile(path.join(runRoot, "closeout-integrity.json"), `${JSON.stringify({
    schemaVersion: "PLANLOOP_COMPANION_MEASUREMENT_RELOCK_CLOSEOUT_INTEGRITY_V1",
    runId,
    repoRoot: process.cwd(),
    sourceFingerprint: fingerprintBeforeRun,
    fingerprintCheckpoints: {
      beforeFinalRun: fingerprintBeforeRun.aggregateHash,
      afterFinalRun: fingerprintAfterRun.aggregateHash,
      allEqual: fingerprintStable,
    },
    conditionBuildHashes,
    smokeRequired: true,
    finalRunId: runId,
    trialCounts: summary.trialCounts,
    markerIntegrity: invalid.length === 0 ? "PASS" : "FAIL",
    primaryMetricResult: classification.primaryMetricResult,
    phaseGuardrailResult: classification.phaseGuardrailResult,
    strategyClassification: classification.strategyClassification,
    publicationReadiness: classification.publicationReadiness,
    e2eSkippedTest: {
      title: "measurement relock benchmark evidence",
      reason: "formal benchmark executed separately behind PLANLOOP_MEASUREMENT_RELOCK",
    },
  }, null, 2)}\n`);
  expect(runValidity).toBe("PASS");
});
