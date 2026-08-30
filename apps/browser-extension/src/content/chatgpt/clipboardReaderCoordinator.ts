import {
  DEFAULT_CLIPBOARD_READ_TIMEOUT_MS,
  readClipboardContent,
  type ClipboardReader,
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
  } = {},
): ClipboardReader {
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
        if (typeof offscreenReader.readSnapshot !== "function") return { status: "FAILED" };
        const deadline = Date.now() + Math.max(1, options.timeoutMs ?? DEFAULT_CLIPBOARD_READ_TIMEOUT_MS);
        if (remainingBudgetMs(deadline) <= 0) return { status: "FAILED" };
        const result = await awaitWithinDeadline(offscreenReader.readSnapshot(), deadline);
        return result ?? { status: "FAILED" };
      },
    };
  }

  return {
    readSnapshot: async (): Promise<ClipboardReadResult> => {
      const deadline = Date.now() + Math.max(1, options.timeoutMs ?? DEFAULT_CLIPBOARD_READ_TIMEOUT_MS);
      const pageTimeoutMs = remainingBudgetMs(deadline);
      if (pageTimeoutMs <= 0) return { status: "FAILED" };
      const pageResult = await awaitWithinDeadline(
        readClipboardContent(document, pageClipboard, undefined, {
          includeHtml: options.materializeHtml === true,
          timeoutMs: pageTimeoutMs,
        }),
        deadline,
      );
      if (!pageResult) return { status: "FAILED" };
      const shouldUseOffscreen = (pageResult.status === "EMPTY"
        && options.allowOffscreenOnPageEmpty !== false)
        || (pageResult.status === "DENIED" && options.allowOffscreenOnPageDenied === true)
        || (pageResult.status === "UNSUPPORTED"
          && pageResult.reason === "IMAGE"
          && options.allowOffscreenOnPageUnsupportedImage === true);
      if (!shouldUseOffscreen) return pageResult;
      if (typeof offscreenReader.readSnapshot !== "function") return pageResult;
      if (remainingBudgetMs(deadline) <= 0) return pageResult;
      const offscreenResult = await awaitWithinDeadline(offscreenReader.readSnapshot(), deadline);
      if (!offscreenResult) return pageResult;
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
          undefined,
          {
            includeHtml: options.materializeHtml === true,
            timeoutMs: normalizationTimeoutMs,
          },
        ),
        deadline,
      );
      return normalized ?? { status: "FAILED" };
    },
  };
}
