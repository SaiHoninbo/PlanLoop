export interface RestoreControl {
  host: HTMLElement;
  button: HTMLButtonElement;
  destroy(): void;
}

const CONTROL_ATTRIBUTE = "data-planloop-companion-restore-control-v1";

export function createRestoreControl(document: Document, count: number, onRestore: () => void): RestoreControl | null {
  if (!document.body || document.querySelector(`[${CONTROL_ATTRIBUTE}]`)) return null;

  const host = document.createElement("section");
  host.hidden = true;
  host.dataset.planloopCompanionRestoreControlV1 = "true";
  host.dataset.planloopOwned = "restore-control";
  host.setAttribute("role", "status");
  host.setAttribute("aria-live", "polite");

  const copy = document.createElement("p");
  copy.textContent = `已折疊目前頁面載入的 ${count} 則較早訊息\n內容仍保留在目前對話中\n搜尋、列印或匯出完整內容前，請先恢復全部`;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "恢復全部";
  button.addEventListener("click", onRestore);
  host.append(copy, button);
  document.body.append(host);

  return { host, button, destroy: () => host.remove() };
}
