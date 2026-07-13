import type { SelectorHealth } from "../../shared/chatgptTypes.js";
export const SELECTORS={conversationRoot:"main",message:"[data-message-author-role]",composer:"textarea, [contenteditable='true'][data-lexical-editor='true']"} as const;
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
