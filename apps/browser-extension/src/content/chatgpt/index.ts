import "./styles.css";
import { emitBenchmarkMetrics } from "../../shared/diagnostics.js";
import { inspectSelectorHealth, SELECTORS } from "./selectorContract.js";
import { collapsibleMessages, COLLAPSED_ATTRIBUTE } from "./messageIndex.js";
import { ConversationScanCache } from "./conversationScanCache.js";
import { collapseMessages, type CollapseSession } from "./safeCollapse.js";
import { ConversationLifecycle } from "./conversationLifecycle.js";
import { clearOptionalDiagnosticMarkerDetails, setDiagnosticMarker } from "./diagnosticMarker.js";
import { buildConversationNavigationIndex, type ConversationNavigationIndex } from "./navigationIndex.js";
import { createConversationRail, type ConversationRailHandle } from "./conversationRail.js";
import { createFloatingLogo, type FloatingLogoHandle, type FloatingLogoMenuContext } from "./floatingLogo.js";
import { createRouteObserver } from "./routeObserver.js";
import {
  shouldProcessStreamingMutation,
  shouldRefreshNavigationForMutation,
} from "./mutationPolicy.js";
import type {
  PanelSnapshot,
  PerformanceSnapshotPayload,
  PinRequest,
  PinMutationResponse,
  RuntimeMessage,
  ToggleSidePanelResponse,
} from "../../shared/panelProtocol.js";
import {
  applyPinnedAssistantMessages,
  extensionSettings,
  getQuickActionPriorityOrder,
  loadExtensionSettings,
  persistQuickActionToolbarCollapse,
  recordQuickActionSuccess,
  toggleQuickActionPinned,
} from "./settings.js";
import {
  activeComposerMount,
  createQuickActionUi,
  fillComposerWithResult,
  fillQuickActionComposerWithResult,
  submitComposer,
  type ClipboardActivation,
  type ComposerSelection,
  type ExpectedComposer,
  type QuickActionCommandOutcome,
  type QuickActionCommandResult,
  type QuickActionPriorityUiState,
  type QuickActionUiHandle,
} from "./quickActionBar.js";
import { executeClipboardCommand } from "./clipboardCommand.js";
import { createOffscreenClipboardReader } from "./clipboardBridge.js";
import { createClipboardReaderForActivation } from "./clipboardReaderCoordinator.js";
import { scopedClipboardDiagnostics, type ClipboardDiagnosticMetadata, type ClipboardDiagnosticsSink, type ClipboardReader } from "./clipboardPayload.js";
import {
  acceptsClipboardPermissionStateResponse,
  nextClipboardPermissionStateRevision,
} from "./clipboardPermissionState.js";
import type { QuickAction } from "../../shared/quickActions.js";
import {
  createBenchmarkInstrumentation,
  type BenchmarkInstrumentation,
  type BenchmarkPhase,
} from "./benchmarkInstrumentation.js";
import { captureSelectedContext } from "./selectedContextCapture.js";
import { createDiscussionBridge, observeCausalAssistant, observeExactUserReceipt } from "./discussionBridge.js";
import { isDiscussionRuntimeMessage } from "../../shared/discussionProtocol.js";

const lifecycle = new ConversationLifecycle();
const NAVIGATION_REFRESH_INTERVAL_MS = 160;
// The clipboard action is a fixed composer capability, independent of user-configured actions.
const FIXED_COMPOSER_CLIPBOARD_ACTION_ENABLED = true;
let observer: MutationObserver | null = null;
let rootDiscoveryObserver: MutationObserver | null = null;
let debounceHandle: number | null = null;
let rafHandle: number | null = null;
let navigationRefreshHandle: number | null = null;
let session: CollapseSession | null = null;
let quickActionUi: QuickActionUiHandle | null = null;
let quickActionUiRoot: HTMLElement | null = null;
let quickActionUiSignature = "";
let quickActionPriorityOrderIds: string[] = [];
let quickActionPriorityActionsKey = "";
let quickActionPriorityPinnedKey = "";
let quickActionPriorityConversationKey: string | null = null;
let quickActionPriorityComposer: HTMLElement | null = null;
let quickActionPriorityAnchor: HTMLElement | null = null;
let quickActionPriorityInitialized = false;
let activeConversationRoot: HTMLElement | null = null;
let activeConversationIdentityKey: string | null = null;
let observerCallbackCount = 0;
let observerWorkTotalMs = 0;
let lastReconcileDurationMs = 0;
let navigationIndex: ConversationNavigationIndex | null = null;
let navigationObserver: IntersectionObserver | null = null;
let navigationScrollListener: (() => void) | null = null;
let navigationScrollRaf: number | null = null;
let navigationRevision = 0;
let navigationStructureSignature = "";
let activeNodeKey: string | undefined;
let contentReadySent = false;
let floatingLogo: FloatingLogoHandle | null = null;
let conversationRail: ConversationRailHandle | null = null;
let routeObserverCleanup: (() => void) | null = null;
const conversationScanCache = new ConversationScanCache();
type PanelLifecycleState = "UNKNOWN" | "CLOSED" | "OPENING" | "OPEN" | "CLOSING";
let panelLifecycleState: PanelLifecycleState = "UNKNOWN";
let panelOpen = false;
let acceptedPanelVisibilityGeneration = -1;
let panelToggleRequestInFlight = false;
let panelToggleQueued = false;
let floatingLogoEnsurePromise: Promise<void> | null = null;
let performanceRevision = 0;
let performanceSendTimer: number | null = null;
let pendingPerformanceSnapshot: PerformanceSnapshotPayload | null = null;
let lastPerformanceSentAt = 0;
let failOpenStatusShown = false;
type ClipboardPermissionState = "unknown" | "granted" | "denied";
let clipboardReadPermissionState: ClipboardPermissionState = "unknown";
let clipboardPermissionRequestInFlight: Promise<ClipboardPermissionRequestOutcome> | null = null;
let clipboardPermissionRequestBlockedUntil = 0;
// Clipboard diagnostics are intentionally opt-in, in-memory only, and never
// include clipboard content. The runtime sink is bounded and only installed
// when the existing diagnosticsEnabled setting is true.
let clipboardDiagnosticsSink: ClipboardDiagnosticsSink | undefined;
let clipboardDiagnosticsOverride: ClipboardDiagnosticsSink | undefined;
let clipboardDiagnosticsBuffer: ClipboardDiagnosticMetadata[] | undefined;
let clipboardDiagnosticsRuntimeHandle: {
  read: () => readonly ClipboardDiagnosticMetadata[];
  clear: () => void;
} | undefined;

const CLIPBOARD_DIAGNOSTICS_GLOBAL = "__PLANLOOP_CLIPBOARD_DIAGNOSTICS__";
const MAX_CLIPBOARD_DIAGNOSTIC_EVENTS = 128;
const MAX_CLIPBOARD_DIAGNOSTIC_MIME_TYPES = 32;
const MAX_CLIPBOARD_DIAGNOSTIC_STRING_LENGTH = 128;
const CLIPBOARD_DIAGNOSTIC_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/u;
const CLIPBOARD_DIAGNOSTIC_MIME_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u;
const CLIPBOARD_DIAGNOSTIC_RESULT_PATTERN = /^[A-Z0-9:_-]{1,64}$/u;
const CLIPBOARD_DIAGNOSTIC_PHASES = new Set<ClipboardDiagnosticMetadata["phase"]>([
  "click", "native_probe", "host_paste_event", "host_mutation", "acquisition_start", "acquisition_complete",
  "classification_complete", "representation_materialization", "image_handoff", "attachment_ready",
  "native_send_ready", "submit", "read_result", "result",
]);
const CLIPBOARD_DIAGNOSTIC_RESULTS = new Set(["OK", "EMPTY", "DENIED", "FAILED", "UNSUPPORTED"]);

function boundedDiagnosticNumber(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(value, Number.MAX_SAFE_INTEGER)
    : undefined;
}

function sanitizeClipboardDiagnostic(event: ClipboardDiagnosticMetadata): ClipboardDiagnosticMetadata {
  const mimeTypes = event.mimeTypes
    ?.slice(0, MAX_CLIPBOARD_DIAGNOSTIC_MIME_TYPES)
    .filter(type => typeof type === "string")
    .map(type => type.trim().toLowerCase().slice(0, MAX_CLIPBOARD_DIAGNOSTIC_STRING_LENGTH))
    .filter(type => CLIPBOARD_DIAGNOSTIC_MIME_PATTERN.test(type));
  const mimeTypesPerItem = event.mimeTypesPerItem
    ?.slice(0, MAX_CLIPBOARD_DIAGNOSTIC_MIME_TYPES)
    .filter(item => Array.isArray(item))
    .map(item => item.slice(0, MAX_CLIPBOARD_DIAGNOSTIC_MIME_TYPES)
      .filter(type => typeof type === "string")
      .map(type => type.trim().toLowerCase().slice(0, MAX_CLIPBOARD_DIAGNOSTIC_STRING_LENGTH))
      .filter(type => CLIPBOARD_DIAGNOSTIC_MIME_PATTERN.test(type)));
  const requestId = event.requestId && CLIPBOARD_DIAGNOSTIC_REQUEST_ID_PATTERN.test(event.requestId)
    ? event.requestId
    : undefined;
  const context = event.context && ["PAGE", "OFFSCREEN", "RECEIVER", "BRIDGE", "COORDINATOR"].includes(event.context)
    ? event.context
    : undefined;
  const representationMime = event.representationMime?.trim().toLowerCase();
  const blobType = event.blobType?.trim().toLowerCase();
  const resultCode = event.resultCode?.slice(0, MAX_CLIPBOARD_DIAGNOSTIC_STRING_LENGTH);
  const phase = CLIPBOARD_DIAGNOSTIC_PHASES.has(event.phase) ? event.phase : "result";
  const selectedImageMime = ["image/png", "image/jpeg", "image/webp"].includes(event.selectedImageMime ?? "")
    ? event.selectedImageMime
    : undefined;
  const unsupportedReason = ["FILE", "IMAGE"].includes(event.unsupportedReason ?? "")
    ? event.unsupportedReason
    : undefined;
  const permissionState = ["unknown", "granted", "denied"].includes(event.permissionState ?? "")
    ? event.permissionState
    : undefined;
  const pageResult = CLIPBOARD_DIAGNOSTIC_RESULTS.has(event.pageResult ?? "") ? event.pageResult : undefined;
  const snapshotStatus = CLIPBOARD_DIAGNOSTIC_RESULTS.has(event.snapshotStatus ?? "") ? event.snapshotStatus : undefined;
  return {
    phase,
    at: boundedDiagnosticNumber(event.at) ?? Date.now(),
    ...(context === undefined ? {} : { context }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(boundedDiagnosticNumber(event.durationMs) === undefined ? {} : { durationMs: boundedDiagnosticNumber(event.durationMs) }),
    ...(event.mimeCategory === undefined || !["plain", "rich", "image", "file", "empty", "unknown"].includes(event.mimeCategory) ? {} : { mimeCategory: event.mimeCategory }),
    ...(boundedDiagnosticNumber(event.byteSize) === undefined ? {} : { byteSize: boundedDiagnosticNumber(event.byteSize) }),
    ...(boundedDiagnosticNumber(event.chunkCount) === undefined ? {} : { chunkCount: boundedDiagnosticNumber(event.chunkCount) }),
    ...(boundedDiagnosticNumber(event.itemCount) === undefined ? {} : { itemCount: boundedDiagnosticNumber(event.itemCount) }),
    ...(mimeTypes === undefined ? {} : { mimeTypes }),
    ...(mimeTypesPerItem === undefined ? {} : { mimeTypesPerItem }),
    ...(selectedImageMime === undefined ? {} : { selectedImageMime }),
    ...(unsupportedReason === undefined ? {} : { unsupportedReason }),
    ...(event.getTypeAttempted === undefined ? {} : { getTypeAttempted: event.getTypeAttempted === true }),
    ...(representationMime !== undefined && CLIPBOARD_DIAGNOSTIC_MIME_PATTERN.test(representationMime) ? { representationMime } : {}),
    ...(blobType !== undefined && CLIPBOARD_DIAGNOSTIC_MIME_PATTERN.test(blobType) ? { blobType } : {}),
    ...(event.signatureValidationResult === undefined ? {} : { signatureValidationResult: event.signatureValidationResult === true }),
    ...(permissionState === undefined ? {} : { permissionState }),
    ...(pageResult === undefined ? {} : { pageResult }),
    ...(event.fallbackEligible === undefined ? {} : { fallbackEligible: event.fallbackEligible === true }),
    ...(event.fallbackStarted === undefined ? {} : { fallbackStarted: event.fallbackStarted === true }),
    ...(boundedDiagnosticNumber(event.remainingBudgetMs) === undefined ? {} : { remainingBudgetMs: boundedDiagnosticNumber(event.remainingBudgetMs) }),
    ...(event.imageMetadataPresent === undefined ? {} : { imageMetadataPresent: event.imageMetadataPresent === true }),
    ...(snapshotStatus === undefined ? {} : { snapshotStatus }),
    ...(boundedDiagnosticNumber(event.imageCount) === undefined ? {} : { imageCount: boundedDiagnosticNumber(event.imageCount) }),
    ...(event.validationResult === undefined ? {} : { validationResult: event.validationResult === true }),
    ...(resultCode !== undefined && CLIPBOARD_DIAGNOSTIC_RESULT_PATTERN.test(resultCode) ? { resultCode } : {}),
  };
}

function installClipboardDiagnostics(enabled: boolean): void {
  const windowWithDiagnostics = window as unknown as Window & Record<string, unknown>;
  if (!enabled) {
    clipboardDiagnosticsBuffer = undefined;
    clipboardDiagnosticsSink = clipboardDiagnosticsOverride;
    if (clipboardDiagnosticsRuntimeHandle && windowWithDiagnostics[CLIPBOARD_DIAGNOSTICS_GLOBAL] === clipboardDiagnosticsRuntimeHandle) {
      try { delete windowWithDiagnostics[CLIPBOARD_DIAGNOSTICS_GLOBAL]; } catch { /* best effort */ }
    }
    clipboardDiagnosticsRuntimeHandle = undefined;
    return;
  }
  if (!clipboardDiagnosticsBuffer) clipboardDiagnosticsBuffer = [];
  const buffer = clipboardDiagnosticsBuffer;
  const sink: ClipboardDiagnosticsSink = {
    record(event): void {
      buffer.push(sanitizeClipboardDiagnostic(event));
      if (buffer.length > MAX_CLIPBOARD_DIAGNOSTIC_EVENTS) buffer.splice(0, buffer.length - MAX_CLIPBOARD_DIAGNOSTIC_EVENTS);
    },
  };
  clipboardDiagnosticsSink = clipboardDiagnosticsOverride ?? sink;
  if (clipboardDiagnosticsRuntimeHandle) return;
  const runtimeHandle = {
    read: (): readonly ClipboardDiagnosticMetadata[] => buffer.slice(),
    clear: (): void => { buffer.length = 0; },
  };
  clipboardDiagnosticsRuntimeHandle = runtimeHandle;
  try {
    Object.defineProperty(windowWithDiagnostics, CLIPBOARD_DIAGNOSTICS_GLOBAL, {
      configurable: true,
      enumerable: false,
      value: runtimeHandle,
      writable: false,
    });
  } catch {
    // Diagnostics remain available through the in-memory sink even when the
    // optional browser inspection handle cannot be installed.
  }
}

export function setClipboardDiagnosticsSinkForTests(sink: ClipboardDiagnosticsSink | undefined): void {
  clipboardDiagnosticsOverride = sink;
  clipboardDiagnosticsSink = sink ?? (extensionSettings.diagnosticsEnabled ? clipboardDiagnosticsSink : undefined);
}

function recordClipboardDiagnostic(phase: "click", at = Date.now(), requestId?: string): void {
  try {
    clipboardDiagnosticsSink?.record({ phase, at, context: "COORDINATOR", ...(requestId === undefined ? {} : { requestId }) });
  } catch {
    // Diagnostics cannot affect a user clipboard transaction.
  }
}

function createClipboardDiagnosticsRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `diag-${crypto.randomUUID()}`;
  return `diag-clipboard-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
// Bootstrap permission readback is asynchronous. A toolbar click may grant
// the permission before that older readback resolves; version the state so a
// stale `false` response cannot overwrite the newly granted state and force
// every subsequent click back through the permission prompt.
let clipboardPermissionStateRevision = 0;
const CLIPBOARD_PERMISSION_REQUEST_DEDUPE_MS = 750;

function createContentRuntimeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `content-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const contentRuntimeId = createContentRuntimeId();
const discussionBridge = createDiscussionBridge(document, contentRuntimeId);

function currentPerformanceSnapshot(streaming: boolean): PerformanceSnapshotPayload | null {
  if (!panelOpen) return null;
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY" || !health.root) return null;
  performanceRevision += 1;
  return {
    conversationKey: location.pathname,
    profile: extensionSettings.performanceProfile,
    messageCount: health.messages.length,
    collapsedCount: health.messages.filter(message => message.getAttribute(COLLAPSED_ATTRIBUTE) === "true").length,
    observerCallbackCount,
    observerWorkTotalMs,
    lastReconcileMs: lastReconcileDurationMs,
    streaming,
    updatedAt: Date.now(),
    contentRuntimeId,
    snapshotRevision: performanceRevision,
  };
}

function publishPerformanceSnapshot(streaming: boolean, immediate = false): void {
  if (!panelOpen) return;
  const snapshot = currentPerformanceSnapshot(streaming);
  if (!snapshot) return;
  const now = Date.now();
  if (immediate || now - lastPerformanceSentAt >= 1000) {
    lastPerformanceSentAt = now;
    pendingPerformanceSnapshot = null;
    if (performanceSendTimer !== null) window.clearTimeout(performanceSendTimer);
    performanceSendTimer = null;
    sendRuntimeMessage({ type: "PERFORMANCE_SNAPSHOT", snapshot });
    return;
  }
  pendingPerformanceSnapshot = snapshot;
  if (performanceSendTimer !== null) return;
  performanceSendTimer = window.setTimeout(() => {
    performanceSendTimer = null;
    if (!panelOpen || !pendingPerformanceSnapshot) return;
    const next = pendingPerformanceSnapshot;
    pendingPerformanceSnapshot = null;
    lastPerformanceSentAt = Date.now();
    sendRuntimeMessage({ type: "PERFORMANCE_SNAPSHOT", snapshot: next });
  }, Math.max(0, 1000 - (now - lastPerformanceSentAt)));
}

function sendRuntimeMessage(message: RuntimeMessage): Promise<unknown> {
  try {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return Promise.resolve(undefined);
    return chrome.runtime.sendMessage(message).catch(() => undefined);
  } catch {
    // The page can outlive a reloaded extension context. Ignore stale sends.
    return Promise.resolve(undefined);
  }
}

/** Discussion receipt mutations require an explicit background acknowledgement.
 * A missing/negative response is a fail-closed stop: the content runtime must
 * not continue waiting for an assistant that the state machine rejected, and
 * it must never attempt a compensating submit. */
async function sendDiscussionReceipt(message: RuntimeMessage): Promise<boolean> {
  const response = await sendRuntimeMessage(message);
  return Boolean(response && typeof response === "object"
    && (response as { type?: unknown }).type === "DISCUSSION_OPERATION_RESULT"
    && (response as { ok?: unknown }).ok === true);
}

function setPanelLifecycleState(next: PanelLifecycleState): void {
  const previousConfirmedOpen = panelOpen;
  panelLifecycleState = next;
  if (next === "OPEN") panelOpen = true;
  else if (next === "CLOSED" || next === "UNKNOWN") panelOpen = false;
  const visibleOpen = next === "CLOSING" ? previousConfirmedOpen : panelOpen;
  floatingLogo?.setPanelOpen(visibleOpen);
  if (visibleOpen) {
    publishPerformanceSnapshot(false, true);
    return;
  }
  pendingPerformanceSnapshot = null;
  if (performanceSendTimer !== null) {
    window.clearTimeout(performanceSendTimer);
    performanceSendTimer = null;
  }
}

function applyConfirmedPanelVisibility(open: boolean, generation: number): void {
  if (!Number.isFinite(generation) || generation < acceptedPanelVisibilityGeneration) {
    return;
  }
  acceptedPanelVisibilityGeneration = generation;
  setPanelLifecycleState(open ? "OPEN" : "CLOSED");
}

async function requestPanelToggle(): Promise<void> {
  if (panelToggleRequestInFlight) {
    // A visibility event may reach the page before the background request has
    // finished its response path. Preserve one explicit follow-up click and
    // execute it only after the current toggle has fully settled; never send
    // a second non-idempotent toggle concurrently.
    panelToggleQueued = true;
    return;
  }
  panelToggleRequestInFlight = true;
  const opening = !panelOpen;
  setPanelLifecycleState(opening ? "OPENING" : "CLOSING");
  try {
    const response = await sendRuntimeRequest<ToggleSidePanelResponse>({ type: "TOGGLE_SIDE_PANEL_REQUEST" });
    if (!response) {
      // A lost response must not be retried as a second non-idempotent toggle.
      // Bounded idempotent OPEN recovery can recover a cold-worker response
      // race without issuing another non-idempotent toggle.
      if (opening && await recoverOpenPanel()) return;
      if (panelLifecycleState !== "OPEN") setPanelLifecycleState("UNKNOWN");
      return;
    }
    if (!response.ok) {
      if (opening && await recoverOpenPanel()) return;
      if (panelLifecycleState !== "OPEN") setPanelLifecycleState("UNKNOWN");
      showTransientStatus(response.message, "error");
      return;
    }
    if (typeof response.generation !== "number") {
      setPanelLifecycleState("UNKNOWN");
      return;
    }
    applyConfirmedPanelVisibility(response.open, response.generation);
  } finally {
    panelToggleRequestInFlight = false;
    if (panelToggleQueued) {
      panelToggleQueued = false;
      queueMicrotask(() => { void requestPanelToggle(); });
    }
  }
}

async function recoverOpenPanel(): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const recovery = await sendRuntimeRequest<{ ok?: boolean; open?: boolean; generation?: number }>({ type: "OPEN_SIDE_PANEL_REQUEST" });
    if (recovery?.ok && recovery.open === true && typeof recovery.generation === "number") {
      applyConfirmedPanelVisibility(true, recovery.generation);
      return true;
    }
    if (attempt === 0) await new Promise<void>(resolve => setTimeout(resolve, 100));
  }
  return false;
}

async function sendRuntimeRequest<T>(message: RuntimeMessage): Promise<T | undefined> {
  try {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return undefined;
    return await chrome.runtime.sendMessage(message) as T;
  } catch {
    return undefined;
  }
}

function isTrustedClipboardActivation(activation: ClipboardActivation): boolean {
  return activation.eventTrusted === true && activation.userActivationActive === true;
}

/**
 * Prefer the focused ChatGPT document's Clipboard API for the activation that
 * came from the toolbar click. The coordinator uses the extension-owned
 * offscreen CLIPBOARD document after the focused page explicitly exposes an
 * empty snapshot, or denies the page read while the extension permission is
 * already granted. Chromium can hide image items from a content script even
 * while the extension's clipboardRead permission is granted. The offscreen
 * context remains bounded and fail-closed when it cannot read the snapshot.
 */
function clipboardReaderForActivation(activation: ClipboardActivation, diagnosticsRequestId?: string): ClipboardReader {
  const clipboard = document.defaultView?.navigator.clipboard;
  return createClipboardReaderForActivation(
    document,
    clipboard,
    createOffscreenClipboardReader(activation, undefined, clipboardDiagnosticsSink, diagnosticsRequestId),
    {
      allowOffscreenOnPageEmpty: clipboardReadPermissionState === "granted",
      allowOffscreenOnPageDenied: clipboardReadPermissionState === "granted",
      allowOffscreenOnPageUnsupportedImage: clipboardReadPermissionState === "granted",
      materializeHtml: true,
      diagnostics: clipboardDiagnosticsSink,
      diagnosticsRequestId,
      permissionState: clipboardReadPermissionState,
    },
  );
}

async function refreshClipboardReadPermissionState(): Promise<void> {
  const revisionAtRequest = clipboardPermissionStateRevision;
  const response = await sendRuntimeRequest<{ type: "CLIPBOARD_PERMISSION_STATE_RESULT"; granted: boolean }>({
    type: "CLIPBOARD_PERMISSION_STATE_REQUEST",
  });
  if (response?.type !== "CLIPBOARD_PERMISSION_STATE_RESULT") return;
  if (!acceptsClipboardPermissionStateResponse(revisionAtRequest, clipboardPermissionStateRevision)) return;
  clipboardReadPermissionState = response.granted ? "granted" : "denied";
}

interface ClipboardPermissionRequestOutcome {
  granted: boolean;
  requiresFreshActivation: boolean;
}

async function requestClipboardReadPermission(activation: ClipboardActivation): Promise<ClipboardPermissionRequestOutcome> {
  if (!isTrustedClipboardActivation(activation)) return { granted: false, requiresFreshActivation: true };
  if (clipboardPermissionRequestInFlight) {
    return await clipboardPermissionRequestInFlight;
  }
  if (Date.now() < clipboardPermissionRequestBlockedUntil) {
    return { granted: false, requiresFreshActivation: true };
  }
  clipboardPermissionStateRevision = nextClipboardPermissionStateRevision(clipboardPermissionStateRevision);
  clipboardPermissionRequestInFlight = (async () => {
    const response = await sendRuntimeRequest<{
      type: "CLIPBOARD_PERMISSION_RESULT";
      granted: boolean;
      requiresFreshActivation: boolean;
    }>({
      type: "CLIPBOARD_PERMISSION_REQUEST",
      activation,
    });
    const granted = response?.type === "CLIPBOARD_PERMISSION_RESULT" && response.granted === true;
    clipboardReadPermissionState = granted ? "granted" : "denied";
    clipboardPermissionRequestBlockedUntil = Date.now() + CLIPBOARD_PERMISSION_REQUEST_DEDUPE_MS;
    return { granted, requiresFreshActivation: response?.requiresFreshActivation !== false };
  })().finally(() => {
    clipboardPermissionRequestInFlight = null;
  });
  return clipboardPermissionRequestInFlight;
}

async function executeClipboardFromToolbar(
  mode: "fill" | "send",
  selection: ComposerSelection | null,
  streaming: boolean,
  activation: ClipboardActivation,
  expectedComposer?: ExpectedComposer,
): Promise<QuickActionCommandResult> {
  if (!isTrustedClipboardActivation(activation)) {
    return { status: "BLOCKED", reason: "USER_GESTURE_REQUIRED" };
  }
  const diagnosticsRequestId = clipboardDiagnosticsSink ? createClipboardDiagnosticsRequestId() : undefined;
  recordClipboardDiagnostic("click", Date.now(), diagnosticsRequestId);
  const commandDiagnostics = scopedClipboardDiagnostics(clipboardDiagnosticsSink, "COORDINATOR", diagnosticsRequestId);
  // Read the focused page first. This keeps FAST_TEXT independent from the
  // optional extension permission: ordinary text can use the page Clipboard
  // API without a permission prompt, bridge startup, or attachment work. If
  // that page read is unavailable, the result below may request the optional
  // permission for one bounded extension-owned fallback on a later click.
  const result = await executeClipboardCommand(
    document,
    mode,
    selection,
    streaming,
    clipboardReaderForActivation(activation, diagnosticsRequestId),
    { activation, diagnostics: commandDiagnostics, diagnosticsRequestId, expectedComposer },
  );
  if (result.status === "BLOCKED"
    && (result.reason === "CLIPBOARD_UNAVAILABLE" || result.reason === "CLIPBOARD_EMPTY")
    && clipboardReadPermissionState !== "granted") {
    const permission = await requestClipboardReadPermission(activation);
    if (!permission.granted) return { status: "BLOCKED", reason: "CLIPBOARD_PERMISSION_DENIED" };
    // The page read already consumed this transaction's read slot. Always
    // require a fresh click after authorization so the retry can perform at
    // most one page read plus one bounded offscreen fallback, without a
    // second command racing the current transaction or duplicating a send.
    clipboardPermissionRequestBlockedUntil = 0;
    return { status: "BLOCKED", reason: "CLIPBOARD_PERMISSION_RETRY" };
  }
  if (result.status === "BLOCKED" && result.reason === "CLIPBOARD_UNAVAILABLE") {
    // A user can revoke the optional permission after bootstrap. Do not retry
    // in this activation; make the next fresh click re-enter the broker path.
    clipboardReadPermissionState = "denied";
  }
  return result;
}

let transientStatusHandle: number | null = null;

function showTransientStatus(message: string, tone: "info" | "error" = "info"): void {
  if (!document.body) return;
  let status = document.querySelector<HTMLElement>("[data-planloop-transient-status]");
  if (!status) {
    status = document.createElement("div");
    status.dataset.planloopTransientStatus = "true";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    document.body.append(status);
  }
  status.dataset.tone = tone;
  status.textContent = message;
  status.hidden = false;
  if (transientStatusHandle !== null) window.clearTimeout(transientStatusHandle);
  transientStatusHandle = window.setTimeout(() => {
    status!.hidden = true;
    transientStatusHandle = null;
  }, 3200);
}

function showFailOpenStatus(): void {
  if (failOpenStatusShown) return;
  failOpenStatusShown = true;
  showTransientStatus("PlanLoop 暫時無法確認 ChatGPT 對話結構，因此沒有隱藏任何內容。你仍可正常使用 ChatGPT；稍後重新整理即可再試。");
}

function populateFloatingLogoMenu({ menu, close, collapsedCount }: FloatingLogoMenuContext): void {
  const restoreSession = session;
  if (collapsedCount > 0 && restoreSession?.isActive()) {
    const status = document.createElement("div");
    status.className = "planloop-floating-logo-menu__status";
    status.dataset.planloopOwned = "floating-logo-restore-status";
    status.setAttribute("role", "none");
    status.textContent = `已收起 ${collapsedCount} 則`;
    const restore = document.createElement("button");
    restore.type = "button";
    restore.setAttribute("role", "menuitem");
    restore.dataset.planloopOwned = "floating-logo-restore";
    restore.dataset.planloopRestoreAction = "all";
    restore.textContent = "恢復全部";
    restore.addEventListener("click", () => {
      close();
      if (restoreSession !== session || !restoreSession.isActive()) return;
      if (!hasReadyFloatingLogo()) {
        // A stale menu can outlive a detached launcher. Restore the content
        // before rebuilding the presentation so an unavailable action never
        // leaves the conversation hidden without a recovery target.
        restoreSession.restore();
        session = null;
        setFloatingCollapsedCount(0);
        void ensureFloatingLogo();
        markState("FAIL_OPEN_NO_SAFE_FOCUS_TARGET");
        return;
      }
      floatingLogo?.element.focus();
      restoreSession.restore();
      floatingLogo?.setCollapsedCount(restoreSession.collapsedCount);
    });
    menu.append(status, restore);
    const separator = document.createElement("div");
    separator.dataset.planloopOwned = "floating-logo-restore-separator";
    separator.setAttribute("role", "separator");
    menu.append(separator);
    const hint = document.createElement("div");
    hint.className = "planloop-floating-logo-menu__hint";
    hint.dataset.planloopOwned = "floating-logo-restore-hint";
    hint.setAttribute("role", "none");
    hint.textContent = "搜尋、列印或匯出前請先恢復";
    menu.append(hint);
  }
  const actions: Array<{ label: string; message: RuntimeMessage }> = [
    { label: "開啟 PlanLoop 面板", message: { type: "OPEN_SIDE_PANEL_REQUEST", action: "panel" } },
    // Discussion mutations remain panel-owned.  The action discriminator lets
    // the panel focus the requested flow without allowing the launcher to
    // mutate windows or discussion state directly.
    { label: "雙視窗自動討論", message: { type: "OPEN_SIDE_PANEL_REQUEST", action: "two-window-discussion" } },
    { label: "最近討論", message: { type: "OPEN_SIDE_PANEL_REQUEST", action: "recent-discussions" } },
  ];
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.textContent = action.label;
    button.addEventListener("click", () => {
      close();
      void sendRuntimeRequest(action.message);
    });
    menu.append(button);
  }
}

function setFloatingCollapsedCount(count: number): void {
  floatingLogo?.setCollapsedCount(count);
}

function disposeCollapseSession(restoreContent = false): void {
  const current = session;
  current?.dispose();
  if (restoreContent && current) {
    // `dispose()` intentionally keeps detached roots collapsed. When the
    // current page is still live (settings, route, or visibility teardown),
    // remove only our reversible marker so disabling the feature cannot leave
    // ChatGPT content hidden without a restore surface.
    for (const message of current.collapsed) {
      message.element.removeAttribute(COLLAPSED_ATTRIBUTE);
      message.collapsed = false;
    }
  }
  session = null;
  floatingLogo?.closeMenu();
  setFloatingCollapsedCount(0);
}

function hasReadyFloatingLogo(): boolean {
  const element = floatingLogo?.element;
  return Boolean(element?.isConnected
    && document.body?.contains(element)
    && !element.disabled
    && element.getAttribute("aria-disabled") !== "true");
}

function runtimeEnabled(): boolean {
  return extensionSettings.safeCollapseEnabled
    || extensionSettings.quickActions.some(action => action.enabled && action.label.trim() && action.prompt.trim())
    || extensionSettings.pinnedAssistantMessages.length > 0
    || Boolean(document.querySelector(SELECTORS.composer))
    || FIXED_COMPOSER_CLIPBOARD_ACTION_ENABLED;
}

function currentPinnedMessageIds(): ReadonlySet<string> {
  return new Set(
    extensionSettings.pinnedAssistantMessages
      .filter(target => target.conversationKey === location.pathname)
      .map(target => target.messageId),
  );
}

function isPinnedMessage(message: HTMLElement): boolean {
  const id = message.dataset.messageId?.trim();
  return Boolean(id && currentPinnedMessageIds().has(id));
}

function canPinMessage(message: HTMLElement): boolean {
  if (message.dataset.messageAuthorRole !== "assistant") return false;
  const messageId = message.dataset.messageId?.trim();
  if (!messageId) return false;
  // Resolve stability from the current DOM snapshot rather than a possibly
  // stale navigation index. ChatGPT can replace message nodes during restore;
  // a unique current message id is the authoritative stable identity.
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY") return false;
  const matches = health.messages.filter(candidate => candidate.dataset.messageId?.trim() === messageId);
  return matches.length === 1 && matches[0] === message;
}

async function togglePinnedMessage(message: HTMLElement): Promise<void> {
  const messageId = message.dataset.messageId?.trim();
  if (!messageId) return;
  const conversationKey = location.pathname;
  const pinned = extensionSettings.pinnedAssistantMessages.some(
    target => target.conversationKey === conversationKey && target.messageId === messageId,
  );
  const request: PinRequest = {
    role: "assistant",
    conversationKey,
    messageId,
    preview: message.textContent?.replace(/\s+/g, " ").trim().slice(0, 300),
  };
  const sendMutation = () => sendRuntimeRequest<PinMutationResponse>({
    type: pinned ? "REMOVE_PIN" : "SET_PIN",
    request,
  });
  let response = await sendMutation();
  // A cold service worker can miss the first request while it is waking after
  // a page/lifecycle transition. SET_PIN is idempotent, so one bounded retry
  // is safe and prevents a transient wake-up failure from losing a deliberate
  // user action. Removal stays single-shot to avoid masking a stale state.
  if (!response?.ok && !pinned) {
    await new Promise<void>(resolve => setTimeout(resolve, 100));
    response = await sendMutation();
  }
  if (!response?.ok) {
    showTransientStatus(response?.message ?? "收藏失敗，請稍後再試。", "error");
    return;
  }
  applyPinnedAssistantMessages(response.pinned);
  const health = inspectSelectorHealth(document);
  if (health.root) {
    renderQuickActionUi(
      health.root,
      health.messages,
      health.messages.some(candidate => candidate.dataset.messageStreaming === "true"),
    );
  }
  schedule();
  if (response.evictedCount > 0) {
    showTransientStatus(`已加入稍後查看，並移除最舊 ${response.evictedCount} 則收藏。`);
  } else if (response.operation === "removed") {
    showTransientStatus("已從稍後查看移除。");
  } else {
    showTransientStatus("已加入稍後查看。");
  }
}

type SelectorInspection = ReturnType<typeof inspectSelectorHealth>;

function currentPanelSnapshot(
  health: SelectorInspection = inspectSelectorHealth(document),
  knownIndex: ConversationNavigationIndex | null = null,
): PanelSnapshot | null {
  if (!health.root) return null;
  const index = knownIndex ?? buildConversationNavigationIndex(health.messages);
  return {
    tabId: -1,
    conversationKey: location.pathname,
    supportedChatGptPage: true,
    contentRuntimeId,
    snapshotRevision: navigationRevision,
    nodes: index.nodes,
    pinned: extensionSettings.pinnedAssistantMessages,
  };
}

function publishActiveNode(nodeKey: string, railAlreadySynced = false): void {
  if (nodeKey === activeNodeKey) return;
  activeNodeKey = nodeKey;
  if (!railAlreadySynced) conversationRail?.setActive(nodeKey);
  navigationRevision += 1;
  sendRuntimeMessage({
    type: "ACTIVE_MESSAGE_CHANGED",
    contentRuntimeId,
    snapshotRevision: navigationRevision,
    nodeKey,
  });
}

function installNavigationObserver(index: ConversationNavigationIndex): void {
  navigationObserver?.disconnect();
  navigationObserver = null;
  if (navigationScrollListener) window.removeEventListener("scroll", navigationScrollListener, true);
  navigationScrollListener = null;
  if (navigationScrollRaf !== null) {
    cancelAnimationFrame(navigationScrollRaf);
    navigationScrollRaf = null;
  }
  if (typeof IntersectionObserver === "undefined") return;
  const observer = new IntersectionObserver(entries => {
    const visible = entries
      .filter(entry => entry.isIntersecting)
      .sort((left, right) => right.intersectionRatio - left.intersectionRatio)[0];
    const element = visible?.target as HTMLElement | undefined;
    if (!element) return;
    const nodeKey = [...index.elements.entries()].find(([, candidate]) => candidate === element)?.[0];
    if (nodeKey) publishActiveNode(nodeKey);
  }, { threshold: [0.1, 0.5, 0.9] });
  for (const element of index.elements.values()) observer.observe(element);
  navigationObserver = observer;

  const onScroll = (): void => {
    if (navigationScrollRaf !== null) return;
    navigationScrollRaf = requestAnimationFrame(() => {
      navigationScrollRaf = null;
      const nodeKey = initialVisibleNodeKey(index);
      if (nodeKey) publishActiveNode(nodeKey);
    });
  };
  navigationScrollListener = onScroll;
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
}

function navigationViewport(index: ConversationNavigationIndex): { top: number; bottom: number; center: number } {
  const firstElement = index.elements.values().next().value as HTMLElement | undefined;
  let ancestor = firstElement?.parentElement;
  while (ancestor) {
    const style = window.getComputedStyle(ancestor);
    const scrollable = ancestor.scrollHeight > ancestor.clientHeight + 1
      && /(auto|scroll|overlay)/.test(style.overflowY);
    if (scrollable) {
      const rect = ancestor.getBoundingClientRect();
      const top = Math.max(0, rect.top);
      const bottom = Math.min(window.innerHeight, rect.bottom);
      if (bottom > top) return { top, bottom, center: top + (bottom - top) / 2 };
    }
    ancestor = ancestor.parentElement;
  }
  return { top: 0, bottom: window.innerHeight, center: window.innerHeight / 2 };
}

function initialVisibleNodeKey(index: ConversationNavigationIndex): string | undefined {
  const viewport = navigationViewport(index);
  let best: { key: string; distance: number } | undefined;
  for (const [nodeKey, element] of index.elements.entries()) {
    const rect = element.getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
    const distance = Math.abs((rect.top + rect.bottom) / 2 - viewport.center);
    if (!best || distance < best.distance) best = { key: nodeKey, distance };
  }
  // A freshly restored/headless document can briefly report no measurable
  // viewport even though its nodes are ready. Keep one deterministic active
  // node instead of publishing an empty active state; the next visibility
  // update will replace it when geometry becomes measurable.
  return best?.key ?? index.nodes[0]?.nodeKey;
}

function publishNavigationSnapshot(force = false, knownHealth?: SelectorInspection): void {
  const health = knownHealth ?? inspectSelectorHealth(document);
  if (health.health !== "HEALTHY" || !health.root) return;
  const nextIndex = buildConversationNavigationIndex(health.messages);
  const nextSignature = JSON.stringify(nextIndex.nodes.map(node => ({
    nodeKey: node.nodeKey,
    messageId: node.messageId,
    role: node.role,
    preview: node.preview,
    identityQuality: node.identityQuality,
  })));
  const structureChanged = force || nextSignature !== navigationStructureSignature;
  navigationIndex = nextIndex;
  if (activeNodeKey && !nextIndex.nodes.some(node => node.nodeKey === activeNodeKey)) activeNodeKey = undefined;
  const nextActiveNodeKey = activeNodeKey ?? initialVisibleNodeKey(nextIndex);
  const activeNodeChanged = nextActiveNodeKey !== activeNodeKey;
  if (structureChanged || activeNodeChanged || !conversationRail) {
    conversationRail ??= createConversationRail(document);
    conversationRail.sync(nextIndex, nextActiveNodeKey);
    installNavigationObserver(nextIndex);
  }
  const pendingActiveNodeKey = activeNodeChanged && nextActiveNodeKey ? nextActiveNodeKey : undefined;
  activeNodeKey = pendingActiveNodeKey ?? nextActiveNodeKey;
  if (!structureChanged) {
    if (pendingActiveNodeKey) {
      activeNodeKey = undefined;
      publishActiveNode(pendingActiveNodeKey, true);
    }
    return;
  }
  navigationStructureSignature = nextSignature;
  navigationRevision += 1;
  const snapshot = currentPanelSnapshot(health, nextIndex);
  if (!snapshot) return;
  sendRuntimeMessage({ type: "FULL_SNAPSHOT", snapshot });
  if (!contentReadySent) {
    contentReadySent = true;
    sendRuntimeMessage({ type: "CONTENT_READY", snapshot });
  }
  if (pendingActiveNodeKey) {
    activeNodeKey = undefined;
    publishActiveNode(pendingActiveNodeKey, true);
  }
}

function scheduleNavigationRefresh(): void {
  if (document.hidden || navigationRefreshHandle !== null) return;
  navigationRefreshHandle = globalThis.setTimeout(() => {
    navigationRefreshHandle = null;
    const health = inspectSelectorHealth(document);
    if (health.health !== "HEALTHY" || !health.root) return;
    publishNavigationSnapshot(false, health);
  }, NAVIGATION_REFRESH_INTERVAL_MS);
}

function ensureFloatingLogo(): Promise<void> {
  if (typeof chrome === "undefined") return Promise.resolve();
  if (floatingLogo && hasReadyFloatingLogo()) {
    setFloatingCollapsedCount(session?.isActive() ? session.collapsedCount : 0);
    return Promise.resolve();
  }
  if (floatingLogo) {
    floatingLogo.destroy();
    floatingLogo = null;
  }
  if (floatingLogoEnsurePromise) return floatingLogoEnsurePromise;

  floatingLogoEnsurePromise = (async () => {
    try {
      // Keep the button from becoming actionable before the worker has
      // completed the tab-specific Side Panel enablement. The request is
      // bounded so a stale extension context cannot block self-healing.
      const prepare = chrome.runtime?.sendMessage?.({ type: "PANEL_PREPARE" } as RuntimeMessage)
        ?.catch(() => undefined);
      if (prepare) {
        await Promise.race([
          prepare,
          new Promise<void>(resolve => setTimeout(resolve, 2000)),
        ]);
      }
      const existingLogo = document.querySelector<HTMLElement>("[data-planloop-floating-logo]");
      if (existingLogo?.isConnected) {
        // A BFCache/extension-reload can leave an orphaned launcher DOM node
        // without its in-memory handle. Reclaim only nodes carrying our
        // ownership marker; never remove page-owned lookalikes.
        if (existingLogo.dataset.planloopOwned !== "floating-logo") return;
        existingLogo.remove();
      }
      for (const menu of document.querySelectorAll<HTMLElement>('[data-planloop-owned="floating-logo-menu"]')) {
        menu.remove();
      }
      const storage = chrome.storage?.local ? {
        read: async () => {
          try {
            const result = await chrome.storage.local.get("floatingLogoPosition");
            const position = result.floatingLogoPosition;
            if (!position || typeof position !== "object") return undefined;
            const candidate = position as { left?: unknown; top?: unknown };
            return typeof candidate.left === "number" && typeof candidate.top === "number"
              ? { left: candidate.left, top: candidate.top }
              : undefined;
          } catch {
            return undefined;
          }
        },
        write: async (position: { left: number; top: number }) => {
          try {
            await chrome.storage.local.set({ floatingLogoPosition: position });
          } catch {
            // Ignore writes after the extension has been reloaded.
          }
        },
      } : undefined;
      floatingLogo = createFloatingLogo(document, {
        storage,
        onOpen: () => {
          void requestPanelToggle();
        },
        onMenu: populateFloatingLogoMenu,
      });
      setFloatingCollapsedCount(session?.isActive() ? session.collapsedCount : 0);
    } catch {
      // The content page may still be alive while its extension context is gone.
    } finally {
      floatingLogoEnsurePromise = null;
      if (hasReadyFloatingLogo()) schedule();
    }
  })();
  return floatingLogoEnsurePromise;
}

export function executeQuickAction(
  action: QuickAction,
  mode: "fill" | "send",
  selection: ComposerSelection | null,
  streaming: boolean,
  expectedComposer?: ExpectedComposer,
): QuickActionCommandOutcome {
  const health = inspectSelectorHealth(document);
  const currentlyStreaming = streaming || health.messages.some(message => message.dataset.messageStreaming === "true");
  if (health.health !== "HEALTHY") return { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" };
  if (mode === "send" && currentlyStreaming) return { status: "BLOCKED", reason: "STREAMING" };
  if (mode === "fill") {
    return fillQuickActionComposerWithResult(document, action.prompt, selection, expectedComposer)
      .then(fillResult => fillResult.status === "BLOCKED"
        ? { status: "BLOCKED", reason: fillResult.reason }
        : { status: "FILLED" });
  }
  const fillResult = fillComposerWithResult(document, action.prompt, selection, expectedComposer);
  if (fillResult.status === "BLOCKED") return { status: "BLOCKED", reason: fillResult.reason };
  return submitComposer(document, expectedComposer) ? { status: "SENT" } : { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
}

function quickActionResultMessage(result: QuickActionCommandResult): { message: string; tone: "info" | "error" } | null {
  if (result.status === "PARTIAL") return { message: "圖片已加入，但文字未能插入；已保留草稿，未自動送出。", tone: "info" };
  if (result.status !== "BLOCKED") return null;
  switch (result.reason) {
    case "SELECTOR_UNHEALTHY": return { message: "目前無法插入。", tone: "error" };
    case "COMPOSER_NOT_FOUND": return { message: "目前找不到 ChatGPT 輸入框。", tone: "error" };
    case "COMPOSER_REPLACED": return { message: "輸入框剛更新，請再按一次。", tone: "error" };
    case "COMPOSER_UNAVAILABLE": return { message: "目前無法安全使用這個輸入框，請稍後再試。", tone: "error" };
    case "COMPOSER_UNSUPPORTED": return { message: "目前無法安全寫入這種輸入框。", tone: "error" };
    case "INSERT_REJECTED": return { message: "ChatGPT 暫時未接受這次插入。", tone: "error" };
    case "INSERT_FAILED": return { message: "這次插入狀態無法確認，請先檢查輸入框再重試。", tone: "error" };
    case "PARTIAL_INSERT_ABORTED": return { message: "內容未完整插入，已停止以避免重複。", tone: "error" };
    case "HOST_COMMIT_NOT_PERSISTED": return { message: "ChatGPT 尚未保留這段提示詞；未送出，請檢查輸入框後再試。", tone: "error" };
    case "STREAMING": return { message: "回答串流中，暫時不能送出。", tone: "error" };
    case "SEND_UNAVAILABLE": return { message: "已插入，但目前無法自動送出。", tone: "error" };
    case "CLIPBOARD_UNAVAILABLE": return { message: "無法讀取剪貼簿，請確認權限後再試。", tone: "error" };
    case "CLIPBOARD_EMPTY": return { message: "剪貼簿沒有可貼上的文字或圖片。", tone: "error" };
    case "CLIPBOARD_UNSUPPORTED": return { message: "目前不支援這種剪貼簿內容。", tone: "error" };
    case "CLIPBOARD_UNSUPPORTED_FILE": return { message: "這類檔案請使用 ⌘V / Ctrl+V 貼上。", tone: "error" };
    case "CLIPBOARD_LARGE_TEXT": return { message: "內容太長，請使用 ⌘V / Ctrl+V 讓 ChatGPT 以附件方式貼上。", tone: "error" };
    case "ATTACHMENT_UNAVAILABLE": return { message: "找不到可接收圖片附件的位置。", tone: "error" };
    case "ATTACHMENT_NOT_READY": return { message: "圖片已加入，但尚未完成上傳，因此未送出。", tone: "error" };
    case "LONG_TEXT_SEND_NOT_READY": return { message: "長文字附件仍在處理，內容已保留；稍後再按 ↵ 只重試送出", tone: "info" };
    case "CLIPBOARD_PERMISSION_RETRY": return { message: "已允許剪貼簿讀取，請再按一次 ↵。", tone: "error" };
    case "CLIPBOARD_PERMISSION_DENIED": return { message: "未允許讀取剪貼簿；未貼入或送出。", tone: "error" };
    case "USER_GESTURE_REQUIRED": return { message: "請直接點擊按鈕；未讀取剪貼簿。", tone: "error" };
    default: return null;
  }
}

function refreshQuickActionPrioritySnapshot(composerMount = activeComposerMount(document)): void {
  quickActionPriorityOrderIds = getQuickActionPriorityOrder(
    extensionSettings.quickActions,
    extensionSettings.quickActionPinnedIds,
    extensionSettings.quickActionUsage,
  ).map(action => action.id);
  quickActionPriorityActionsKey = JSON.stringify(extensionSettings.quickActions);
  quickActionPriorityPinnedKey = JSON.stringify(extensionSettings.quickActionPinnedIds);
  quickActionPriorityConversationKey = activeConversationIdentityKey;
  quickActionPriorityComposer = composerMount?.composer ?? null;
  quickActionPriorityAnchor = composerMount?.anchor ?? null;
  quickActionPriorityInitialized = true;
}

function ensureQuickActionPrioritySnapshot(composerMount: ReturnType<typeof activeComposerMount>): void {
  if (!quickActionPriorityInitialized
    || quickActionPriorityActionsKey !== JSON.stringify(extensionSettings.quickActions)
    || quickActionPriorityPinnedKey !== JSON.stringify(extensionSettings.quickActionPinnedIds)
    || quickActionPriorityConversationKey !== activeConversationIdentityKey
    || quickActionPriorityComposer !== (composerMount?.composer ?? null)
    || quickActionPriorityAnchor !== (composerMount?.anchor ?? null)) {
    refreshQuickActionPrioritySnapshot(composerMount);
  }
}

function quickActionPriorityUiState(): QuickActionPriorityUiState {
  return {
    pinnedIds: [...extensionSettings.quickActionPinnedIds],
    usage: { ...extensionSettings.quickActionUsage },
    orderedActionIds: [...quickActionPriorityOrderIds],
  };
}

function renderQuickActionUi(root: HTMLElement, messages: readonly HTMLElement[], streaming: boolean): void {
  const composerMount = activeComposerMount(document);
  const pinnedIds = currentPinnedMessageIds();
  for (const message of messages) {
    if (pinnedIds.has(message.dataset.messageId?.trim() ?? "")) message.dataset.planloopPinned = "true";
    else delete message.dataset.planloopPinned;
  }
  const latestAssistant = [...messages].reverse().find(message =>
    message.dataset.messageAuthorRole === "assistant" && message.dataset.messageStreaming !== "true",
  ) ?? null;
  const enabledActions = extensionSettings.quickActions.filter(action => action.enabled && action.label.trim() && action.prompt.trim());
  ensureQuickActionPrioritySnapshot(composerMount);
  const pinnedIdList = [...pinnedIds].sort();
  const signature = JSON.stringify({
    latest: latestAssistant?.dataset.messageId ?? null,
    actions: enabledActions,
    // The persisted reply value is a legacy compatibility field. It is no
    // longer a user-visible or runtime surface and must not trigger a UI
    // rebuild when it changes.
    composerCollapsed: extensionSettings.quickActionToolbarCollapse.composer,
    pinnedIds: pinnedIdList,
    streaming,
  });
  if (
    quickActionUi
    && quickActionUiRoot === root
    && quickActionUiSignature === signature
    && quickActionUi.isMountedTo(composerMount)
  ) return;
  disposeQuickActionUi();
  quickActionUiRoot = root;
  quickActionUiSignature = signature;
  if (enabledActions.length === 0 && !document.querySelector(SELECTORS.composer)) return;
  const hasComposer = Boolean(document.querySelector<HTMLElement>(SELECTORS.composer));
  if (
    enabledActions.length === 0
    && !hasComposer
    && messages.every(message => message.dataset.messageAuthorRole !== "assistant")
  ) return;
  quickActionUi = createQuickActionUi(document, root, latestAssistant, extensionSettings.quickActions, {
    composer: extensionSettings.quickActionToolbarCollapse.composer,
  }, streaming, {
    onCommand: (action, mode, selection, expectedComposer) => executeQuickAction(action, mode, selection, streaming, expectedComposer),
    onClipboardCommand: (mode, selection, activation, expectedComposer) => executeClipboardFromToolbar(mode, selection, streaming, activation, expectedComposer),
    onCommandFeedback: result => {
      const feedback = quickActionResultMessage(result);
      if (feedback) showTransientStatus(feedback.message, feedback.tone);
    },
    getQuickActionPriorityState: quickActionPriorityUiState,
    onQuickActionPinToggle: async actionId => {
      const result = await toggleQuickActionPinned(actionId);
      if (result !== "PINNED" && result !== "UNPINNED") return false;
      refreshQuickActionPrioritySnapshot(composerMount);
      return true;
    },
    onQuickActionCommandResult: (actionId, result) => {
      if (result.status === "FILLED" || result.status === "SENT") {
        void recordQuickActionSuccess(actionId);
      }
    },
    onToolbarCollapseChange: collapsed => {
      void persistQuickActionToolbarCollapse(collapsed).catch(() => undefined);
      if (!collapsed) {
        refreshQuickActionPrioritySnapshot(composerMount);
        schedule();
      }
    },
    onComposerMountChange: () => schedule(),
    canPin: canPinMessage,
    isPinned: isPinnedMessage,
    onTogglePin: message => { void togglePinnedMessage(message); },
  });
}

function disposeQuickActionUi(): void {
  quickActionUi?.dispose();
  quickActionUi = null;
  quickActionUiRoot = null;
  quickActionUiSignature = "";
}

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
  benchmarkRun.emitted = true;
  benchmarkRun.recorder.startPhase("integrity_assertions");
  requestAnimationFrame(() => {
    if (!benchmarkRun) return;
    benchmarkRun.recorder.endPhase("integrity_assertions");
    const snapshot = benchmarkRun.recorder.finalize();
    emitBenchmarkMetrics({
      trial_id: snapshot.identity.trialId,
      condition: snapshot.identity.condition,
      measurement_relock: snapshot,
      observer_callback_count: observerCallbackCount,
      observer_work_total_ms: observerWorkTotalMs,
      collapse_duration_ms: session?.collapseDurationMs ?? 0,
      restore_duration_ms: session?.restoreDurationMs ?? 0,
    });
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

function markState(code: Parameters<typeof setDiagnosticMarker>[1]): void {
  const marker = setDiagnosticMarker(document, code, extensionSettings.diagnosticsEnabled);
  if (!extensionSettings.diagnosticsEnabled) {
    clearOptionalDiagnosticMarkerDetails(marker);
    return;
  }
  marker.dataset.planloopObserverCallbacks = String(observerCallbackCount);
  marker.dataset.planloopObserverWorkMs = String(Math.round(observerWorkTotalMs * 100) / 100);
  marker.dataset.planloopLastReconcileMs = String(Math.round(lastReconcileDurationMs * 100) / 100);
  marker.dataset.planloopRetainedMessages = String(extensionSettings.retainedMessages);
  marker.dataset.planloopCollapseThreshold = String(extensionSettings.collapseThreshold);
  marker.dataset.planloopMutationDebounceMs = String(extensionSettings.mutationDebounceMs);
  marker.dataset.planloopSkipStreaming = String(extensionSettings.skipWhileStreaming);
  marker.dataset.planloopBuildId = extensionSettings.buildId;
}

function reconcile(): void {
  const startedAt = performance.now();
  let streaming = false;
  try {
    const health = inspectSelectorHealth(document);
    if (health.health !== "HEALTHY" || !health.root) {
      disposeQuickActionUi();
      disposeCollapseSession(true);
      markState("FAIL_OPEN_SELECTOR_UNHEALTHY");
      closeBootstrap();
      return;
    }
    const identity = lifecycle.identity(location.pathname, health.root);
    const identityKey = lifecycle.key(identity);
    const rootChanged = activeConversationRoot !== health.root;
    const conversationChanged = activeConversationIdentityKey !== null && activeConversationIdentityKey !== identityKey;
    if (rootChanged) {
      floatingLogo?.closeMenu();
      disposeCollapseSession(true);
      conversationScanCache.invalidateAll();
      setConversationObserver(health.root);
    }
    if (conversationChanged) {
      floatingLogo?.closeMenu();
      disposeCollapseSession(true);
      conversationScanCache.invalidateAll();
    }
    activeConversationIdentityKey = identityKey;
    activeConversationRoot = health.root;
    streaming = health.messages.some(message => message.dataset.messageStreaming === "true");
    publishNavigationSnapshot(conversationChanged || rootChanged, health);
    renderQuickActionUi(health.root, health.messages, streaming);
    if (!extensionSettings.safeCollapseEnabled) {
      disposeCollapseSession(true);
      markState("ACTIVE");
      closeBootstrap();
      return;
    }
    if (lifecycle.isRestoreLatched(identity)) {
      setFloatingCollapsedCount(0);
      closeBootstrap();
      return;
    }
    if (session?.isActive()) {
      if (!hasReadyFloatingLogo()) {
        // Never leave a live collapse session without a reachable restore
        // target. Restore immediately and keep the conversation fail-open
        // while the launcher is rebuilt.
        session.restore();
        session = null;
        floatingLogo?.closeMenu();
        setFloatingCollapsedCount(0);
        void ensureFloatingLogo();
        markState("FAIL_OPEN_NO_SAFE_FOCUS_TARGET");
        closeBootstrap();
        return;
      }
      setFloatingCollapsedCount(session.collapsedCount);
      closeBootstrap();
      return;
    }
    if (session && !session.isActive()) setFloatingCollapsedCount(0);
    session = null;
    const index = conversationScanCache.get(health.root, health.messages, { assumeCurrentStructure: true });
    if (!index.ok) {
      showFailOpenStatus();
      markState("FAIL_OPEN_SELECTOR_UNHEALTHY");
      closeBootstrap();
      return;
    }
    const targets = collapsibleMessages(
      index.messages,
      extensionSettings.retainedMessages,
      extensionSettings.collapseThreshold,
      currentPinnedMessageIds(),
    );
    if (targets.length === 0) {
      setFloatingCollapsedCount(0);
      markState("ACTIVE");
      closeBootstrap();
      return;
    }
    const launcher = floatingLogo;
    if (!launcher || !hasReadyFloatingLogo()) {
      // ensureFloatingLogo() is asynchronous (PANEL_PREPARE can take up to
      // two seconds). Keep all messages visible until the launcher is live.
      setFloatingCollapsedCount(0);
      void ensureFloatingLogo();
      markState("FAIL_OPEN_NO_SAFE_FOCUS_TARGET");
      closeBootstrap();
      return;
    }
    closeBootstrap();
    if (benchmarkRun?.condition === "retained_40_current_strategy") benchmarkRun.recorder.startPhase("initial_collapse");
    session = collapseMessages(document, targets, {
      focusTarget: launcher.element,
      onCollapsedCountChanged: setFloatingCollapsedCount,
      onRestored: () => {
        lifecycle.latchRestore(identity);
        setFloatingCollapsedCount(0);
        markState("RESTORED");
      },
    });
    setFloatingCollapsedCount(session?.collapsedCount ?? 0);
    if (benchmarkRun?.condition === "retained_40_current_strategy") benchmarkRun.recorder.endPhase("initial_collapse");
    if (!session) showFailOpenStatus();
    markState(session ? "ACTIVE" : "FAIL_OPEN_NO_SAFE_FOCUS_TARGET");
  } finally {
    lastReconcileDurationMs = performance.now() - startedAt;
    observerWorkTotalMs += lastReconcileDurationMs;
    publishPerformanceSnapshot(streaming);
  }
}

function schedule(): void {
  if (document.hidden) return;

  // Use a trailing debounce so a conversation switch can finish rendering
  // before we scan and mutate hundreds of message nodes.
  if (debounceHandle !== null) {
    clearTimeout(debounceHandle);
    debounceHandle = null;
  }
  if (rafHandle !== null) {
    cancelAnimationFrame(rafHandle);
    rafHandle = null;
  }

  const run = () => {
    debounceHandle = null;
    rafHandle = requestAnimationFrame(() => {
      rafHandle = null;
      reconcile();
    });
  };
  debounceHandle = globalThis.setTimeout(run, extensionSettings.mutationDebounceMs);
}

function isExtensionOwnedNode(node: Element | null): boolean {
  return Boolean(node?.closest?.(
    "[data-planloop-owned], [data-planloop-companion-marker]",
  ));
}

function containsConversationBoundary(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches("main, [data-message-author-role]") || Boolean(
    node.querySelector("main, [data-message-author-role]"),
  );
}

function containsConversationRoot(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches(SELECTORS.conversationRoot) || Boolean(node.querySelector(SELECTORS.conversationRoot));
}

function removesActiveConversationRoot(node: Node): boolean {
  return Boolean(activeConversationRoot
    && (node === activeConversationRoot || (node instanceof Element && node.contains(activeConversationRoot))));
}

function containsComposerBoundary(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches(SELECTORS.composer) || Boolean(node.querySelector(SELECTORS.composer));
}

function containsReadableText(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  if (isExtensionOwnedNode(element)) return false;
  return Boolean(node.textContent?.replace(/\s+/g, " ").trim());
}

function containsMessageStructure(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches(SELECTORS.message) || Boolean(node.querySelector(SELECTORS.message));
}

function mutationAffectsConversation(record: MutationRecord): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (isExtensionOwnedNode(target)) return false;

  if (record.type === "attributes") {
    if (record.attributeName === COLLAPSED_ATTRIBUTE) return false;
    if (record.attributeName === "data-message-streaming") {
      conversationScanCache.invalidateDerived();
      return !extensionSettings.skipWhileStreaming || target?.getAttribute("data-message-streaming") !== "true";
    }
    if (record.attributeName === "data-message-id") conversationScanCache.invalidateAll();
    return record.attributeName === "data-message-id";
  }

  if (!shouldProcessStreamingMutation(record, extensionSettings.skipWhileStreaming)) return false;

  if (target?.closest?.(SELECTORS.message)) {
    if (record.type === "characterData") return true;
    if ([...record.addedNodes, ...record.removedNodes].some(containsMessageStructure)) conversationScanCache.invalidateAll();
    return [...record.addedNodes, ...record.removedNodes].some(containsReadableText);
  }
  if ([...record.addedNodes, ...record.removedNodes].some(containsMessageStructure)) conversationScanCache.invalidateAll();
  return [...record.addedNodes, ...record.removedNodes].some(containsConversationBoundary);
}

function setConversationObserver(root: HTMLElement | null): void {
  observer?.disconnect();
  observer = null;
  activeConversationRoot = root;
  if (!root) return;

  observer = new MutationObserver(records => {
    const navigationRelevant = records.some(shouldRefreshNavigationForMutation);
    const conversationRelevant = records.some(mutationAffectsConversation);
    const composerRelevant = records.some(record =>
      record.type === "childList"
        && [...record.addedNodes, ...record.removedNodes].some(containsComposerBoundary),
    );
    if (!navigationRelevant && !conversationRelevant && !composerRelevant) return;
    observerCallbackCount += 1;
    if (navigationRelevant) scheduleNavigationRefresh();
    if (conversationRelevant || composerRelevant) schedule();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["data-message-id", "data-message-streaming"],
  });
}

function connect(): void {
  if (observer || routeObserverCleanup || document.hidden || !runtimeEnabled()) return;
  ensureFloatingLogo();
  rootDiscoveryObserver = new MutationObserver(records => {
    const activeRootRemoved = records.some(record =>
      [...record.removedNodes].some(removesActiveConversationRoot),
    );
    const rootMayHaveBeenReplaced = !activeConversationRoot || !activeConversationRoot.isConnected || activeRootRemoved;
    const replacementRootAdded = rootMayHaveBeenReplaced && records.some(record =>
      [...record.addedNodes].some(containsConversationRoot),
    );
    if (!activeRootRemoved && !replacementRootAdded) return;
    observerCallbackCount += 1;

    // Attach to the replacement root immediately. This lets the observer see
    // the rest of the conversation load, so the trailing debounce keeps
    // deferring reconciliation until ChatGPT becomes quiet.
    const nextRoot = document.querySelector<HTMLElement>(SELECTORS.conversationRoot);
    if (nextRoot !== activeConversationRoot) {
      floatingLogo?.closeMenu();
      disposeCollapseSession(true);
      setConversationObserver(nextRoot);
    }
    scheduleNavigationRefresh();
    schedule();
  });
  const discoveryTarget = document.body ?? document.documentElement;
  rootDiscoveryObserver.observe(discoveryTarget, { childList: true, subtree: true });
  setConversationObserver(document.querySelector<HTMLElement>(SELECTORS.conversationRoot));
  routeObserverCleanup = createRouteObserver(window, () => {
    floatingLogo?.closeMenu();
    disposeCollapseSession(true);
    ensureFloatingLogo();
    scheduleNavigationRefresh();
    schedule();
  });
  scheduleNavigationRefresh();
  schedule();
}

function disconnect(): void {
  setPanelLifecycleState("UNKNOWN");
  floatingLogo?.closeMenu();
  observer?.disconnect();
  observer = null;
  rootDiscoveryObserver?.disconnect();
  rootDiscoveryObserver = null;
  routeObserverCleanup?.();
  routeObserverCleanup = null;
  activeConversationRoot = null;
  conversationScanCache.invalidateAll();
  if (debounceHandle !== null) {
    clearTimeout(debounceHandle);
    debounceHandle = null;
  }
  if (rafHandle !== null) {
    cancelAnimationFrame(rafHandle);
    rafHandle = null;
  }
  if (navigationRefreshHandle !== null) {
    clearTimeout(navigationRefreshHandle);
    navigationRefreshHandle = null;
  }
  if (performanceSendTimer !== null) {
    window.clearTimeout(performanceSendTimer);
    performanceSendTimer = null;
  }
  pendingPerformanceSnapshot = null;
  disposeQuickActionUi();
  navigationObserver?.disconnect();
  navigationObserver = null;
  if (navigationScrollListener) window.removeEventListener("scroll", navigationScrollListener, true);
  navigationScrollListener = null;
  if (navigationScrollRaf !== null) {
    cancelAnimationFrame(navigationScrollRaf);
    navigationScrollRaf = null;
  }
  conversationRail?.destroy();
  conversationRail = null;
  navigationIndex = null;
  activeNodeKey = undefined;
}

function navigateToMessage(messageId: string): boolean {
  const target = navigationIndex?.elements.get(messageId);
  if (!target) return false;
  if (target.getAttribute(COLLAPSED_ATTRIBUTE) === "true") {
    if (!session) return false;
    const reveal = session?.revealMessageForNavigation(messageId);
    if (reveal !== "REVEALED" && reveal !== "NOT_COLLAPSED") return false;
    setFloatingCollapsedCount(session.collapsedCount);
  }
  requestAnimationFrame(() => target.scrollIntoView({
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "center",
  }));
  return true;
}

const discussionRelaysBeingReconciled = new Set<string>();
const discussionRelayContexts = new Map<string, {
  sessionId: string;
  sessionGeneration: number;
  operationId: string;
  destinationSide: "A" | "B";
  destinationRoute: string;
  contentRuntimeId: string;
  bindingGeneration: number;
  baselineOrdinal: number;
  finalPayloadHash?: string;
  responseDeadlineAt: number;
}>();

async function reconcileDiscussionRelayReceipts(
  sessionId: string,
  sessionGeneration: number,
  operationId: string,
  relayId: string,
  destinationSide: "A" | "B",
  contentRuntimeId: string,
  bindingGeneration: number,
  baselineOrdinal: number,
  finalPayloadHash: string | undefined,
  responseDeadlineAt: number,
): Promise<void> {
  if (discussionRelaysBeingReconciled.has(relayId)) return;
  discussionRelaysBeingReconciled.add(relayId);
  try {
    let receipt: Awaited<ReturnType<typeof observeExactUserReceipt>> = null;
    for (let attempt = 0; attempt < 1500 && !receipt && Date.now() < responseDeadlineAt; attempt += 1) {
      receipt = await observeExactUserReceipt(document, relayId, baselineOrdinal, finalPayloadHash);
      if (!receipt) await new Promise<void>(resolve => window.setTimeout(resolve, 200));
    }
    if (!receipt) {
      await sendRuntimeMessage({ type: "DISCUSSION_PAUSE", sessionId, sessionGeneration, operationId, reason: Date.now() >= responseDeadlineAt ? "PAUSED_RESPONSE_TIMEOUT" : "PAUSED_USER_RECEIPT_UNPROVEN" });
      return;
    }
    // A provisional B runtime can observe the marker before ChatGPT finishes
    // promoting `/` to `/c/...`. Retain the receipt in memory and wait for the
    // verified route before emitting it; otherwise background would reject the
    // receipt and this one-shot reconciliation would strand the relay.
    let currentProbe = discussionBridge.probe();
    const promotionWaitDeadline = Math.min(responseDeadlineAt, Date.now() + 10_000);
    while (destinationSide === "B" && currentProbe.route === "/" && Date.now() < promotionWaitDeadline) {
      await new Promise<void>(resolve => window.setTimeout(resolve, 100));
      currentProbe = discussionBridge.probe();
    }
    if (destinationSide === "B" && !currentProbe.verifiedRoute) {
      await sendRuntimeMessage({ type: "DISCUSSION_PAUSE", sessionId, sessionGeneration, operationId, reason: "PAUSED_USER_RECEIPT_UNPROVEN" });
      return;
    }
    const userReceiptAccepted = await sendDiscussionReceipt({ type: "DISCUSSION_USER_RECEIPT", sessionId, sessionGeneration, operationId, relayId, destinationSide, route: currentProbe.route, contentRuntimeId: currentProbe.contentRuntimeId, bindingGeneration, messageId: receipt.messageId, ordinal: receipt.ordinal, markerPresent: receipt.markerPresent, payloadSignatureCompatible: receipt.payloadSignatureCompatible });
    if (!userReceiptAccepted) return;
    const startedAt = Date.now();
    let assistant: Awaited<ReturnType<typeof observeCausalAssistant>> = null;
    for (let attempt = 0; attempt < 1500 && !assistant && Date.now() < responseDeadlineAt; attempt += 1) {
      const candidate = await observeCausalAssistant(document, relayId, receipt.ordinal, startedAt);
      if (candidate?.tooLarge) {
        await sendRuntimeMessage({ type: "DISCUSSION_PAUSE", sessionId, sessionGeneration, operationId, reason: "PAUSED_RESPONSE_TOO_LARGE" });
        return;
      }
      if (candidate?.unsupportedContent) {
        await sendRuntimeMessage({ type: "DISCUSSION_PAUSE", sessionId, sessionGeneration, operationId, reason: "PAUSED_UNSUPPORTED_RESPONSE_CONTENT" });
        return;
      }
      if (candidate && candidate.quietWindowMs >= 600) assistant = candidate;
      else await new Promise<void>(resolve => window.setTimeout(resolve, 200));
    }
    if (assistant) {
      const assistantProbe = discussionBridge.probe();
      if (destinationSide === "B" && !assistantProbe.verifiedRoute) {
        await sendRuntimeMessage({ type: "DISCUSSION_PAUSE", sessionId, sessionGeneration, operationId, reason: "PAUSED_USER_RECEIPT_UNPROVEN" });
        return;
      }
      await sendDiscussionReceipt({ type: "DISCUSSION_ASSISTANT_RECEIPT", sessionId, sessionGeneration, operationId, relayId, destinationSide, route: assistantProbe.route, contentRuntimeId: assistantProbe.contentRuntimeId, bindingGeneration, messageId: assistant.messageId, ordinal: assistant.ordinal, streaming: assistant.streaming, quietWindowMs: assistant.quietWindowMs, interveningUserMessage: assistant.interveningUserMessage });
    }
    else await sendRuntimeMessage({ type: "DISCUSSION_PAUSE", sessionId, sessionGeneration, operationId, reason: "PAUSED_RESPONSE_TIMEOUT" });
  } finally {
    discussionRelaysBeingReconciled.delete(relayId);
  }
}

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
    if (typeof message.type === "string" && message.type.startsWith("DISCUSSION_")) {
      if (!isDiscussionRuntimeMessage(message) || sender.id !== chrome.runtime.id || sender.tab !== undefined) {
        sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "UNTRUSTED_SENDER", message: "不受信任的 discussion runtime message。" });
        return false;
      }
    }
    if (message.type === "DISCUSSION_CONTENT_PROBE") {
      void Promise.all([discussionBridge.latestAssistant(message.sourceMessageId), Promise.resolve(discussionBridge.baseline())]).then(([assistant, baseline]) => {
        const probe = discussionBridge.probe();
        sendResponse({ type: "DISCUSSION_CONTENT_PROBE_RESULT", sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId, bindingGeneration: message.bindingGeneration, probe, assistant, baseline });
      });
      return true;
    }
    if (message.type === "DISCUSSION_CONTENT_REPROBE") {
      // Restricted promotion probes are read-only; the bridge exposes no
      // mutation through this path.
      void (async () => {
        const probe = discussionBridge.reprobe(message.restricted === true);
        const baseline = discussionBridge.baseline();
        const receipt = message.restricted === true && message.relayId !== undefined && message.baselineOrdinal !== undefined
          ? await discussionBridge.observeUserReceipt(message.relayId, message.baselineOrdinal, message.finalPayloadHash, message.inclusiveReceipt === true)
          : null;
        sendResponse({ type: "DISCUSSION_CONTENT_REPROBE_RESULT", sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId, bindingGeneration: message.bindingGeneration, probe, baseline, receipt });
      })();
      return true;
    }
    if (message.type === "DISCUSSION_ASSISTANT_PROBE") {
      void discussionBridge.observeAssistantReceipt(message.relayId, message.userOrdinal, message.startedAt).then(observation => {
        const probe = discussionBridge.probe();
        sendResponse({ sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId, relayId: message.relayId, route: probe.route, contentRuntimeId: probe.contentRuntimeId, bindingGeneration: message.bindingGeneration, ...(observation ?? { messageId: "", ordinal: -1, streaming: true, quietWindowMs: 0, interveningUserMessage: false }) });
      });
      return true;
    }
    if (message.type === "DISCUSSION_SUBMIT_ACK") {
      const backgroundSender = sender.id === chrome.runtime.id
        && sender.tab === undefined
        && (sender.url === undefined || sender.url === chrome.runtime.getURL("background.js"));
      const pending = discussionRelayContexts.get(message.relayId);
      const currentProbe = discussionBridge.probe();
      if (!backgroundSender || !pending || pending.sessionId !== message.sessionId || pending.sessionGeneration !== message.sessionGeneration
        || pending.operationId !== message.operationId || pending.bindingGeneration !== message.destinationBindingGeneration
        || pending.destinationRoute !== currentProbe.route || pending.contentRuntimeId !== currentProbe.contentRuntimeId) {
        sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "STALE_SUBMIT_ACK", message: "submit acknowledgement 不符合目前 relay。" });
        return false;
      }
      discussionRelayContexts.delete(message.relayId);
      void reconcileDiscussionRelayReceipts(
        pending.sessionId, pending.sessionGeneration, pending.operationId, message.relayId,
        pending.destinationSide, pending.contentRuntimeId, pending.bindingGeneration,
        pending.baselineOrdinal, pending.finalPayloadHash,
        pending.responseDeadlineAt,
      );
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "DISCUSSION_RELAY_SUBMIT") {
      // A relay mutation is a background-only capability.  Side Panel is the
      // only other extension page that can reach this listener, so reject it
      // explicitly rather than treating every extension-page sender as the
      // service worker.
      const backgroundSender = sender.id === chrome.runtime.id
        && sender.tab === undefined
        && (sender.url === undefined || sender.url === chrome.runtime.getURL("background.js"));
      if (!backgroundSender) {
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId, relayId: message.relayId, accepted: false });
        return false;
      }
      const currentProbe = discussionBridge.probe();
      if (message.responseDeadlineAt <= Date.now()
        || message.destinationRoute !== currentProbe.route
        || message.destinationContentRuntimeId !== currentProbe.contentRuntimeId
        || message.baselineUserOrdinal !== discussionBridge.baseline().lastUserMessageOrdinal) {
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId, relayId: message.relayId, accepted: false });
        return false;
      }
      const baselineOrdinal = message.baselineUserOrdinal;
      void discussionBridge.submit(message.envelope, undefined, message.responseDeadlineAt).then(accepted => {
        if (accepted) discussionRelayContexts.set(message.relayId, {
          sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId,
          destinationSide: message.destinationSide, destinationRoute: message.destinationRoute, contentRuntimeId: discussionBridge.probe().contentRuntimeId,
          bindingGeneration: message.destinationBindingGenerationAtSubmit, baselineOrdinal, finalPayloadHash: message.finalPayloadHash, responseDeadlineAt: message.responseDeadlineAt,
        });
        // Install the receipt-reconciliation context before acknowledging the
        // submit.  The background can deliver DISCUSSION_SUBMIT_ACK as soon as
        // sendResponse resolves; publishing the ACK first creates a race in
        // which the content listener rejects its own valid acknowledgement.
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId, relayId: message.relayId, accepted });
      }).catch(() => {
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: message.sessionId, sessionGeneration: message.sessionGeneration, operationId: message.operationId, relayId: message.relayId, accepted: false });
      });
      return true;
    }
    if (message.type === "PANEL_REQUEST_SNAPSHOT" || message.type === "PANEL_REQUESTED_RESYNC") {
      const health = inspectSelectorHealth(document);
      publishNavigationSnapshot(true, health);
      sendResponse({
        type: "PANEL_SNAPSHOT",
        snapshot: currentPanelSnapshot(health, navigationIndex),
      });
      return false;
    }
    if (message.type === "PANEL_REQUEST_PERFORMANCE") {
      const health = inspectSelectorHealth(document);
      const streaming = health.messages.some(candidate => candidate.dataset.messageStreaming === "true");
      sendResponse({ type: "PERFORMANCE_SNAPSHOT", snapshot: currentPerformanceSnapshot(streaming) });
      return false;
    }
    if (message.type === "NAVIGATE_TO_MESSAGE") {
      sendResponse({ ok: navigateToMessage(message.messageId), requestId: message.requestId });
      return false;
    }
    if (message.type === "CAPTURE_SELECTED_CONTEXT") {
      const captured = captureSelectedContext(document);
      if (captured.ok) {
        sendResponse({ type: "SELECTED_CONTEXT_CAPTURE_RESULT", ok: true, text: captured.text });
      } else {
        const messages = {
          UNSUPPORTED_PAGE: "請在 ChatGPT 頁面選取內容後再試一次。",
          EMPTY_SELECTION: "請先在 ChatGPT 頁面反白選取內容，再建立預覽。",
          SELECTION_TOO_LARGE: "選取內容不可超過 50,000 字元。",
        } as const;
        sendResponse({
          type: "SELECTED_CONTEXT_CAPTURE_RESULT",
          ok: false,
          code: captured.code,
          message: messages[captured.code],
        });
      }
      return false;
    }
    if (message.type === "NAVIGATE_TO_NODE") {
      const target = navigationIndex?.elements.get(message.nodeKey);
      const node = navigationIndex?.nodes.find(candidate => candidate.nodeKey === message.nodeKey);
      const ok = node?.messageId
        ? navigateToMessage(node.messageId)
        : Boolean(target && target.getAttribute(COLLAPSED_ATTRIBUTE) !== "true");
      if (ok && !node?.messageId && target) {
        requestAnimationFrame(() => target.scrollIntoView({
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
          block: "center",
        }));
      }
      sendResponse({ ok });
      return false;
    }
    if (message.type === "PANEL_VISIBILITY_CHANGED") {
      applyConfirmedPanelVisibility(message.open, message.generation);
      return false;
    }
    if (message.type === "PIN_CHANGED") {
      applyPinnedAssistantMessages(message.pinned);
      const health = inspectSelectorHealth(document);
      if (health.root) {
        renderQuickActionUi(
          health.root,
          health.messages,
          health.messages.some(candidate => candidate.dataset.messageStreaming === "true"),
        );
      }
      schedule();
    }
    return false;
  });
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
  if (benchmarkRun.awaitingRestore) return;
  if (!benchmarkRun.scrollPhaseOpen) {
    benchmarkRun.recorder.startPhase("steady_state_scroll");
    benchmarkRun.scrollPhaseOpen = true;
  }
  if (benchmarkRun.scrollCloseHandle !== null) cancelAnimationFrame(benchmarkRun.scrollCloseHandle);
  benchmarkRun.scrollCloseHandle = requestAnimationFrame(settleScrollPhase);
}, true);

document.addEventListener("click", event => {
  if (!benchmarkRun?.awaitingRestore || benchmarkRun.emitted) return;
  const restoreClick = event.composedPath().some(node => node instanceof HTMLElement && node.dataset.planloopOwned === "floating-logo-restore");
  if (!restoreClick) return;
  benchmarkRun.recorder.startPhase("restore");
  requestAnimationFrame(() => {
    benchmarkRun?.recorder.endPhase("restore");
    finishBenchmarkTrial();
  });
}, true);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    benchmarkRun?.recorder.markDocumentHidden();
    disconnect();
  } else {
    if (!runtimeEnabled()) return;
    setPanelLifecycleState("UNKNOWN");
    ensureFloatingLogo();
    connect();
    reconcile();
  }
});
window.addEventListener("pagehide", event => {
  disconnect();
  if (!event.persisted) {
    session?.restore();
    session = null;
    setFloatingCollapsedCount(0);
  }
});

window.addEventListener("pageshow", event => {
  if (!runtimeEnabled()) return;
  setPanelLifecycleState("UNKNOWN");
  ensureFloatingLogo();
  connect();
  reconcile();
});

if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((_, areaName) => {
    if (areaName !== "local") return;
    void loadExtensionSettings().then(() => {
    installClipboardDiagnostics(extensionSettings.diagnosticsEnabled);
    if (!runtimeEnabled()) {
      disposeCollapseSession(true);
      disconnect();
      return;
      }
      setPanelLifecycleState("UNKNOWN");
      ensureFloatingLogo();
      connect();
      schedule();
    });
  });
}

// Permission state is read during content bootstrap only. A toolbar click
// must not spend its transient activation on an asynchronous state query.
void refreshClipboardReadPermissionState();

void loadExtensionSettings().then(() => {
  installClipboardDiagnostics(extensionSettings.diagnosticsEnabled);
  ensureFloatingLogo();
  if (runtimeEnabled()) connect();
});
