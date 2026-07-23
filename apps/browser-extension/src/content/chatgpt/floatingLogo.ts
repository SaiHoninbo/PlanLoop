import floatingLogoLogoUrl from "../../../assets/planloop-apple-logo-transparent.png?inline";
import floatingLogoIdleUrl from "../../../assets/planloop-apple-idle-particles-transparent.gif?inline";
import floatingLogoPressUrl from "../../../assets/planloop-apple-press-particles-transparent.gif?inline";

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
  setPanelOpen(open: boolean): void;
  destroy(): void;
}

const LOGO_SELECTOR = "[data-planloop-floating-logo]";
const LOGO_SIZE = 42;
const SAFE_MARGIN = 12;
const DRAG_THRESHOLD = 6;
const PRESS_FEEDBACK_MS = 800;

interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function viewportRect(view: Window): ViewportRect {
  const visualViewport = view.visualViewport;
  return {
    left: visualViewport?.offsetLeft ?? 0,
    top: visualViewport?.offsetTop ?? 0,
    width: visualViewport?.width ?? view.innerWidth,
    height: visualViewport?.height ?? view.innerHeight,
  };
}

function clampPosition(position: FloatingLogoPosition, width: number, height: number, view: Window): FloatingLogoPosition {
  const viewport = viewportRect(view);
  return {
    left: Math.max(viewport.left + SAFE_MARGIN, Math.min(
      viewport.left + Math.max(SAFE_MARGIN, viewport.width - width - SAFE_MARGIN),
      position.left,
    )),
    top: Math.max(viewport.top + SAFE_MARGIN, Math.min(
      viewport.top + Math.max(SAFE_MARGIN, viewport.height - height - SAFE_MARGIN),
      position.top,
    )),
  };
}

export function createFloatingLogo(
  document: Document,
  options: { onOpen: () => void; storage?: FloatingLogoStorage },
): FloatingLogoHandle | null {
  if (!document.body || document.querySelector(LOGO_SELECTOR)) return null;
  const view = document.defaultView;
  if (!view) return null;

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "";
  button.dataset.planloopFloatingLogo = "true";
  button.dataset.planloopOwned = "floating-logo";
  button.className = "planloop-floating-logo";
  button.title = "開啟 PlanLoop 對話面板";
  button.setAttribute("aria-label", "開啟 PlanLoop 對話面板");

  let dragging = false;
  let dragged = false;
  let suppressClick = false;
  let pointerId = -1;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let offsetX = 0;
  let offsetY = 0;
  let pressAssetTimer: number | undefined;
  let pressFeedbackTimer: number | undefined;

  const setPanelOpen = (open: boolean): void => {
    button.dataset.planloopPanelOpen = String(open);
  };

  const icon = document.createElement("span");
  icon.className = "planloop-floating-logo__icon";
  icon.setAttribute("aria-hidden", "true");
  const center = document.createElement("span");
  center.className = "planloop-floating-logo__center";
  center.setAttribute("aria-hidden", "true");
  const idleBackground = `url("${floatingLogoIdleUrl}")`;
  const pressBackground = `url("${floatingLogoPressUrl}")`;
  center.style.backgroundImage = `url("${floatingLogoLogoUrl}")`;
  icon.style.backgroundImage = idleBackground;
  button.append(icon, center);

  const clearPressFeedback = (): void => {
    if (pressAssetTimer !== undefined) {
      view.clearTimeout(pressAssetTimer);
      pressAssetTimer = undefined;
    }
    if (pressFeedbackTimer !== undefined) {
      view.clearTimeout(pressFeedbackTimer);
      pressFeedbackTimer = undefined;
    }
    delete button.dataset.planloopPressFeedback;
    icon.style.backgroundImage = idleBackground;
  };

  const beginPressFeedback = (): void => {
    clearPressFeedback();
    if (view.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    button.dataset.planloopPressFeedback = "true";
    icon.style.backgroundImage = "none";
    pressAssetTimer = view.setTimeout(() => {
      icon.style.backgroundImage = pressBackground;
      pressAssetTimer = undefined;
    }, 0);
    pressFeedbackTimer = view.setTimeout(clearPressFeedback, PRESS_FEEDBACK_MS);
  };

  button.style.left = "auto";
  button.style.top = "auto";
  button.style.right = "18px";
  button.style.bottom = "140px";

  const applyPosition = (position: FloatingLogoPosition): void => {
    const clamped = clampPosition(position, button.offsetWidth || LOGO_SIZE, button.offsetHeight || LOGO_SIZE, view);
    button.style.left = `${clamped.left}px`;
    button.style.top = `${clamped.top}px`;
    button.style.right = "auto";
    button.style.bottom = "auto";
  };

  const start = (event: PointerEvent): void => {
    dragging = true;
    dragged = false;
    pointerId = event.pointerId;
    pointerStartX = event.clientX;
    pointerStartY = event.clientY;
    const rect = button.getBoundingClientRect();
    offsetX = event.clientX - rect.left;
    offsetY = event.clientY - rect.top;
    button.setPointerCapture?.(event.pointerId);
    beginPressFeedback();
  };

  const move = (event: PointerEvent): void => {
    if (!dragging || event.pointerId !== pointerId) return;
    if (!dragged && Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY) >= DRAG_THRESHOLD) {
      dragged = true;
      clearPressFeedback();
    }
    if (dragged) applyPosition({ left: event.clientX - offsetX, top: event.clientY - offsetY });
  };

  const end = (): void => {
    if (!dragging) return;
    dragging = false;
    if (pointerId >= 0) button.releasePointerCapture?.(pointerId);
    pointerId = -1;
    suppressClick = dragged;
    if (dragged) {
      clearPressFeedback();
      const rect = button.getBoundingClientRect();
      void options.storage?.write({ left: rect.left, top: rect.top }).catch(() => undefined);
    }
    dragged = false;
  };

  const cancel = (): void => {
    clearPressFeedback();
    end();
  };

  const click = (): void => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    options.onOpen();
  };

  button.addEventListener("pointerdown", start);
  button.addEventListener("pointermove", move);
  button.addEventListener("pointerup", end);
  button.addEventListener("pointercancel", cancel);
  button.addEventListener("click", click);

  setPanelOpen(false);
  document.body.append(button);

  void options.storage?.read().then(position => {
    if (position) applyPosition(position);
  }).catch(() => undefined);

  return {
    element: button,
    setPanelOpen,
    destroy: () => {
      clearPressFeedback();
      if (pointerId >= 0) button.releasePointerCapture?.(pointerId);
      button.remove();
    },
  };
}
