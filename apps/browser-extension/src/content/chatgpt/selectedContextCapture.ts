export const MAX_SELECTED_CONTEXT_LENGTH = 50_000;

export type SelectedContextCaptureResult =
  | { ok: true; text: string }
  | {
      ok: false;
      code: "UNSUPPORTED_PAGE" | "EMPTY_SELECTION" | "SELECTION_TOO_LARGE";
    };

function isSupportedChatGptPage(document: Document): boolean {
  return document.location.hostname === "chatgpt.com";
}

export function captureSelectedContext(document: Document): SelectedContextCaptureResult {
  if (!isSupportedChatGptPage(document)) return { ok: false, code: "UNSUPPORTED_PAGE" };
  const selection = document.defaultView?.getSelection?.() ?? document.getSelection?.();
  const text = selection?.toString().replace(/\r\n?/g, "\n").trim() ?? "";
  if (!text) return { ok: false, code: "EMPTY_SELECTION" };
  if (text.length > MAX_SELECTED_CONTEXT_LENGTH) return { ok: false, code: "SELECTION_TOO_LARGE" };
  return { ok: true, text };
}
