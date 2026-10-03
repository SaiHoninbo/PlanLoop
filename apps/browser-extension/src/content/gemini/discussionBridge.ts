import {
  DISCUSSION_ASSISTANT_QUIET_WINDOW_MS,
  DISCUSSION_MAX_PAYLOAD_BYTES,
  buildRelayEnvelope,
  discussionConversationId,
  discussionConversationIdentity,
  isDiscussionId,
  normalizeRelayBody,
  parseRelayMarker,
  sha256Hex,
  type CanonicalConversationMessage,
  type CanonicalConversationSnapshot,
} from "../../shared/discussionProtocol.js";
import type {
  DiscussionAssistantObservation,
  DiscussionAssistantSnapshot,
  DiscussionContentBridge,
  DiscussionContentProbe,
  DiscussionMessageBaseline,
  DiscussionReceiptObservation,
} from "../discussion/providerAdapter.js";

const MESSAGE_HOST_SELECTOR = "user-query, model-response";
const COMPOSER_SELECTORS = [
  "rich-textarea [contenteditable='true'][role='textbox']",
  "rich-textarea [contenteditable='true']",
  "[contenteditable='true'][role='textbox']",
  "textarea[aria-label*='prompt' i]",
  "textarea[aria-label*='message' i]",
];
const SEND_BUTTON_SELECTOR = "button[aria-label], button[title], button[data-test-id], button[data-testid]";
const CONTROL_SELECTOR = "button, input, textarea, select, [role='button'], [aria-hidden='true']";
const NON_TEXT_SELECTOR = "img, video, audio, [role='img'], a[download], [data-attachment-id], [data-file-id]";
const STOP_SELECTOR = "button[aria-label*='stop' i], button[title*='stop' i], [data-test-id*='stop' i], [data-testid*='stop' i]";

interface GeminiMessageRow {
  element: HTMLElement;
  role: "user" | "assistant";
  id: string;
  stable: boolean;
  ordinal: number;
  body: HTMLElement;
}

interface ComposerBinding {
  element: HTMLElement;
  identity: string;
  route: string;
}

const assistantStability = new Map<string, { messageId: string; signature: string; changedAt: number }>();

function normalizedPathname(document: Document): string {
  const pathname = document.location?.pathname ?? "/";
  return pathname.length > 1 ? pathname.replace(/\/+$/u, "") : pathname;
}

function visible(element: Element): element is HTMLElement {
  const HTMLElementConstructor = element.ownerDocument.defaultView?.HTMLElement;
  if (!HTMLElementConstructor || !(element instanceof HTMLElementConstructor) || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style?.display !== "none" && style?.visibility !== "hidden" && style?.visibility !== "collapse";
}

function isTextArea(element: HTMLElement): element is HTMLTextAreaElement {
  const TextAreaConstructor = element.ownerDocument.defaultView?.HTMLTextAreaElement;
  return Boolean(TextAreaConstructor && element instanceof TextAreaConstructor);
}

function isEditable(element: HTMLElement): boolean {
  return element.isContentEditable || element.getAttribute("contenteditable") === "true";
}

function messageBody(row: HTMLElement, role: GeminiMessageRow["role"]): HTMLElement {
  if (role === "user") {
    return row.querySelector<HTMLElement>(".query-text, [data-test-id='query-text'], [data-testid='query-text']") ?? row;
  }
  return row.querySelector<HTMLElement>("message-content, [data-test-id='response-content'], [data-testid='response-content']") ?? row;
}

function stableRawMessageId(row: HTMLElement): string | undefined {
  const candidates = [
    row.getAttribute("data-message-id"),
    row.getAttribute("data-turn-id"),
    row.getAttribute("data-id"),
    row.id,
  ];
  return candidates.find(value => typeof value === "string" && value.trim().length >= 8 && value.trim().length <= 100
    && /^[A-Za-z0-9._:-]+$/u.test(value.trim())) ?? undefined;
}

function topLevelMessageRows(document: Document): Array<{ element: HTMLElement; role: GeminiMessageRow["role"] }> {
  const main = document.querySelector<HTMLElement>("main");
  if (!main) return [];
  return [...main.querySelectorAll<HTMLElement>(MESSAGE_HOST_SELECTOR)]
    .filter(element => visible(element)
      && !element.parentElement?.closest(MESSAGE_HOST_SELECTOR)
      && !element.closest("[role='dialog'], [aria-modal='true'], aside, nav"))
    .map(element => ({ element, role: element.matches("user-query") ? "user" as const : "assistant" as const }));
}

function messageRows(document: Document): GeminiMessageRow[] {
  const hosts = topLevelMessageRows(document);
  const rawKeys = hosts.map(({ element, role }) => {
    const rawId = stableRawMessageId(element);
    return rawId ? `${role}:${rawId}` : null;
  });
  const counts = new Map<string, number>();
  for (const key of rawKeys) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  return hosts.map(({ element, role }, ordinal) => {
    const rawId = stableRawMessageId(element);
    const key = rawId ? `${role}:${rawId}` : null;
    const stable = Boolean(key && counts.get(key) === 1);
    return {
      element,
      role,
      id: stable && key ? `gemini-${key}` : `gemini-ephemeral-${ordinal}`,
      stable,
      ordinal,
      body: messageBody(element, role),
    };
  });
}

function messageText(row: GeminiMessageRow): string {
  const clone = row.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(CONTROL_SELECTOR).forEach(control => control.remove());
  return normalizeRelayBody(clone.innerText || clone.textContent || "");
}

function assistantIsStreaming(row: GeminiMessageRow): boolean {
  if (row.role !== "assistant") return false;
  const explicit = row.element.getAttribute("data-streaming") ?? row.element.getAttribute("aria-busy");
  return explicit === "true" || row.element.matches("[data-streaming='true'], [aria-busy='true']")
    || Boolean(row.element.querySelector("[data-streaming='true'], [aria-busy='true'], [data-test-id*='loading' i], [data-testid*='loading' i]"));
}

function readComposerBinding(document: Document): ComposerBinding | null {
  const candidates = [...new Set(COMPOSER_SELECTORS.flatMap(selector => [...document.querySelectorAll<HTMLElement>(selector)]))]
    .filter(visible)
    .filter(candidate => isEditable(candidate) || isTextArea(candidate));
  if (candidates.length !== 1) return null;
  const element = candidates[0];
  if (!element) return null;
  const route = normalizedPathname(document);
  return { element, identity: `${route}::${element.getAttribute("aria-label") ?? element.getAttribute("data-placeholder") ?? "composer"}`, route };
}

function composerText(composer: HTMLElement): string {
  if (isTextArea(composer)) return composer.value;
  return composer.innerText || composer.textContent || "";
}

function composerScope(composer: HTMLElement): HTMLElement {
  const knownHost = composer.closest<HTMLElement>("rich-textarea, form");
  if (knownHost) return knownHost.closest<HTMLElement>("form") ?? knownHost.parentElement ?? knownHost;
  let current: HTMLElement = composer;
  for (let depth = 0; depth < 5 && current.parentElement; depth += 1) {
    current = current.parentElement;
    if (current.querySelector(SEND_BUTTON_SELECTOR)) return current;
  }
  return composer.parentElement ?? composer;
}

function isSendButton(button: HTMLButtonElement): boolean {
  const accessibleName = `${button.getAttribute("aria-label") ?? ""} ${button.getAttribute("title") ?? ""} ${button.getAttribute("data-test-id") ?? ""} ${button.getAttribute("data-testid") ?? ""}`;
  return /\b(send|submit)\b/iu.test(accessibleName) && !/stop|cancel/iu.test(accessibleName);
}

function nativeSendButton(document: Document, composer: HTMLElement): HTMLButtonElement | null {
  const scope = composerScope(composer);
  const candidates = [...scope.querySelectorAll<HTMLButtonElement>(SEND_BUTTON_SELECTOR)]
    .filter(button => button.form === composer || composer.contains(button) || composer.closest("form")?.contains(button) === true
      || (button.parentElement !== null && scope.contains(button)))
    .filter(isSendButton)
    .filter(button => visible(button) && !button.disabled && button.getAttribute("aria-disabled") !== "true");
  return candidates.length === 1 ? candidates[0] ?? null : null;
}

function routeIsSupported(document: Document): boolean {
  return document.location?.protocol === "https:" && document.location.hostname === "gemini.google.com"
    && discussionConversationId(normalizedPathname(document)) !== null
    && conversationRoot(document) !== null;
}

function conversationRoot(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>("main .conversation-container, main [data-conversation-id], main") ?? null;
}

function destinationReadiness(document: Document, composer: HTMLElement | null): NonNullable<DiscussionContentProbe["destinationReadiness"]> {
  const scope = composer ? composerScope(composer) : null;
  const text = composer ? composerText(composer) : "";
  const assistantStreaming = messageRows(document).some(row => assistantIsStreaming(row))
    || Boolean(document.querySelector(STOP_SELECTOR));
  const historicalEdit = Boolean(composer?.closest(`${MESSAGE_HOST_SELECTOR}, [data-editing-message='true']`));
  return {
    composerReady: Boolean(composer && !historicalEdit),
    composerEmpty: text.trim().length === 0,
    attachmentPresent: Boolean(scope?.querySelector("img, [data-attachment-id], [data-file-id], [data-test-id*='attachment' i], [data-testid*='attachment' i], [aria-label*='remove attachment' i]")),
    uploadInProgress: Boolean(scope?.querySelector("[aria-busy='true'], [data-test-id*='progress' i], [data-testid*='upload' i], mat-progress-spinner, progress")),
    historicalEdit,
    assistantStreaming,
  };
}

export function createGeminiDiscussionBridge(document: Document, contentRuntimeId: string, tabId?: number): DiscussionContentBridge {
  let boundComposer: ComposerBinding | null = null;

  const probe = (): DiscussionContentProbe => {
    const route = normalizedPathname(document);
    const routeId = discussionConversationId(route);
    const composer = readComposerBinding(document);
    if (composer) boundComposer = composer;
    const verifiedRoute = routeId && routeIsSupported(document) ? routeId : null;
    const screen = document.defaultView?.screen as (Screen & { availLeft?: number; availTop?: number }) | undefined;
    const displayGeometry = screen
      && typeof screen.availLeft === "number" && typeof screen.availTop === "number"
      && [screen.availLeft, screen.availTop, screen.availWidth, screen.availHeight].every(value => Number.isFinite(value))
      ? { availLeft: screen.availLeft, availTop: screen.availTop, availWidth: screen.availWidth, availHeight: screen.availHeight }
      : undefined;
    return {
      providerId: "gemini",
      conversationIdentity: verifiedRoute ? discussionConversationIdentity(route) : null,
      ...(tabId === undefined ? {} : { tabId }),
      route,
      verifiedRoute,
      contentRuntimeId,
      ...(displayGeometry ? { displayGeometry } : {}),
      destinationReadiness: destinationReadiness(document, composer?.element ?? null),
    };
  };

  const snapshot = (): CanonicalConversationSnapshot | null => {
    const route = normalizedPathname(document);
    if (!routeIsSupported(document)) return null;
    const messages: CanonicalConversationMessage[] = messageRows(document).slice(-200).map(row => {
      const attachments = [...row.body.querySelectorAll<HTMLElement>(NON_TEXT_SELECTOR)].slice(0, 16).map(node => {
        const kind = node.tagName === "IMG" ? "image" as const
          : node.matches("video, audio") ? "unknown" as const
            : "file" as const;
        const label = (node.getAttribute("aria-label") ?? node.getAttribute("alt") ?? node.textContent ?? "").trim().slice(0, 160);
        return { kind, ...(label ? { label } : {}) };
      });
      return {
        id: row.id,
        role: row.role,
        ordinal: row.ordinal,
        identityQuality: row.stable ? "stable" : "ephemeral",
        text: messageText(row),
        streaming: assistantIsStreaming(row),
        attachmentMetadata: attachments,
      };
    });
    if (messages.some(row => new TextEncoder().encode(row.text).byteLength > DISCUSSION_MAX_PAYLOAD_BYTES)) return null;
    while (messages.reduce((sum, row) => sum + new TextEncoder().encode(row.text).byteLength, 0) > 512 * 1024) messages.shift();
    return {
      providerId: "gemini",
      conversationIdentity: discussionConversationIdentity(route),
      capturedAt: Date.now(),
      messages,
    };
  };

  const latestAssistant = async (sourceMessageId?: string): Promise<DiscussionAssistantSnapshot | null> => {
    const assistants = messageRows(document).filter(row => row.role === "assistant");
    const row = assistants.at(-1);
    if (!row || !row.stable || (sourceMessageId !== undefined && row.id !== sourceMessageId)) return null;
    if (assistantIsStreaming(row)) return { messageId: row.id, ordinal: row.ordinal, text: "", signature: "", streaming: true };
    if (row.body.querySelector(NON_TEXT_SELECTOR)) {
      return { messageId: row.id, ordinal: row.ordinal, text: "", signature: "", streaming: false, unsupportedContent: true };
    }
    const text = messageText(row);
    if (!text) return null;
    if (new TextEncoder().encode(text).byteLength > DISCUSSION_MAX_PAYLOAD_BYTES) {
      return { messageId: row.id, ordinal: row.ordinal, text: "", signature: "", streaming: false, tooLarge: true };
    }
    return { messageId: row.id, ordinal: row.ordinal, text, signature: await sha256Hex(text), streaming: false };
  };

  const baseline = (): DiscussionMessageBaseline => {
    const rows = messageRows(document);
    return {
      lastUserMessageOrdinal: rows.filter(row => row.role === "user").at(-1)?.ordinal ?? -1,
      lastAssistantMessageOrdinal: rows.filter(row => row.role === "assistant").at(-1)?.ordinal ?? -1,
    };
  };

  const observeUserReceipt = async (relayId: string, baselineOrdinal: number, finalPayloadHash?: string, inclusiveOrdinal = false): Promise<DiscussionReceiptObservation | null> => {
    const candidates = messageRows(document).filter(row => row.role === "user"
      && row.stable && (inclusiveOrdinal ? row.ordinal >= baselineOrdinal : row.ordinal > baselineOrdinal));
    for (const row of candidates) {
      const text = messageText(row);
      if (parseRelayMarker(text) !== relayId) continue;
      const body = text.split("\n").slice(1).join("\n");
      const signature = await sha256Hex(normalizeRelayBody(body));
      return { messageId: row.id, ordinal: row.ordinal, markerPresent: true, payloadSignatureCompatible: finalPayloadHash === undefined || signature === finalPayloadHash };
    }
    return null;
  };

  const observeAssistantReceipt = async (relayId: string, userOrdinal: number, startedAt = Date.now()): Promise<DiscussionAssistantObservation | null> => {
    const rows = messageRows(document);
    const candidate = rows.find(row => row.ordinal > userOrdinal && row.role === "assistant");
    if (!candidate || !candidate.stable || assistantIsStreaming(candidate)) return null;
    const interveningUserMessage = rows.some(row => row.ordinal > userOrdinal && row.ordinal < candidate.ordinal && row.role === "user");
    if (candidate.body.querySelector(NON_TEXT_SELECTOR)) {
      return { messageId: candidate.id, ordinal: candidate.ordinal, streaming: false, quietWindowMs: 0, interveningUserMessage, unsupportedContent: true };
    }
    const text = messageText(candidate);
    if (!text) return null;
    if (new TextEncoder().encode(text).byteLength > DISCUSSION_MAX_PAYLOAD_BYTES) {
      return { messageId: candidate.id, ordinal: candidate.ordinal, streaming: false, quietWindowMs: 0, interveningUserMessage, tooLarge: true };
    }
    const signature = await sha256Hex(`${text}\u0000${candidate.body.innerHTML}`);
    const now = Date.now();
    const previous = assistantStability.get(relayId);
    if (!previous || previous.messageId !== candidate.id || previous.signature !== signature) {
      assistantStability.set(relayId, { messageId: candidate.id, signature, changedAt: now });
      if (assistantStability.size > 32) assistantStability.delete(assistantStability.keys().next().value as string);
      return null;
    }
    const quietWindowMs = Math.max(0, now - Math.max(previous.changedAt, startedAt));
    if (quietWindowMs < DISCUSSION_ASSISTANT_QUIET_WINDOW_MS) return null;
    assistantStability.delete(relayId);
    return { messageId: candidate.id, ordinal: candidate.ordinal, streaming: false, quietWindowMs, interveningUserMessage };
  };

  const fill = (envelope: string, binding: ComposerBinding): boolean => {
    const current = readComposerBinding(document);
    if (!current || current.element !== binding.element || current.identity !== binding.identity
      || current.route !== binding.route || !binding.element.isConnected || !isEditable(binding.element)
      || composerText(binding.element).trim() !== "") return false;
    binding.element.focus();
    const selection = document.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(binding.element);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, envelope);
    } catch {
      inserted = false;
    }
    if (!inserted) return false;
    const visibleText = normalizeRelayBody(composerText(binding.element));
    return visibleText === normalizeRelayBody(envelope);
  };

  const waitForSendButton = async (binding: ComposerBinding, deadlineAt: number): Promise<HTMLButtonElement | null> => {
    while (Date.now() < deadlineAt) {
      const current = readComposerBinding(document);
      if (!current || current.element !== binding.element || current.identity !== binding.identity || current.route !== binding.route) return null;
      const button = nativeSendButton(document, binding.element);
      if (button) return button;
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
    return null;
  };

  return {
    providerId: "gemini",
    probe,
    reprobe: () => probe(),
    snapshot,
    latestAssistant,
    baseline,
    submit: async (envelope, expectedComposer, deadlineAt) => {
      if (!routeIsSupported(document) || !envelope
        || new TextEncoder().encode(envelope).byteLength > DISCUSSION_MAX_PAYLOAD_BYTES
        || (deadlineAt !== undefined && deadlineAt <= Date.now())) return false;
      const captured = boundComposer;
      const current = readComposerBinding(document);
      if (!captured || !current || current.element !== captured.element || current.identity !== captured.identity
        || current.route !== captured.route || current.route !== normalizedPathname(document)
        || (expectedComposer && expectedComposer !== current.element)) return false;
      const readiness = destinationReadiness(document, current.element);
      if (!readiness.composerReady || !readiness.composerEmpty || readiness.attachmentPresent
        || readiness.uploadInProgress || readiness.historicalEdit || readiness.assistantStreaming) return false;
      const routeId = discussionConversationId(current.route);
      if (!routeId || discussionConversationIdentity(current.route) !== probe().conversationIdentity) return false;
      if (!fill(envelope, current)) return false;
      const sendDeadline = Math.min(deadlineAt ?? Date.now() + 5000, Date.now() + 5000);
      const button = await waitForSendButton(current, sendDeadline);
      if (!button || !routeIsSupported(document) || normalizedPathname(document) !== current.route
        || readComposerBinding(document)?.element !== current.element || !current.element.isConnected
        || destinationReadiness(document, current.element).assistantStreaming) return false;
      button.click();
      return true;
    },
    observeUserReceipt,
    observeAssistantReceipt,
  };
}

export function buildGeminiDiscussionRelay(relayId: string, assistantText: string): Promise<{ relayId: string; envelope: string; finalPayloadHash: string }> {
  const envelope = buildRelayEnvelope(relayId, assistantText);
  return sha256Hex(normalizeRelayBody(assistantText)).then(finalPayloadHash => ({ relayId, envelope, finalPayloadHash }));
}
