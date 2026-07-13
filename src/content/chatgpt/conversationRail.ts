import type { ConversationNode } from "../../shared/navigationTypes.js";
import type { ConversationNavigationIndex } from "./navigationIndex.js";

export interface ConversationRailHandle {
  update(index: ConversationNavigationIndex): void;
  setActive(nodeKey: string | undefined): void;
  sync(index: ConversationNavigationIndex, nodeKey: string | undefined): void;
  destroy(): void;
}

export interface RailPreviewCard {
  nodeKey: string;
  role: ConversationNode["role"];
  preview: string;
}

interface LearnedRailAnchor {
  nodeKey: string;
  cards: readonly (RailPreviewCard | null)[];
}

interface NativeRailCandidate {
  root: HTMLElement;
  track: HTMLElement;
  buttons: HTMLButtonElement[];
}

interface MarkerPoint {
  button: HTMLButtonElement;
  centerY: number;
}

interface PendingNativeClick {
  button: HTMLButtonElement;
  beforeActiveNodeKey: string;
  timeoutId: number;
}

const NATIVE_RAIL_MARKER = "data-planloop-native-conversation-rail";
const NATIVE_TRACK_MARKER = "data-planloop-native-conversation-track";
const RAIL_BUTTON_MARKER = "data-planloop-rail-button";
const HOVER_DISTANCE_ATTRIBUTE = "data-planloop-hover-distance";
const PREVIEW_ROOT_ATTRIBUTE = "data-planloop-rail-preview";
const PREVIEW_CARD_ATTRIBUTE = "data-planloop-preview-card";
const NATIVE_PREVIEW_SUPPRESSION_ATTRIBUTE = "data-planloop-native-preview-suppressed";
const PROMPT_BUTTON_SELECTOR = "button[aria-label^='Prompt ']";
const NATIVE_TRACK_SELECTOR = "div.no-scrollbar";
const NATIVE_ROOT_SELECTOR = "[class*='convSearchResultHighlightRoot']";
const EXCLUDED_SURFACE_SELECTOR = [
  "aside",
  "[role='dialog']",
  "[aria-modal='true']",
  "[aria-label*='activity' i]",
  "[aria-label*='活動']",
  "[aria-label*='thinking' i]",
  "[aria-label*='思考']",
  "[aria-label*='files' i]",
  "[aria-label*='檔案']",
  "[data-testid*='activity' i]",
  "[data-testid*='thinking' i]",
  "[data-testid*='files' i]",
  "[class*='activity' i]",
  "[class*='thinking' i]",
  "[class*='files' i]",
].join(",");
const PREVIEW_MAX_LENGTH = 140;
const PREVIEW_NEIGHBOR_RADIUS = 2;
const PREVIEW_CARD_COUNT = PREVIEW_NEIGHBOR_RADIUS * 2 + 1;
const PENDING_CLICK_TIMEOUT_MS = 1500;
const HOVER_LEVELS = [
  { scale: "1.12", opacity: "1" },
  { scale: "1.09", opacity: ".96" },
  { scale: "1.07", opacity: ".92" },
  { scale: "1.055", opacity: ".88" },
  { scale: "1.04", opacity: ".84" },
  { scale: "1.025", opacity: ".8" },
  { scale: "1.012", opacity: ".76" },
  { scale: "1", opacity: ".72" },
] as const;

function clearButtonAttributes(button: HTMLElement): void {
  delete button.dataset.planloopDistance;
  delete button.dataset.planloopRole;
  delete button.dataset.planloopActive;
  delete button.dataset.planloopActiveRole;
  delete button.dataset.planloopGlobalPosition;
  delete button.dataset.planloopRailButton;
  delete button.dataset.planloopHoverDistance;
  button.style.removeProperty("--planloop-marker-position");
  button.style.removeProperty("--planloop-marker-offset");
  button.style.removeProperty("--planloop-rail-hover-scale");
  button.style.removeProperty("--planloop-rail-hover-opacity");
}

function clearDocumentBinding(document: Document): void {
  for (const root of document.querySelectorAll<HTMLElement>(`[${NATIVE_RAIL_MARKER}='true']`)) {
    delete root.dataset.planloopNativeConversationRail;
    delete root.dataset.planloopActiveRole;
  }
  for (const track of document.querySelectorAll<HTMLElement>(`[${NATIVE_TRACK_MARKER}='true']`)) {
    delete track.dataset.planloopNativeConversationTrack;
    delete track.dataset.planloopDistributionActive;
    delete track.dataset.planloopHovering;
  }
  for (const button of document.querySelectorAll<HTMLElement>([
    `[${HOVER_DISTANCE_ATTRIBUTE}]`,
    `[${RAIL_BUTTON_MARKER}]`,
    "[data-planloop-distance]",
    "[data-planloop-role]",
    "[data-planloop-active]",
    "[data-planloop-active-role]",
    "[data-planloop-global-position]",
    "button[style*='--planloop-marker-position']",
    "button[style*='--planloop-marker-offset']",
    "button[style*='--planloop-rail-hover-scale']",
  ].join(","))) {
    clearButtonAttributes(button);
  }
  for (const preview of document.querySelectorAll<HTMLElement>(`[${NATIVE_PREVIEW_SUPPRESSION_ATTRIBUTE}]`)) {
    delete preview.dataset.planloopNativePreviewSuppressed;
  }
}

function isVisible(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (style && (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isExcluded(element: HTMLElement): boolean {
  return Boolean(element.closest(EXCLUDED_SURFACE_SELECTOR));
}

function eventTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof (target as Element).closest !== "function") return null;
  return target as Element;
}

function promptButtons(track: HTMLElement): HTMLButtonElement[] {
  return [...track.querySelectorAll<HTMLButtonElement>(PROMPT_BUTTON_SELECTOR)]
    .filter(button => /^Prompt\s+\S+/i.test(button.getAttribute("aria-label") ?? ""));
}

function findNativeRailCandidates(document: Document): NativeRailCandidate[] {
  const candidates: NativeRailCandidate[] = [];
  for (const track of document.querySelectorAll<HTMLElement>(NATIVE_TRACK_SELECTOR)) {
    const root = track.closest<HTMLElement>(NATIVE_ROOT_SELECTOR);
    const main = track.closest<HTMLElement>("main");
    const buttons = promptButtons(track);
    if (!root || !main || !buttons.length) continue;
    if (isExcluded(root) || isExcluded(track) || isExcluded(main)) continue;
    if (!isVisible(root) || !isVisible(track)) continue;
    if (buttons.some(button => isExcluded(button))) continue;
    candidates.push({ root, track, buttons });
  }
  return candidates;
}

function sameButtons(left: readonly HTMLButtonElement[], right: readonly HTMLButtonElement[]): boolean {
  return left.length === right.length && left.every((button, index) => button === right[index]);
}

function cardFor(node: ConversationNode): RailPreviewCard {
  return {
    nodeKey: node.nodeKey,
    role: node.role,
    preview: node.preview.trim().slice(0, PREVIEW_MAX_LENGTH),
  };
}

function previewCards(index: ConversationNavigationIndex, nodeKey: string): readonly (RailPreviewCard | null)[] | null {
  const activeIndex = index.nodes.findIndex(node => node.nodeKey === nodeKey);
  const activeNode = activeIndex >= 0 ? index.nodes[activeIndex] : undefined;
  if (!activeNode || activeNode.identityQuality !== "stable" || !activeNode.messageId) return null;
  return Array.from({ length: PREVIEW_CARD_COUNT }, (_, cardIndex) => cardIndex - PREVIEW_NEIGHBOR_RADIUS).map(offset => {
    const node = index.nodes[activeIndex + offset];
    return node ? cardFor(node) : null;
  });
}

function scheduleFrame(document: Document, callback: () => void): number {
  const view = document.defaultView;
  if (view?.requestAnimationFrame) return view.requestAnimationFrame(() => callback());
  return view?.setTimeout(callback, 0) ?? 0;
}

function cancelFrame(document: Document, handle: number): void {
  const view = document.defaultView;
  if (view?.cancelAnimationFrame) view.cancelAnimationFrame(handle);
  else view?.clearTimeout(handle);
}

export function createConversationRail(document: Document): ConversationRailHandle {
  let binding: NativeRailCandidate | null = null;
  let trackObserver: MutationObserver | null = null;
  let mainObserver: MutationObserver | null = null;
  let observedMain: HTMLElement | null = null;
  let refreshHandle: number | null = null;
  let hoverHandle: number | null = null;
  let pointerY = 0;
  let hoveredButton: HTMLButtonElement | null = null;
  let markerCache: MarkerPoint[] | null = null;
  let styledButtons = new Set<HTMLButtonElement>();
  let pendingClick: PendingNativeClick | null = null;
  let latestIndex: ConversationNavigationIndex | null = null;
  let latestActiveNodeKey: string | undefined;
  let routeKey = document.location?.pathname ?? "";
  let learnedAnchors = new WeakMap<HTMLButtonElement, LearnedRailAnchor>();
  let learnedButtons = new Set<HTMLButtonElement>();
  let previewRoot: HTMLElement | null = null;

  function restoreNativePreviewSuppression(): void {
    for (const preview of document.querySelectorAll<HTMLElement>(`[${NATIVE_PREVIEW_SUPPRESSION_ATTRIBUTE}]`)) {
      delete preview.dataset.planloopNativePreviewSuppressed;
    }
  }

  function hidePreview(): void {
    restoreNativePreviewSuppression();
    if (!previewRoot) return;
    previewRoot.hidden = true;
    delete previewRoot.dataset.visible;
  }

  function clearPreview(): void {
    restoreNativePreviewSuppression();
    previewRoot?.remove();
    previewRoot = null;
  }

  function ensurePreviewRoot(): HTMLElement | null {
    if (previewRoot?.isConnected) return previewRoot;
    const body = document.body;
    if (!body) return null;
    const root = document.createElement("div");
    root.dataset.planloopOwned = "true";
    root.dataset.planloopRailPreview = "true";
    root.hidden = true;
    for (let index = 0; index < PREVIEW_CARD_COUNT; index += 1) {
      const card = document.createElement("article");
      card.dataset.planloopPreviewCard = "true";
      card.dataset.cardIndex = String(index);
      card.hidden = true;
      const header = document.createElement("div");
      header.dataset.planloopPreviewHeader = "true";
      const icon = document.createElement("span");
      icon.dataset.planloopPreviewIcon = "true";
      icon.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.dataset.planloopPreviewRole = "true";
      header.append(icon, label);
      const text = document.createElement("p");
      text.dataset.planloopPreviewText = "true";
      card.append(header, text);
      root.append(card);
    }
    body.append(root);
    previewRoot = root;
    return root;
  }

  function nativeTargetCandidates(button: HTMLButtonElement): string[] {
    return [
      button.dataset.messageId,
      button.getAttribute("data-message-id"),
      button.dataset.target,
      button.getAttribute("data-target"),
      button.dataset.nodeKey,
      button.getAttribute("data-node-key"),
    ]
      .map(value => value?.trim() ?? "")
      .filter(Boolean);
  }

  function learnStableNativeTarget(button: HTMLButtonElement): LearnedRailAnchor | null {
    if (!latestIndex) return null;
    const nodeKey = nativeTargetCandidates(button).find(candidate => {
      const node = latestIndex!.nodes.find(item => item.nodeKey === candidate);
      return Boolean(node?.identityQuality === "stable" && node.messageId);
    });
    if (!nodeKey) return null;
    const cards = previewCards(latestIndex, nodeKey);
    if (!cards) return null;
    const anchor = { nodeKey, cards } satisfies LearnedRailAnchor;
    learnedAnchors.set(button, anchor);
    learnedButtons.add(button);
    return anchor;
  }

  function suppressNativePreview(button: HTMLButtonElement): void {
    if (!binding) return;
    const buttonRect = button.getBoundingClientRect();
    const railRect = binding.track.getBoundingClientRect();
    const candidates = document.querySelectorAll<HTMLElement>([
      "[role='tooltip']",
      "[data-radix-popper-content-wrapper]",
    ].join(","));
    for (const candidate of candidates) {
      if (candidate === previewRoot || candidate.closest(`[${PREVIEW_ROOT_ATTRIBUTE}]`)) continue;
      const isInsideNativeRoot = binding.root.contains(candidate);
      if (!isInsideNativeRoot) {
        if (!isVisible(candidate)) continue;
        const candidateRect = candidate.getBoundingClientRect();
        const nearRail = candidateRect.right <= railRect.left + 64 || candidateRect.left >= railRect.right - 64;
        const nearButton = candidateRect.bottom >= buttonRect.top - 24 && candidateRect.top <= buttonRect.bottom + 24;
        if (!nearRail || !nearButton) continue;
      }
      candidate.dataset.planloopNativePreviewSuppressed = "true";
    }
  }

  function positionPreview(button: HTMLButtonElement, root: HTMLElement): void {
    const view = document.defaultView;
    if (!view || !binding) return;
    const railRect = binding.track.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    const previewRect = root.getBoundingClientRect();
    const margin = 12;
    const maxLeft = Math.max(margin, view.innerWidth - previewRect.width - margin);
    const left = Math.max(margin, Math.min(maxLeft, railRect.left - previewRect.width - margin));
    const maxTop = Math.max(margin, view.innerHeight - previewRect.height - margin);
    const top = Math.max(margin, Math.min(maxTop, buttonRect.top + buttonRect.height / 2 - previewRect.height / 2));
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
  }

  function showPreview(button: HTMLButtonElement): void {
    const anchor = learnedAnchors.get(button) ?? learnStableNativeTarget(button);
    if (!anchor) {
      hidePreview();
      return;
    }
    const root = ensurePreviewRoot();
    if (!root) return;
    root.hidden = false;
    root.dataset.visible = "true";
    const cards = [...root.querySelectorAll<HTMLElement>(`[${PREVIEW_CARD_ATTRIBUTE}]`)].sort(
      (left, right) => Number(left.dataset.cardIndex) - Number(right.dataset.cardIndex),
    );
    cards.forEach((card, index) => {
      const data = anchor.cards[index] ?? null;
      card.hidden = !data;
      if (!data) return;
      card.dataset.role = data.role;
      const icon = card.querySelector<HTMLElement>("[data-planloop-preview-icon]");
      const label = card.querySelector<HTMLElement>("[data-planloop-preview-role]");
      const text = card.querySelector<HTMLElement>("[data-planloop-preview-text]");
      if (icon) icon.textContent = data.role === "assistant" ? "✦" : "●";
      if (label) label.textContent = data.role === "assistant" ? "GPT" : "我";
      if (text) text.textContent = data.preview;
    });
    positionPreview(button, root);
    suppressNativePreview(button);
  }

  function clearHoverStyles(): void {
    for (const button of styledButtons) {
      button.removeAttribute(HOVER_DISTANCE_ATTRIBUTE);
      button.style.removeProperty("--planloop-rail-hover-scale");
      button.style.removeProperty("--planloop-rail-hover-opacity");
    }
    styledButtons = new Set();
    if (binding) delete binding.track.dataset.planloopHovering;
  }

  function markerPoints(): MarkerPoint[] {
    if (markerCache && binding && sameButtons(markerCache.map(point => point.button), binding.buttons)) return markerCache;
    if (!binding) return [];
    markerCache = binding.buttons
      .filter(button => button.isConnected)
      .map(button => {
        const rect = button.getBoundingClientRect();
        return { button, centerY: rect.top + rect.height / 2 };
      })
      .sort((left, right) => left.centerY - right.centerY);
    return markerCache;
  }

  function nearestMarker(clientY: number): MarkerPoint | undefined {
    const points = markerPoints();
    if (!points.length) return undefined;
    let low = 0;
    let high = points.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (points[middle]!.centerY < clientY) low = middle + 1;
      else high = middle;
    }
    const right = points[low]!;
    const left = points[Math.max(0, low - 1)]!;
    return Math.abs(right.centerY - clientY) < Math.abs(left.centerY - clientY) ? right : left;
  }

  function applyHover(point: MarkerPoint): void {
    if (!binding) return;
    clearHoverStyles();
    const points = markerPoints();
    const center = points.findIndex(candidate => candidate.button === point.button);
    if (center < 0) return;
    binding.track.dataset.planloopHovering = "true";
    const first = Math.max(0, center - 7);
    const last = Math.min(points.length - 1, center + 7);
    for (let index = first; index <= last; index += 1) {
      const distance = Math.abs(index - center);
      const level = HOVER_LEVELS[Math.min(distance, HOVER_LEVELS.length - 1)]!;
      const button = points[index]!.button;
      button.setAttribute(HOVER_DISTANCE_ATTRIBUTE, String(distance));
      button.style.setProperty("--planloop-rail-hover-scale", level.scale);
      button.style.setProperty("--planloop-rail-hover-opacity", level.opacity);
      styledButtons.add(button);
    }
    hoveredButton = point.button;
    showPreview(point.button);
  }

  function onPointerMove(event: PointerEvent): void {
    pointerY = event.clientY;
    if (hoverHandle !== null) return;
    hoverHandle = scheduleFrame(document, () => {
      hoverHandle = null;
      const point = nearestMarker(pointerY);
      if (!point || point.button === hoveredButton) {
        if (point) showPreview(point.button);
        return;
      }
      applyHover(point);
    });
  }

  function onPointerLeave(): void {
    if (hoverHandle !== null) {
      cancelFrame(document, hoverHandle);
      hoverHandle = null;
    }
    clearHoverStyles();
    hoveredButton = null;
    hidePreview();
  }

  function cancelPendingClick(): void {
    if (!pendingClick) return;
    document.defaultView?.clearTimeout(pendingClick.timeoutId);
    pendingClick = null;
  }

  function beginPendingClick(button: HTMLButtonElement): void {
    cancelPendingClick();
    if (!latestActiveNodeKey || !button.isConnected) return;
    const view = document.defaultView;
    if (!view) return;
    const timeoutId = view.setTimeout(() => {
      pendingClick = null;
    }, PENDING_CLICK_TIMEOUT_MS);
    pendingClick = { button, beforeActiveNodeKey: latestActiveNodeKey, timeoutId };
  }

  function commitPendingMapping(index: ConversationNavigationIndex, nodeKey: string | undefined): void {
    const pending = pendingClick;
    if (!pending) return;
    if (!binding || !binding.buttons.includes(pending.button) || !pending.button.isConnected) {
      cancelPendingClick();
      return;
    }
    if (!nodeKey || nodeKey === pending.beforeActiveNodeKey) {
      cancelPendingClick();
      return;
    }
    const node = index.nodes.find(candidate => candidate.nodeKey === nodeKey);
    const cards = node ? previewCards(index, nodeKey) : null;
    if (!node || node.identityQuality !== "stable" || !node.messageId || !cards) {
      cancelPendingClick();
      return;
    }
    learnedAnchors.set(pending.button, { nodeKey, cards });
    learnedButtons.add(pending.button);
    cancelPendingClick();
    if (hoveredButton === pending.button) showPreview(pending.button);
  }

  function refreshLearnedCards(index: ConversationNavigationIndex): void {
    for (const button of learnedButtons) {
      const anchor = learnedAnchors.get(button);
      if (!anchor) continue;
      const cards = previewCards(index, anchor.nodeKey);
      if (cards) learnedAnchors.set(button, { ...anchor, cards });
    }
  }

  function recordNativeClick(button: HTMLButtonElement): void {
    beginPendingClick(button);
  }

  function onTrackClick(event: MouseEvent): void {
    if (!binding) return;
    const target = eventTargetElement(event.target);
    const clickedButton = target?.closest<HTMLButtonElement>(PROMPT_BUTTON_SELECTOR);
    if (clickedButton && binding.buttons.includes(clickedButton)) {
      recordNativeClick(clickedButton);
      return;
    }
    const point = nearestMarker(event.clientY);
    if (!point) return;
    recordNativeClick(point.button);
    point.button.click();
  }

  function onVisibilityChange(): void {
    if (document.hidden) {
      cancelPendingClick();
      onPointerLeave();
    }
  }

  function recordContainsNativeRail(record: MutationRecord): boolean {
    return [...record.addedNodes, ...record.removedNodes].some(node => {
      if (node.nodeType !== 1) return false;
      const element = node as HTMLElement;
      return element.matches(PROMPT_BUTTON_SELECTOR)
        || element.matches(NATIVE_TRACK_SELECTOR)
        || element.matches(NATIVE_ROOT_SELECTOR)
        || Boolean(element.querySelector(`${PROMPT_BUTTON_SELECTOR}, ${NATIVE_TRACK_SELECTOR}, ${NATIVE_ROOT_SELECTOR}`));
    });
  }

  function scheduleRefresh(): void {
    markerCache = null;
    if (refreshHandle !== null) return;
    refreshHandle = scheduleFrame(document, () => {
      refreshHandle = null;
      refreshBinding();
    });
  }

  function installMainObserver(): void {
    const main = document.querySelector<HTMLElement>("main");
    if (main === observedMain) return;
    mainObserver?.disconnect();
    mainObserver = null;
    observedMain = main;
    if (!main || typeof MutationObserver === "undefined") return;
    mainObserver = new MutationObserver(records => {
      if (records.some(recordContainsNativeRail)) scheduleRefresh();
    });
    mainObserver.observe(main, { childList: true, subtree: true });
  }

  function bindCandidate(candidate: NativeRailCandidate): void {
    binding = candidate;
    candidate.root.dataset.planloopNativeConversationRail = "true";
    candidate.track.dataset.planloopNativeConversationTrack = "true";
    for (const button of candidate.buttons) button.dataset.planloopRailButton = "true";
    markerCache = null;
    candidate.track.addEventListener("pointermove", onPointerMove);
    candidate.track.addEventListener("pointerleave", onPointerLeave);
    candidate.track.addEventListener("click", onTrackClick, true);
    if (typeof MutationObserver !== "undefined") {
      trackObserver = new MutationObserver(() => scheduleRefresh());
      trackObserver.observe(candidate.track, { childList: true, subtree: true });
    }
  }

  function clearBinding(): void {
    cancelPendingClick();
    onPointerLeave();
    trackObserver?.disconnect();
    trackObserver = null;
    if (binding) {
      binding.track.removeEventListener("pointermove", onPointerMove);
      binding.track.removeEventListener("pointerleave", onPointerLeave);
      binding.track.removeEventListener("click", onTrackClick, true);
    }
    clearDocumentBinding(document);
    binding = null;
    markerCache = null;
    learnedAnchors = new WeakMap();
    learnedButtons = new Set();
    clearPreview();
  }

  function refreshBinding(): void {
    installMainObserver();
    const candidates = findNativeRailCandidates(document);
    const next = candidates.length === 1 ? candidates[0] : null;
    if (!next) {
      if (binding) clearBinding();
      return;
    }
    if (binding && binding.root === next.root && binding.track === next.track && sameButtons(binding.buttons, next.buttons)) return;
    clearBinding();
    bindCandidate(next);
  }

  function ensureRoute(): void {
    const nextRouteKey = document.location?.pathname ?? "";
    if (nextRouteKey === routeKey) return;
    routeKey = nextRouteKey;
    clearBinding();
    refreshBinding();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  refreshBinding();

  return {
    update(index) {
      ensureRoute();
      latestIndex = index;
      refreshLearnedCards(index);
      refreshBinding();
    },
    setActive(nodeKey) {
      ensureRoute();
      latestActiveNodeKey = nodeKey;
      if (latestIndex) commitPendingMapping(latestIndex, nodeKey);
    },
    sync(index, nodeKey) {
      ensureRoute();
      latestIndex = index;
      latestActiveNodeKey = nodeKey;
      refreshBinding();
      refreshLearnedCards(index);
      commitPendingMapping(index, nodeKey);
    },
    destroy() {
      if (refreshHandle !== null) cancelFrame(document, refreshHandle);
      if (hoverHandle !== null) cancelFrame(document, hoverHandle);
      refreshHandle = null;
      hoverHandle = null;
      mainObserver?.disconnect();
      mainObserver = null;
      observedMain = null;
      clearBinding();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      latestIndex = null;
      latestActiveNodeKey = undefined;
    },
  };
}
