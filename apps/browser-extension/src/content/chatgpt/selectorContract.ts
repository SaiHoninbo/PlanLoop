import type { SelectorHealth } from "../../shared/chatgptTypes.js";

/**
 * ChatGPT's main composer is identified by its host-owned form, not by the
 * editor tag alone. Writing Blocks, historical message editors, and side
 * panels can all contain contenteditables.
 */
export const CHATGPT_COMPOSER_ROOT_SELECTOR = "main form[data-chatgpt-composer]";
export const CHATGPT_COMPOSER_EDITOR_SELECTOR = [
  `${CHATGPT_COMPOSER_ROOT_SELECTOR} textarea`,
  `${CHATGPT_COMPOSER_ROOT_SELECTOR} [role='textbox'][contenteditable='true']`,
].join(",");
export const CHATGPT_NATIVE_SEND_SELECTOR = [
  "button[data-testid='send-button']",
  "button[type='submit']",
  "button[aria-label='Send' i]",
  "button[aria-label='Send message' i]",
  "button[aria-label='傳送']",
  "button[aria-label='傳送訊息']",
  "button[aria-label='送出']",
  "button[aria-label='送出訊息']",
  "button[title='Send' i]",
  "button[title='傳送']",
  "button[title='送出']",
].join(",");

export interface ChatGPTComposerIdentity {
  root: HTMLFormElement;
  editor: HTMLElement;
  /** Absent while the host composer is empty; ambiguous native controls fail closed. */
  sendButton: HTMLButtonElement | null;
}

export type ChatGPTComposerIdentityStatus =
  | "INVALID_COMPOSER"
  | "COMPOSER_REPLACED"
  | "BUTTON_NOT_FOUND"
  | "BUTTON_AMBIGUOUS"
  | "BUTTON_DISABLED"
  | "BUTTON_NOT_VISIBLE"
  | "BUTTON_OWNERSHIP_MISMATCH"
  | "READY";

export interface ChatGPTComposerIdentityInspection {
  status: ChatGPTComposerIdentityStatus;
  identity: ChatGPTComposerIdentity | null;
}

const excludedComposerSurfaceSelector = [
  "[data-message-author-role]",
  "aside",
  "[role='dialog']",
  "[aria-modal='true']",
].join(",");

function isVisibleHostNode(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest(excludedComposerSurfaceSelector)) return false;
  const view = element.ownerDocument.defaultView;
  if (view) {
    for (let current: HTMLElement | null = element; current; current = current.parentElement) {
      if (current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") return false;
      const style = view.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.contentVisibility === "hidden") return false;
      // ChatGPT's thread composer sits inside a pointer-events:none overlay
      // wrapper whose actual form/editor descendants opt back into pointer
      // handling. Only reject a candidate whose own computed style is none.
      if (current === element && style.pointerEvents === "none") return false;
    }
  }
  const rects = typeof element.getClientRects === "function" ? [...element.getClientRects()] : [];
  return rects.length === 0 || rects.some(rect => rect.width > 0 && rect.height > 0);
}

function belongsToComposerForm(button: HTMLButtonElement, root: HTMLFormElement): boolean {
  if (root.contains(button) || button.form === root) return true;
  const rootId = root.getAttribute("id");
  return Boolean(rootId && button.getAttribute("form") === rootId);
}

/**
 * Diagnose the current ChatGPT composer and its associated native send
 * control. The status is observational; callers must still validate the live
 * target immediately before any host mutation.
 */
export function inspectChatGPTComposerIdentity(
  document: Document,
  expectedComposer?: HTMLElement,
): ChatGPTComposerIdentityInspection {
  const roots = [...document.querySelectorAll<HTMLFormElement>(CHATGPT_COMPOSER_ROOT_SELECTOR)]
    .filter(isVisibleHostNode);
  if (roots.length !== 1) return { status: "INVALID_COMPOSER", identity: null };
  const root = roots[0];
  if (!root) return { status: "INVALID_COMPOSER", identity: null };

  const editableNodes = [...root.querySelectorAll<HTMLElement>("textarea, [contenteditable='true']")]
    .filter(editor => editor.closest("form") === root)
    .filter(isVisibleHostNode);
  if (editableNodes.length !== 1) return { status: "INVALID_COMPOSER", identity: null };
  const [editor] = editableNodes;
  if (!editor) return { status: "INVALID_COMPOSER", identity: null };
  if (editor.matches("[contenteditable='true']") && editor.getAttribute("role") !== "textbox") {
    return { status: "INVALID_COMPOSER", identity: null };
  }

  if (expectedComposer && editor !== expectedComposer) {
    return {
      status: "COMPOSER_REPLACED",
      identity: { root, editor, sendButton: null },
    };
  }

  const selectorMatches = [...document.querySelectorAll<HTMLButtonElement>(CHATGPT_NATIVE_SEND_SELECTOR)];
  if (selectorMatches.length === 0) {
    return { status: "BUTTON_NOT_FOUND", identity: { root, editor, sendButton: null } };
  }
  const ownedButtons = selectorMatches.filter(button => belongsToComposerForm(button, root));
  if (ownedButtons.length === 0) {
    return { status: "BUTTON_OWNERSHIP_MISMATCH", identity: { root, editor, sendButton: null } };
  }
  const hostButtons = ownedButtons
    .filter(button => !button.closest("[data-planloop-owned], [data-planloop-quick-actions='true']"));
  const visibleButtons = hostButtons.filter(isVisibleHostNode);
  if (visibleButtons.length === 0) {
    return { status: "BUTTON_NOT_VISIBLE", identity: { root, editor, sendButton: null } };
  }
  const enabledButtons = visibleButtons
    .filter(button => !button.disabled && button.getAttribute("aria-disabled") !== "true");
  if (enabledButtons.length === 0) {
    return { status: "BUTTON_DISABLED", identity: { root, editor, sendButton: null } };
  }
  if (enabledButtons.length > 1) {
    return { status: "BUTTON_AMBIGUOUS", identity: { root, editor, sendButton: null } };
  }
  // Ambiguous send controls do not invalidate the composer identity itself:
  // fill actions and toolbar placement remain safe, while send resolution
  // fails closed because no unique host button is returned.
  const sendButton = enabledButtons[0] ?? null;
  return {
    status: "READY",
    identity: { root, editor, sendButton },
  };
}

/**
 * Resolve exactly one visible ChatGPT composer and its associated native send
 * control. If ChatGPT changes this host contract or renders multiple candidate
 * composers/controls, callers receive null and must leave every editor alone.
 */
export function resolveChatGPTComposerIdentity(document: Document): ChatGPTComposerIdentity | null {
  return inspectChatGPTComposerIdentity(document).identity;
}

export const SELECTORS = {
  conversationRoot: "main",
  message: "[data-message-author-role]",
  composer: CHATGPT_COMPOSER_EDITOR_SELECTOR,
} as const;

function topLevelConversationMessages(root: HTMLElement): HTMLElement[] {
  const auxiliarySurfaceSelector = [
    "aside",
    "[role='dialog']",
    "[aria-modal='true']",
    "[aria-label*='activity' i]",
    "[aria-label*='活動']",
    "[aria-label*='thinking' i]",
    "[aria-label*='思考']",
    "[data-testid*='activity' i]",
    "[data-testid*='thinking' i]",
    "[class*='activity' i]",
    "[class*='thinking' i]",
  ].join(",");
  return [...root.querySelectorAll<HTMLElement>(SELECTORS.message)].filter(
    (message) => !message.parentElement?.closest(SELECTORS.message)
      && !message.closest(auxiliarySurfaceSelector),
  );
}
export function inspectSelectorHealth(document:Document):{health:SelectorHealth;root:HTMLElement|null;messages:HTMLElement[]}{const root=document.querySelector<HTMLElement>(SELECTORS.conversationRoot);if(!root)return{health:"UNHEALTHY",root:null,messages:[]};const messages=topLevelConversationMessages(root);if(messages.some(message=>!message.dataset.messageAuthorRole))return{health:"UNHEALTHY",root,messages:[]};return{health:"HEALTHY",root,messages};}
export function verifiedConversationRoute(pathname:string):string|null{const match=/^(?:\/g\/[A-Za-z0-9_-]+)?\/c\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);return match?.[1]||null;}
