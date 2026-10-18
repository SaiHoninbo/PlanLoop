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
 * Resolve exactly one visible ChatGPT composer and its associated native send
 * control. If ChatGPT changes this host contract or renders multiple candidate
 * composers/controls, callers receive null and must leave every editor alone.
 */
export function resolveChatGPTComposerIdentity(document: Document): ChatGPTComposerIdentity | null {
  const roots = [...document.querySelectorAll<HTMLFormElement>(CHATGPT_COMPOSER_ROOT_SELECTOR)]
    .filter(isVisibleHostNode);
  if (roots.length !== 1) return null;
  const root = roots[0];
  if (!root) return null;

  const editableNodes = [...root.querySelectorAll<HTMLElement>("textarea, [contenteditable='true']")]
    .filter(editor => editor.closest("form") === root)
    .filter(isVisibleHostNode);
  if (editableNodes.length !== 1) return null;
  const [editor] = editableNodes;
  if (!editor) return null;
  if (editor.matches("[contenteditable='true']") && editor.getAttribute("role") !== "textbox") return null;

  const sendButtons = [...document.querySelectorAll<HTMLButtonElement>(CHATGPT_NATIVE_SEND_SELECTOR)]
    .filter(button => belongsToComposerForm(button, root))
    .filter(isVisibleHostNode)
    .filter(button => !button.disabled && button.getAttribute("aria-disabled") !== "true")
    .filter(button => !button.closest("[data-planloop-owned], [data-planloop-quick-actions='true']"));
  // Ambiguous send controls do not invalidate the composer identity itself:
  // fill actions and toolbar placement remain safe, while send resolution
  // fails closed because no unique host button is returned.
  return { root, editor, sendButton: sendButtons.length === 1 ? sendButtons[0] ?? null : null };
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
