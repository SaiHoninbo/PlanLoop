import "./styles.css";
import { emitBenchmarkMetrics } from "../../shared/diagnostics.js";
import { inspectSelectorHealth, SELECTORS } from "./selectorContract.js";
import { buildMessageIndex, collapsibleMessages, COLLAPSED_ATTRIBUTE } from "./messageIndex.js";
import { collapseMessages, type CollapseSession } from "./safeCollapse.js";
import { ConversationLifecycle } from "./conversationLifecycle.js";
import { setDiagnosticMarker } from "./diagnosticMarker.js";
import { buildConversationNavigationIndex, type ConversationNavigationIndex } from "./navigationIndex.js";
import { createConversationRail, type ConversationRailHandle } from "./conversationRail.js";
import { createFloatingLogo, type FloatingLogoHandle } from "./floatingLogo.js";
import type { PanelSnapshot, RuntimeMessage } from "../../shared/panelProtocol.js";
import {
  extensionSettings,
  loadExtensionSettings,
  persistQuickActionDefinition,
  persistQuickActionOrder,
  persistQuickActionToolbarCollapse,
} from "./settings.js";
import {
  createQuickActionUi,
  fillComposer,
  submitComposer,
  type ComposerSelection,
  type QuickActionCommandResult,
  type QuickActionUiHandle,
} from "./quickActionBar.js";
import type { QuickAction } from "../../shared/quickActions.js";
import { createContextCaptureController } from "./contextCapture.js";
import {
  createBenchmarkInstrumentation,
  type BenchmarkInstrumentation,
  type BenchmarkPhase,
} from "./benchmarkInstrumentation.js";

const lifecycle = new ConversationLifecycle();
const contextCapture = createContextCaptureController(document);
let observer: MutationObserver | null = null;
let rootDiscoveryObserver: MutationObserver | null = null;
let debounceHandle: number | null = null;
let rafHandle: number | null = null;
let session: CollapseSession | null = null;
let quickActionUi: QuickActionUiHandle | null = null;
let quickActionUiRoot: HTMLElement | null = null;
let quickActionUiSignature = "";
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

function sendRuntimeMessage(message: RuntimeMessage): void {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
  void chrome.runtime.sendMessage(message).catch(() => undefined);
}

function runtimeEnabled(): boolean {
  return extensionSettings.safeCollapseEnabled
    || extensionSettings.quickActions.some(action => action.enabled && action.label.trim() && action.prompt.trim())
    || extensionSettings.pinnedAssistantMessages.length > 0;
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
  return message.dataset.messageAuthorRole === "assistant" && Boolean(message.dataset.messageId?.trim());
}

async function togglePinnedMessage(message: HTMLElement): Promise<void> {
  const messageId = message.dataset.messageId?.trim();
  if (!messageId) return;
  const conversationKey = location.pathname;
  const pinned = extensionSettings.pinnedAssistantMessages.some(
    target => target.conversationKey === conversationKey && target.messageId === messageId,
  );
  sendRuntimeMessage({
    type: pinned ? "REMOVE_PIN" : "SET_PIN",
    request: {
      role: "assistant",
      conversationKey,
      messageId,
      preview: message.textContent?.replace(/\s+/g, " ").trim().slice(0, 300),
    },
  });
}

function currentPanelSnapshot(): PanelSnapshot | null {
  const health = inspectSelectorHealth(document);
  if (!health.root) return null;
  const index = navigationIndex ?? buildConversationNavigationIndex(health.messages);
  return {
    tabId: -1,
    conversationKey: location.pathname,
    supportedChatGptPage: true,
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
  return best?.key;
}

function publishNavigationSnapshot(force = false): void {
  const health = inspectSelectorHealth(document);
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
  if (activeNodeChanged && nextActiveNodeKey) {
    activeNodeKey = undefined;
    publishActiveNode(nextActiveNodeKey, true);
  } else {
    activeNodeKey = nextActiveNodeKey;
  }
  if (!structureChanged) return;
  navigationStructureSignature = nextSignature;
  navigationRevision += 1;
  const snapshot = currentPanelSnapshot();
  if (!snapshot) return;
  sendRuntimeMessage({ type: "FULL_SNAPSHOT", snapshot });
  if (!contentReadySent) {
    contentReadySent = true;
    sendRuntimeMessage({ type: "CONTENT_READY", snapshot });
  }
}

function ensureFloatingLogo(): void {
  if (floatingLogo || typeof chrome === "undefined") return;
  const storage = chrome.storage?.local ? {
    read: async () => {
      const result = await chrome.storage.local.get("floatingLogoPosition");
      const position = result.floatingLogoPosition;
      if (!position || typeof position !== "object") return undefined;
      const candidate = position as { left?: unknown; top?: unknown };
      return typeof candidate.left === "number" && typeof candidate.top === "number"
        ? { left: candidate.left, top: candidate.top }
        : undefined;
    },
    write: async (position: { left: number; top: number }) => {
      await chrome.storage.local.set({ floatingLogoPosition: position });
    },
  } : undefined;
  floatingLogo = createFloatingLogo(document, {
    storage,
    onOpen: () => sendRuntimeMessage({ type: "OPEN_SIDE_PANEL_REQUEST" }),
  });
}

export function executeQuickAction(
  action: QuickAction,
  mode: "fill" | "send",
  selection: ComposerSelection | null,
  streaming: boolean,
): QuickActionCommandResult {
  const health = inspectSelectorHealth(document);
  const currentlyStreaming = streaming || health.messages.some(message => message.dataset.messageStreaming === "true");
  if (health.health !== "HEALTHY" || (mode === "send" && currentlyStreaming)) return "NOOP";
  if (!fillComposer(document, action.prompt, selection)) return "NOOP";
  if (mode === "fill") return "FILLED";
  return submitComposer(document) ? "SENT" : "FILLED";
}

function renderQuickActionUi(root: HTMLElement, messages: readonly HTMLElement[], streaming: boolean): void {
  const pinnedIds = currentPinnedMessageIds();
  for (const message of messages) {
    if (pinnedIds.has(message.dataset.messageId?.trim() ?? "")) message.dataset.planloopPinned = "true";
    else delete message.dataset.planloopPinned;
  }
  const latestAssistant = [...messages].reverse().find(message =>
    message.dataset.messageAuthorRole === "assistant" && message.dataset.messageStreaming !== "true",
  ) ?? null;
  const enabledActions = extensionSettings.quickActions.filter(action => action.enabled && action.label.trim() && action.prompt.trim());
  const pinnedIdList = [...pinnedIds].sort();
  const signature = JSON.stringify({
    latest: latestAssistant?.dataset.messageId ?? null,
    actions: enabledActions,
    collapse: extensionSettings.quickActionToolbarCollapse,
    pinnedIds: pinnedIdList,
    streaming,
  });
  if (quickActionUi && quickActionUiRoot === root && quickActionUiSignature === signature) return;
  quickActionUi?.dispose();
  quickActionUi = null;
  quickActionUiRoot = root;
  quickActionUiSignature = signature;
  if (enabledActions.length === 0 && messages.every(message => message.dataset.messageAuthorRole !== "assistant")) return;
  quickActionUi = createQuickActionUi(document, root, latestAssistant, extensionSettings.quickActions, extensionSettings.quickActionToolbarCollapse, streaming, {
    onCommand: (action, mode, selection) => executeQuickAction(action, mode, selection, streaming),
    onEditAction: (actionId, patch) => persistQuickActionDefinition(actionId, patch),
    onReorder: actionIds => persistQuickActionOrder(actionIds),
    onToolbarCollapseChange: (location, collapsed) => {
      void persistQuickActionToolbarCollapse(location, collapsed).catch(() => undefined);
    },
    canPin: canPinMessage,
    isPinned: isPinnedMessage,
    onTogglePin: message => { void togglePinnedMessage(message); },
  });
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
  const marker = setDiagnosticMarker(document, code);
  if (!extensionSettings.diagnosticsEnabled) return;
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
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY" || !health.root) {
    contextCapture.routeChanged();
    markState("FAIL_OPEN_SELECTOR_UNHEALTHY");
    closeBootstrap();
    return;
  }
  const identity = lifecycle.identity(location.pathname, health.root);
  const identityKey = lifecycle.key(identity);
  const rootChanged = activeConversationRoot !== health.root;
  const conversationChanged = activeConversationIdentityKey !== null && activeConversationIdentityKey !== identityKey;
  if (rootChanged) {
    session?.dispose();
    session = null;
    setConversationObserver(health.root);
  }
  if (conversationChanged) {
    session?.dispose();
    session = null;
  }
  activeConversationIdentityKey = identityKey;
  activeConversationRoot = health.root;
  if (conversationChanged) contextCapture.routeChanged();
  const streaming = health.messages.some(message => message.dataset.messageStreaming === "true");
  if (extensionSettings.skipWhileStreaming && streaming) {
    renderQuickActionUi(health.root, health.messages, streaming);
    markState("ACTIVE");
    closeBootstrap();
    return;
  }
  publishNavigationSnapshot(conversationChanged || rootChanged);
  renderQuickActionUi(health.root, health.messages, streaming);
  if (!extensionSettings.safeCollapseEnabled) {
    session?.dispose();
    session = null;
    markState("ACTIVE");
    closeBootstrap();
    return;
  }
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
    markState("ACTIVE");
    closeBootstrap();
    return;
  }
  closeBootstrap();
  if (benchmarkRun?.condition === "retained_40_current_strategy") benchmarkRun.recorder.startPhase("initial_collapse");
  session = collapseMessages(document, targets, () => {
    lifecycle.latchRestore(identity);
    markState("RESTORED");
  });
  if (benchmarkRun?.condition === "retained_40_current_strategy") benchmarkRun.recorder.endPhase("initial_collapse");
  markState(session ? "ACTIVE" : "FAIL_OPEN_NO_SAFE_FOCUS_TARGET");
  lastReconcileDurationMs = performance.now() - startedAt;
  observerWorkTotalMs += lastReconcileDurationMs;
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

function mutationAffectsConversation(record: MutationRecord): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (isExtensionOwnedNode(target)) return false;

  if (record.type === "attributes") {
    if (record.attributeName === COLLAPSED_ATTRIBUTE) return false;
    if (record.attributeName === "data-message-streaming") {
      return !extensionSettings.skipWhileStreaming || target?.getAttribute("data-message-streaming") !== "true";
    }
    return record.attributeName === "data-message-id";
  }

  if (target?.closest?.(SELECTORS.message)) return false;
  return [...record.addedNodes, ...record.removedNodes].some(containsConversationBoundary);
}

function setConversationObserver(root: HTMLElement | null): void {
  observer?.disconnect();
  observer = null;
  activeConversationRoot = root;
  if (!root) return;

  observer = new MutationObserver(records => {
    const relevant = records.some(mutationAffectsConversation);
    if (!relevant) return;
    observerCallbackCount += 1;
    schedule();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-message-id", "data-message-streaming"],
  });
}

function connect(): void {
  if (observer || document.hidden || !runtimeEnabled()) return;
  rootDiscoveryObserver = new MutationObserver(records => {
    const relevant = records.some(record =>
      [...record.addedNodes, ...record.removedNodes].some(containsConversationBoundary),
    );
    if (!relevant) return;
    observerCallbackCount += 1;

    // Attach to the replacement root immediately. This lets the observer see
    // the rest of the conversation load, so the trailing debounce keeps
    // deferring reconciliation until ChatGPT becomes quiet.
    const nextRoot = document.querySelector<HTMLElement>(SELECTORS.conversationRoot);
    if (nextRoot !== activeConversationRoot) {
      session?.dispose();
      session = null;
      setConversationObserver(nextRoot);
    }
    schedule();
  });
  const discoveryTarget = document.body ?? document.documentElement;
  rootDiscoveryObserver.observe(discoveryTarget, { childList: true });
  setConversationObserver(document.querySelector<HTMLElement>(SELECTORS.conversationRoot));
  schedule();
}

function disconnect(): void {
  observer?.disconnect();
  observer = null;
  rootDiscoveryObserver?.disconnect();
  rootDiscoveryObserver = null;
  activeConversationRoot = null;
  if (debounceHandle !== null) {
    clearTimeout(debounceHandle);
    debounceHandle = null;
  }
  if (rafHandle !== null) {
    cancelAnimationFrame(rafHandle);
    rafHandle = null;
  }
  quickActionUi?.dispose();
  quickActionUi = null;
  quickActionUiRoot = null;
  quickActionUiSignature = "";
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
  }
  requestAnimationFrame(() => target.scrollIntoView({
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "center",
  }));
  return true;
}

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type === "PANEL_REQUEST_SNAPSHOT" || message.type === "PANEL_REQUESTED_RESYNC") {
      sendResponse({ type: "PANEL_SNAPSHOT", snapshot: currentPanelSnapshot() });
      return false;
    }
    if (message.type === "NAVIGATE_TO_MESSAGE") {
      sendResponse({ ok: navigateToMessage(message.messageId), requestId: message.requestId });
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
    if (message.type === "PIN_CHANGED") {
      void loadExtensionSettings().then(() => {
        const health = inspectSelectorHealth(document);
        if (health.root) {
          renderQuickActionUi(
            health.root,
            health.messages,
            health.messages.some(candidate => candidate.dataset.messageStreaming === "true"),
          );
        }
        schedule();
      });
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
  const restoreClick = event.composedPath().some(node => node instanceof HTMLElement && node.dataset.planloopOwned === "restore-control");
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
  if (!runtimeEnabled()) return;
  connect();
  reconcile();
});

if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((_, areaName) => {
    if (areaName !== "local") return;
    void loadExtensionSettings().then(() => {
    if (!runtimeEnabled()) {
      session?.dispose();
      session = null;
      disconnect();
      return;
      }
      connect();
      schedule();
    });
  });
}

void loadExtensionSettings().then(() => {
  ensureFloatingLogo();
  if (runtimeEnabled()) connect();
});
