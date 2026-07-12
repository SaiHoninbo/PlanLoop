import "./styles.css";
import { emitBenchmarkMetrics } from "../../shared/diagnostics.js";
import { inspectSelectorHealth } from "./selectorContract.js";
import { buildMessageIndex, collapsibleMessages } from "./messageIndex.js";
import { collapseMessages, type CollapseSession } from "./safeCollapse.js";
import { ConversationLifecycle } from "./conversationLifecycle.js";
import { setDiagnosticMarker } from "./diagnosticMarker.js";
import { createContextCaptureController } from "./contextCapture.js";
import {
  createBenchmarkInstrumentation,
  type BenchmarkInstrumentation,
  type BenchmarkPhase,
} from "./benchmarkInstrumentation.js";

const lifecycle = new ConversationLifecycle();
const contextCapture = createContextCaptureController(document);
let observer: MutationObserver | null = null;
let idleHandle: number | null = null;
let rafHandle: number | null = null;
let session: CollapseSession | null = null;
let activeIdentityKey: string | null = null;
let observerCallbackCount = 0;
let observerWorkTotalMs = 0;

const controlPhases: readonly BenchmarkPhase[] = [
  "bootstrap",
  "steady_state_input",
  "steady_state_scroll",
  "integrity_assertions",
];
const retainedPhases: readonly BenchmarkPhase[] = [
  "bootstrap",
  "initial_collapse",
  "steady_state_input",
  "steady_state_scroll",
  "restore",
  "integrity_assertions",
];

interface BenchmarkRun {
  condition: "extension_no_collapse_control" | "retained_40_current_strategy";
  recorder: BenchmarkInstrumentation;
  bootstrapClosed: boolean;
  inputPhaseOpen: boolean;
  scrollPhaseOpen: boolean;
  scrollCloseHandle: number | null;
  awaitingRestore: boolean;
  emitted: boolean;
}

function createBenchmarkRun(): BenchmarkRun | null {
  if (!__PLANLOOP_BENCHMARK__) return null;
  const parameters = new URL(location.href).searchParams;
  const trialId = parameters.get("plc_trial_id");
  const condition = parameters.get("plc_condition");
  if (!trialId || (condition !== "extension_no_collapse_control" && condition !== "retained_40_current_strategy")) return null;

  let run: BenchmarkRun;
  const applicablePhases = condition === "extension_no_collapse_control" ? controlPhases : retainedPhases;
  const recorder = createBenchmarkInstrumentation({
    identity: { trialId, condition, buildHash: __PLANLOOP_BUILD_HASH__ },
    applicablePhases,
    mark: name => performance.mark(name),
    measure: (name, start, end) => performance.measure(name, { start, end }),
    onInputSample: count => {
      if (count === 50 && run.inputPhaseOpen) {
        run.recorder.endPhase("steady_state_input");
        run.inputPhaseOpen = false;
      }
    },
  });
  run = {
    condition,
    recorder,
    bootstrapClosed: false,
    inputPhaseOpen: false,
    scrollPhaseOpen: false,
    scrollCloseHandle: null,
    awaitingRestore: false,
    emitted: false,
  };
  recorder.startPhase("bootstrap");
  return run;
}

const benchmarkRun = createBenchmarkRun();

function closeBootstrap(): void {
  if (!benchmarkRun || benchmarkRun.bootstrapClosed) return;
  benchmarkRun.recorder.endPhase("bootstrap");
  benchmarkRun.bootstrapClosed = true;
}

function finishBenchmarkTrial(): void {
  if (!benchmarkRun || benchmarkRun.emitted) return;
  benchmarkRun.recorder.startPhase("integrity_assertions");
  benchmarkRun.recorder.snapshot();
  benchmarkRun.recorder.endPhase("integrity_assertions");
  const snapshot = benchmarkRun.recorder.finalize();
  benchmarkRun.emitted = true;
  emitBenchmarkMetrics({
    trial_id: snapshot.identity.trialId,
    condition: snapshot.identity.condition,
    measurement_relock: snapshot,
    observer_callback_count: observerCallbackCount,
    observer_work_total_ms: observerWorkTotalMs,
    collapse_duration_ms: session?.collapseDurationMs ?? 0,
    restore_duration_ms: session?.restoreDurationMs ?? 0,
  });
}

function settleScrollPhase(): void {
  if (!benchmarkRun || !benchmarkRun.scrollPhaseOpen) return;
  benchmarkRun.scrollCloseHandle = null;
  benchmarkRun.recorder.endPhase("steady_state_scroll");
  benchmarkRun.scrollPhaseOpen = false;
  if (benchmarkRun.condition === "retained_40_current_strategy") benchmarkRun.awaitingRestore = true;
  else finishBenchmarkTrial();
}

function reconcile(): void {
  const startedAt = performance.now();
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY" || !health.root) {
    contextCapture.routeChanged();
    setDiagnosticMarker(document, "FAIL_OPEN_SELECTOR_UNHEALTHY");
    closeBootstrap();
    return;
  }
  const identity = lifecycle.identity(location.pathname, health.root);
  const identityKey = lifecycle.key(identity);
  if (activeIdentityKey !== null && activeIdentityKey !== identityKey) contextCapture.routeChanged();
  activeIdentityKey = identityKey;
  if (lifecycle.isRestoreLatched(identity)) {
    closeBootstrap();
    return;
  }
  if (session?.controls.some(control => control.host.isConnected)) {
    closeBootstrap();
    return;
  }
  session = null;
  const index = buildMessageIndex(health.messages);
  if (!index.ok) {
    setDiagnosticMarker(document, "FAIL_OPEN_SELECTOR_UNHEALTHY");
    closeBootstrap();
    return;
  }
  const targets = collapsibleMessages(index.messages, __PLANLOOP_RETAINED_MESSAGES__);
  if (targets.length === 0) {
    setDiagnosticMarker(document, "ACTIVE");
    closeBootstrap();
    return;
  }
  closeBootstrap();
  if (benchmarkRun?.condition === "retained_40_current_strategy") benchmarkRun.recorder.startPhase("initial_collapse");
  session = collapseMessages(document, targets, () => {
    lifecycle.latchRestore(identity);
    setDiagnosticMarker(document, "RESTORED");
  });
  if (benchmarkRun?.condition === "retained_40_current_strategy") benchmarkRun.recorder.endPhase("initial_collapse");
  setDiagnosticMarker(document, session ? "ACTIVE" : "FAIL_OPEN_NO_SAFE_FOCUS_TARGET");
  observerWorkTotalMs += performance.now() - startedAt;
}

function schedule(): void {
  if (idleHandle !== null || document.hidden) return;
  const run = () => {
    idleHandle = null;
    rafHandle = requestAnimationFrame(() => {
      rafHandle = null;
      reconcile();
    });
  };
  idleHandle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(run, { timeout: 250 }) : globalThis.setTimeout(run, 0);
}

function connect(): void {
  if (observer || document.hidden) return;
  observer = new MutationObserver(records => {
    const relevant = records.some(record => {
      const target = record.target as Element;
      if (target.closest?.("[data-planloop-owned], [data-planloop-companion-marker]")) return false;
      if (record.type === "attributes" && record.attributeName === "data-planloop-companion-collapsed-v1") return false;
      return true;
    });
    if (!relevant) return;
    observerCallbackCount += 1;
    schedule();
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-planloop-companion-collapsed-v1", "data-message-id", "data-message-streaming"] });
  schedule();
}

function disconnect(): void {
  observer?.disconnect();
  observer = null;
  if (idleHandle !== null) {
    if ("cancelIdleCallback" in window) window.cancelIdleCallback(idleHandle);
    else clearTimeout(idleHandle);
    idleHandle = null;
  }
  if (rafHandle !== null) {
    cancelAnimationFrame(rafHandle);
    rafHandle = null;
  }
}

document.addEventListener("input", event => {
  if (!benchmarkRun || benchmarkRun.emitted) return;
  const input = event as InputEvent;
  if (input.isTrusted && !benchmarkRun.inputPhaseOpen && benchmarkRun.recorder.snapshot().input.trustedInputEvents === 0) {
    benchmarkRun.recorder.startPhase("steady_state_input");
    benchmarkRun.inputPhaseOpen = true;
  }
  benchmarkRun.recorder.recordInput(input);
}, true);

window.addEventListener("scroll", () => {
  if (!benchmarkRun || benchmarkRun.emitted || benchmarkRun.inputPhaseOpen || benchmarkRun.recorder.snapshot().input.samples.length !== 50) return;
  if (!benchmarkRun.scrollPhaseOpen) {
    benchmarkRun.recorder.startPhase("steady_state_scroll");
    benchmarkRun.scrollPhaseOpen = true;
  }
  if (benchmarkRun.scrollCloseHandle !== null) cancelAnimationFrame(benchmarkRun.scrollCloseHandle);
  benchmarkRun.scrollCloseHandle = requestAnimationFrame(settleScrollPhase);
}, true);

document.addEventListener("click", event => {
  if (!benchmarkRun?.awaitingRestore || benchmarkRun.emitted) return;
  const restoreClick = event.composedPath().some(node => node instanceof HTMLElement && node.dataset.planloopOwned === "restore-control");
  if (!restoreClick) return;
  benchmarkRun.recorder.startPhase("restore");
  queueMicrotask(() => {
    benchmarkRun?.recorder.endPhase("restore");
    finishBenchmarkTrial();
  });
}, true);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    benchmarkRun?.recorder.markDocumentHidden();
    disconnect();
  } else {
    connect();
    reconcile();
  }
});

window.addEventListener("pagehide", event => {
  disconnect();
  contextCapture.clear();
  if (!event.persisted) {
    session?.restore();
    session = null;
  }
});

window.addEventListener("pageshow", event => {
  if (!event.persisted) return;
  connect();
  reconcile();
});

connect();
