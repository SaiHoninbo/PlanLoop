import { inspectSelectorHealth } from "./selectorContract.js";
import {
  attachClipboardImages,
  isComposerAttachmentReady,
  isComposerAttachmentSurfaceIdle,
  waitForComposerAttachmentReady,
  type ComposerAttachmentReceipt,
} from "./clipboardAttachment.js";
import {
  readClipboardContent,
  type ClipboardDiagnosticsSink,
  type ClipboardReader,
} from "./clipboardPayload.js";
import {
  captureComposerActivationBinding,
  isComposerActivationCurrent,
  isCompositionActive,
  pasteComposerWithReceipt,
  submitNativeComposerTarget,
  waitForNativeComposerSendTarget,
  type ComposerSelection,
  type ClipboardActivation,
  type QuickActionCommandResult,
} from "./quickActionBar.js";

const CLIPBOARD_TRANSACTION_DEDUPE_MS = 750;
const DEFAULT_RICH_HANDOFF_GUARD_TIMEOUT_MS = 15_000;
const RICH_HANDOFF_INDICATOR_SELECTOR = [
  "[data-attachment-id]",
  "[data-file-id]",
  "[data-testid*='attachment' i]",
  "[data-testid*='file-preview' i]",
  "[data-testid*='upload-preview' i]",
  "img[src^='blob:']",
  "button[aria-label*='remove attachment' i]",
  "button[aria-label*='remove file' i]",
].join(",");

let clipboardTransactionInFlight = false;
let clipboardTransactionBlockedUntil = 0;

interface RichHandoffGuard {
  receipt: ComposerAttachmentReceipt;
  expiresAt: number;
}

let richHandoffGuard: RichHandoffGuard | null = null;

export interface ClipboardCommandOptions {
  attachmentTimeoutMs?: number;
  sendTimeoutMs?: number;
  activation?: ClipboardActivation;
  diagnostics?: ClipboardDiagnosticsSink;
}

function isStreaming(document: Document, signaledStreaming: boolean): boolean {
  if (signaledStreaming) return true;
  return inspectSelectorHealth(document).messages.some(message => message.dataset.messageStreaming === "true");
}

function clipboardReadBlockReason(result: Extract<Awaited<ReturnType<typeof readClipboardContent>>, { status: "EMPTY" | "UNSUPPORTED" | "DENIED" | "FAILED" }>): QuickActionCommandResult {
  switch (result.status) {
    case "EMPTY": return { status: "BLOCKED", reason: "CLIPBOARD_EMPTY" };
    case "UNSUPPORTED":
      return result.reason === "FILE"
        ? { status: "BLOCKED", reason: "CLIPBOARD_UNSUPPORTED_FILE" }
        : { status: "BLOCKED", reason: "CLIPBOARD_UNSUPPORTED" };
    case "DENIED":
    case "FAILED":
      return { status: "BLOCKED", reason: "CLIPBOARD_UNAVAILABLE" };
  }
}

function clearRichHandoffGuard(): void {
  richHandoffGuard = null;
}

function hasNewRichHandoffIndicator(guard: RichHandoffGuard): boolean {
  const elements = [...guard.receipt.shell.querySelectorAll<Element>(RICH_HANDOFF_INDICATOR_SELECTOR)];
  return elements.some(element => !guard.receipt.baselineIndicators.has(element));
}

/**
 * The guard is deliberately non-blocking for the UI. It only fences a second
 * rich handoff while the first file-input mutation has not become visible to
 * the host yet. Plain text is classified before this function is consulted.
 */
function richHandoffGuardActive(document: Document, binding: { composer: HTMLElement }): boolean {
  const guard = richHandoffGuard;
  if (!guard) return false;
  if (Date.now() >= guard.expiresAt || !isComposerActivationCurrent(document, guard.receipt.binding)) {
    clearRichHandoffGuard();
    return false;
  }
  if (hasNewRichHandoffIndicator(guard) || !isComposerAttachmentSurfaceIdle(document, guard.receipt.binding)) {
    clearRichHandoffGuard();
    return false;
  }
  return guard.receipt.composer === binding.composer;
}

function armRichHandoffGuard(receipt: ComposerAttachmentReceipt, timeoutMs: number | undefined): void {
  richHandoffGuard = {
    receipt,
    expiresAt: Date.now() + Math.max(1, timeoutMs ?? DEFAULT_RICH_HANDOFF_GUARD_TIMEOUT_MS),
  };
}

function recordResult(diagnostics: ClipboardDiagnosticsSink | undefined, result: QuickActionCommandResult): void {
  if (!diagnostics) return;
  try {
    diagnostics.record({
      phase: "result",
      at: Date.now(),
      resultCode: result.status === "BLOCKED" || result.status === "PARTIAL"
        ? `${result.status}:${result.reason}`
        : result.status,
    });
  } catch {
    // Diagnostics cannot change command semantics.
  }
}

async function finishResult(
  diagnostics: ClipboardDiagnosticsSink | undefined,
  result: QuickActionCommandResult,
): Promise<QuickActionCommandResult> {
  recordResult(diagnostics, result);
  return result;
}

/**
 * Executes one clipboard transaction. FAST_TEXT never waits on an attachment
 * surface; SAFE_RICH returns after host file-input handoff for fill and keeps
 * the existing attachment/native-send readiness checks for send.
 */
export async function executeClipboardCommand(
  document: Document,
  mode: "fill" | "send",
  selection: ComposerSelection | null,
  signaledStreaming: boolean,
  clipboard: ClipboardReader | undefined = document.defaultView?.navigator.clipboard,
  options: ClipboardCommandOptions = {},
): Promise<QuickActionCommandResult> {
  if (!options.activation?.eventTrusted || !options.activation.userActivationActive) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "USER_GESTURE_REQUIRED" });
  }
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" });
  if (mode === "send" && isStreaming(document, signaledStreaming)) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "STREAMING" });
  if (mode === "send" && isCompositionActive(document)) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  if (clipboardTransactionInFlight || Date.now() < clipboardTransactionBlockedUntil) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  const binding = captureComposerActivationBinding(document, selection);
  if (!binding) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "COMPOSER_UNAVAILABLE" });

  clipboardTransactionInFlight = true;
  try {
    const readResult = await readClipboardContent(document, clipboard, options.diagnostics);
    if (readResult.status !== "OK") return finishResult(options.diagnostics, clipboardReadBlockReason(readResult));
    if (!isComposerActivationCurrent(document, binding)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    }

    const { text, html, images } = readResult.content;
    if (images.length === 0) {
      // FAST_TEXT is intentionally independent from attachment-surface state.
      // It only materializes text/plain and uses the existing host transaction.
      const pasteReceipt = pasteComposerWithReceipt(document, text, selection, undefined, binding.composer);
      if (!pasteReceipt) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "COMPOSER_UNAVAILABLE" });
      if (mode === "fill") return finishResult(options.diagnostics, { status: "FILLED" });
      const sendTarget = await waitForNativeComposerSendTarget(document, binding.composer, options.sendTimeoutMs);
      if (sendTarget) {
        try { options.diagnostics?.record({ phase: "native_send_ready", at: Date.now() }); } catch { /* best effort */ }
      }
      if (!sendTarget) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
      const latestHealth = inspectSelectorHealth(document);
      if (latestHealth.health !== "HEALTHY") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" });
      if (isStreaming(document, signaledStreaming) || isCompositionActive(document)) {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: isStreaming(document, signaledStreaming) ? "STREAMING" : "SEND_UNAVAILABLE" });
      }
      if (!isComposerActivationCurrent(document, binding) || !submitNativeComposerTarget(document, sendTarget)) {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
      }
      try { options.diagnostics?.record({ phase: "submit", at: Date.now() }); } catch { /* best effort */ }
      return finishResult(options.diagnostics, { status: "SENT" });
    }

    // Rich-only checks begin after classification. This preserves FAST_TEXT
    // usability while a previous attachment uploads in the background.
    if (richHandoffGuardActive(document, binding)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    if (!isComposerAttachmentSurfaceIdle(document, binding)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    const attachmentAttempt = attachClipboardImages(document, binding, images);
    if (attachmentAttempt.status === "UNAVAILABLE") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_UNAVAILABLE" });
    if (attachmentAttempt.status !== "ATTACHED") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    const attachmentReceipt = attachmentAttempt.receipt;
    armRichHandoffGuard(attachmentReceipt, options.attachmentTimeoutMs);
    try {
      options.diagnostics?.record({ phase: "image_handoff", at: Date.now(), mimeCategory: "image", byteSize: images[0]?.blob.size });
    } catch { /* best effort */ }

    if (text.length > 0) {
      // Mixed image+text intentionally uses plain text only; clipboard HTML is
      // never forwarded through the attachment path.
      const pasteReceipt = pasteComposerWithReceipt(document, text, selection, undefined, binding.composer);
      if (!pasteReceipt) {
        return finishResult(options.diagnostics, { status: "PARTIAL", reason: "RICH_PASTE_PARTIAL" });
      }
    }

    if (mode === "fill") return finishResult(options.diagnostics, { status: "FILLED" });

    const attachmentReady = await waitForComposerAttachmentReady(document, attachmentReceipt, options.attachmentTimeoutMs);
    if (attachmentReady.status !== "READY") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    if (!isComposerAttachmentReady(document, attachmentReceipt, attachmentReady.indicator)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    try { options.diagnostics?.record({ phase: "attachment_ready", at: Date.now() }); } catch { /* best effort */ }

    const sendTarget = await waitForNativeComposerSendTarget(document, binding.composer, options.sendTimeoutMs);
    if (sendTarget) {
      try { options.diagnostics?.record({ phase: "native_send_ready", at: Date.now() }); } catch { /* best effort */ }
    }
    const latestHealth = inspectSelectorHealth(document);
    if (latestHealth.health !== "HEALTHY") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" });
    const latestStreaming = isStreaming(document, signaledStreaming);
    if (latestStreaming || isCompositionActive(document)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: latestStreaming ? "STREAMING" : "SEND_UNAVAILABLE" });
    }
    if (!sendTarget
      || !isComposerActivationCurrent(document, binding)
      || !isComposerAttachmentReady(document, attachmentReceipt, attachmentReady.indicator)
      || !submitNativeComposerTarget(document, sendTarget)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    }
    try { options.diagnostics?.record({ phase: "submit", at: Date.now() }); } catch { /* best effort */ }
    return finishResult(options.diagnostics, { status: "SENT" });
  } finally {
    clipboardTransactionInFlight = false;
    clipboardTransactionBlockedUntil = Date.now() + CLIPBOARD_TRANSACTION_DEDUPE_MS;
  }
}

export function resetClipboardCommandStateForTests(): void {
  clipboardTransactionInFlight = false;
  clipboardTransactionBlockedUntil = 0;
  clearRichHandoffGuard();
}
