import { inspectSelectorHealth } from "./selectorContract.js";
import {
  attachClipboardImages,
  captureNativeAttachmentObservation,
  isComposerAttachmentReady,
  isComposerAttachmentSurfaceIdle,
  waitForNativeComposerAttachmentReady,
  waitForComposerAttachmentReady,
  type NativeAttachmentObservation,
  type ComposerAttachmentReceipt,
} from "./clipboardAttachment.js";
import {
  readClipboardContent,
  type ClipboardContent,
  type ClipboardDiagnosticsSink,
  type ClipboardReader,
} from "./clipboardPayload.js";
import {
  attemptClipboardPasteEvent,
  attemptNativeClipboardPaste,
  captureComposerActivationBinding,
  isNativeClipboardPasteAvailable,
  isComposerActivationCurrent,
  isCompositionActive,
  pasteComposerWithReceipt,
  submitNativeComposerTarget,
  waitForNativeComposerSendTarget,
  type ClipboardHostMutation,
  type ComposerActivationBinding,
  type ComposerSelection,
  type ClipboardActivation,
  type QuickActionCommandResult,
  type ExpectedComposer,
} from "./quickActionBar.js";

const CLIPBOARD_TRANSACTION_DEDUPE_MS = 750;
const DEFAULT_RICH_HANDOFF_GUARD_TIMEOUT_MS = 15_000;
// ChatGPT may keep its native send control disabled while a pasted-text card
// is being committed.  This applies only after an observed host-native text
// mutation; the custom fallback retains its shorter caller-configured wait.
const NATIVE_TEXT_SEND_TIMEOUT_MS = 15_000;
const NATIVE_TEXT_RECEIPT_TTL_MS = 30_000;
// Custom insertion is intentionally bounded. Large payloads must be handled
// by the host paste/card pipeline; silently inserting the full string would
// recreate the 1.0.2 renderer freeze when the native route is unavailable.
const MAX_CUSTOM_TEXT_FALLBACK_LENGTH = 32 * 1024;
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

type RetryableNativeTextMutationKind = "TEXT" | "RICH" | "PASTED_TEXT_CARD";

interface PendingNativeTextSendReceipt {
  binding: ComposerActivationBinding;
  mutationKind: RetryableNativeTextMutationKind;
  indicator?: Element;
  composerValueLength?: number;
  composerTextLength?: number;
  composerHtmlLength?: number;
  expiresAt: number;
}

let pendingNativeTextSendReceipt: PendingNativeTextSendReceipt | null = null;

interface RichHandoffGuard {
  binding: ComposerAttachmentReceipt["binding"];
  shell: HTMLElement;
  baselineIndicators: ReadonlySet<Element>;
  expiresAt: number;
}

let richHandoffGuard: RichHandoffGuard | null = null;

export interface ClipboardCommandOptions {
  attachmentTimeoutMs?: number;
  sendTimeoutMs?: number;
  activation?: ClipboardActivation;
  diagnostics?: ClipboardDiagnosticsSink;
  diagnosticsRequestId?: string;
  /** Exact composer captured by the bottom PlanLoop toolbar. */
  expectedComposer?: ExpectedComposer;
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

function clearPendingNativeTextSendReceipt(): void {
  pendingNativeTextSendReceipt = null;
}

function isRetryableNativeTextMutation(mutation: ClipboardHostMutation): mutation is ClipboardHostMutation & {
  kind: RetryableNativeTextMutationKind;
} {
  return mutation.kind === "TEXT" || mutation.kind === "RICH" || mutation.kind === "PASTED_TEXT_CARD";
}

function pendingNativeTextSendFor(
  document: Document,
  binding: ComposerActivationBinding,
): PendingNativeTextSendReceipt | null {
  const pending = pendingNativeTextSendReceipt;
  if (!pending) return null;
  const composer = binding.composer;
  const valueLength = "value" in composer && typeof composer.value === "string" ? composer.value.length : undefined;
  const textLength = composer.textContent?.length;
  const htmlLength = composer.isContentEditable ? composer.innerHTML.length : undefined;
  if (Date.now() >= pending.expiresAt
    || pending.binding.composer !== binding.composer
    || pending.binding.routeIdentity !== binding.routeIdentity
    || (pending.indicator !== undefined && !pending.indicator.isConnected)
    || (pending.composerValueLength !== undefined && pending.composerValueLength !== valueLength)
    || (pending.composerTextLength !== undefined && pending.composerTextLength !== textLength)
    || (pending.composerHtmlLength !== undefined && pending.composerHtmlLength !== htmlLength)
    || !isComposerActivationCurrent(document, pending.binding)) {
    clearPendingNativeTextSendReceipt();
    return null;
  }
  return pending;
}

function hasNewRichHandoffIndicator(guard: RichHandoffGuard): boolean {
  const elements = [...guard.shell.querySelectorAll<Element>(RICH_HANDOFF_INDICATOR_SELECTOR)];
  return elements.some(element => !guard.baselineIndicators.has(element));
}

/**
 * The guard is deliberately non-blocking for the UI. It only fences a second
 * rich handoff while the first file-input mutation has not become visible to
 * the host yet. Plain text is classified before this function is consulted.
 */
function richHandoffGuardActive(document: Document, binding: { composer: HTMLElement }): boolean {
  const guard = richHandoffGuard;
  if (!guard) return false;
  if (Date.now() >= guard.expiresAt || !isComposerActivationCurrent(document, guard.binding)) {
    clearRichHandoffGuard();
    return false;
  }
  if (hasNewRichHandoffIndicator(guard) || !isComposerAttachmentSurfaceIdle(document, guard.binding)) {
    clearRichHandoffGuard();
    return false;
  }
  return guard.binding.composer === binding.composer;
}

function armRichHandoffGuard(receipt: ComposerAttachmentReceipt, timeoutMs: number | undefined): void {
  richHandoffGuard = {
    binding: receipt.binding,
    shell: receipt.shell,
    baselineIndicators: receipt.baselineIndicators,
    expiresAt: Date.now() + Math.max(1, timeoutMs ?? DEFAULT_RICH_HANDOFF_GUARD_TIMEOUT_MS),
  };
}

function armNativeRichHandoffGuard(observation: NativeAttachmentObservation, timeoutMs: number | undefined): void {
  richHandoffGuard = {
    binding: observation.binding,
    shell: observation.shell,
    baselineIndicators: observation.baselineIndicators,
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

async function finishNativeMutation(
  document: Document,
  mode: "fill" | "send",
  signaledStreaming: boolean,
  binding: ComposerActivationBinding,
  mutation: ClipboardHostMutation,
  nativeAttachmentObservation: NativeAttachmentObservation | null,
  options: ClipboardCommandOptions,
): Promise<QuickActionCommandResult> {
  if (mutation.kind === "UNKNOWN_HOST_CARD") {
    // Acceptance alone is not a classified text receipt. Never infer image
    // semantics or permit a later send-only retry from a generic host shell.
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  if (mutation.kind === "UNKNOWN_ATTACHMENT") {
    // A generic host card is not proof of an image.  Fail closed rather than
    // entering the image upload readiness path on an ambiguous DOM marker.
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_UNAVAILABLE" });
  }
  if (mutation.kind === "IMAGE_ATTACHMENT") {
    if (mode === "fill") {
      if (nativeAttachmentObservation) armNativeRichHandoffGuard(nativeAttachmentObservation, options.attachmentTimeoutMs);
      return finishResult(options.diagnostics, { status: "FILLED" });
    }
    if (!nativeAttachmentObservation) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    const attachmentReady = await waitForNativeComposerAttachmentReady(
      document,
      nativeAttachmentObservation,
      options.attachmentTimeoutMs,
    );
    if (attachmentReady.status !== "READY") {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    try { options.diagnostics?.record({ phase: "attachment_ready", at: Date.now() }); } catch { /* best effort */ }
  } else if (mode === "fill") {
    return finishResult(options.diagnostics, { status: "FILLED" });
  }

  if (mode === "send" && isRetryableNativeTextMutation(mutation)) {
    // The host has already committed the text/card. Keep a short in-memory
    // receipt so a later click can finish sending without replaying paste or
    // reading the clipboard again (which would duplicate a late card).
    pendingNativeTextSendReceipt = {
      binding,
      mutationKind: mutation.kind,
      ...(mutation.indicator ? { indicator: mutation.indicator } : {}),
      ...("value" in binding.composer && typeof binding.composer.value === "string"
        ? { composerValueLength: binding.composer.value.length }
        : {}),
      ...(binding.composer.textContent !== null ? { composerTextLength: binding.composer.textContent?.length ?? 0 } : {}),
      ...(binding.composer.isContentEditable ? { composerHtmlLength: binding.composer.innerHTML.length } : {}),
      expiresAt: Date.now() + NATIVE_TEXT_RECEIPT_TTL_MS,
    };
  }

  if (!isComposerActivationCurrent(document, binding)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  const sendTarget = await waitForNativeComposerSendTarget(
    document,
    binding.composer,
    options.sendTimeoutMs ?? NATIVE_TEXT_SEND_TIMEOUT_MS,
  );
  if (sendTarget) {
    try { options.diagnostics?.record({ phase: "native_send_ready", at: Date.now() }); } catch { /* best effort */ }
  }
  const latestHealth = inspectSelectorHealth(document);
  const latestStreaming = isStreaming(document, signaledStreaming);
  if (latestHealth.health !== "HEALTHY") {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" });
  }
  if (latestStreaming || isCompositionActive(document)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: latestStreaming ? "STREAMING" : "SEND_UNAVAILABLE" });
  }
  if (!sendTarget || !isComposerActivationCurrent(document, binding) || !submitNativeComposerTarget(document, sendTarget)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  clearPendingNativeTextSendReceipt();
  try { options.diagnostics?.record({ phase: "submit", at: Date.now() }); } catch { /* best effort */ }
  return finishResult(options.diagnostics, { status: "SENT" });
}

/**
 * Executes one clipboard transaction. The host-native route is attempted
 * first; positive host evidence establishes acceptance, while acceptance
 * uncertainty is fail-closed and never falls back. Fallback FAST_TEXT never waits on an attachment surface, while SAFE_RICH returns
 * after host file-input handoff for fill and keeps the existing
 * attachment/native-send readiness checks for send.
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
  const binding = captureComposerActivationBinding(document, selection, options.expectedComposer);
  if (!binding) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "COMPOSER_UNAVAILABLE" });

  // A fill/new clipboard transaction must not inherit a send-only receipt
  // created by an earlier native text transaction. Only an explicit send
  // retry may consume that receipt.
  if (mode !== "send") clearPendingNativeTextSendReceipt();

  // If the previous click was accepted by the host but its send target was
  // still unavailable, retry only the send phase. Never replay paste or read
  // the clipboard, which would duplicate a late pasted-text card. This safe
  // retry intentionally bypasses the normal short transaction dedupe window.
  const pendingNativeTextSend = mode === "send" ? pendingNativeTextSendFor(document, binding) : null;
  if (pendingNativeTextSend && !clipboardTransactionInFlight) {
    clipboardTransactionInFlight = true;
    try {
      return finishNativeMutation(
        document,
        mode,
        signaledStreaming,
        binding,
        { kind: pendingNativeTextSend.mutationKind },
        null,
        options,
      );
    } finally {
      clipboardTransactionInFlight = false;
      clipboardTransactionBlockedUntil = Date.now() + CLIPBOARD_TRANSACTION_DEDUPE_MS;
    }
  }

  if (clipboardTransactionInFlight || Date.now() < clipboardTransactionBlockedUntil) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }

  clipboardTransactionInFlight = true;
  try {
    // Native paste is attempted synchronously while the trusted click's
    // transient activation is still live. No clipboard API read happens on a
    // host-accepted path, which lets ChatGPT preserve rich formatting,
    // pasted-text cards, and image attachments itself.
    if (isNativeClipboardPasteAvailable(document)) {
      const nativeAttachmentObservation = captureNativeAttachmentObservation(document, binding);
      const nativeAttempt = attemptNativeClipboardPaste(document, binding, selection, options.diagnostics);
      const nativeResult = await nativeAttempt;
      if (nativeResult.mutation) {
        return finishNativeMutation(
          document,
          mode,
          signaledStreaming,
          binding,
          nativeResult.mutation,
          nativeAttachmentObservation,
          options,
        );
      }
      if (nativeResult.acceptance !== "REJECTED") {
        // execCommand(true), or a host acceptance event without a settled
        // commit, is never permission to read or replay the clipboard.
        return finishResult(options.diagnostics, {
          status: "BLOCKED",
          reason: "SEND_UNAVAILABLE",
        });
      }
      if (!isComposerActivationCurrent(document, binding)) {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
      }
    }

    const readResult = await readClipboardContent(document, clipboard, options.diagnostics, { includeHtml: true });
    if (readResult.status !== "OK") return finishResult(options.diagnostics, clipboardReadBlockReason(readResult));
    if (!isComposerActivationCurrent(document, binding)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    }

    const { text, html, images } = readResult.content;

    // Some hosts ignore execCommand("paste") but honor a paste event. This
    // remains best-effort (and untrusted); observed host mutation is required
    // before it can short-circuit the custom fallback.
    const eventAttachmentObservation = images.length > 0
      ? captureNativeAttachmentObservation(document, binding)
      : null;
    const hostPasteAttempt = attemptClipboardPasteEvent(
      document,
      binding,
      selection,
      readResult.content,
      options.diagnostics,
    );
    const hostPasteResult = await hostPasteAttempt;
    let hostTextMutation: ClipboardHostMutation | null = null;
    if (hostPasteResult.mutation && (hostPasteResult.mutation.kind === "IMAGE_ATTACHMENT" || images.length === 0)) {
      return finishNativeMutation(
        document,
        mode,
        signaledStreaming,
        binding,
        hostPasteResult.mutation,
        eventAttachmentObservation,
        options,
      );
    }
    if (hostPasteResult.mutation
      && (hostPasteResult.mutation.kind === "UNKNOWN_HOST_CARD" || hostPasteResult.mutation.kind === "UNKNOWN_ATTACHMENT")) {
      return finishNativeMutation(
        document,
        mode,
        signaledStreaming,
        binding,
        hostPasteResult.mutation,
        eventAttachmentObservation,
        options,
      );
    }
    if (hostPasteResult.acceptance !== "REJECTED"
      && hostPasteResult.mutation
      && isRetryableNativeTextMutation(hostPasteResult.mutation)
      && images.length > 0) {
      // Mixed host paste may commit its text/card while ignoring the File
      // item. Preserve that positive text receipt and continue through the
      // bounded image handoff exactly once.
      hostTextMutation = hostPasteResult.mutation;
    } else if (hostPasteResult.acceptance !== "REJECTED") {
      // An independently observed host acceptance without a classified
      // mutation cannot justify a second custom paste.  This is especially
      // important when the host commits its card asynchronously.
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    }
    // A host may accept the HTML/text part of a mixed paste event while
    // ignoring its File item. Keep the mutation (so we do not insert text a
    // second time), then continue through the custom bounded image handoff.
    // This is the only path where a text/rich mutation is intentionally not
    // treated as the complete result.
    if (hostPasteResult.mutation) hostTextMutation = hostPasteResult.mutation;
    if (!isComposerActivationCurrent(document, binding)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    }
    if (images.length === 0) {
      // The host-equivalent routes failed. Keep a bounded short-text fallback;
      // large payloads must not be expanded into the React editor by the
      // extension because that is precisely the 1.0.2 UX regression.
      if (text.length > MAX_CUSTOM_TEXT_FALLBACK_LENGTH) {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: "CLIPBOARD_LARGE_TEXT" });
      }
      const pasteReceipt = pasteComposerWithReceipt(document, text, selection, html, binding.composer);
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

    if (text.length > 0 && !hostTextMutation) {
      // Mixed image+text keeps the attachment path bounded while preserving
      // safe HTML when the host fallback can accept it.
      const pasteReceipt = pasteComposerWithReceipt(document, text, selection, html, binding.composer);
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
  clearPendingNativeTextSendReceipt();
}
