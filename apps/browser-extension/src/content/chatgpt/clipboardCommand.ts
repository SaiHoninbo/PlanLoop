import { inspectSelectorHealth } from "./selectorContract.js";
import {
  attachClipboardImages,
  isComposerAttachmentReady,
  isComposerAttachmentSurfaceIdle,
  waitForComposerAttachmentReady,
} from "./clipboardAttachment.js";
import { readClipboardContent, type ClipboardReader } from "./clipboardPayload.js";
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
let clipboardTransactionInFlight = false;
let clipboardTransactionBlockedUntil = 0;

export interface ClipboardCommandOptions {
  attachmentTimeoutMs?: number;
  sendTimeoutMs?: number;
  activation?: ClipboardActivation;
}

function isStreaming(document: Document, signaledStreaming: boolean): boolean {
  if (signaledStreaming) return true;
  return inspectSelectorHealth(document).messages.some(message => message.dataset.messageStreaming === "true");
}

function clipboardReadBlockReason(status: "EMPTY" | "UNSUPPORTED" | "DENIED" | "FAILED"): QuickActionCommandResult {
  switch (status) {
    case "EMPTY": return { status: "BLOCKED", reason: "CLIPBOARD_EMPTY" };
    case "UNSUPPORTED": return { status: "BLOCKED", reason: "CLIPBOARD_UNSUPPORTED" };
    case "DENIED":
    case "FAILED":
      return { status: "BLOCKED", reason: "CLIPBOARD_UNAVAILABLE" };
  }
}

/**
 * Executes one clipboard transaction. Image bytes remain local to this stack
 * frame and are released after the host file-input handoff; only DOM lineage
 * receipts survive while attachment readiness is observed.
 */
export async function executeClipboardCommand(
  document: Document,
  mode: "fill" | "send",
  selection: ComposerSelection | null,
  signaledStreaming: boolean,
  clipboard: ClipboardReader | undefined = document.defaultView?.navigator.clipboard,
  options: ClipboardCommandOptions = {},
): Promise<QuickActionCommandResult> {
  // Keep the privacy boundary ahead of every selector/read/permission-
  // sensitive operation. The click handler is the only production caller and
  // must supply a synchronous trusted activation snapshot.
  if (!options.activation?.eventTrusted || !options.activation.userActivationActive) {
    return { status: "BLOCKED", reason: "USER_GESTURE_REQUIRED" };
  }
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY") return { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" };
  if (mode === "send" && isStreaming(document, signaledStreaming)) return { status: "BLOCKED", reason: "STREAMING" };
  if (mode === "send" && isCompositionActive(document)) return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
  if (clipboardTransactionInFlight || Date.now() < clipboardTransactionBlockedUntil) {
    return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
  }
  const binding = captureComposerActivationBinding(document, selection);
  if (!binding) return { status: "BLOCKED", reason: "COMPOSER_UNAVAILABLE" };
  if (!isComposerAttachmentSurfaceIdle(document, binding)) {
    return { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" };
  }

  clipboardTransactionInFlight = true;
  try {
    const readResult = await readClipboardContent(document, clipboard);
    if (readResult.status !== "OK") return clipboardReadBlockReason(readResult.status);
    if (!isComposerActivationCurrent(document, binding)) return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };

    const { text, html, images } = readResult.content;
    if (images.length === 0) {
      const pasteReceipt = pasteComposerWithReceipt(document, text, selection, html, binding.composer);
      if (!pasteReceipt) return { status: "BLOCKED", reason: "COMPOSER_UNAVAILABLE" };
      if (mode === "fill") return { status: "FILLED" };
      const sendTarget = await waitForNativeComposerSendTarget(document, binding.composer, options.sendTimeoutMs);
      if (!sendTarget) return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
      const latestHealth = inspectSelectorHealth(document);
      if (latestHealth.health !== "HEALTHY") return { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" };
      if (isStreaming(document, signaledStreaming) || isCompositionActive(document)) {
        return { status: "BLOCKED", reason: isStreaming(document, signaledStreaming) ? "STREAMING" : "SEND_UNAVAILABLE" };
      }
      if (!isComposerActivationCurrent(document, binding) || !submitNativeComposerTarget(document, sendTarget)) {
        return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
      }
      return { status: "SENT" };
    }

    const attachmentAttempt = attachClipboardImages(document, binding, images);
    if (attachmentAttempt.status === "UNAVAILABLE") return { status: "BLOCKED", reason: "ATTACHMENT_UNAVAILABLE" };
    if (attachmentAttempt.status !== "ATTACHED") return { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" };
    const attachmentReceipt = attachmentAttempt.receipt;

    if (text.length > 0) {
      // Mixed image+text intentionally uses plain text only; clipboard HTML is
      // never forwarded through the attachment path.
      const pasteReceipt = pasteComposerWithReceipt(document, text, selection, undefined, binding.composer);
      if (!pasteReceipt) return { status: "BLOCKED", reason: "COMPOSER_UNAVAILABLE" };
    }

    const attachmentReady = await waitForComposerAttachmentReady(document, attachmentReceipt, options.attachmentTimeoutMs);
    if (attachmentReady.status !== "READY") return { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" };
    if (!isComposerAttachmentReady(document, attachmentReceipt, attachmentReady.indicator)) {
      return { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" };
    }
    if (mode === "fill") return { status: "FILLED" };

    const sendTarget = await waitForNativeComposerSendTarget(document, binding.composer, options.sendTimeoutMs);
    const latestHealth = inspectSelectorHealth(document);
    if (latestHealth.health !== "HEALTHY") return { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" };
    const latestStreaming = isStreaming(document, signaledStreaming);
    if (latestStreaming || isCompositionActive(document)) {
      return { status: "BLOCKED", reason: latestStreaming ? "STREAMING" : "SEND_UNAVAILABLE" };
    }
    if (!sendTarget
      || !isComposerActivationCurrent(document, binding)
      || !isComposerAttachmentReady(document, attachmentReceipt, attachmentReady.indicator)
      || !submitNativeComposerTarget(document, sendTarget)) {
      return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
    }
    return { status: "SENT" };
  } finally {
    clipboardTransactionInFlight = false;
    // Keep the dedupe window after every clipboard transaction, including
    // denied/empty reads. A host/UI rerender must not turn one rapid physical
    // activation into a second privacy-sensitive clipboard read.
    clipboardTransactionBlockedUntil = Date.now() + CLIPBOARD_TRANSACTION_DEDUPE_MS;
  }
}

export function resetClipboardCommandStateForTests(): void {
  clipboardTransactionInFlight = false;
  clipboardTransactionBlockedUntil = 0;
}
