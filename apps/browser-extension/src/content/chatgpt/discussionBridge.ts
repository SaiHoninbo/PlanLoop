import {
  DISCUSSION_ASSISTANT_QUIET_WINDOW_MS,
  DISCUSSION_MAX_PAYLOAD_BYTES,
  buildRelayEnvelope,
  createDiscussionId,
  normalizeRelayBody,
  parseRelayMarker,
  sha256Hex,
  discussionConversationId,
  discussionConversationIdentity,
  type CanonicalConversationSnapshot,
  type DiscussionProviderId,
  type DiscussionBinding,
} from "../../shared/discussionProtocol.js";
import { verifiedConversationRoute } from "./selectorContract.js";
import { captureComposerActivationBinding, fillComposer, submitNativeComposerTarget, waitForNativeComposerSendTarget, type ExpectedComposer } from "./quickActionBar.js";
import type {
  DiscussionAssistantObservation,
  DiscussionAssistantSnapshot,
  DiscussionContentBridge,
  DiscussionContentProbe,
  DiscussionMessageBaseline,
  DiscussionReceiptObservation,
} from "../discussion/providerAdapter.js";
export type {
  DiscussionAssistantObservation,
  DiscussionAssistantSnapshot,
  DiscussionContentBridge,
  DiscussionContentProbe,
  DiscussionMessageBaseline,
  DiscussionReceiptObservation,
} from "../discussion/providerAdapter.js";

export interface DiscussionDestinationReadiness {
  composerReady: boolean;
  composerEmpty: boolean;
  attachmentPresent: boolean;
  uploadInProgress: boolean;
  historicalEdit: boolean;
  assistantStreaming: boolean;
}

const MESSAGE_SELECTOR = "[data-message-author-role]";
const CONTROL_SELECTOR = "button, input, textarea, select, [role='button'], [aria-hidden='true'], [data-testid*='action' i]";
const NON_TEXT_ASSISTANT_SELECTOR = "img, video, audio, [data-message-attachment], [data-testid*='attachment' i], [data-testid*='file' i]";
const assistantStability = new Map<string, { messageId: string; signature: string; changedAt: number }>();

function topLevelMessages(document: Document): HTMLElement[] {
  const root = document.querySelector<HTMLElement>("main");
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR)].filter(element =>
    !element.parentElement?.closest(MESSAGE_SELECTOR)
    && !element.closest("aside, [role='dialog'], [aria-modal='true'], [data-testid*='activity' i], [data-testid*='thinking' i]"));
}

function visibleText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(CONTROL_SELECTOR).forEach(control => control.remove());
  return normalizeRelayBody(clone.innerText || clone.textContent || "");
}

function readDestinationReadiness(document: Document, expectedComposer?: ExpectedComposer | null): DiscussionDestinationReadiness {
  // The production quick-action module runs in a browser realm where Element
  // is available globally.  Keep the diagnostic/probe path content-only and
  // fail closed in non-browser runtimes (such as unit-test DOMs) rather than
  // allowing a missing realm global to abort the entire discussion probe.
  let binding: ReturnType<typeof captureComposerActivationBinding> = null;
  try {
    binding = captureComposerActivationBinding(document, null, expectedComposer ?? undefined);
  } catch {
    binding = null;
  }
  const composer = binding?.composer;
  const boundary = composer?.closest("form, [data-testid*='composer' i], [class*='composer' i]") ?? composer?.parentElement;
  const rawText = composer && (composer.nodeName === "INPUT" || composer.nodeName === "TEXTAREA")
    ? (composer as HTMLInputElement | HTMLTextAreaElement).value
    : composer?.textContent ?? "";
  const attachmentPresent = Boolean(boundary?.querySelector("[data-attachment-id], [data-file-id], [data-testid*='attachment' i], [data-testid*='upload-preview' i], button[aria-label*='remove file' i]"));
  const uploadInProgress = Boolean(boundary?.querySelector("[aria-busy='true'], [data-testid*='uploading' i], [data-testid*='progress' i]"));
  const historicalEdit = Boolean(composer?.closest("[data-message-author-role], [data-testid*='edit' i]"));
  const assistantStreaming = topLevelMessages(document)
    .filter(row => row.dataset.messageAuthorRole === "assistant")
    .some(row => row.dataset.messageStreaming === "true" || Boolean(row.querySelector("[data-message-streaming='true']")));
  return {
    composerReady: composer !== null && !historicalEdit,
    composerEmpty: rawText.trim().length === 0,
    attachmentPresent,
    uploadInProgress,
    historicalEdit,
    assistantStreaming,
  };
}

function stableMessageRows(document: Document): Array<{ element: HTMLElement; id: string; ordinal: number }> {
  const messages = topLevelMessages(document);
  const counts = new Map<string, number>();
  for (const message of messages) {
    const id = message.dataset.messageId?.trim();
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return messages.flatMap((element, ordinal) => {
    const id = element.dataset.messageId?.trim();
    return id && counts.get(id) === 1 ? [{ element, id, ordinal }] : [];
  });
}

export function createDiscussionContentProbe(document: Document, contentRuntimeId = createDiscussionId("content"), tabId?: number): DiscussionContentProbe {
  const route = document.location?.pathname || "/";
  const screen = document.defaultView?.screen as (Screen & { availLeft?: number; availTop?: number }) | undefined;
  const displayGeometry = screen
    && typeof screen.availLeft === "number" && typeof screen.availTop === "number"
    && [screen.availLeft, screen.availTop, screen.availWidth, screen.availHeight].every(value => Number.isFinite(value))
    ? { availLeft: screen.availLeft, availTop: screen.availTop, availWidth: screen.availWidth, availHeight: screen.availHeight }
    : undefined;
  return {
    providerId: "chatgpt",
    conversationIdentity: discussionConversationId(route) ? discussionConversationIdentity(route) : null,
    ...(tabId === undefined ? {} : { tabId }), route, verifiedRoute: verifiedConversationRoute(route), contentRuntimeId,
    ...(displayGeometry ? { displayGeometry } : {}), destinationReadiness: readDestinationReadiness(document),
  };
}

export function captureCanonicalConversationSnapshot(document: Document): CanonicalConversationSnapshot | null {
  const route = document.location?.pathname || "/";
  const routeId = discussionConversationId(route);
  if (!routeId) return null;
  const conversationIdentity = discussionConversationIdentity(route);
  const messages = stableMessageRows(document).slice(-200).flatMap(({ element, id, ordinal }) => {
    const role = element.dataset.messageAuthorRole;
    if (role !== "user" && role !== "assistant") return [];
    const attachmentMetadata = [...element.querySelectorAll<HTMLElement>(NON_TEXT_ASSISTANT_SELECTOR)].slice(0, 16).map(node => ({
      kind: node.tagName === "IMG" ? "image" as const : node.matches("[data-testid*='file' i]") ? "file" as const : "unknown" as const,
      ...((node.getAttribute("aria-label") ?? node.getAttribute("alt") ?? node.textContent ?? "").trim().slice(0, 160)
        ? { label: (node.getAttribute("aria-label") ?? node.getAttribute("alt") ?? node.textContent ?? "").trim().slice(0, 160) }
        : {}),
    }));
    return [{
      id,
      role: role as "user" | "assistant",
      ordinal,
      identityQuality: "stable" as const,
      text: visibleText(element),
      streaming: element.dataset.messageStreaming === "true" || Boolean(element.querySelector("[data-message-streaming='true']")),
      attachmentMetadata,
    }];
  });
  return { providerId: "chatgpt", conversationIdentity, capturedAt: Date.now(), messages };
}

export async function extractLatestCompletedAssistant(document: Document, sourceMessageId?: string): Promise<DiscussionAssistantSnapshot | null> {
  const assistants = stableMessageRows(document).filter(row => row.element.dataset.messageAuthorRole === "assistant");
  for (let index = assistants.length - 1; index >= 0; index -= 1) {
    const row = assistants[index];
    if (!row) continue;
    if (sourceMessageId !== undefined && row.id !== sourceMessageId) continue;
    if (!row || row.element.dataset.messageStreaming === "true" || row.element.querySelector("[data-message-streaming='true']")) continue;
    if (row.element.querySelector(NON_TEXT_ASSISTANT_SELECTOR)) {
      return { messageId: row.id, ordinal: row.ordinal, text: "", signature: "", streaming: false, unsupportedContent: true };
    }
    const text = visibleText(row.element);
    if (!text) return null;
    if (new TextEncoder().encode(text).byteLength > DISCUSSION_MAX_PAYLOAD_BYTES) {
      return { messageId: row.id, ordinal: row.ordinal, text: "", signature: "", streaming: false, tooLarge: true };
    }
    return { messageId: row.id, ordinal: row.ordinal, text, signature: await sha256Hex(text), streaming: false };
  }
  return null;
}

export function readDiscussionMessageBaseline(document: Document): DiscussionMessageBaseline {
  const rows = stableMessageRows(document);
  return {
    lastUserMessageOrdinal: rows.filter(row => row.element.dataset.messageAuthorRole === "user").at(-1)?.ordinal ?? -1,
    lastAssistantMessageOrdinal: rows.filter(row => row.element.dataset.messageAuthorRole === "assistant").at(-1)?.ordinal ?? -1,
  };
}

export function buildDiscussionRelay(relayId: string, assistantText: string): Promise<{ relayId: string; envelope: string; finalPayloadHash: string }> {
  const envelope = buildRelayEnvelope(relayId, assistantText);
  return sha256Hex(normalizeRelayBody(assistantText)).then(finalPayloadHash => ({ relayId, envelope, finalPayloadHash }));
}

export function observeExactUserReceipt(document: Document, relayId: string, baselineOrdinal: number, finalPayloadHash?: string, inclusiveOrdinal = false): Promise<DiscussionReceiptObservation | null> {
  const rows = stableMessageRows(document).filter(row => row.element.dataset.messageAuthorRole === "user" && (inclusiveOrdinal ? row.ordinal >= baselineOrdinal : row.ordinal > baselineOrdinal));
  return (async () => {
  for (const row of rows) {
      const text = visibleText(row.element);
      if (parseRelayMarker(text) !== relayId) continue;
      const body = text.split("\n").slice(1).join("\n");
      const signature = await sha256Hex(normalizeRelayBody(body));
      return { messageId: row.id, ordinal: row.ordinal, markerPresent: true, payloadSignatureCompatible: finalPayloadHash === undefined || signature === finalPayloadHash };
    }
    return null;
  })();
}

export async function observeCausalAssistant(document: Document, relayId: string, userOrdinal: number, startedAt = Date.now()): Promise<DiscussionAssistantObservation | null> {
  const rows = stableMessageRows(document);
  const candidate = rows.find(row => row.ordinal > userOrdinal && row.element.dataset.messageAuthorRole === "assistant");
  if (!candidate || candidate.element.dataset.messageStreaming === "true") return null;
  const interveningUserMessage = rows.some(row => row.ordinal > userOrdinal && row.ordinal < candidate.ordinal && row.element.dataset.messageAuthorRole === "user");
  const hasUnsupportedContent = Boolean(candidate.element.querySelector(NON_TEXT_ASSISTANT_SELECTOR));
  const text = visibleText(candidate.element);
  if (relayId.length === 0) return null;
  if (hasUnsupportedContent) {
    return { messageId: candidate.id, ordinal: candidate.ordinal, streaming: false, quietWindowMs: 0, interveningUserMessage, unsupportedContent: true };
  }
  if (!text) return null;
  if (new TextEncoder().encode(text).byteLength > DISCUSSION_MAX_PAYLOAD_BYTES) {
    return { messageId: candidate.id, ordinal: candidate.ordinal, streaming: false, quietWindowMs: 0, interveningUserMessage, tooLarge: true };
  }
  const signature = await sha256Hex(`${text}\u0000${candidate.element.innerHTML}`);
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
}

/** Content bridge keeps restricted promotion probes read-only; mutation is only exposed by submit(). */
export function createDiscussionBridge(document: Document, contentRuntimeId: string, tabId?: number): DiscussionContentBridge {
  let boundComposer: ExpectedComposer | null = null;
  const probe = (): DiscussionContentProbe => {
    const result = createDiscussionContentProbe(document, contentRuntimeId, tabId);
    try {
      const binding = captureComposerActivationBinding(document);
      boundComposer = binding?.composer ?? null;
    } catch {
      boundComposer = null;
    }
    return result;
  };
  return {
    providerId: "chatgpt" satisfies DiscussionProviderId,
    probe,
    reprobe: () => probe(),
    snapshot: () => captureCanonicalConversationSnapshot(document),
    latestAssistant: (sourceMessageId?: string) => extractLatestCompletedAssistant(document, sourceMessageId),
    baseline: () => readDiscussionMessageBaseline(document),
    submit: async (envelope, expectedComposer, deadlineAt) => {
      if (deadlineAt !== undefined && deadlineAt <= Date.now()) return false;
      if (!envelope || new TextEncoder().encode(envelope).byteLength > DISCUSSION_MAX_PAYLOAD_BYTES) return false;
      let binding: ReturnType<typeof captureComposerActivationBinding> = null;
      try {
        binding = captureComposerActivationBinding(document, null, expectedComposer ?? boundComposer ?? undefined);
      } catch {
        binding = null;
      }
      if (!binding) return false;
      const composer = binding.composer;
      const readiness = readDestinationReadiness(document, binding.composer);
      if (!readiness.composerReady || !readiness.composerEmpty || readiness.attachmentPresent || readiness.uploadInProgress || readiness.historicalEdit || readiness.assistantStreaming) return false;
      if (deadlineAt !== undefined && deadlineAt <= Date.now()) return false;
      if (!fillComposer(document, envelope, null, composer)) return false;
      // ChatGPT may materialize a pasted-text card or other upload-backed
      // draft asynchronously.  Do not click a disabled/stale send control;
      // wait for the exact composer to expose one stable native target, then
      // revalidate it immediately before the single submit.
      const remaining = deadlineAt === undefined ? 3000 : Math.max(0, deadlineAt - Date.now());
      const target = await waitForNativeComposerSendTarget(document, composer, remaining);
      if (!target || (deadlineAt !== undefined && deadlineAt <= Date.now())) return false;
      return submitNativeComposerTarget(document, target);
    },
    observeUserReceipt: (relayId, baselineOrdinal, finalPayloadHash, inclusiveOrdinal = false) => observeExactUserReceipt(document, relayId, baselineOrdinal, finalPayloadHash, inclusiveOrdinal),
    observeAssistantReceipt: (relayId, userOrdinal, startedAt = Date.now()) => observeCausalAssistant(document, relayId, userOrdinal, startedAt),
  };
}

export { DISCUSSION_ASSISTANT_QUIET_WINDOW_MS };
