export interface RestoreControl {
  host: HTMLElement;
  button: HTMLButtonElement;
  confirmationButton: HTMLButtonElement;
  updateCollapsedCount(count: number): void;
  destroy(): void;
}

const CONTROL_ATTRIBUTE = "data-planloop-companion-restore-control-v1";
const COUNT_ATTRIBUTE = "data-planloop-collapsed-count";

function setInlineSurfaceStyles(host: HTMLElement): void {
  host.style.position = "fixed";
  host.style.right = "16px";
  host.style.bottom = "16px";
  host.style.zIndex = "2147483647";
  host.style.display = "block";
  host.style.maxWidth = "min(360px, calc(100vw - 32px))";
  host.style.padding = "12px";
  host.style.border = "1px solid CanvasText";
  host.style.borderRadius = "10px";
  host.style.background = "Canvas";
  host.style.color = "CanvasText";
  host.style.font = "14px system-ui, sans-serif";
}

function createConfirmation(
  document: Document,
  onConfirm: () => void,
  onCancel: () => void,
): { dialog: HTMLElement; focusInitial: () => void } {
  const dialog = document.createElement("div");
  const titleId = "planloop-restore-confirm-title";
  const descriptionId = "planloop-restore-confirm-description";
  dialog.dataset.planloopOwned = "restore-confirmation";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", titleId);
  dialog.setAttribute("aria-describedby", descriptionId);
  dialog.style.position = "fixed";
  dialog.style.inset = "0";
  dialog.style.zIndex = "2147483647";
  dialog.style.display = "grid";
  dialog.style.placeItems = "center";
  dialog.style.padding = "20px";
  dialog.style.background = "rgb(0 0 0 / 28%)";

  const card = document.createElement("section");
  card.style.maxWidth = "min(420px, 100%)";
  card.style.padding = "18px";
  card.style.border = "1px solid CanvasText";
  card.style.borderRadius = "14px";
  card.style.background = "Canvas";
  card.style.color = "CanvasText";
  card.style.font = "14px system-ui, sans-serif";
  const title = document.createElement("h2");
  title.id = titleId;
  title.textContent = "恢復全部折疊訊息？";
  title.style.margin = "0 0 8px";
  const description = document.createElement("p");
  description.id = descriptionId;
  description.textContent = "這會讓目前已折疊的訊息重新顯示，但不會刪除或修改對話內容。";
  description.style.margin = "0 0 14px";
  description.style.lineHeight = "1.5";
  const actions = document.createElement("div");
  actions.style.display = "flex";
  actions.style.justifyContent = "flex-end";
  actions.style.gap = "8px";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "取消";
  cancel.dataset.planloopRestoreCancel = "true";
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.textContent = "恢復全部";
  confirm.dataset.planloopRestoreConfirm = "true";
  actions.append(cancel, confirm);
  card.append(title, description, actions);
  dialog.append(card);
  document.body.append(dialog);

  const focusable = () => [cancel, confirm].filter(button => !button.disabled);
  const focusInitial = () => cancel.focus();
  const closeCancel = () => { dialog.remove(); onCancel(); };
  cancel.addEventListener("click", closeCancel);
  confirm.addEventListener("click", () => { dialog.remove(); onConfirm(); });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeCancel();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = focusable();
    const current = controls.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.shiftKey
      ? (current <= 0 ? controls.length - 1 : current - 1)
      : (current === controls.length - 1 ? 0 : current + 1);
    event.preventDefault();
    controls[next]?.focus();
  });
  return { dialog, focusInitial };
}

export function createRestoreControl(document: Document, count: number, onRestore: () => void): RestoreControl | null {
  if (!document.body || document.querySelector(`[${CONTROL_ATTRIBUTE}]`)) return null;

  const host = document.createElement("section");
  host.dataset.planloopCompanionRestoreControlV1 = "true";
  host.dataset.planloopOwned = "restore-control";
  host.setAttribute("role", "status");
  host.setAttribute("aria-live", "polite");
  setInlineSurfaceStyles(host);

  const copy = document.createElement("p");
  copy.style.margin = "0 0 8px";
  copy.style.whiteSpace = "pre-line";
  const countNode = document.createElement("span");
  countNode.dataset.planloopCollapsedCount = "true";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "恢復全部";
  button.setAttribute("aria-label", "恢復全部");
  button.style.padding = "6px 10px";
  button.style.border = "1px solid CanvasText";
  button.style.borderRadius = "6px";
  button.style.background = "ButtonFace";
  button.style.color = "ButtonText";
  button.style.cursor = "pointer";
  const confirmationButton = document.createElement("button");
  confirmationButton.type = "button";
  confirmationButton.textContent = "檢視後恢復";
  confirmationButton.setAttribute("aria-label", "開啟恢復確認");
  confirmationButton.style.padding = "6px 10px";
  confirmationButton.style.border = "1px solid CanvasText";
  confirmationButton.style.borderRadius = "6px";
  confirmationButton.style.background = "ButtonFace";
  confirmationButton.style.color = "ButtonText";
  confirmationButton.style.cursor = "pointer";
  const actions = document.createElement("div");
  actions.style.display = "flex";
  actions.style.flexWrap = "wrap";
  actions.style.gap = "8px";
  copy.append("已折疊目前頁面載入的 ", countNode, " 則較早訊息\n內容仍保留在目前對話中\n搜尋、列印或匯出完整內容前，請先恢復全部");
  actions.append(button, confirmationButton);
  host.append(copy, actions);
  host.dataset.planloopCollapsedCount = String(Math.max(0, count));
  countNode.textContent = String(Math.max(0, count));
  document.body.append(host);

  let confirmation: HTMLElement | null = null;
  let lastFocused: HTMLElement | null = null;
  const openConfirmation = (): void => {
    if (confirmation) return;
    lastFocused = document.activeElement?.nodeType === 1 ? document.activeElement as HTMLElement : null;
    const next = createConfirmation(document, onRestore, () => {
      confirmation = null;
      lastFocused?.focus();
    });
    confirmation = next.dialog;
    next.focusInitial();
  };
  button.addEventListener("click", onRestore);
  confirmationButton.addEventListener("click", openConfirmation);

  return {
    host,
    button,
    confirmationButton,
    updateCollapsedCount(nextCount) {
      const safeCount = Math.max(0, nextCount);
      host.dataset.planloopCollapsedCount = String(safeCount);
      countNode.textContent = String(safeCount);
    },
    destroy() {
      confirmation?.remove();
      confirmation = null;
      host.remove();
    },
  };
}

export function updateRestoreControlCount(document: Document, count: number): void {
  for (const host of document.querySelectorAll<HTMLElement>(`[${CONTROL_ATTRIBUTE}]`)) {
    const countNode = host.querySelector<HTMLElement>(`[${COUNT_ATTRIBUTE}]`);
    const safeCount = Math.max(0, count);
    host.dataset.planloopCollapsedCount = String(safeCount);
    if (countNode) countNode.textContent = String(safeCount);
  }
}
