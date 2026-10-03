/**
 * Request-bound protocol for the optional two-window discussion runner.
 *
 * This module deliberately contains no browser side effects.  It is the
 * single source of truth for message shapes, relay markers, identity checks,
 * and bounded payload preparation used by the background, content, and panel
 * contexts.
 */

export type DiscussionPhase =
  | "IDLE"
  | "SELECT"
  | "PROVISIONAL_BINDING"
  | "LAYOUT"
  | "PROMOTION_REPROBE_PENDING"
  | "REPROBE"
  | "FINAL_FREEZE"
  | "READY"
  | "RUNNING"
  | "WAITING_RESPONSE"
  | "PAUSED"
  | "COMPLETED"
  | "FAILED";

export interface DiscussionBinding {
  tabId: number;
  /** Provider identity is explicit for new bindings. Omitted only by legacy ChatGPT state. */
  providerId?: DiscussionProviderId;
  /** Canonical provider-local identity, independent of the navigation locator. */
  conversationIdentity?: string;
  /** Provider-specific navigation locator retained for host navigation and lifecycle checks. */
  route: string;
  contentRuntimeId: string;
  bindingGeneration: number;
}

export type DiscussionProviderId = "chatgpt" | "gemini";

/** A verified conversation route selected from the recent catalog before a
 * browser tab exists. This is a route hint only, never an authoritative
 * content binding. */
export interface DiscussionRouteCandidate {
  providerId?: DiscussionProviderId;
  conversationIdentity?: string;
  route: string;
  catalogId?: string;
  /** Non-authoritative hint for resolving an already-open catalog tab. */
  tabHint?: number;
}

export interface CanonicalConversationMessage {
  id: string;
  role: "user" | "assistant";
  ordinal: number;
  identityQuality: "stable" | "ephemeral";
  text: string;
  streaming: boolean;
  attachmentMetadata: Array<{ kind: "image" | "file" | "unknown"; label?: string }>;
}

/** Minimal provider-neutral transcript view used by discussion adapters. */
export interface CanonicalConversationSnapshot {
  providerId: DiscussionProviderId;
  conversationIdentity: string;
  capturedAt: number;
  messages: CanonicalConversationMessage[];
}

export type DiscussionSide = "A" | "B";
export type DiscussionRelayDirection = "A_TO_B" | "B_TO_A";

export interface DiscussionLayoutWindowSnapshot {
  windowId: number;
  bounds?: { left: number; top: number; width: number; height: number };
  state?: chrome.windows.WindowState;
}

export interface DiscussionLayoutSnapshot {
  originalA: DiscussionLayoutWindowSnapshot;
  originalATabId?: number;
  originalB?: DiscussionLayoutWindowSnapshot;
  originalBTabId?: number;
  originalBTabIndex?: number;
  originalARoute?: string;
  originalABindingGeneration?: number;
  originalBRoute?: string;
  createdBRoute?: string;
  originalBBindingGeneration?: number;
  createdBWindowId?: number;
  createdBTabId?: number;
  createdBBounds?: { left: number; top: number; width: number; height: number };
  laidOutABounds?: { left: number; top: number; width: number; height: number };
  laidOutBBounds?: { left: number; top: number; width: number; height: number };
  bWasOpen: boolean;
  capturedAt: number;
}

export interface DiscussionState {
  sessionId: string;
  sessionGeneration: number;
  phase: DiscussionPhase;
  a?: DiscussionBinding;
  b?: DiscussionBinding;
  bRouteCandidate?: DiscussionRouteCandidate;
  round: number;
  maxRounds: number;
  relayId?: string;
  relayDirection?: DiscussionRelayDirection;
  responseDeadlineAt?: number;
  pauseReason?: string;
  layoutSnapshot?: DiscussionLayoutSnapshot;
  sourceMessageId?: string;
  sourceSignature?: string;
  destinationBaseline?: DiscussionDestinationBaseline;
  submitCommit?: DiscussionSubmitCommit;
  assistantReceipt?: DiscussionAssistantReceipt;
  promotionRouteTransitions?: number;
  /** Number of verified route-transition notifications observed for the one
   * provisional B promotion.  This is separate from finalized promotions so
   * repeated/coalesced tab updates cannot be mistaken for a single transition. */
  promotionRouteTransitionCount?: number;
  /** The one verified / -> /c/... candidate route observed before promotion. */
  promotionCandidateRoute?: string;
  /** Armed while a completed cycle is being prepared for its next relay. */
  nextRoundPending?: boolean;
  activeOperationId?: string;
}

export interface DiscussionDestinationBaseline {
  tabId: number;
  providerId?: DiscussionProviderId;
  conversationIdentity?: string;
  route: string;
  runtimeId: string;
  lastUserMessageOrdinal: number;
  lastAssistantMessageOrdinal: number;
  /** Side whose DOM baseline was captured; omitted only for legacy B baselines. */
  destinationSide?: DiscussionSide;
}

/** Durable proof that the assistant response for the current relay was
 * observed as stable. Keeping this separate from submitCommit prevents a
 * USER_RECEIPT_VERIFIED state from being mistaken for a completed cycle after
 * a worker wake or a manually requested next round. */
export interface DiscussionAssistantReceipt {
  destinationSide: DiscussionSide;
  bindingGeneration: number;
  messageId: string;
  ordinal: number;
}

export type DiscussionSubmitCommit =
  | {
      point: "SUBMIT_INTENT_PERSISTED";
      sessionId: string;
      sessionGeneration: number;
      relayId: string;
      sourceBindingGeneration: number;
      destinationBindingGenerationAtSubmit: number;
      finalPayloadHash: string;
      responseDeadlineAt: number;
      sourceSide: DiscussionSide;
      destinationSide: DiscussionSide;
    }
  | {
      point: "SUBMIT_ACKNOWLEDGED";
      sessionId: string;
      sessionGeneration: number;
      relayId: string;
      sourceBindingGeneration: number;
      destinationBindingGenerationAtSubmit: number;
      finalPayloadHash: string;
      responseDeadlineAt: number;
      sourceSide: DiscussionSide;
      destinationSide: DiscussionSide;
    }
  | {
      point: "USER_RECEIPT_VERIFIED";
      sessionId: string;
      sessionGeneration: number;
      relayId: string;
      sourceBindingGeneration: number;
      destinationBindingGenerationAtSubmit: number;
      finalPayloadHash: string;
      responseDeadlineAt: number;
      sourceSide: DiscussionSide;
      destinationSide: DiscussionSide;
      userMessageId: string;
      userMessageOrdinal: number;
    };

export interface DiscussionOperationContext {
  sessionId: string;
  sessionGeneration: number;
  relayId?: string;
  sourceSide?: DiscussionSide;
  sourceBindingGeneration?: number;
  destinationBindingGenerationAtSubmit?: number;
}

export const DISCUSSION_MAX_ROUNDS = 20;
export const DISCUSSION_DEFAULT_MAX_ROUNDS = 6;
export const DISCUSSION_MAX_PAYLOAD_BYTES = 32 * 1024;
export const DISCUSSION_RESPONSE_TIMEOUT_MS = 5 * 60 * 1000;
export const DISCUSSION_ASSISTANT_QUIET_WINDOW_MS = 600;
export const DISCUSSION_RELAY_MARKER_PREFIX = "[PlanLoop Relay: ";
export const DISCUSSION_RELAY_MARKER_SUFFIX = "]";

const ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/u;
const CHATGPT_ROUTE_PATTERN = /^(?:\/g\/[A-Za-z0-9_-]+)?\/c\/[A-Za-z0-9_-]+\/?$/u;
const GEMINI_ROUTE_PATTERN = /^\/app\/[A-Za-z0-9_-]+\/?$/u;
const TOKEN_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/u;
const HASH_PATTERN = /^[A-Fa-f0-9]{8,128}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const allowed = new Set(keys);
  return Object.keys(value).every(key => allowed.has(key));
}

function isDiscussionLayoutSnapshot(value: unknown): value is DiscussionLayoutSnapshot {
  if (!isRecord(value) || !hasOnlyKeys(value, ["originalA", "originalATabId", "originalB", "originalBTabId", "originalBTabIndex", "originalARoute", "originalABindingGeneration", "originalBRoute", "createdBRoute", "originalBBindingGeneration", "createdBWindowId", "createdBTabId", "createdBBounds", "laidOutABounds", "laidOutBBounds", "bWasOpen", "capturedAt"])) return false;
  const validWindow = (candidate: unknown): boolean => {
    if (!isRecord(candidate) || !hasOnlyKeys(candidate, ["windowId", "bounds", "state"])) return false;
    if (!boundedInteger(candidate.windowId, 0)) return false;
    if (candidate.bounds !== undefined) {
      if (!isRecord(candidate.bounds) || !hasOnlyKeys(candidate.bounds, ["left", "top", "width", "height"])) return false;
      if (![candidate.bounds.left, candidate.bounds.top, candidate.bounds.width, candidate.bounds.height].every(item => typeof item === "number" && Number.isFinite(item))) return false;
    }
    if (candidate.state !== undefined && !["normal", "minimized", "maximized", "fullscreen", "docked"].includes(candidate.state as string)) return false;
    return true;
  };
  return validWindow(value.originalA)
    && (value.originalATabId === undefined || boundedInteger(value.originalATabId, 0))
    && (value.originalB === undefined || validWindow(value.originalB))
    && (value.originalBTabId === undefined || boundedInteger(value.originalBTabId, 0))
    && (value.originalBTabIndex === undefined || boundedInteger(value.originalBTabIndex, 0))
    && (value.originalARoute === undefined || isVerifiedDiscussionRoute(value.originalARoute) || value.originalARoute === "/")
    && (value.originalABindingGeneration === undefined || boundedInteger(value.originalABindingGeneration, 0))
    && (value.originalBRoute === undefined || isVerifiedDiscussionRoute(value.originalBRoute) || value.originalBRoute === "/")
    && (value.createdBRoute === undefined || isVerifiedDiscussionRoute(value.createdBRoute))
    && (value.originalBBindingGeneration === undefined || boundedInteger(value.originalBBindingGeneration, 0))
    && (value.createdBWindowId === undefined || boundedInteger(value.createdBWindowId, 0))
    && (value.createdBTabId === undefined || boundedInteger(value.createdBTabId, 0))
    && (value.createdBBounds === undefined || (isRecord(value.createdBBounds) && hasOnlyKeys(value.createdBBounds, ["left", "top", "width", "height"]) && [value.createdBBounds.left, value.createdBBounds.top, value.createdBBounds.width, value.createdBBounds.height].every(item => typeof item === "number" && Number.isFinite(item))))
    && (value.laidOutABounds === undefined || (isRecord(value.laidOutABounds) && hasOnlyKeys(value.laidOutABounds, ["left", "top", "width", "height"]) && [value.laidOutABounds.left, value.laidOutABounds.top, value.laidOutABounds.width, value.laidOutABounds.height].every(item => typeof item === "number" && Number.isFinite(item))))
    && (value.laidOutBBounds === undefined || (isRecord(value.laidOutBBounds) && hasOnlyKeys(value.laidOutBBounds, ["left", "top", "width", "height"]) && [value.laidOutBBounds.left, value.laidOutBBounds.top, value.laidOutBBounds.width, value.laidOutBBounds.height].every(item => typeof item === "number" && Number.isFinite(item))))
    && typeof value.bWasOpen === "boolean"
    && (!value.bWasOpen || (value.originalB !== undefined && value.originalBTabId !== undefined))
    && (value.bWasOpen || value.createdBWindowId === undefined || (value.createdBTabId !== undefined && value.createdBRoute !== undefined))
    && boundedInteger(value.capturedAt, 0);
}

function isDiscussionSubmitCommit(value: unknown): value is DiscussionSubmitCommit {
  if (!isRecord(value)) return false;
  const common = ["point", "sessionId", "sessionGeneration", "relayId", "sourceBindingGeneration", "destinationBindingGenerationAtSubmit", "finalPayloadHash", "responseDeadlineAt", "sourceSide", "destinationSide"];
  if (!hasOnlyKeys(value, [...common, "userMessageId", "userMessageOrdinal"])) return false;
  if (!(value.point === "SUBMIT_INTENT_PERSISTED" || value.point === "SUBMIT_ACKNOWLEDGED" || value.point === "USER_RECEIPT_VERIFIED")) return false;
  if (!isDiscussionId(value.sessionId) || !boundedInteger(value.sessionGeneration, 0) || !isDiscussionId(value.relayId)
    || !boundedInteger(value.sourceBindingGeneration, 0) || !boundedInteger(value.destinationBindingGenerationAtSubmit, 0)
    || !isDiscussionHash(value.finalPayloadHash) || !boundedInteger(value.responseDeadlineAt, 0)
    || (value.sourceSide !== "A" && value.sourceSide !== "B")
    || (value.destinationSide !== "A" && value.destinationSide !== "B")
    || value.sourceSide === value.destinationSide) return false;
  if (value.point === "USER_RECEIPT_VERIFIED") return isDiscussionId(value.userMessageId)
    && boundedInteger(value.userMessageOrdinal, 0);
  return value.userMessageId === undefined && value.userMessageOrdinal === undefined;
}

function boundedInteger(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isDiscussionAssistantReceipt(value: unknown): value is DiscussionAssistantReceipt {
  return isRecord(value)
    && hasOnlyKeys(value, ["destinationSide", "bindingGeneration", "messageId", "ordinal"])
    && (value.destinationSide === "A" || value.destinationSide === "B")
    && boundedInteger(value.bindingGeneration, 0)
    && isDiscussionId(value.messageId)
    && boundedInteger(value.ordinal, 0);
}

export function isDiscussionRouteCandidate(value: unknown): value is DiscussionRouteCandidate {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["route", "providerId", "conversationIdentity", "catalogId", "tabHint"])
    || !isVerifiedDiscussionRoute(value.route)) return false;
  const routeProvider = discussionProviderForRoute(value.route);
  const routeIdentity = discussionConversationIdentity(value.route);
  return routeProvider !== null && routeIdentity !== null
    && (value.providerId === undefined || value.providerId === routeProvider)
    && (value.conversationIdentity === undefined || value.conversationIdentity === routeIdentity)
    && (routeProvider !== "gemini" || (value.providerId === "gemini" && value.conversationIdentity === routeIdentity))
    && (value.catalogId === undefined || isDiscussionId(value.catalogId))
    && (value.tabHint === undefined || boundedInteger(value.tabHint, 0));
}

export function discussionProviderForRoute(route: string): DiscussionProviderId | null {
  if (CHATGPT_ROUTE_PATTERN.test(route)) return "chatgpt";
  if (GEMINI_ROUTE_PATTERN.test(route)) return "gemini";
  return null;
}

export function discussionConversationId(route: string): string | null {
  if (CHATGPT_ROUTE_PATTERN.test(route)) {
    const match = /\/c\/([A-Za-z0-9_-]+)\/?$/u.exec(route);
    return match?.[1] ?? null;
  }
  if (GEMINI_ROUTE_PATTERN.test(route)) {
    const match = /^\/app\/([A-Za-z0-9_-]+)\/?$/u.exec(route);
    return match?.[1] ?? null;
  }
  return null;
}

/** Namespaces equal provider-local IDs so cross-provider conversations never collide. */
export function discussionConversationIdentity(route: string): string {
  const provider = discussionProviderForRoute(route);
  const identity = discussionConversationId(route);
  return provider && identity ? `${provider}:${identity}` : route.replace(/\/+$/u, "");
}

export function discussionProviderForUrl(url: string | undefined): DiscussionProviderId | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    if (parsed.hostname === "chatgpt.com") return "chatgpt";
    if (parsed.hostname === "gemini.google.com") return "gemini";
    return null;
  } catch {
    return null;
  }
}

export function discussionUrlForRoute(route: string): string | null {
  const provider = discussionProviderForRoute(route);
  if (!provider) return null;
  const host = provider === "chatgpt" ? "chatgpt.com" : "gemini.google.com";
  return `https://${host}${route}`;
}

export function discussionRouteMatchesUrl(route: string, url: string | undefined): boolean {
  if (route === "/") return discussionProviderForUrl(url) === "chatgpt" && (() => {
    try { return new URL(url as string).pathname === "/"; } catch { return false; }
  })();
  if (!isVerifiedDiscussionRoute(route)) return false;
  if (discussionProviderForUrl(url) !== discussionProviderForRoute(route)) return false;
  try {
    const actual = new URL(url as string);
    const normalizedActual = actual.pathname.length > 1 ? actual.pathname.replace(/\/+$/u, "") : actual.pathname;
    const normalizedExpected = route.length > 1 ? route.replace(/\/+$/u, "") : route;
    return normalizedActual === normalizedExpected;
  } catch {
    return false;
  }
}

export function isDiscussionId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function isVerifiedDiscussionRoute(value: unknown): value is string {
  return typeof value === "string" && (CHATGPT_ROUTE_PATTERN.test(value) || GEMINI_ROUTE_PATTERN.test(value));
}

export function isDiscussionHash(value: unknown): value is string {
  return typeof value === "string" && HASH_PATTERN.test(value);
}

export function isCanonicalConversationSnapshot(value: unknown): value is CanonicalConversationSnapshot {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["providerId", "conversationIdentity", "capturedAt", "messages"])
    || (value.providerId !== "chatgpt" && value.providerId !== "gemini")
    || !isDiscussionId(value.conversationIdentity)
    || !value.conversationIdentity.startsWith(`${value.providerId}:`)
    || !boundedInteger(value.capturedAt, 0)
    || !Array.isArray(value.messages)
    || value.messages.length > 200) return false;
  let totalBytes = 0;
  for (const message of value.messages) {
    if (!isRecord(message)
      || !hasOnlyKeys(message, ["id", "role", "ordinal", "identityQuality", "text", "streaming", "attachmentMetadata"])
      || !isDiscussionId(message.id)
      || (message.role !== "user" && message.role !== "assistant")
      || !boundedInteger(message.ordinal, 0)
      || (message.identityQuality !== "stable" && message.identityQuality !== "ephemeral")
      || typeof message.text !== "string"
      || utf8ByteLength(message.text) > DISCUSSION_MAX_PAYLOAD_BYTES
      || typeof message.streaming !== "boolean"
      || !Array.isArray(message.attachmentMetadata)
      || message.attachmentMetadata.length > 16) return false;
    totalBytes += utf8ByteLength(message.text);
    if (totalBytes > 512 * 1024) return false;
    for (const attachment of message.attachmentMetadata) {
      if (!isRecord(attachment)
        || !hasOnlyKeys(attachment, ["kind", "label"])
        || (attachment.kind !== "image" && attachment.kind !== "file" && attachment.kind !== "unknown")
        || (attachment.label !== undefined && (typeof attachment.label !== "string" || attachment.label.length > 160))) return false;
    }
  }
  return true;
}

export function isDiscussionBinding(value: unknown): value is DiscussionBinding {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["tabId", "providerId", "conversationIdentity", "route", "contentRuntimeId", "bindingGeneration"])) return false;
  const routeProvider = typeof value.route === "string" ? discussionProviderForRoute(value.route) : null;
  const routeIdentity = typeof value.route === "string" ? discussionConversationIdentity(value.route) : null;
  return boundedInteger(value.tabId, 0)
    && (value.route === "/"
      ? value.providerId === undefined || value.providerId === "chatgpt"
      : (routeProvider !== null && routeIdentity !== null
      && (value.providerId === undefined || value.providerId === routeProvider)
      && (value.conversationIdentity === undefined || value.conversationIdentity === routeIdentity)
      && (routeProvider !== "gemini" || (value.providerId === "gemini" && value.conversationIdentity === routeIdentity))))
    && (value.providerId === undefined || value.providerId === "chatgpt" || value.providerId === "gemini")
    && (value.conversationIdentity === undefined || (value.route !== "/" && isDiscussionId(value.conversationIdentity)))
    && typeof value.contentRuntimeId === "string"
    && TOKEN_PATTERN.test(value.contentRuntimeId)
    && boundedInteger(value.bindingGeneration, 0);
}

export function isDiscussionDestinationBaseline(value: unknown): value is DiscussionDestinationBaseline {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ["tabId", "providerId", "conversationIdentity", "route", "runtimeId", "lastUserMessageOrdinal", "lastAssistantMessageOrdinal", "destinationSide"])) return false;
  const routeProvider = typeof value.route === "string" ? discussionProviderForRoute(value.route) : null;
  const routeIdentity = typeof value.route === "string" ? discussionConversationIdentity(value.route) : null;
  return boundedInteger(value.tabId, 0)
    // Root is allowed only for the single provisional new-chat promotion;
    // the reducer enforces that it cannot be used after final freeze.
    && (value.route === "/"
      ? value.providerId === undefined || value.providerId === "chatgpt"
      : (routeProvider !== null && routeIdentity !== null
      && (value.providerId === undefined || value.providerId === routeProvider)
      && (value.conversationIdentity === undefined || value.conversationIdentity === routeIdentity)
      && (routeProvider !== "gemini" || (value.providerId === "gemini" && value.conversationIdentity === routeIdentity))))
    && (value.providerId === undefined || value.providerId === "chatgpt" || value.providerId === "gemini")
    && (value.conversationIdentity === undefined || (value.route !== "/" && isDiscussionId(value.conversationIdentity)))
    && typeof value.runtimeId === "string"
    && TOKEN_PATTERN.test(value.runtimeId)
    && boundedInteger(value.lastUserMessageOrdinal, -1)
    && boundedInteger(value.lastAssistantMessageOrdinal, -1)
    && (value.destinationSide === undefined || value.destinationSide === "A" || value.destinationSide === "B");
}

export function isDiscussionState(value: unknown): value is DiscussionState {
  if (!isRecord(value)
    || !hasOnlyKeys(value, [
      "sessionId", "sessionGeneration", "phase", "a", "b", "round", "maxRounds", "relayId",
      "responseDeadlineAt", "pauseReason", "layoutSnapshot", "sourceMessageId", "sourceSignature",
      "destinationBaseline", "submitCommit", "promotionRouteTransitions", "promotionRouteTransitionCount", "promotionCandidateRoute", "nextRoundPending", "relayDirection", "bRouteCandidate",
      "activeOperationId", "assistantReceipt",
    ])) return false;
  if (!isDiscussionId(value.sessionId)
    || !boundedInteger(value.sessionGeneration, 0)
    || !DISCUSSION_PHASES.has(value.phase as DiscussionPhase)
    || !boundedInteger(value.round, 0, DISCUSSION_MAX_ROUNDS)
    || !boundedInteger(value.maxRounds, 1, DISCUSSION_MAX_ROUNDS)
    || value.round > value.maxRounds) return false;
  if (value.a !== undefined && !isDiscussionBinding(value.a)) return false;
  if (value.b !== undefined && !isDiscussionBinding(value.b)) return false;
  if (value.bRouteCandidate !== undefined && !isDiscussionRouteCandidate(value.bRouteCandidate)) return false;
  if (value.b !== undefined && value.bRouteCandidate !== undefined) return false;
  if (value.a !== undefined && value.b !== undefined
    && (value.a.tabId === value.b.tabId || discussionConversationIdentity(value.a.route) === discussionConversationIdentity(value.b.route))) return false;
  if (value.a !== undefined && value.bRouteCandidate !== undefined
    && discussionConversationIdentity(value.a.route) === discussionConversationIdentity(value.bRouteCandidate.route)) return false;
  if (value.relayId !== undefined && !isDiscussionId(value.relayId)) return false;
  if (value.relayDirection !== undefined && value.relayDirection !== "A_TO_B" && value.relayDirection !== "B_TO_A") return false;
  if (value.responseDeadlineAt !== undefined && !boundedInteger(value.responseDeadlineAt, 0)) return false;
  if (value.pauseReason !== undefined && (typeof value.pauseReason !== "string" || value.pauseReason.length > 256)) return false;
  if (value.sourceMessageId !== undefined && !isDiscussionId(value.sourceMessageId)) return false;
  if (value.sourceSignature !== undefined && !isDiscussionHash(value.sourceSignature)) return false;
  if (value.destinationBaseline !== undefined && !isDiscussionDestinationBaseline(value.destinationBaseline)) return false;
  if (value.layoutSnapshot !== undefined && !isDiscussionLayoutSnapshot(value.layoutSnapshot)) return false;
  if (value.submitCommit !== undefined && !isDiscussionSubmitCommit(value.submitCommit)) return false;
  if (value.assistantReceipt !== undefined && !isDiscussionAssistantReceipt(value.assistantReceipt)) return false;
  if (value.submitCommit !== undefined
    && (value.submitCommit.sessionId !== value.sessionId
      || value.submitCommit.sessionGeneration !== value.sessionGeneration
      || value.submitCommit.relayId !== value.relayId)) return false;
  if (value.submitCommit !== undefined && value.responseDeadlineAt !== value.submitCommit.responseDeadlineAt) return false;
  if (value.submitCommit !== undefined && value.relayDirection !== value.submitCommit.sourceSide + "_TO_" + value.submitCommit.destinationSide) return false;
  if (value.assistantReceipt !== undefined) {
    const assistantReceipt = value.assistantReceipt as DiscussionAssistantReceipt;
    if (value.submitCommit?.point !== "USER_RECEIPT_VERIFIED"
      || assistantReceipt.destinationSide !== value.submitCommit.destinationSide
      || assistantReceipt.ordinal <= (value.submitCommit.userMessageOrdinal ?? -1)
      || !["RUNNING", "COMPLETED", "PAUSED"].includes(value.phase as string)) return false;
    const destination = assistantReceipt.destinationSide === "A" ? value.a : value.b;
    const promotedGeneration = value.promotionRouteTransitions === 1
      && assistantReceipt.destinationSide === "B"
      ? value.submitCommit.destinationBindingGenerationAtSubmit + 1
      : value.submitCommit.destinationBindingGenerationAtSubmit;
    if (!destination || assistantReceipt.bindingGeneration !== promotedGeneration
      || assistantReceipt.bindingGeneration !== destination.bindingGeneration) return false;
  }
  if (value.submitCommit !== undefined && value.a !== undefined && value.b !== undefined) {
    const sourceBinding = value.submitCommit.sourceSide === "A" ? value.a : value.b;
    const destinationBinding = value.submitCommit.destinationSide === "A" ? value.a : value.b;
    const destinationGenerationAllowed = value.promotionRouteTransitions === 1
      && value.submitCommit.destinationSide === "B"
      && destinationBinding.bindingGeneration === value.submitCommit.destinationBindingGenerationAtSubmit + 1;
    if (sourceBinding.bindingGeneration !== value.submitCommit.sourceBindingGeneration
      || (!destinationGenerationAllowed && destinationBinding.bindingGeneration !== value.submitCommit.destinationBindingGenerationAtSubmit)) return false;
  }
  if (value.destinationBaseline !== undefined) {
    const expectedSide = value.destinationBaseline.destinationSide
      ?? (value.relayDirection === "B_TO_A" ? "A" : "B");
    const destination = expectedSide === "A" ? value.a : value.b;
    const destinationProvider = destination?.providerId ?? (destination?.route === "/" ? "chatgpt" : destination ? discussionProviderForRoute(destination.route) : undefined);
    const destinationIdentity = destination?.conversationIdentity
      ?? (destination && destination.route !== "/" ? discussionConversationIdentity(destination.route) : undefined);
    if (!destination
      || (value.destinationBaseline.destinationSide !== undefined && value.destinationBaseline.destinationSide !== expectedSide)
      || value.destinationBaseline.tabId !== destination.tabId
      || value.destinationBaseline.route !== destination.route
      || value.destinationBaseline.runtimeId !== destination.contentRuntimeId
      || (value.destinationBaseline.providerId !== undefined && value.destinationBaseline.providerId !== destinationProvider)
      || (value.destinationBaseline.conversationIdentity !== undefined && value.destinationBaseline.conversationIdentity !== destinationIdentity)
      || (destinationProvider === "gemini" && (value.destinationBaseline.providerId !== "gemini" || value.destinationBaseline.conversationIdentity !== destinationIdentity))) return false;
  }
  if (value.promotionRouteTransitions !== undefined && !boundedInteger(value.promotionRouteTransitions, 0, 1)) return false;
  if (value.promotionRouteTransitionCount !== undefined && !boundedInteger(value.promotionRouteTransitionCount, 0, 1)) return false;
  if (value.promotionCandidateRoute !== undefined && !isVerifiedDiscussionRoute(value.promotionCandidateRoute)) return false;
  if ((value.promotionRouteTransitions ?? 0) > (value.promotionRouteTransitionCount ?? 0)) return false;
  if (value.nextRoundPending !== undefined && typeof value.nextRoundPending !== "boolean") return false;
  if (value.activeOperationId !== undefined && !isDiscussionId(value.activeOperationId)) return false;
  if (value.nextRoundPending === true
    && (value.phase !== "RUNNING" || value.submitCommit !== undefined || value.relayId !== undefined
      || value.responseDeadlineAt !== undefined || value.activeOperationId === undefined)) return false;
  if ((value.promotionRouteTransitionCount ?? 0) === 0 && value.promotionCandidateRoute !== undefined) return false;
  if ((value.promotionRouteTransitions ?? 0) === 1 && value.promotionCandidateRoute !== undefined) return false;
  if ((value.promotionRouteTransitions ?? 0) === 1 && value.b?.route === "/") return false;
  if (["RUNNING", "WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(value.phase as string)
    && value.b?.route === "/"
    && ((value.promotionRouteTransitions ?? 0) !== 0 || value.round !== 0
      || (value.phase !== "RUNNING" && value.relayDirection !== "A_TO_B")
      || (value.phase === "RUNNING" && value.relayDirection === "B_TO_A"))) return false;

  // Persisted state is itself an authority boundary.  Reject combinations
  // that could otherwise be rehydrated as an apparently valid but impossible
  // phase, rather than letting a later event guess how to recover it.
  const hasBothBindings = value.a !== undefined && value.b !== undefined;
  if (value.phase === "PROVISIONAL_BINDING" && value.a === undefined && value.b === undefined && value.bRouteCandidate === undefined) return false;
  if (["LAYOUT", "REPROBE", "FINAL_FREEZE"].includes(value.phase as string)
    && (!(value.phase === "LAYOUT" && value.a !== undefined && value.b === undefined && value.bRouteCandidate !== undefined) && !hasBothBindings
      || value.activeOperationId === undefined)) return false;
  if (["READY", "RUNNING", "WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(value.phase as string)
    && !hasBothBindings) return false;
  if (["LAYOUT", "REPROBE", "FINAL_FREEZE", "READY", "RUNNING", "WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(value.phase as string)
    && value.a?.route === "/") return false;
  if (value.phase === "READY"
    && (value.relayId !== undefined || value.submitCommit !== undefined || value.responseDeadlineAt !== undefined
      || value.relayDirection !== undefined || value.sourceMessageId !== undefined || value.sourceSignature !== undefined
      || value.destinationBaseline !== undefined || value.nextRoundPending === true
      || (value.promotionRouteTransitions ?? 0) !== 0 || (value.promotionRouteTransitionCount ?? 0) !== 0
      || value.activeOperationId !== undefined)) return false;
  if (value.phase === "RUNNING") {
    if (value.sourceMessageId === undefined || value.sourceSignature === undefined || value.destinationBaseline === undefined) return false;
    if (value.submitCommit !== undefined && value.submitCommit.point !== "USER_RECEIPT_VERIFIED") return false;
    if (value.submitCommit !== undefined && (value.relayId === undefined || value.relayDirection === undefined || value.responseDeadlineAt === undefined)) return false;
    if (value.submitCommit?.point === "USER_RECEIPT_VERIFIED" && value.assistantReceipt === undefined) return false;
    // After a stable assistant receipt the reducer intentionally clears the
    // operation id before arming NEXT_ROUND; the verified receipt remains the
    // durable hand-off that permits a fresh operation id for the next relay.
    if (value.submitCommit !== undefined && value.submitCommit.point !== "USER_RECEIPT_VERIFIED" && value.activeOperationId === undefined) return false;
  }
  if (value.phase === "WAITING_RESPONSE" || value.phase === "PROMOTION_REPROBE_PENDING") {
    if (value.relayId === undefined || value.relayDirection === undefined || value.submitCommit === undefined
      || value.responseDeadlineAt === undefined || value.destinationBaseline === undefined || value.activeOperationId === undefined) return false;
  }
  return true;
}

export function createDiscussionId(prefix = "discussion"): string {
  const uuid = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${uuid}`;
}

export function normalizeRelayBody(value: string): string {
  return value.replace(/\r\n?/gu, "\n").replace(/[\u200B-\u200D\uFEFF]/gu, "").trim();
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function buildRelayMarker(relayId: string): string {
  if (!isDiscussionId(relayId)) throw new Error("Invalid relay id.");
  return `${DISCUSSION_RELAY_MARKER_PREFIX}${relayId}${DISCUSSION_RELAY_MARKER_SUFFIX}`;
}

export function buildRelayEnvelope(relayId: string, body: string): string {
  const normalized = normalizeRelayBody(body);
  if (!normalized) throw new Error("Relay body must not be empty.");
  const envelope = `${buildRelayMarker(relayId)}\n${normalized}`;
  if (utf8ByteLength(envelope) > DISCUSSION_MAX_PAYLOAD_BYTES) throw new Error("PAUSED_RESPONSE_TOO_LARGE");
  return envelope;
}

export function parseRelayMarker(value: string): string | null {
  const firstLine = value.replace(/\r\n?/gu, "\n").split("\n", 1)[0] ?? "";
  if (!firstLine.startsWith(DISCUSSION_RELAY_MARKER_PREFIX) || !firstLine.endsWith(DISCUSSION_RELAY_MARKER_SUFFIX)) return null;
  const relayId = firstLine.slice(DISCUSSION_RELAY_MARKER_PREFIX.length, -DISCUSSION_RELAY_MARKER_SUFFIX.length);
  return isDiscussionId(relayId) ? relayId : null;
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  if (typeof crypto === "undefined" || !crypto.subtle) {
    // Browser builds always provide crypto.subtle.  This deterministic fallback
    // keeps pure unit tests usable in runtimes without WebCrypto.
    let hash = 2166136261;
    for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
    return (hash >>> 0).toString(16).padStart(8, "0");
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function operationMatchesState(state: DiscussionState, operation: DiscussionOperationContext): boolean {
  if (state.sessionId !== operation.sessionId || state.sessionGeneration !== operation.sessionGeneration) return false;
  if (operation.relayId !== undefined && state.relayId !== operation.relayId) return false;
  if (operation.sourceBindingGeneration !== undefined) {
    const sourceSide = operation.sourceSide ?? (state.relayDirection === "B_TO_A" ? "B" : "A");
    const sourceBinding = sourceSide === "A" ? state.a : state.b;
    if (sourceBinding?.bindingGeneration !== operation.sourceBindingGeneration) return false;
  }
  if (operation.destinationBindingGenerationAtSubmit !== undefined
    && state.submitCommit?.destinationBindingGenerationAtSubmit !== operation.destinationBindingGenerationAtSubmit) return false;
  return true;
}

export function isNewChatPromotionRoute(route: string): boolean {
  return route === "/" || route === "";
}

export const DISCUSSION_PHASES = new Set<DiscussionPhase>([
  "IDLE", "SELECT", "PROVISIONAL_BINDING", "LAYOUT", "PROMOTION_REPROBE_PENDING", "REPROBE",
  "FINAL_FREEZE", "READY", "RUNNING", "WAITING_RESPONSE", "PAUSED", "COMPLETED", "FAILED",
]);

export type DiscussionRuntimeMessage =
  | { type: "DISCUSSION_NEW_SESSION"; sessionId?: string; maxRounds?: number }
  | { type: "DISCUSSION_SELECT_A"; sessionId: string; sessionGeneration: number; operationId: string; binding: DiscussionBinding }
  | { type: "DISCUSSION_SELECT_B"; sessionId: string; sessionGeneration: number; operationId: string; binding: DiscussionBinding }
  | { type: "DISCUSSION_SELECT_B_ROUTE"; sessionId: string; sessionGeneration: number; operationId: string; route: string; providerId?: DiscussionProviderId; conversationIdentity?: string; catalogId?: string; tabHint?: number }
  | { type: "DISCUSSION_START"; sessionId: string; sessionGeneration: number; maxRounds?: number }
  | { type: "DISCUSSION_PAUSE"; sessionId: string; sessionGeneration: number; reason: string; operationId?: string }
  | { type: "DISCUSSION_RESUME"; sessionId: string; sessionGeneration: number; operationId: string }
  | { type: "DISCUSSION_STOP"; sessionId: string; sessionGeneration: number }
  | { type: "DISCUSSION_STATE_REQUEST"; sessionId?: string }
  | { type: "DISCUSSION_STATE_UPDATE"; state: DiscussionState }
  | { type: "DISCUSSION_CONTENT_PROBE"; sessionId: string; sessionGeneration: number; operationId: string; bindingGeneration: number; sourceMessageId?: string }
  | { type: "DISCUSSION_CONTENT_REPROBE"; sessionId: string; sessionGeneration: number; operationId: string; bindingGeneration: number; restricted?: boolean; relayId?: string; baselineOrdinal?: number; finalPayloadHash?: string; inclusiveReceipt?: boolean }
  | { type: "DISCUSSION_ASSISTANT_PROBE"; sessionId: string; sessionGeneration: number; operationId: string; relayId: string; userOrdinal: number; startedAt: number; bindingGeneration: number }
  | { type: "DISCUSSION_LAYOUT_REQUEST"; sessionId: string; sessionGeneration: number; aBindingGeneration: number; bBindingGeneration: number }
  | { type: "DISCUSSION_NEXT_ROUND"; sessionId: string; sessionGeneration: number; aBindingGeneration: number; bBindingGeneration: number }
  | { type: "DISCUSSION_RELAY_SUBMIT"; sessionId: string; sessionGeneration: number; operationId: string; relayId: string; envelope: string; finalPayloadHash: string; sourceSide: DiscussionSide; destinationSide: DiscussionSide; destinationRoute: string; destinationContentRuntimeId: string; baselineUserOrdinal: number; sourceBindingGeneration: number; destinationBindingGenerationAtSubmit: number; responseDeadlineAt: number }
  | { type: "DISCUSSION_SUBMIT_ACK"; sessionId: string; sessionGeneration: number; operationId: string; relayId: string; destinationBindingGeneration: number }
  | { type: "DISCUSSION_USER_RECEIPT"; sessionId: string; sessionGeneration: number; operationId: string; relayId: string; destinationSide: DiscussionSide; route: string; contentRuntimeId: string; bindingGeneration: number; messageId: string; ordinal: number; markerPresent: boolean; payloadSignatureCompatible: boolean }
  | { type: "DISCUSSION_ASSISTANT_RECEIPT"; sessionId: string; sessionGeneration: number; operationId: string; relayId: string; destinationSide: DiscussionSide; route: string; contentRuntimeId: string; bindingGeneration: number; messageId: string; ordinal: number; streaming: boolean; quietWindowMs: number; interveningUserMessage: boolean }
  | { type: "DISCUSSION_RESTORE_ORIGINAL_LAYOUT"; sessionId: string; sessionGeneration: number; aBindingGeneration: number; bBindingGeneration: number };

export type DiscussionRuntimeResponse =
  | { type: "DISCUSSION_STATE_RESPONSE"; state: DiscussionState | null }
  | { type: "DISCUSSION_OPERATION_RESULT"; ok: true; state: DiscussionState }
  | { type: "DISCUSSION_OPERATION_RESULT"; ok: false; code: string; message: string };

export function isDiscussionRuntimeMessage(value: unknown): value is DiscussionRuntimeMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  const type = value.type;
  const common = ["type", "sessionId", "sessionGeneration"];
  if (["DISCUSSION_NEW_SESSION"].includes(type)) return hasOnlyKeys(value, ["type", "sessionId", "maxRounds"])
    && (value.sessionId === undefined || isDiscussionId(value.sessionId))
    && (value.maxRounds === undefined || boundedInteger(value.maxRounds, 1, DISCUSSION_MAX_ROUNDS));
  if (["DISCUSSION_STATE_REQUEST"].includes(type)) return hasOnlyKeys(value, ["type", "sessionId"])
    && (value.sessionId === undefined || isDiscussionId(value.sessionId));
  if (["DISCUSSION_STATE_UPDATE"].includes(type)) return hasOnlyKeys(value, ["type", "state"]) && isDiscussionState(value.state);
  if (["DISCUSSION_SELECT_B"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "binding"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId) && isDiscussionBinding(value.binding);
  if (type === "DISCUSSION_SELECT_B_ROUTE") return hasOnlyKeys(value, [...common, "operationId", "route", "providerId", "conversationIdentity", "catalogId", "tabHint"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId)
    && isVerifiedDiscussionRoute(value.route) && (value.catalogId === undefined || isDiscussionId(value.catalogId))
    && (value.providerId === undefined || value.providerId === "chatgpt" || value.providerId === "gemini")
    && (value.conversationIdentity === undefined || isDiscussionId(value.conversationIdentity))
    && isDiscussionRouteCandidate({ route: value.route, ...(value.providerId === undefined ? {} : { providerId: value.providerId }), ...(value.conversationIdentity === undefined ? {} : { conversationIdentity: value.conversationIdentity }), ...(value.catalogId === undefined ? {} : { catalogId: value.catalogId }), ...(value.tabHint === undefined ? {} : { tabHint: value.tabHint }) })
    && (value.tabHint === undefined || boundedInteger(value.tabHint, 0));
  if (["DISCUSSION_SELECT_A"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "binding"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId) && isDiscussionBinding(value.binding);
  if (["DISCUSSION_START"].includes(type)) return hasOnlyKeys(value, [...common, "maxRounds"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0)
    && (value.maxRounds === undefined || boundedInteger(value.maxRounds, 1, DISCUSSION_MAX_ROUNDS));
  if (["DISCUSSION_PAUSE"].includes(type)) return hasOnlyKeys(value, [...common, "reason", "operationId"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0)
    && typeof value.reason === "string" && value.reason.length > 0 && value.reason.length <= 256
    && (value.operationId === undefined || isDiscussionId(value.operationId));
  if (type === "DISCUSSION_RESUME") return hasOnlyKeys(value, [...common, "operationId"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId);
  if (type === "DISCUSSION_STOP") return hasOnlyKeys(value, common)
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0);
  if (["DISCUSSION_CONTENT_PROBE"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "bindingGeneration", "sourceMessageId"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId)
    && boundedInteger(value.bindingGeneration, 0)
    && (value.sourceMessageId === undefined || isDiscussionId(value.sourceMessageId));
  if (["DISCUSSION_CONTENT_REPROBE"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "bindingGeneration", "restricted", "relayId", "baselineOrdinal", "finalPayloadHash", "inclusiveReceipt"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId)
    && boundedInteger(value.bindingGeneration, 0) && (value.restricted === undefined || typeof value.restricted === "boolean")
    && (value.inclusiveReceipt === undefined || typeof value.inclusiveReceipt === "boolean")
    && (value.relayId === undefined || isDiscussionId(value.relayId))
    && (value.baselineOrdinal === undefined || boundedInteger(value.baselineOrdinal, -1))
    && (value.finalPayloadHash === undefined || isDiscussionHash(value.finalPayloadHash));
  if (type === "DISCUSSION_ASSISTANT_PROBE") return hasOnlyKeys(value, [...common, "operationId", "relayId", "userOrdinal", "startedAt", "bindingGeneration"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId)
    && isDiscussionId(value.relayId) && boundedInteger(value.userOrdinal, 0) && boundedInteger(value.startedAt, 0)
    && boundedInteger(value.bindingGeneration, 0);
  if (type === "DISCUSSION_LAYOUT_REQUEST" || type === "DISCUSSION_NEXT_ROUND") return hasOnlyKeys(value, [...common, "aBindingGeneration", "bBindingGeneration"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0)
    && boundedInteger(value.aBindingGeneration, 0) && boundedInteger(value.bBindingGeneration, 0);
  if (type === "DISCUSSION_RESTORE_ORIGINAL_LAYOUT") return hasOnlyKeys(value, [...common, "aBindingGeneration", "bBindingGeneration"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0)
    && boundedInteger(value.aBindingGeneration, 0) && boundedInteger(value.bBindingGeneration, 0);
  if (["DISCUSSION_RELAY_SUBMIT"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "relayId", "envelope", "finalPayloadHash", "sourceSide", "destinationSide", "destinationRoute", "destinationContentRuntimeId", "baselineUserOrdinal", "sourceBindingGeneration", "destinationBindingGenerationAtSubmit", "responseDeadlineAt"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId) && isDiscussionId(value.relayId)
    && typeof value.envelope === "string" && utf8ByteLength(value.envelope) <= DISCUSSION_MAX_PAYLOAD_BYTES
    && parseRelayMarker(value.envelope) === value.relayId && isDiscussionHash(value.finalPayloadHash)
    && (value.sourceSide === "A" || value.sourceSide === "B") && (value.destinationSide === "A" || value.destinationSide === "B")
    && value.sourceSide !== value.destinationSide && boundedInteger(value.baselineUserOrdinal, -1) && boundedInteger(value.sourceBindingGeneration, 0)
    && (isVerifiedDiscussionRoute(value.destinationRoute) || value.destinationRoute === "/")
    && isDiscussionId(value.destinationContentRuntimeId)
    && boundedInteger(value.destinationBindingGenerationAtSubmit, 0) && boundedInteger(value.responseDeadlineAt, 0);
  if (["DISCUSSION_SUBMIT_ACK"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "relayId", "destinationBindingGeneration"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId) && isDiscussionId(value.relayId)
    && boundedInteger(value.destinationBindingGeneration, 0);
  if (["DISCUSSION_USER_RECEIPT"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "relayId", "destinationSide", "route", "contentRuntimeId", "bindingGeneration", "messageId", "ordinal", "markerPresent", "payloadSignatureCompatible"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId) && isDiscussionId(value.relayId)
    && (value.destinationSide === "A" || value.destinationSide === "B") && (isVerifiedDiscussionRoute(value.route) || value.route === "/") && isDiscussionId(value.contentRuntimeId) && boundedInteger(value.bindingGeneration, 0) && isDiscussionId(value.messageId) && boundedInteger(value.ordinal, 0) && value.markerPresent === true
    && typeof value.payloadSignatureCompatible === "boolean";
  if (["DISCUSSION_ASSISTANT_RECEIPT"].includes(type)) return hasOnlyKeys(value, [...common, "operationId", "relayId", "destinationSide", "route", "contentRuntimeId", "bindingGeneration", "messageId", "ordinal", "streaming", "quietWindowMs", "interveningUserMessage"])
    && isDiscussionId(value.sessionId) && boundedInteger(value.sessionGeneration, 0) && isDiscussionId(value.operationId) && isDiscussionId(value.relayId)
    && (value.destinationSide === "A" || value.destinationSide === "B") && (isVerifiedDiscussionRoute(value.route) || value.route === "/") && isDiscussionId(value.contentRuntimeId) && boundedInteger(value.bindingGeneration, 0) && isDiscussionId(value.messageId) && boundedInteger(value.ordinal, 0) && typeof value.streaming === "boolean"
    && boundedInteger(value.quietWindowMs, 0) && typeof value.interveningUserMessage === "boolean";
  return false;
}
