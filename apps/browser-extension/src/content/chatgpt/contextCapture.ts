import { SELECTORS } from "./selectorContract.js";
import { inspectSelectorHealth } from "./selectorContract.js";
import { buildMessageIndex } from "./messageIndex.js";

export type ContextCapturePhase = "IDLE" | "PREVIEW" | "CONFIRMED";

export interface ContextCaptureSnapshot {
  phase: ContextCapturePhase;
  previewText: string | null;
  confirmedRedactedText: string | null;
  rawSelectionRetained: boolean;
}

export interface ContextCaptureController {
  openFromSelection(selection: Selection | null): boolean;
  confirm(redactedText?: string): boolean;
  cancel(): void;
  clear(): void;
  routeChanged(): void;
  snapshot(): ContextCaptureSnapshot;
  destroy(): void;
}

const CAPTURE_ATTRIBUTE = "data-planloop-companion-context-capture-v1";
const PREVIEW_ATTRIBUTE = "data-planloop-companion-context-capture-preview";
const CONFIRM_ATTRIBUTE = "data-planloop-companion-context-capture-confirm";
const CANCEL_ATTRIBUTE = "data-planloop-companion-context-capture-cancel";
const CLEAR_ATTRIBUTE = "data-planloop-companion-context-capture-clear";

function elementFromNode(node: Node): Element | null {
  if (node.nodeType === node.ELEMENT_NODE) return node as Element;
  return node.parentElement;
}

function isComposerNode(node: Node): boolean {
  return Boolean(elementFromNode(node)?.closest(SELECTORS.composer));
}

function messageForNode(node: Node): HTMLElement | null {
  return elementFromNode(node)?.closest<HTMLElement>(SELECTORS.message) ?? null;
}

function selectedText(document: Document, selection: Selection | null): string | null {
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;

  const range = selection.getRangeAt(0);
  const health = inspectSelectorHealth(document);
  if (health.health !== "HEALTHY" || !health.root) return null;
  const index = buildMessageIndex(health.messages);
  if (!index.ok) return null;
  const startMessage = messageForNode(range.startContainer);
  const endMessage = messageForNode(range.endContainer);
  if (!startMessage || startMessage !== endMessage) return null;
  if (!index.messages.some(message => message.element === startMessage)) return null;
  if (isComposerNode(range.startContainer) || isComposerNode(range.endContainer)) return null;

  const conversationRoot = startMessage.closest<HTMLElement>(SELECTORS.conversationRoot);
  if (!conversationRoot || !conversationRoot.contains(range.startContainer) || !conversationRoot.contains(range.endContainer)) {
    return null;
  }
  if (!startMessage.contains(range.startContainer) || !startMessage.contains(range.endContainer)) return null;

  const text = selection.toString();
  return text.trim().length > 0 ? text : null;
}

function previousFocusableElement(document: Document): HTMLElement | null {
  const active = document.activeElement;
  return active && typeof (active as HTMLElement).focus === "function" ? active as HTMLElement : null;
}

export function createContextCaptureController(document: Document): ContextCaptureController {
  const window = document.defaultView;
  let phase: ContextCapturePhase = "IDLE";
  let draftText: string | null = null;
  let sourceSelectionText: string | null = null;
  let confirmedRedactedText: string | null = null;
  let dialog: HTMLDialogElement | null = null;
  let focusBeforePreview: HTMLElement | null = null;
  let destroyed = false;

  const clearNativeSelection = (): void => {
    window?.getSelection()?.removeAllRanges();
  };

  const closeDialog = (): void => {
    const activeDialog = dialog;
    dialog = null;
    if (activeDialog) {
      if (activeDialog.open && typeof activeDialog.close === "function") {
        try {
          activeDialog.close();
        } catch {
          activeDialog.open = false;
        }
      } else {
        activeDialog.open = false;
      }
      activeDialog.remove();
    }
    const previous = focusBeforePreview;
    focusBeforePreview = null;
    if (previous?.isConnected) previous.focus();
  };

  const clear = (): void => {
    clearNativeSelection();
    closeDialog();
    phase = "IDLE";
    draftText = null;
    sourceSelectionText = null;
    confirmedRedactedText = null;
  };

  const cancel = (): void => {
    clear();
  };

  const confirm = (redactedText?: string): boolean => {
    if (phase !== "PREVIEW") return false;
    const value = (redactedText ?? draftText ?? "");
    if (value.length === 0) return false;
    confirmedRedactedText = value;
    sourceSelectionText = null;
    draftText = null;
    phase = "CONFIRMED";
    clearNativeSelection();
    closeDialog();
    return true;
  };

  const renderPreview = (): HTMLDialogElement => {
    const previewDialog = document.createElement("dialog");
    previewDialog.setAttribute(CAPTURE_ATTRIBUTE, "true");
    previewDialog.setAttribute("role", "dialog");
    previewDialog.setAttribute("aria-modal", "true");
    previewDialog.setAttribute("aria-labelledby", "planloop-context-capture-title");

    const title = document.createElement("h2");
    title.id = "planloop-context-capture-title";
    title.textContent = "確認要保留的內容";

    const description = document.createElement("p");
    description.textContent = "請檢查並手動移除不需要的內容；確認後只會保留目前編輯後的記憶體值。";

    const preview = document.createElement("textarea");
    preview.setAttribute(PREVIEW_ATTRIBUTE, "true");
    preview.setAttribute("aria-label", "可編輯的內容預覽");
    preview.rows = 8;
    preview.value = draftText ?? "";
    preview.addEventListener("input", () => {
      draftText = preview.value;
    });

    const actions = document.createElement("div");
    actions.dataset.planloopCompanionContextCaptureActions = "true";

    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.setAttribute(CONFIRM_ATTRIBUTE, "true");
    confirmButton.textContent = "確認";
    confirmButton.addEventListener("click", () => confirm(preview.value));

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.setAttribute(CANCEL_ATTRIBUTE, "true");
    cancelButton.textContent = "取消";
    cancelButton.addEventListener("click", cancel);

    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.setAttribute(CLEAR_ATTRIBUTE, "true");
    clearButton.textContent = "清除";
    clearButton.addEventListener("click", clear);

    actions.append(confirmButton, cancelButton, clearButton);
    previewDialog.append(title, description, preview, actions);
    previewDialog.addEventListener("cancel", event => {
      event.preventDefault();
      cancel();
    });
    previewDialog.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      }
    });
    return previewDialog;
  };

  const openFromSelection = (selection: Selection | null): boolean => {
    if (destroyed || phase !== "IDLE" || !document.body) return false;
    const text = selectedText(document, selection);
    if (!text) return false;

    focusBeforePreview = previousFocusableElement(document);
    sourceSelectionText = text;
    draftText = text;
    confirmedRedactedText = null;
    phase = "PREVIEW";
    dialog = renderPreview();
    document.body.append(dialog);
    if (typeof dialog.showModal === "function") {
      try {
        dialog.showModal();
      } catch {
        dialog.open = true;
      }
    } else {
      dialog.open = true;
    }
    const preview = dialog.querySelector<HTMLTextAreaElement>(`[${PREVIEW_ATTRIBUTE}]`);
    preview?.focus();
    return true;
  };

  const snapshot = (): ContextCaptureSnapshot => ({
    phase,
    previewText: phase === "PREVIEW" ? draftText : null,
    confirmedRedactedText: phase === "CONFIRMED" ? confirmedRedactedText : null,
    rawSelectionRetained: sourceSelectionText !== null,
  });

  const onSelectionAttempt = (): void => {
    if (phase === "IDLE") openFromSelection(window?.getSelection() ?? null);
  };
  const onEscape = (event: KeyboardEvent): void => {
    if (phase !== "PREVIEW" || event.key !== "Escape") return;
    event.preventDefault();
    cancel();
  };
  const onRouteChange = (): void => clear();
  const onPageHide = (): void => clear();
  const history = window?.history;
  const originalPushState = history?.pushState;
  const originalReplaceState = history?.replaceState;
  const patchedPushState = originalPushState
    ? function(this: History, ...args: Parameters<History["pushState"]>): void {
        originalPushState.apply(this, args);
        onRouteChange();
      }
    : null;
  const patchedReplaceState = originalReplaceState
    ? function(this: History, ...args: Parameters<History["replaceState"]>): void {
        originalReplaceState.apply(this, args);
        onRouteChange();
      }
    : null;
  if (history && patchedPushState) history.pushState = patchedPushState;
  if (history && patchedReplaceState) history.replaceState = patchedReplaceState;

  document.addEventListener("mouseup", onSelectionAttempt);
  document.addEventListener("keyup", onSelectionAttempt);
  document.addEventListener("keydown", onEscape);
  window?.addEventListener("popstate", onRouteChange);
  window?.addEventListener("hashchange", onRouteChange);
  window?.addEventListener("pagehide", onPageHide);

  return {
    openFromSelection,
    confirm,
    cancel,
    clear,
    routeChanged: onRouteChange,
    snapshot,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      document.removeEventListener("mouseup", onSelectionAttempt);
      document.removeEventListener("keyup", onSelectionAttempt);
      document.removeEventListener("keydown", onEscape);
      window?.removeEventListener("popstate", onRouteChange);
      window?.removeEventListener("hashchange", onRouteChange);
      window?.removeEventListener("pagehide", onPageHide);
      if (history && originalPushState && history.pushState === patchedPushState) history.pushState = originalPushState;
      if (history && originalReplaceState && history.replaceState === patchedReplaceState) history.replaceState = originalReplaceState;
      clear();
    },
  };
}
