import {
  DEFAULT_CLIPBOARD_READ_TIMEOUT_MS,
  readClipboardContent,
  scopedClipboardDiagnostics,
  type ClipboardReader,
  type ClipboardDiagnosticsSink,
  type ClipboardReadResult,
} from "./clipboardPayload.js";

function remainingBudgetMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

/**
 * Bounds a fallback operation without changing the bridge protocol. The
 * underlying request remains observed after timeout, but its late result can
 * never extend the user-visible clipboard transaction or become authoritative.
 */
function awaitWithinDeadline<T>(operation: Promise<T>, deadline: number): Promise<T | undefined> {
  const remainingMs = remainingBudgetMs(deadline);
  if (remainingMs <= 0) return Promise.resolve(undefined);
  return new Promise<T | undefined>(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, remainingMs);
    operation.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

/**
 * Coordinates the two browser clipboard contexts without changing the host
 * transaction contract. The focused ChatGPT document remains the first
 * reader so ordinary text keeps its transient activation behavior. Chromium
 * can expose an image-less/empty snapshot to a content script while exposing
 * the same user clipboard through the extension-owned CLIPBOARD offscreen
 * context; an explicit EMPTY result may be handed to the bridge when the
 * trusted toolbar path has already confirmed the extension permission. The
 * same path may opt into one bounded fallback when the page's Clipboard API
 * denies the read even though that permission is already granted. Those cases
 * occur in Chromium when the page clipboard context cannot expose image items
 * to a content script.
 *
 * The offscreen reader is called at most once. It is never used after a
 * successful, file-unsupported, or failed page read. EMPTY, IMAGE-unsupported,
 * and the optional DENIED fallback are enabled independently by the
 * already-authorized toolbar path; callers that do not have that authority
 * retain fail-closed behavior.
 */
export function createClipboardReaderForActivation(
  document: Document,
  pageClipboard: ClipboardReader | undefined,
  offscreenReader: ClipboardReader,
  options: {
    allowOffscreenOnPageEmpty?: boolean;
    allowOffscreenOnPageDenied?: boolean;
    allowOffscreenOnPageUnsupportedImage?: boolean;
    materializeHtml?: boolean;
    timeoutMs?: number;
    diagnostics?: ClipboardDiagnosticsSink;
    diagnosticsRequestId?: string;
    permissionState?: "unknown" | "granted" | "denied";
  } = {},
): ClipboardReader {
  const coordinatorDiagnostics = scopedClipboardDiagnostics(options.diagnostics, "COORDINATOR", options.diagnosticsRequestId);
  const pageDiagnostics = scopedClipboardDiagnostics(options.diagnostics, "PAGE", options.diagnosticsRequestId);
  const receiverDiagnostics = scopedClipboardDiagnostics(options.diagnostics, "RECEIVER", options.diagnosticsRequestId);
  const hasPageReader = Boolean(pageClipboard
    && (typeof pageClipboard.read === "function" || typeof pageClipboard.readText === "function"));
  if (!hasPageReader) {
    // A missing page Clipboard API is equivalent to a page denial for the
    // permission-aware toolbar path. Do not start the 8-second bridge unless
    // the caller has explicitly confirmed the optional permission; the
    // caller can then request it and surface the normal fresh-click retry.
    if (options.allowOffscreenOnPageEmpty === false && options.allowOffscreenOnPageDenied !== true) {
      return { readSnapshot: async () => ({ status: "DENIED" }) };
    }
    return {
      readSnapshot: async (): Promise<ClipboardReadResult> => {
        try {
          coordinatorDiagnostics?.record({
            phase: "acquisition_start",
            at: Date.now(),
            permissionState: options.permissionState,
            resultCode: "OFFSCREEN_ONLY",
          });
        } catch { /* diagnostics are best effort */ }
        if (typeof offscreenReader.readSnapshot !== "function") return { status: "FAILED" };
        const deadline = Date.now() + Math.max(1, options.timeoutMs ?? DEFAULT_CLIPBOARD_READ_TIMEOUT_MS);
        if (remainingBudgetMs(deadline) <= 0) return { status: "FAILED" };
        try {
          coordinatorDiagnostics?.record({ phase: "acquisition_complete", at: Date.now(), permissionState: options.permissionState, fallbackEligible: true, fallbackStarted: true, remainingBudgetMs: remainingBudgetMs(deadline), resultCode: "OFFSCREEN_START" });
        } catch { /* diagnostics are best effort */ }
        const result = await awaitWithinDeadline(offscreenReader.readSnapshot(), deadline);
        try {
          coordinatorDiagnostics?.record({ phase: "read_result", at: Date.now(), resultCode: result?.status ?? "FAILED", remainingBudgetMs: remainingBudgetMs(deadline) });
        } catch { /* diagnostics are best effort */ }
        return result ?? { status: "FAILED" };
      },
    };
  }

  return {
    readSnapshot: async (): Promise<ClipboardReadResult> => {
      const coordinatorStartedAt = Date.now();
      const deadline = Date.now() + Math.max(1, options.timeoutMs ?? DEFAULT_CLIPBOARD_READ_TIMEOUT_MS);
      const pageTimeoutMs = remainingBudgetMs(deadline);
      if (pageTimeoutMs <= 0) return { status: "FAILED" };
      const pageResult = await awaitWithinDeadline(
        readClipboardContent(document, pageClipboard, pageDiagnostics, {
          includeHtml: options.materializeHtml === true,
          timeoutMs: pageTimeoutMs,
        }),
        deadline,
      );
      if (!pageResult) {
        try { coordinatorDiagnostics?.record({ phase: "read_result", at: Date.now(), pageResult: "FAILED", resultCode: "PAGE_TIMEOUT", durationMs: Date.now() - coordinatorStartedAt }); } catch { /* best effort */ }
        return { status: "FAILED" };
      }
      const shouldUseOffscreen = (pageResult.status === "EMPTY"
        && options.allowOffscreenOnPageEmpty !== false)
        || (pageResult.status === "DENIED" && options.allowOffscreenOnPageDenied === true)
        || (pageResult.status === "UNSUPPORTED"
          && pageResult.reason === "IMAGE"
          && options.allowOffscreenOnPageUnsupportedImage === true);
      try {
        coordinatorDiagnostics?.record({
          phase: "acquisition_complete",
          at: Date.now(),
          permissionState: options.permissionState,
          pageResult: pageResult.status,
          fallbackEligible: shouldUseOffscreen,
          remainingBudgetMs: remainingBudgetMs(deadline),
          resultCode: pageResult.status === "UNSUPPORTED" && pageResult.reason ? `${pageResult.status}:${pageResult.reason}` : pageResult.status,
        });
      } catch { /* best effort */ }
      if (!shouldUseOffscreen) return pageResult;
      if (typeof offscreenReader.readSnapshot !== "function") return pageResult;
      if (remainingBudgetMs(deadline) <= 0) return pageResult;
      try { coordinatorDiagnostics?.record({ phase: "acquisition_start", at: Date.now(), permissionState: options.permissionState, fallbackEligible: true, fallbackStarted: true, remainingBudgetMs: remainingBudgetMs(deadline), resultCode: "OFFSCREEN_START" }); } catch { /* best effort */ }
      const offscreenResult = await awaitWithinDeadline(offscreenReader.readSnapshot(), deadline);
      if (!offscreenResult) {
        try { coordinatorDiagnostics?.record({ phase: "read_result", at: Date.now(), pageResult: pageResult.status, fallbackStarted: true, resultCode: "OFFSCREEN_TIMEOUT" }); } catch { /* best effort */ }
        return pageResult;
      }
      // The bridge is an untrusted transport boundary. Re-run the same
      // bounded normalization and image validation on the receiver side; a
      // snapshot must never become a trusted bypass merely because it came
      // from an extension-owned context.
      const normalizationTimeoutMs = remainingBudgetMs(deadline);
      if (normalizationTimeoutMs <= 0) return { status: "FAILED" };
      const normalized = await awaitWithinDeadline(
        readClipboardContent(
          document,
          { readSnapshot: async () => offscreenResult },
          receiverDiagnostics,
          {
            includeHtml: options.materializeHtml === true,
            timeoutMs: normalizationTimeoutMs,
          },
        ),
        deadline,
      );
      try { coordinatorDiagnostics?.record({ phase: "read_result", at: Date.now(), pageResult: pageResult.status, fallbackStarted: true, resultCode: normalized?.status ?? "FAILED", remainingBudgetMs: remainingBudgetMs(deadline) }); } catch { /* best effort */ }
      return normalized ?? { status: "FAILED" };
    },
  };
}
