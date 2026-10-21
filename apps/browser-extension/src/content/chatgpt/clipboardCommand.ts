import { inspectSelectorHealth } from "./selectorContract.js";
import {
  attachClipboardTextFile,
  attachClipboardImages,
  captureNativeAttachmentObservation,
  isComposerImageAccepted,
  isComposerAttachmentSurfaceIdle,
  isNativeComposerImageAccepted,
  isNativeComposerPastedTextCardCurrent,
  isNativeComposerPastedTextCardStable,
  waitForComposerImageAccepted,
  waitForNativeComposerImageAccepted,
  findNativeComposerImageIndicator,
  findNativeComposerPastedTextCardIndicator,
  waitForNativeComposerPastedTextCardIndicator,
  waitForNativeComposerImageIndicator,
  waitForNativeComposerPastedTextCardReady,
  type NativeAttachmentObservation,
  type ComposerAttachmentReceipt,
} from "./clipboardAttachment.js";
import {
  readClipboardContent,
  type ClipboardContent,
  type ClipboardDiagnosticMetadata,
  type ClipboardDiagnosticsSink,
  type ClipboardReader,
} from "./clipboardPayload.js";
import {
  attemptClipboardPasteEvent,
  attemptNativeClipboardPaste,
  captureComposerActivationBinding,
  composerActivationFailureReason,
  composerBindingFailureReason,
  isNativeClipboardPasteAvailable,
  isComposerActivationCurrent,
  isCompositionActive,
  pasteComposerWithResult,
  submitNativeComposerTarget,
  waitForNativeComposerSendTarget,
  type ClipboardHostMutation,
  type ComposerActivationBinding,
  type ComposerSelection,
  type ClipboardActivation,
  type QuickActionCommandResult,
  type ExpectedComposer,
  type NativeComposerSendTargetOptions,
  type NativeComposerSendTargetStatus,
} from "./quickActionBar.js";

const CLIPBOARD_TRANSACTION_DEDUPE_MS = 750;
const DEFAULT_RICH_HANDOFF_GUARD_TIMEOUT_MS = 15_000;
// ChatGPT may keep its native send control disabled while a pasted-text card
// is being committed.  This applies only after an observed host-native text
// mutation; the custom fallback retains its shorter caller-configured wait.
const NATIVE_TEXT_SEND_TIMEOUT_MS = 15_000;
// Long clipboard text can be represented by ChatGPT as a Markdown document
// card. Card processing and native Send readiness share this single deadline
// from the original toolbar click so the stages cannot each consume a full
// independent timeout.
const NATIVE_PASTED_TEXT_SEND_TIMEOUT_MS = 60_000;
const HOST_SEND_ACCEPTANCE_TIMEOUT_MS = 8_000;
// ChatGPT can return false from execCommand("paste") immediately and only
// commit its native image tile after several React/render cycles. Keep the
// verified image-only discovery window before allowing the compatibility file
// input fallback, after first trying the host paste-event route; text/card
// acceptance paths do not pay this delay.
const NATIVE_IMAGE_RECHECK_GRACE_MS = 45_000;
const NATIVE_IMAGE_MIXED_RECHECK_GRACE_MS = 6_000;
// An explicit native acceptance with no classified mutation remains
// fail-closed. A shorter discovery window still covers hosts that materialize
// a native image tile immediately after the acceptance event without delaying
// ordinary text transactions for the full image fallback grace.
const NATIVE_IMAGE_UNCERTAIN_GRACE_MS = 2_500;
// A fill-only command can discover a native document card after the paste
// classification fence. Send commands use the shared 60-second click budget
// instead; ordinary short text remains on the fast path.
const NATIVE_PASTED_TEXT_CARD_RECHECK_GRACE_MS = 20_000;
// A rejected execCommand with no paste event or host mutation is a strong
// signal that ChatGPT never received the paste. Give React one short render
// window to expose a late card, then use the host's ordinary text-file input
// instead of leaving a large clipboard payload stranded.
const REJECTED_NATIVE_TEXT_CARD_RECHECK_MS = 1_200;
// Custom insertion is intentionally bounded. Large payloads must be handled
// by the host paste/card pipeline; silently inserting the full string would
// recreate the 1.0.2 renderer freeze when the native route is unavailable.
const MAX_CUSTOM_TEXT_FALLBACK_LENGTH = 32 * 1024;
const ATTACHMENT_NATIVE_SEND_TARGET_OPTIONS: NativeComposerSendTargetOptions = {
  allowButtonReplacement: true,
};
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

function nativePastedTextSendTimeoutMs(options: ClipboardCommandOptions): number {
  return options.nativePastedTextSendTimeoutMs ?? NATIVE_PASTED_TEXT_SEND_TIMEOUT_MS;
}

function remainingNativePastedTextSendMs(startedAt: number, options: ClipboardCommandOptions): number {
  return Math.max(0, startedAt + nativePastedTextSendTimeoutMs(options) - Date.now());
}

function nativePastedTextCardIdentity(indicator: Element): string | null {
  const source = [
    indicator.getAttribute("data-file-name"),
    indicator.getAttribute("data-filename"),
    indicator.getAttribute("aria-label"),
    indicator.getAttribute("title"),
    indicator.textContent,
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ");
  const filenameSource = source
    .replace(/\b(?:uploading|uploaded|processing|preparing|reading|loading|pending|completed?)\b/giu, " ")
    .replace(/(?:正在)?(?:上傳|處理|準備|讀取|載入)(?:中)?/giu, " ");
  const generatedTextFilenames = filenameSource.match(
    /(?:貼上(?:的)?文字|pasted text)(?:\s*\(\d+\))?(?:\s*\(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[^)]*\))?\.(?:txt|md|markdown)/giu,
  );
  if (generatedTextFilenames?.length) {
    const normalizedFilenames = [...new Set(generatedTextFilenames.map(name => name
      .replace(/\s+\(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[^)]*\)(?=\.(?:txt|md|markdown)$)/iu, "")
      .replace(/\s*\(\d+\)(?=\.(?:txt|md|markdown)$)/iu, "")
      .replace(/\s+/gu, " ")
      .trim()
      .toLowerCase()))].sort();
    return `filename:${normalizedFilenames.join("|")}`;
  }
  const filenames = filenameSource.match(/[\p{L}\p{N}_ ().-]+\.(?:txt|md|markdown)/giu);
  if (filenames?.length) {
    return `filename:${[...new Set(filenames.map(name => name.trim().replace(/\s+/g, " ").toLowerCase()))].sort().join("|")}`;
  }
  for (const attribute of ["data-attachment-id", "data-file-id"]) {
    const value = indicator.getAttribute(attribute)?.trim();
    if (value) return `${attribute}:${value}`;
  }
  const text = source
    .replace(/\b(?:uploading|uploaded|processing|preparing|reading|loading|pending|completed?)\b/giu, " ")
    .replace(/\b\d{1,3}\s*%\b/gu, " ")
    .replace(/(?:正在)?(?:上傳|處理|準備|讀取|載入)(?:中)?|貼上的文字|貼上文字|pasted text|已完成|完成|失敗/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return text ? `text:${text}` : null;
}

interface PendingPastedTextCardReadiness {
  indicator: Element;
  nativeAttachmentObservation: NativeAttachmentObservation;
}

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
  hostAcceptanceTimeoutMs?: number;
  /** @internal Deterministic test override; toolbar callers use the fixed 60-second deadline. */
  nativePastedTextSendTimeoutMs?: number;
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

function isRetryableNativeTextMutation(mutation: ClipboardHostMutation): mutation is ClipboardHostMutation & {
  kind: RetryableNativeTextMutationKind;
} {
  return mutation.kind === "TEXT" || mutation.kind === "RICH" || mutation.kind === "PASTED_TEXT_CARD";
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

function recordCommandDiagnostic(
  diagnostics: ClipboardDiagnosticsSink | undefined,
  phase: ClipboardDiagnosticMetadata["phase"],
  details: Omit<ClipboardDiagnosticMetadata, "phase" | "at"> = {},
): void {
  try {
    diagnostics?.record({ phase, at: Date.now(), ...details });
  } catch {
    // Diagnostics are observational only and cannot affect the transaction.
  }
}

interface HostUserMessageSnapshot {
  count: number;
  identities: ReadonlySet<string>;
}

type HostSendAcceptance = "ACCEPTED" | "TIMEOUT" | "AMBIGUOUS" | "OBSERVER_UNAVAILABLE";

function captureHostUserMessageSnapshot(document: Document): HostUserMessageSnapshot | null {
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY") return null;
  const messages = health.messages.filter(message => message.dataset.messageAuthorRole === "user");
  const identities = new Set(messages.flatMap(message => {
    const identity = message.getAttribute("data-message-id")
      ?? message.querySelector<HTMLElement>("[data-message-id]")?.getAttribute("data-message-id")
      ?? message.id;
    return identity?.trim() ? [`message:${identity.trim()}`] : [];
  }));
  return { count: messages.length, identities };
}

async function waitForHostSendAcceptance(
  document: Document,
  baseline: HostUserMessageSnapshot,
  timeoutMs: number,
  diagnostics: ClipboardDiagnosticsSink | undefined,
  mimeCategory?: ClipboardDiagnosticMetadata["mimeCategory"],
): Promise<HostSendAcceptance> {
  const view = document.defaultView;
  const Observer = view?.MutationObserver;
  const observedRoot = document.documentElement;
  if (!view || typeof Observer !== "function" || !observedRoot) {
    recordCommandDiagnostic(diagnostics, "host_acceptance", { resultCode: "OBSERVER_UNAVAILABLE", mimeCategory });
    return "OBSERVER_UNAVAILABLE";
  }

  const startedAt = Date.now();
  recordCommandDiagnostic(diagnostics, "host_acceptance", {
    resultCode: "WAIT_START",
    mimeCategory,
  });
  return new Promise(resolve => {
    let settled = false;
    const observer = new Observer(check);
    const timeout = view.setTimeout(() => finish("TIMEOUT"), Math.max(0, timeoutMs));
    const finish = (status: HostSendAcceptance): void => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      view.clearTimeout(timeout);
      const current = captureHostUserMessageSnapshot(document);
      const addedIdentities = current
        ? [...current.identities].filter(identity => !baseline.identities.has(identity)).length
        : 0;
      const messageDelta = current ? current.count - baseline.count : 0;
      recordCommandDiagnostic(diagnostics, "host_acceptance", {
        resultCode: status === "ACCEPTED" ? "NEW_USER_MESSAGE"
          : status === "AMBIGUOUS" ? "MULTIPLE_NEW_MESSAGES" : "TIMEOUT_NO_NEW_MESSAGE",
        mimeCategory,
        durationMs: Math.max(0, Date.now() - startedAt),
        itemCount: Math.max(0, Math.max(addedIdentities, messageDelta)),
      });
      resolve(status);
    };
    function check(): void {
      if (settled) return;
      const current = captureHostUserMessageSnapshot(document);
      if (!current) return;
      const addedIdentities = [...current.identities].filter(identity => !baseline.identities.has(identity)).length;
      const messageDelta = current.count - baseline.count;
      if (addedIdentities > 1 || messageDelta > 1) {
        finish("AMBIGUOUS");
      } else if (addedIdentities === 1 || messageDelta === 1) {
        finish("ACCEPTED");
      }
    }
    observer.observe(observedRoot, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-message-author-role", "data-message-id", "id"],
    });
    check();
  });
}

async function submitAndConfirmHostAcceptance(
  document: Document,
  binding: ComposerActivationBinding,
  target: NonNullable<Awaited<ReturnType<typeof waitForNativeComposerSendTarget>>>,
  options: ClipboardCommandOptions,
  targetOptions?: NativeComposerSendTargetOptions,
  mimeCategory?: ClipboardDiagnosticMetadata["mimeCategory"],
): Promise<QuickActionCommandResult> {
  const baseline = captureHostUserMessageSnapshot(document);
  if (!baseline) return { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" };
  try {
    if (!isComposerActivationCurrent(document, binding) || !submitNativeComposerTarget(document, target, targetOptions)) {
      return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
    }
  } catch {
    return { status: "BLOCKED", reason: "SEND_UNAVAILABLE" };
  }
  recordCommandDiagnostic(options.diagnostics, "submit", { resultCode: "BUTTON_CLICK_DISPATCHED", mimeCategory });
  const acceptance = await waitForHostSendAcceptance(
    document,
    baseline,
    options.hostAcceptanceTimeoutMs ?? HOST_SEND_ACCEPTANCE_TIMEOUT_MS,
    options.diagnostics,
    mimeCategory,
  );
  return acceptance === "ACCEPTED"
    ? { status: "SENT" }
    : { status: "BLOCKED", reason: "HOST_SEND_NOT_CONFIRMED" };
}

function recordNativeMutationEvidence(
  diagnostics: ClipboardDiagnosticsSink | undefined,
  mutation: ClipboardHostMutation,
  startedAt: number,
  nativeEvidence: boolean,
): void {
  if (!nativeEvidence) return;
  if (mutation.kind === "IMAGE_ATTACHMENT") {
    recordCommandDiagnostic(diagnostics, "host_mutation", {
      resultCode: "NATIVE_IMAGE_EVIDENCE",
      mimeCategory: "image",
      durationMs: Math.max(0, Date.now() - startedAt),
    });
    return;
  }
  if (mutation.kind === "PASTED_TEXT_CARD") {
    recordCommandDiagnostic(diagnostics, "host_mutation", {
      resultCode: "PASTED_TEXT_CARD_EVIDENCE",
      mimeCategory: "plain",
      durationMs: Math.max(0, Date.now() - startedAt),
    });
    return;
  }
}

async function waitForSendTargetWithDiagnostics(
  document: Document,
  composer: HTMLElement,
  timeoutMs: number | undefined,
  diagnostics: ClipboardDiagnosticsSink | undefined,
  targetOptions: NativeComposerSendTargetOptions = {},
): Promise<Awaited<ReturnType<typeof waitForNativeComposerSendTarget>>> {
  const startedAt = Date.now();
  recordCommandDiagnostic(diagnostics, "native_send_ready", { resultCode: "WAIT_START" });
  let lastStatus: NativeComposerSendTargetStatus | undefined;
  const sendTarget = await waitForNativeComposerSendTarget(document, composer, timeoutMs, {
    ...targetOptions,
    onStatus: status => {
      try {
        targetOptions.onStatus?.(status);
      } catch {
        // External diagnostic observers cannot change the command transaction.
      }
      lastStatus = status;
      recordCommandDiagnostic(diagnostics, "native_send_ready", {
        resultCode: status,
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    },
  });
  recordCommandDiagnostic(diagnostics, "native_send_ready", {
    resultCode: sendTarget ? "READY" : lastStatus ?? "TIMEOUT",
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  return sendTarget;
}

async function waitForNativeImageIndicatorWithDiagnostics(
  document: Document,
  observation: NativeAttachmentObservation,
  timeoutMs: number,
  diagnostics: ClipboardDiagnosticsSink | undefined,
  resultCode: "UNCERTAIN_RECHECK" | "IMAGE_RECHECK" | "EVENT_RECHECK",
): Promise<Element | null> {
  const startedAt = Date.now();
  recordCommandDiagnostic(diagnostics, "native_probe", { resultCode: `${resultCode}_START` });
  const indicator = await waitForNativeComposerImageIndicator(document, observation, timeoutMs);
  recordCommandDiagnostic(diagnostics, "native_probe", {
    resultCode: indicator ? `${resultCode}_FOUND` : `${resultCode}_TIMEOUT`,
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  return indicator;
}

async function waitForNativePastedTextCardIndicatorWithDiagnostics(
  document: Document,
  observation: NativeAttachmentObservation,
  timeoutMs: number,
  diagnostics: ClipboardDiagnosticsSink | undefined,
  resultCode: "CARD_RECHECK" | "EVENT_CARD_RECHECK",
): Promise<Element | null> {
  const startedAt = Date.now();
  recordCommandDiagnostic(diagnostics, "native_probe", { resultCode: `${resultCode}_START` });
  const indicator = await waitForNativeComposerPastedTextCardIndicator(document, observation, timeoutMs);
  recordCommandDiagnostic(diagnostics, "native_probe", {
    resultCode: indicator ? `${resultCode}_FOUND` : `${resultCode}_TIMEOUT`,
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  return indicator;
}

async function waitForPastedTextCardReadyWithDiagnostics(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
  timeoutMs: number,
  diagnostics: ClipboardDiagnosticsSink | undefined,
): Promise<Awaited<ReturnType<typeof waitForNativeComposerPastedTextCardReady>>> {
  const startedAt = Date.now();
  recordCommandDiagnostic(diagnostics, "native_probe", { resultCode: "CARD_READY_WAIT_START" });
  const result = await waitForNativeComposerPastedTextCardReady(document, observation, indicator, timeoutMs);
  recordCommandDiagnostic(diagnostics, "native_probe", {
    resultCode: result.status === "READY" ? "CARD_READY" : `CARD_${result.status}`,
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  return result;
}

async function waitForNativeImageAcceptedWithDiagnostics(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
  timeoutMs: number | undefined,
  diagnostics: ClipboardDiagnosticsSink | undefined,
): Promise<Awaited<ReturnType<typeof waitForNativeComposerImageAccepted>>> {
  const startedAt = Date.now();
  recordCommandDiagnostic(diagnostics, "native_probe", { resultCode: "IMAGE_ACCEPTANCE_WAIT_START" });
  const result = await waitForNativeComposerImageAccepted(document, observation, indicator, timeoutMs);
  recordCommandDiagnostic(diagnostics, "native_probe", {
    resultCode: result.status === "READY" ? "IMAGE_ACCEPTED" : `IMAGE_${result.status}`,
    durationMs: Math.max(0, Date.now() - startedAt),
  });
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
  attachmentReceipt: ComposerAttachmentReceipt | null = null,
  pastedTextCard: PendingPastedTextCardReadiness | null = null,
  transactionStartedAt?: number,
): Promise<QuickActionCommandResult> {
  recordNativeMutationEvidence(
    options.diagnostics,
    mutation,
    transactionStartedAt ?? Date.now(),
    Boolean(nativeAttachmentObservation) && transactionStartedAt !== undefined,
  );
  // React may replace a pasted-text tile while it transitions from processing
  // to settled. The paste baseline, exact composer binding, unique current
  // card, and absence of new errors identify the transaction more reliably
  // than either a stale DOM node or a filename that the host may rewrite.
  let effectivePastedTextCardIndicator = mutation.indicator;
  let expectedPastedTextCardIdentity = mutation.kind === "PASTED_TEXT_CARD" && mutation.indicator
    ? nativePastedTextCardIdentity(mutation.indicator) ?? undefined
    : undefined;
  let effectiveImageIndicator = mutation.indicator;
  if (mutation.kind === "UNKNOWN_HOST_CARD") {
    // Acceptance alone is not a classified mutation. Never infer attachment
    // semantics from a generic host shell.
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
    if (!nativeAttachmentObservation && !attachmentReceipt) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    if (nativeAttachmentObservation && !mutation.indicator) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    if (pastedTextCard) {
      const cardReady = await waitForPastedTextCardReadyWithDiagnostics(
        document,
        pastedTextCard.nativeAttachmentObservation,
        pastedTextCard.indicator,
        options.attachmentTimeoutMs ?? NATIVE_TEXT_SEND_TIMEOUT_MS,
        options.diagnostics,
      );
      const readyCardIndicator = cardReady.status === "READY"
        ? cardReady.indicator
        : pastedTextCard.indicator;
      if (cardReady.status !== "READY"
        || !isNativeComposerPastedTextCardStable(
          document,
          pastedTextCard.nativeAttachmentObservation,
          readyCardIndicator,
        )) {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
      }
      pastedTextCard = {
        ...pastedTextCard,
        indicator: readyCardIndicator,
      };
    }
    const attachmentReadyStartedAt = Date.now();
    const attachmentReady = nativeAttachmentObservation
      ? mutation.indicator
        ? await waitForNativeImageAcceptedWithDiagnostics(
          document,
          nativeAttachmentObservation,
          mutation.indicator,
          options.attachmentTimeoutMs,
          options.diagnostics,
        )
        : { status: "STALE" as const }
      : await waitForComposerImageAccepted(
        document,
        attachmentReceipt!,
        options.attachmentTimeoutMs,
      );
    if (attachmentReady.status !== "READY") {
      if (!isComposerActivationCurrent(document, binding)) {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
      }
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    effectiveImageIndicator = attachmentReady.indicator ?? mutation.indicator;
    if (nativeAttachmentObservation
      && (!effectiveImageIndicator || !isNativeComposerImageAccepted(document, nativeAttachmentObservation, effectiveImageIndicator))) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    if (!nativeAttachmentObservation
      && attachmentReceipt
      && !isComposerImageAccepted(document, attachmentReceipt, attachmentReady.indicator)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    recordCommandDiagnostic(options.diagnostics, "attachment_ready", {
      resultCode: nativeAttachmentObservation ? "IMAGE_ACCEPTED" : "FILE_INPUT_ACCEPTED",
      mimeCategory: "image",
      durationMs: Math.max(0, Date.now() - attachmentReadyStartedAt),
    });
  } else if (mutation.kind === "PASTED_TEXT_CARD" && mode === "send") {
    if (!mutation.indicator || !nativeAttachmentObservation) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    const currentCard = findNativeComposerPastedTextCardIndicator(document, nativeAttachmentObservation);
    if (!currentCard
      || !isNativeComposerPastedTextCardCurrent(document, nativeAttachmentObservation, currentCard)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    // A visible native Send control can become enabled before ChatGPT finishes
    // processing the pasted-text attachment. Wait for the existing card
    // readiness contract within this transaction's original deadline before
    // looking for Send; a timeout or stale transaction preserves the draft.
    const cardReadyTimeoutMs = remainingNativePastedTextSendMs(
      transactionStartedAt ?? Date.now(),
      options,
    );
    if (cardReadyTimeoutMs <= 0) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    const cardReady = await waitForPastedTextCardReadyWithDiagnostics(
      document,
      nativeAttachmentObservation,
      currentCard,
      cardReadyTimeoutMs,
      options.diagnostics,
    );
    if (cardReady.status !== "READY"
      || !cardReady.indicator
      || !isNativeComposerPastedTextCardStable(
        document,
        nativeAttachmentObservation,
        cardReady.indicator,
      )) {
      const reason = isComposerActivationCurrent(document, binding)
        ? "ATTACHMENT_NOT_READY"
        : "SEND_UNAVAILABLE";
      return finishResult(options.diagnostics, { status: "BLOCKED", reason });
    }
    effectivePastedTextCardIndicator = cardReady.indicator;
    const readyCardIdentity = nativePastedTextCardIdentity(effectivePastedTextCardIndicator) ?? undefined;
    if ((expectedPastedTextCardIdentity !== undefined
        && readyCardIdentity !== undefined
        && readyCardIdentity !== expectedPastedTextCardIdentity)
      || !isNativeComposerPastedTextCardCurrent(document, nativeAttachmentObservation, effectivePastedTextCardIndicator)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    pastedTextCard = { nativeAttachmentObservation, indicator: effectivePastedTextCardIndicator };
    recordCommandDiagnostic(options.diagnostics, "native_probe", { resultCode: "CARD_PRESENT" });
    expectedPastedTextCardIdentity = readyCardIdentity ?? expectedPastedTextCardIdentity;
  } else if (mode === "fill") {
    return finishResult(options.diagnostics, { status: "FILLED" });
  }

  if (!isComposerActivationCurrent(document, binding)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  const attachmentSendTargetApplies = mode === "send"
    && (mutation.kind === "PASTED_TEXT_CARD" || mutation.kind === "IMAGE_ATTACHMENT");
  const longTextDeadlineApplies = attachmentSendTargetApplies
    && mutation.kind === "PASTED_TEXT_CARD";
  const sendWaitTimeoutMs = longTextDeadlineApplies
    ? remainingNativePastedTextSendMs(transactionStartedAt ?? Date.now(), options)
    : options.sendTimeoutMs ?? NATIVE_TEXT_SEND_TIMEOUT_MS;
  const sendTargetOptions: NativeComposerSendTargetOptions | undefined = attachmentSendTargetApplies
    ? ATTACHMENT_NATIVE_SEND_TARGET_OPTIONS
    : undefined;
  if (longTextDeadlineApplies && sendWaitTimeoutMs <= 0) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
  }
  const sendTarget = await waitForSendTargetWithDiagnostics(
    document,
    binding.composer,
    sendWaitTimeoutMs,
    options.diagnostics,
    sendTargetOptions,
  );
  if (longTextDeadlineApplies
    && Date.now() >= (transactionStartedAt ?? Date.now()) + nativePastedTextSendTimeoutMs(options)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
  }
  const latestHealth = inspectSelectorHealth(document);
  const latestStreaming = isStreaming(document, signaledStreaming);
  if (latestHealth.health !== "HEALTHY") {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" });
  }
  if (latestStreaming || isCompositionActive(document)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: latestStreaming ? "STREAMING" : "SEND_UNAVAILABLE" });
  }
  if (mutation.kind === "PASTED_TEXT_CARD"
    && nativeAttachmentObservation
    && effectivePastedTextCardIndicator
    && !isComposerActivationCurrent(document, binding)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  if (mutation.kind === "PASTED_TEXT_CARD"
    && nativeAttachmentObservation
    && effectivePastedTextCardIndicator) {
    const currentCard = findNativeComposerPastedTextCardIndicator(document, nativeAttachmentObservation);
    const currentCardIdentity = currentCard ? nativePastedTextCardIdentity(currentCard) ?? undefined : undefined;
    if (!currentCard
      || !isNativeComposerPastedTextCardCurrent(document, nativeAttachmentObservation, currentCard)
      || (expectedPastedTextCardIdentity !== undefined
        && currentCardIdentity !== undefined
        && currentCardIdentity !== expectedPastedTextCardIdentity)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    }
    effectivePastedTextCardIndicator = currentCard;
    if (pastedTextCard) pastedTextCard = { ...pastedTextCard, indicator: currentCard };
  }
  if (pastedTextCard
    && !isComposerActivationCurrent(document, binding)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  if (pastedTextCard
    && !isNativeComposerPastedTextCardStable(
      document,
      pastedTextCard.nativeAttachmentObservation,
      pastedTextCard.indicator,
    )) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
  }
  if (!nativeAttachmentObservation
    && attachmentReceipt
    && !isComposerActivationCurrent(document, binding)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  if (!nativeAttachmentObservation
    && attachmentReceipt
    && !isComposerImageAccepted(document, attachmentReceipt)) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
  }
  if (!sendTarget) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }
  return finishResult(options.diagnostics, await submitAndConfirmHostAcceptance(
    document,
    binding,
    sendTarget,
    options,
    sendTargetOptions,
    mutation.kind === "IMAGE_ATTACHMENT" ? "image" : "plain",
  ));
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
  const commandStartedAt = Date.now();
  recordCommandDiagnostic(options.diagnostics, "native_probe", { resultCode: `COMMAND_${mode.toUpperCase()}_ENTERED` });
  if (!options.activation?.eventTrusted || !options.activation.userActivationActive) {
    recordCommandDiagnostic(options.diagnostics, "native_probe", { resultCode: `COMMAND_${mode.toUpperCase()}_ACTIVATION_BLOCKED` });
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "USER_GESTURE_REQUIRED" });
  }
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" });
  if (mode === "send" && isStreaming(document, signaledStreaming)) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "STREAMING" });
  if (mode === "send" && isCompositionActive(document)) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  const binding = captureComposerActivationBinding(document, selection, options.expectedComposer);
  if (!binding) {
    recordCommandDiagnostic(options.diagnostics, "native_probe", {
      resultCode: `COMMAND_${mode.toUpperCase()}_${options.expectedComposer ? "EXPECTED_COMPOSER_MISMATCH" : "COMPOSER_UNBOUND"}`,
    });
    return finishResult(options.diagnostics, {
      status: "BLOCKED",
      reason: composerBindingFailureReason(document, selection, options.expectedComposer),
    });
  }
  recordCommandDiagnostic(options.diagnostics, "native_probe", {
    resultCode: `COMMAND_${mode.toUpperCase()}_${options.expectedComposer ? "EXPECTED_COMPOSER_MATCH" : "COMPOSER_RESOLVED"}`,
  });

  if (clipboardTransactionInFlight || Date.now() < clipboardTransactionBlockedUntil) {
    return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
  }

  clipboardTransactionInFlight = true;
  try {
    const transactionStartedAt = commandStartedAt;
    // A rejected native command can still commit an image tile asynchronously,
    // but text fallbacks should not pay the image grace interval. Defer that
    // bounded recheck until the one compatibility clipboard read confirms an
    // image payload.
    let nativeImageRecheckPending = false;
    let nativeImageRecheckObservation: ReturnType<typeof captureNativeAttachmentObservation> = null;
    let nativeClipboardPasteRejected = true;
    // Native paste is attempted synchronously while the trusted click's
    // transient activation is still live. No clipboard API read happens on a
    // host-accepted path, which lets ChatGPT preserve rich formatting,
    // pasted-text cards, and image attachments itself.
    if (isNativeClipboardPasteAvailable(document)) {
      recordCommandDiagnostic(options.diagnostics, "native_probe", { resultCode: "START" });
      const nativeAttachmentObservation = captureNativeAttachmentObservation(document, binding);
      nativeImageRecheckObservation = nativeAttachmentObservation;
      const nativeAttempt = attemptNativeClipboardPaste(
        document,
        binding,
        selection,
        options.diagnostics,
        undefined,
        mode === "send"
          ? remainingNativePastedTextSendMs(transactionStartedAt, options)
          : undefined,
      );
      const nativeResult = await nativeAttempt;
      nativeClipboardPasteRejected = nativeResult.acceptance === "REJECTED";
      if (nativeResult.mutation
        && nativeResult.mutation.kind !== "UNKNOWN_HOST_CARD"
        && nativeResult.mutation.kind !== "UNKNOWN_ATTACHMENT") {
        const nativePastedTextCard = nativeResult.mutation.kind === "IMAGE_ATTACHMENT"
          && nativeAttachmentObservation
          ? findNativeComposerPastedTextCardIndicator(document, nativeAttachmentObservation)
          : null;
        return finishNativeMutation(
          document,
          mode,
          signaledStreaming,
          binding,
          nativeResult.mutation,
          nativeAttachmentObservation,
          options,
          null,
          nativePastedTextCard && nativeAttachmentObservation
            ? { indicator: nativePastedTextCard, nativeAttachmentObservation }
            : null,
          transactionStartedAt,
        );
      }
      // A host may first expose a generic attachment shell and settle its
      // image marker just after the native classification fence. Re-check
      // the captured shell before falling back to Clipboard API + file input;
      // otherwise the same clipboard image can be attached a second time.
      if (nativeAttachmentObservation) {
        const nativeImageIndicator = findNativeComposerImageIndicator(document, nativeAttachmentObservation);
        if (nativeImageIndicator) {
          return finishNativeMutation(
            document,
            mode,
            signaledStreaming,
            binding,
            { kind: "IMAGE_ATTACHMENT", indicator: nativeImageIndicator },
            nativeAttachmentObservation,
            options,
            null,
            null,
            transactionStartedAt,
          );
        }
        const nativePastedTextCardIndicator = findNativeComposerPastedTextCardIndicator(
          document,
          nativeAttachmentObservation,
        );
        if (nativePastedTextCardIndicator) {
          return finishNativeMutation(
            document,
            mode,
            signaledStreaming,
            binding,
            { kind: "PASTED_TEXT_CARD", indicator: nativePastedTextCardIndicator },
            nativeAttachmentObservation,
            options,
            null,
            null,
            transactionStartedAt,
          );
        }
      }
      // Defer the bounded native-image grace until after the compatibility
      // clipboard read establishes that this transaction actually contains an
      // image. Ordinary rejected text commands remain on the fast fallback.
      nativeImageRecheckPending = Boolean(nativeAttachmentObservation
        && nativeResult.acceptance === "REJECTED"
        && !nativeResult.mutation);
      if (nativeAttachmentObservation && nativeResult.acceptance === "UNCERTAIN") {
        const delayedNativeImageIndicator = await waitForNativeImageIndicatorWithDiagnostics(
          document,
          nativeAttachmentObservation,
          NATIVE_IMAGE_UNCERTAIN_GRACE_MS,
          options.diagnostics,
          "UNCERTAIN_RECHECK",
        );
        if (delayedNativeImageIndicator) {
          return finishNativeMutation(
            document,
            mode,
            signaledStreaming,
            binding,
            { kind: "IMAGE_ATTACHMENT", indicator: delayedNativeImageIndicator },
            nativeAttachmentObservation,
            options,
            null,
            null,
            transactionStartedAt,
          );
        }
      }
      if (nativeResult.mutation) {
        return finishNativeMutation(
          document,
          mode,
          signaledStreaming,
          binding,
          nativeResult.mutation,
          nativeAttachmentObservation,
          options,
          null,
          null,
          transactionStartedAt,
        );
      }
      if (nativeResult.acceptance !== "REJECTED") {
        // A native acceptance without a classified commit is never permission
        // to read or replay the clipboard. The send-mode observer has already
        // used the click's shared deadline to discover a delayed host card.
        return finishResult(options.diagnostics, {
          status: "BLOCKED",
          reason: mode === "send" ? "ATTACHMENT_NOT_READY" : "SEND_UNAVAILABLE",
        });
      }
      if (!isComposerActivationCurrent(document, binding)) {
        return finishResult(options.diagnostics, {
          status: "BLOCKED",
          reason: composerActivationFailureReason(document, binding),
        });
      }
    }

    const readResult = await readClipboardContent(document, clipboard, options.diagnostics, { includeHtml: true });
    if (readResult.status !== "OK") return finishResult(options.diagnostics, clipboardReadBlockReason(readResult));
    if (!isComposerActivationCurrent(document, binding)) {
      return finishResult(options.diagnostics, {
        status: "BLOCKED",
        reason: composerActivationFailureReason(document, binding),
      });
    }

    const { text, html, images } = readResult.content;

    // ChatGPT may materialize a pasted-text document just after the native
    // command's bounded classification window.  Discover that late card
    // before invoking the host paste-event adapter or the large-text block;
    // otherwise the card is left in the composer while the command reports a
    // misleading "use Cmd/Ctrl+V" failure.
    if (images.length === 0 && text.length > MAX_CUSTOM_TEXT_FALLBACK_LENGTH) {
      const textCardObservation = nativeImageRecheckObservation
        ?? captureNativeAttachmentObservation(document, binding);
      if (!textCardObservation) {
        return finishResult(options.diagnostics, {
          status: "BLOCKED",
          reason: composerActivationFailureReason(document, binding),
        });
      }
      const textCardRecheckTimeoutMs = nativeClipboardPasteRejected
        ? Math.min(
          REJECTED_NATIVE_TEXT_CARD_RECHECK_MS,
          mode === "send"
            ? remainingNativePastedTextSendMs(transactionStartedAt, options)
            : REJECTED_NATIVE_TEXT_CARD_RECHECK_MS,
        )
        : mode === "send"
          ? remainingNativePastedTextSendMs(transactionStartedAt, options)
          : NATIVE_PASTED_TEXT_CARD_RECHECK_GRACE_MS;
      const delayedNativePastedTextCard = await waitForNativePastedTextCardIndicatorWithDiagnostics(
        document,
        textCardObservation,
        textCardRecheckTimeoutMs,
        options.diagnostics,
        "CARD_RECHECK",
      );
      if (delayedNativePastedTextCard) {
        return finishNativeMutation(
          document,
          mode,
          signaledStreaming,
          binding,
          { kind: "PASTED_TEXT_CARD", indicator: delayedNativePastedTextCard },
          textCardObservation,
          options,
          null,
          null,
          transactionStartedAt,
        );
      }
      if (nativeClipboardPasteRejected && textCardObservation) {
        const textAttachment = attachClipboardTextFile(document, binding, text);
        if (textAttachment.status === "ATTACHED") {
          recordCommandDiagnostic(options.diagnostics, "host_paste_event", {
            resultCode: "TEXT_FILE_HANDOFF_START",
            fallbackStarted: true,
            mimeCategory: "plain",
            byteSize: text.length,
          });
          const attachedTextCard = await waitForNativePastedTextCardIndicatorWithDiagnostics(
            document,
            textAttachment.observation,
            mode === "send"
              ? remainingNativePastedTextSendMs(transactionStartedAt, options)
              : NATIVE_PASTED_TEXT_CARD_RECHECK_GRACE_MS,
            options.diagnostics,
            "EVENT_CARD_RECHECK",
          );
          if (!attachedTextCard) {
            return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
          }
          return finishNativeMutation(
            document,
            mode,
            signaledStreaming,
            binding,
            { kind: "PASTED_TEXT_CARD", indicator: attachedTextCard },
            textAttachment.observation,
            options,
            null,
            null,
            transactionStartedAt,
          );
        }
        if (textAttachment.status === "STALE") {
          return finishResult(options.diagnostics, {
            status: "BLOCKED",
            reason: composerActivationFailureReason(document, binding),
          });
        }
        if (textAttachment.status === "FAILED") {
          return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
        }
      }
      if (mode === "send" && remainingNativePastedTextSendMs(transactionStartedAt, options) <= 0) {
        const lateCard = textCardObservation
          ? findNativeComposerPastedTextCardIndicator(document, textCardObservation)
          : null;
        if (lateCard) {
          return finishNativeMutation(
            document,
            mode,
            signaledStreaming,
            binding,
            { kind: "PASTED_TEXT_CARD", indicator: lateCard },
            textCardObservation,
            options,
            null,
            null,
            transactionStartedAt,
          );
        }
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: "CLIPBOARD_LARGE_TEXT" });
      }
    }

    // Some hosts ignore execCommand("paste") but honor a paste event. This
    // remains best-effort (and untrusted); observed host mutation is required
    // before it can short-circuit the custom fallback.
    const eventAttachmentObservation = captureNativeAttachmentObservation(document, binding);
    recordCommandDiagnostic(options.diagnostics, "host_paste_event", {
      resultCode: "HOST_PASTE_EVENT_START",
    });
    const hostPasteAttempt = attemptClipboardPasteEvent(
      document,
      binding,
      selection,
      readResult.content,
      options.diagnostics,
    );
    const hostPasteResult = await hostPasteAttempt;
    let hostTextMutation: ClipboardHostMutation | null = null;
    let hostPastedTextCardIndicator = eventAttachmentObservation
      ? findNativeComposerPastedTextCardIndicator(document, eventAttachmentObservation)
      : null;
    // If the native command missed its grace by a render tick, ChatGPT's
    // synthetic paste-event adapter can still materialize the native image
    // while its observer is settling. Re-check that activation-fenced image
    // before permitting file-input fallback; this closes the final duplicate
    // race without extending the ordinary text path.
    if (images.length > 0 && text.length === 0 && eventAttachmentObservation) {
      let hostNativeImageIndicator = findNativeComposerImageIndicator(
        document,
        eventAttachmentObservation,
      );
      if (!hostNativeImageIndicator && hostPasteResult.commandAccepted) {
        hostNativeImageIndicator = await waitForNativeImageIndicatorWithDiagnostics(
          document,
          eventAttachmentObservation,
          NATIVE_IMAGE_UNCERTAIN_GRACE_MS,
          options.diagnostics,
          "EVENT_RECHECK",
        );
      }
      if (hostNativeImageIndicator) {
        return finishNativeMutation(
          document,
          mode,
          signaledStreaming,
          binding,
          { kind: "IMAGE_ATTACHMENT", indicator: hostNativeImageIndicator },
          eventAttachmentObservation,
          options,
          null,
          null,
          transactionStartedAt,
        );
      }
    }
    if (nativeImageRecheckPending && nativeImageRecheckObservation && images.length > 0) {
      // Try ChatGPT's compatibility paste-event route first. Some host builds
      // ignore execCommand("paste") but materialize the same clipboard image
      // immediately from a paste event. Only after that route has had its
      // bounded observation window do we wait for a late native-command tile;
      // the original activation-fenced observation still prevents duplicate
      // file-input fallback if React commits that tile late.
      const delayedNativeImageIndicator = await waitForNativeImageIndicatorWithDiagnostics(
        document,
        nativeImageRecheckObservation,
        text.length === 0 ? NATIVE_IMAGE_RECHECK_GRACE_MS : NATIVE_IMAGE_MIXED_RECHECK_GRACE_MS,
        options.diagnostics,
        "IMAGE_RECHECK",
      );
      if (delayedNativeImageIndicator) {
        return finishNativeMutation(
          document,
          mode,
          signaledStreaming,
          binding,
          { kind: "IMAGE_ATTACHMENT", indicator: delayedNativeImageIndicator },
          nativeImageRecheckObservation,
          options,
          null,
          null,
          transactionStartedAt,
        );
      }
    }
    if (!hostPastedTextCardIndicator
      && images.length === 0
      && text.length > MAX_CUSTOM_TEXT_FALLBACK_LENGTH
      && hostPasteResult.commandAccepted
      && eventAttachmentObservation) {
      hostPastedTextCardIndicator = await waitForNativePastedTextCardIndicatorWithDiagnostics(
        document,
        eventAttachmentObservation,
        mode === "send"
          ? remainingNativePastedTextSendMs(transactionStartedAt, options)
          : NATIVE_PASTED_TEXT_CARD_RECHECK_GRACE_MS,
        options.diagnostics,
        "EVENT_CARD_RECHECK",
      );
    }
    if (hostPastedTextCardIndicator && !(hostPasteResult.mutation && images.length === 0)) {
      hostTextMutation = { kind: "PASTED_TEXT_CARD", indicator: hostPastedTextCardIndicator };
    } else if (hostPasteResult.mutation
      && (hostPasteResult.mutation.kind === "IMAGE_ATTACHMENT" || images.length === 0)) {
      const hostPastedTextCard = hostPasteResult.mutation.kind === "IMAGE_ATTACHMENT"
        && eventAttachmentObservation
        ? findNativeComposerPastedTextCardIndicator(document, eventAttachmentObservation)
        : null;
      return finishNativeMutation(
        document,
        mode,
        signaledStreaming,
        binding,
        hostPasteResult.mutation,
        eventAttachmentObservation,
        options,
        null,
        hostPastedTextCard && eventAttachmentObservation
          ? { indicator: hostPastedTextCard, nativeAttachmentObservation: eventAttachmentObservation }
          : null,
        transactionStartedAt,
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
        null,
        null,
        transactionStartedAt,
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
        // A host can append the card in the same task that resolves the
        // classification observer. Re-read both activation-fenced snapshots
        // one last time before failing closed so a settled card is never
        // mistaken for an unsupported large-text fallback.
        const lateNativePastedTextCard = nativeImageRecheckObservation
          ? findNativeComposerPastedTextCardIndicator(document, nativeImageRecheckObservation)
          : eventAttachmentObservation
            ? findNativeComposerPastedTextCardIndicator(document, eventAttachmentObservation)
            : null;
        if (lateNativePastedTextCard) {
          return finishNativeMutation(
            document,
            mode,
            signaledStreaming,
            binding,
            { kind: "PASTED_TEXT_CARD", indicator: lateNativePastedTextCard },
            nativeImageRecheckObservation ?? eventAttachmentObservation,
            options,
            null,
            null,
            transactionStartedAt,
          );
        }
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: "CLIPBOARD_LARGE_TEXT" });
      }
      recordCommandDiagnostic(options.diagnostics, "host_paste_event", {
        resultCode: "CUSTOM_TEXT_FALLBACK_START",
        fallbackStarted: true,
        mimeCategory: html !== undefined ? "rich" : "plain",
      });
      const pasteResult = pasteComposerWithResult(document, text, selection, html, binding.composer);
      if (pasteResult.status === "BLOCKED") {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: pasteResult.reason });
      }
      if (mode === "fill") return finishResult(options.diagnostics, { status: "FILLED" });
      const sendTarget = await waitForSendTargetWithDiagnostics(
        document,
        binding.composer,
        options.sendTimeoutMs,
        options.diagnostics,
      );
      if (!sendTarget) return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
      const latestHealth = inspectSelectorHealth(document);
      if (latestHealth.health !== "HEALTHY") return finishResult(options.diagnostics, { status: "BLOCKED", reason: "SELECTOR_UNHEALTHY" });
      if (isStreaming(document, signaledStreaming) || isCompositionActive(document)) {
        return finishResult(options.diagnostics, { status: "BLOCKED", reason: isStreaming(document, signaledStreaming) ? "STREAMING" : "SEND_UNAVAILABLE" });
      }
      return finishResult(options.diagnostics, await submitAndConfirmHostAcceptance(
        document,
        binding,
        sendTarget,
        options,
        undefined,
        html !== undefined ? "rich" : "plain",
      ));
    }

    // Rich-only checks begin after classification. This preserves FAST_TEXT
    // usability while a previous attachment uploads in the background.
    if (richHandoffGuardActive(document, binding)) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    const mixedPastedTextCard = hostTextMutation?.kind === "PASTED_TEXT_CARD"
      && hostTextMutation.indicator
      && eventAttachmentObservation
      ? hostTextMutation.indicator
      : undefined;
    if (!isComposerAttachmentSurfaceIdle(document, binding) && !mixedPastedTextCard) {
      return finishResult(options.diagnostics, { status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    }
    recordCommandDiagnostic(options.diagnostics, "image_handoff", {
      resultCode: "FILE_FALLBACK_START",
      fallbackStarted: true,
      mimeCategory: "image",
    });
    const attachmentAttempt = attachClipboardImages(document, binding, images, mixedPastedTextCard);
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
      const pasteResult = pasteComposerWithResult(document, text, selection, html, binding.composer);
      if (pasteResult.status === "BLOCKED") {
        return finishResult(options.diagnostics, { status: "PARTIAL", reason: "RICH_PASTE_PARTIAL" });
      }
    }

    if (mode === "fill") return finishResult(options.diagnostics, { status: "FILLED" });

    return finishNativeMutation(
      document,
      mode,
      signaledStreaming,
      binding,
      { kind: "IMAGE_ATTACHMENT" },
      null,
      options,
      attachmentReceipt,
      mixedPastedTextCard
        && eventAttachmentObservation
        ? {
            indicator: mixedPastedTextCard,
            nativeAttachmentObservation: eventAttachmentObservation,
          }
        : null,
      transactionStartedAt,
    );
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
