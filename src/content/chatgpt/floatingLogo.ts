import floatingLogoIconUrl from "../../../assets/PlanLoop-Option-2-GPT-Web-256.png?inline";
import type { PanelDestination } from "../../shared/panelProtocol.js";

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
  setMenuOpen(open: boolean): void;
  setPanelOpen(open: boolean): void;
  destroy(): void;
}

const LOGO_SELECTOR = "[data-planloop-floating-logo]";
const MENU_ID = "planloop-floating-tool-menu";
const LOGO_SIZE = 68;
const SAFE_MARGIN = 12;
const DRAG_THRESHOLD = 6;
const MENU_WIDTH = 250;
const MENU_HEIGHT = 190;
const MENU_GAP = 12;

type MenuPlacement = "up-left" | "up-right" | "down-left" | "down-right";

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

function createMenuItem(
  document: Document,
  destination: PanelDestination,
  label: string,
  iconText: string,
): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "planloop-floating-tool-menu__item";
  item.dataset.destination = destination;
  item.setAttribute("role", "menuitem");
  item.setAttribute("aria-label", label);

  const circle = document.createElement("span");
  circle.className = "planloop-floating-tool-menu__circle";
  circle.setAttribute("aria-hidden", "true");
  circle.textContent = iconText;

  const text = document.createElement("span");
  text.className = "planloop-floating-tool-menu__label";
  text.textContent = label;
  item.append(circle, text);
  return item;
}

export function createFloatingLogo(
  document: Document,
  options: { onDestination: (destination: PanelDestination) => void; storage?: FloatingLogoStorage },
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
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-controls", MENU_ID);

  const menu = document.createElement("div");
  menu.id = MENU_ID;
  menu.className = "planloop-floating-tool-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "PlanLoop 工具盤");
  menu.hidden = true;
  menu.style.position = "fixed";
  menu.style.width = `${MENU_WIDTH}px`;
  menu.style.height = `${MENU_HEIGHT}px`;
  menu.style.boxSizing = "border-box";
  menu.style.zIndex = "2147483647";

  const menuItems = [
    createMenuItem(document, "quick_actions", "快速鈕", "↯"),
    createMenuItem(document, "overview", "側欄", "▣"),
    createMenuItem(document, "performance", "設定", "⚙"),
  ];
  menu.append(...menuItems);

  let menuOpen = false;
  let dragging = false;
  let dragged = false;
  let suppressClick = false;
  let pointerId = -1;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let offsetX = 0;
  let offsetY = 0;

  const setPanelOpen = (open: boolean): void => {
    button.dataset.planloopPanelOpen = String(open);
  };

  const setMenuOpen = (open: boolean): void => {
    menuOpen = open;
    menu.hidden = !open;
    menu.style.display = open ? "block" : "none";
    button.setAttribute("aria-expanded", String(open));
    const label = open ? "收合 PlanLoop 工具盤" : "展開 PlanLoop 工具盤";
    button.title = label;
    button.setAttribute("aria-label", label);
    if (open) {
      positionMenu();
      menuItems[0]?.focus();
    }
  };

  const icon = document.createElement("span");
  icon.className = "planloop-floating-logo__icon";
  icon.setAttribute("aria-hidden", "true");
  icon.style.backgroundImage = `url("${floatingLogoIconUrl}")`;
  button.append(icon);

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
    if (menuOpen) positionMenu();
  };

  const positionMenu = (): void => {
    if (!menuOpen) return;
    const viewport = viewportRect(view);
    const rect = button.getBoundingClientRect();
    const spaceAbove = rect.top - viewport.top;
    const spaceBelow = viewport.top + viewport.height - rect.bottom;
    const fitsAbove = spaceAbove >= MENU_HEIGHT + MENU_GAP + SAFE_MARGIN;
    const fitsBelow = spaceBelow >= MENU_HEIGHT + MENU_GAP + SAFE_MARGIN;
    const direction = fitsAbove || !fitsBelow && spaceAbove >= spaceBelow ? "up" : "down";
    const midpoint = viewport.left + viewport.width / 2;
    const horizontal = rect.left + rect.width / 2 < midpoint ? "left" : "right";
    const menuLeft = Math.max(
      viewport.left + SAFE_MARGIN,
      Math.min(viewport.left + viewport.width - MENU_WIDTH - SAFE_MARGIN, rect.left + rect.width / 2 - MENU_WIDTH / 2),
    );
    const menuTop = direction === "up"
      ? rect.top - MENU_HEIGHT - MENU_GAP
      : rect.bottom + MENU_GAP;
    menu.style.left = `${menuLeft}px`;
    menu.style.top = `${Math.max(viewport.top + SAFE_MARGIN, Math.min(viewport.top + viewport.height - MENU_HEIGHT - SAFE_MARGIN, menuTop))}px`;
    menu.dataset.placement = `${direction}-${horizontal}` as MenuPlacement;
  };

  const closeMenu = (restoreFocus: boolean): void => {
    if (!menuOpen) return;
    setMenuOpen(false);
    if (restoreFocus) button.focus();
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
  };

  const move = (event: PointerEvent): void => {
    if (!dragging || event.pointerId !== pointerId) return;
    if (!dragged && Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY) >= DRAG_THRESHOLD) {
      dragged = true;
      closeMenu(false);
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
      const rect = button.getBoundingClientRect();
      void options.storage?.write({ left: rect.left, top: rect.top });
    }
    dragged = false;
  };

  const click = (): void => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    setMenuOpen(!menuOpen);
  };

  const handleMenuKeydown = (event: KeyboardEvent): void => {
    const current = menuItems.indexOf(event.target as HTMLButtonElement);
    if (current < 0) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    const direction = event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
    if (direction) {
      event.preventDefault();
      menuItems[(current + direction + menuItems.length) % menuItems.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      menuItems[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      menuItems.at(-1)?.focus();
    }
  };

  const outsidePointerdown = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Node) || button.contains(target) || menu.contains(target)) return;
    closeMenu(false);
  };

  const reposition = (): void => positionMenu();

  button.addEventListener("pointerdown", start);
  button.addEventListener("pointermove", move);
  button.addEventListener("pointerup", end);
  button.addEventListener("pointercancel", end);
  button.addEventListener("click", click);
  menu.addEventListener("keydown", handleMenuKeydown);
  document.addEventListener("pointerdown", outsidePointerdown, true);
  view.addEventListener("resize", reposition);
  view.addEventListener("scroll", reposition, true);
  view.visualViewport?.addEventListener("resize", reposition);
  view.visualViewport?.addEventListener("scroll", reposition);
  for (const item of menuItems) {
    item.addEventListener("click", () => {
      const destination = item.dataset.destination as PanelDestination | undefined;
      closeMenu(true);
      if (destination) options.onDestination(destination);
    });
  }

  setPanelOpen(false);
  setMenuOpen(false);
  document.body.append(menu, button);

  void options.storage?.read().then(position => {
    if (position) applyPosition(position);
  });

  return {
    element: button,
    setMenuOpen,
    setPanelOpen,
    destroy: () => {
      closeMenu(false);
      if (pointerId >= 0) button.releasePointerCapture?.(pointerId);
      document.removeEventListener("pointerdown", outsidePointerdown, true);
      view.removeEventListener("resize", reposition);
      view.removeEventListener("scroll", reposition, true);
      view.visualViewport?.removeEventListener("resize", reposition);
      view.visualViewport?.removeEventListener("scroll", reposition);
      menu.remove();
      button.remove();
    },
  };
}
