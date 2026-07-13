import floatingLogoIconUrl from "../../../assets/PlanLoop-Option-2-GPT-Web-256.png?inline";

export interface FloatingLogoPosition {
  left: number;
  top: number;
}

export interface FloatingLogoStorage {
  read(): Promise<FloatingLogoPosition | undefined>;
  write(position: FloatingLogoPosition): Promise<void>;
}

export interface FloatingLogoHandle {
  element: HTMLButtonElement;
  destroy(): void;
}

const LOGO_SELECTOR = "[data-planloop-floating-logo]";

function clampPosition(position: FloatingLogoPosition, width: number, height: number): FloatingLogoPosition {
  return {
    left: Math.max(4, Math.min(Math.max(4, window.innerWidth - width - 4), position.left)),
    top: Math.max(4, Math.min(Math.max(4, window.innerHeight - height - 4), position.top)),
  };
}

export function createFloatingLogo(
  document: Document,
  options: { onOpen: () => void; storage?: FloatingLogoStorage },
): FloatingLogoHandle | null {
  if (!document.body || document.querySelector(LOGO_SELECTOR)) return null;

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "";
  button.title = "開啟 PlanLoop 對話面板";
  button.setAttribute("aria-label", "開啟 PlanLoop 對話面板");
  button.dataset.planloopFloatingLogo = "true";
  button.dataset.planloopOwned = "floating-logo";
  button.className = "planloop-floating-logo";

  const icon = document.createElement("span");
  icon.className = "planloop-floating-logo__icon";
  icon.setAttribute("aria-hidden", "true");
  icon.style.backgroundImage = `url("${floatingLogoIconUrl}")`;
  button.append(icon);

  button.style.left = "auto";
  button.style.top = "auto";
  button.style.right = "18px";
  button.style.bottom = "140px";

  let dragging = false;
  let moved = false;
  let pointerId = -1;
  let offsetX = 0;
  let offsetY = 0;

  const applyPosition = (position: FloatingLogoPosition) => {
    const clamped = clampPosition(position, button.offsetWidth || 44, button.offsetHeight || 44);
    button.style.left = `${clamped.left}px`;
    button.style.top = `${clamped.top}px`;
    button.style.right = "auto";
    button.style.bottom = "auto";
  };

  const start = (event: PointerEvent) => {
    dragging = true;
    moved = false;
    pointerId = event.pointerId;
    const rect = button.getBoundingClientRect();
    offsetX = event.clientX - rect.left;
    offsetY = event.clientY - rect.top;
    button.setPointerCapture?.(event.pointerId);
  };

  const move = (event: PointerEvent) => {
    if (!dragging || event.pointerId !== pointerId) return;
    if (Math.abs(event.movementX) + Math.abs(event.movementY) > 2) moved = true;
    applyPosition({ left: event.clientX - offsetX, top: event.clientY - offsetY });
  };

  const end = () => {
    if (!dragging) return;
    dragging = false;
    pointerId = -1;
    if (moved) {
      const rect = button.getBoundingClientRect();
      void options.storage?.write({ left: rect.left, top: rect.top });
    }
  };

  const click = () => {
    if (!moved) options.onOpen();
    moved = false;
  };

  button.addEventListener("pointerdown", start);
  button.addEventListener("pointermove", move);
  button.addEventListener("pointerup", end);
  button.addEventListener("pointercancel", end);
  button.addEventListener("click", click);
  document.body.append(button);

  void options.storage?.read().then(position => {
    if (position) applyPosition(position);
  });

  return {
    element: button,
    destroy: () => button.remove(),
  };
}
