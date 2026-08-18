import { readClipboardContent, type ClipboardReader, type ClipboardReadResult } from "./clipboardPayload.js";

/**
 * Coordinates the two browser clipboard contexts without changing the host
 * transaction contract. The focused ChatGPT document remains the first
 * reader so ordinary text keeps its transient activation behavior. Chromium
 * can expose an image-less/empty snapshot to a content script while exposing
 * the same user clipboard through the extension-owned CLIPBOARD offscreen
 * context; only that explicit EMPTY result is handed to the bridge.
 *
 * EMPTY is the one deliberate two-context exception: the page reader has
 * already returned an empty snapshot, then the bounded offscreen reader gets
 * one chance to resolve an image that the page context hid. Valid results,
 * DENIED, UNSUPPORTED, and FAILED never trigger a second acquisition; all
 * failures remain fail-closed.
 */
export function createClipboardReaderForActivation(
  document: Document,
  pageClipboard: ClipboardReader | undefined,
  offscreenReader: ClipboardReader,
): ClipboardReader {
  if (!pageClipboard || (typeof pageClipboard.read !== "function" && typeof pageClipboard.readText !== "function")) {
    return offscreenReader;
  }

  return {
    readSnapshot: async (): Promise<ClipboardReadResult> => {
      const pageResult = await readClipboardContent(document, pageClipboard);
      if (pageResult.status !== "EMPTY") return pageResult;
      const offscreenResult = await offscreenReader.readSnapshot?.();
      return offscreenResult ?? pageResult;
    },
  };
}
