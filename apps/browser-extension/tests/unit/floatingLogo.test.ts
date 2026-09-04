import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createFloatingLogo } from "../../src/content/chatgpt/floatingLogo.js";

describe("floating logo direct Side Panel entry", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    vi.useRealTimers();
    dom?.window.close();
    dom = undefined;
  });

  it("opens directly and does not create a radial menu", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const onOpen = vi.fn();
    const handle = createFloatingLogo(dom.window.document, { onOpen });
    expect(handle).not.toBeNull();

    const button = handle!.element;
    expect(button.querySelector(".planloop-floating-logo__center")).not.toBeNull();
    expect(button.querySelector(".planloop-floating-logo__icon")).not.toBeNull();
    expect(button.dataset.planloopPanelOpen).toBe("false");
    expect(button.title).toBe("開啟 PlanLoop 對話面板");
    expect(button.getAttribute("aria-label")).toBe("開啟 PlanLoop 對話面板");
    expect(button.getAttribute("aria-haspopup")).toBeNull();
    expect(button.getAttribute("aria-controls")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBeNull();
    expect(dom.window.document.querySelector("[role='menu']")).toBeNull();
    expect(dom.window.document.querySelector("[role='menuitem']")).toBeNull();

    button.click();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(dom.window.document.querySelector("#planloop-floating-tool-menu")).toBeNull();
  });

  it("keeps panel halo state separate from the direct-open label", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const handle = createFloatingLogo(dom.window.document, { onOpen: vi.fn() });
    const button = handle!.element;

    handle!.setPanelOpen(true);
    expect(button.dataset.planloopPanelOpen).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("開啟 PlanLoop 對話面板");

    handle!.setPanelOpen(false);
    expect(button.dataset.planloopPanelOpen).toBe("false");
    expect(button.title).toBe("開啟 PlanLoop 對話面板");
  });

  it("shows a collapsed-count badge and passes the current count to the menu owner", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const onMenu = vi.fn(({ menu }: { menu: HTMLElement; collapsedCount: number }) => {
      const restore = dom!.window.document.createElement("button");
      restore.type = "button";
      restore.textContent = "恢復全部";
      menu.append(restore);
    });
    const handle = createFloatingLogo(dom.window.document, { onOpen: vi.fn(), onMenu });
    const button = handle!.element;
    const badge = button.querySelector<HTMLElement>('[data-planloop-collapsed-count="true"]')!;

    expect(badge.hidden).toBe(true);
    handle!.setCollapsedCount(206);
    expect(button.dataset.planloopCollapsedCount).toBe("206");
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("206");
    button.click();
    expect(onMenu).toHaveBeenCalledWith(expect.objectContaining({ collapsedCount: 206 }));
    expect(dom.window.document.querySelector("[role='menu'] button")?.textContent).toBe("恢復全部");

    handle!.setCollapsedCount(0);
    expect(badge.hidden).toBe(true);
    handle!.closeMenu();
    expect(dom.window.document.querySelector("[role='menu']")).toBeNull();
  });

  it("uses cumulative pointer distance and suppresses the post-drag open", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const onOpen = vi.fn();
    const write = vi.fn(async () => undefined);
    const handle = createFloatingLogo(dom.window.document, {
      onOpen,
      storage: { read: async () => undefined, write },
    });
    const button = handle!.element;

    const pointer = (type: string, clientX: number, clientY: number): PointerEvent => {
      const event = new dom!.window.Event(type, { bubbles: true }) as PointerEvent;
      Object.defineProperties(event, {
        pointerId: { value: 7 },
        clientX: { value: clientX },
        clientY: { value: clientY },
      });
      return event;
    };
    button.dispatchEvent(pointer("pointerdown", 10, 10));
    button.dispatchEvent(pointer("pointermove", 13, 13));
    button.dispatchEvent(pointer("pointermove", 15, 15));
    button.dispatchEvent(pointer("pointerup", 15, 15));
    button.click();

    expect(onOpen).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
  });

  it("starts click-only press feedback and restores the idle asset after playback", () => {
    vi.useFakeTimers();
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const handle = createFloatingLogo(dom.window.document, { onOpen: vi.fn() });
    const button = handle!.element;
    const icon = button.querySelector(".planloop-floating-logo__icon") as HTMLElement;
    const idleAsset = icon.style.backgroundImage;
    const pointer = new dom.window.Event("pointerdown", { bubbles: true });
    Object.defineProperty(pointer, "pointerId", { value: 7 });
    Object.defineProperty(pointer, "clientX", { value: 10 });
    Object.defineProperty(pointer, "clientY", { value: 10 });

    button.dispatchEvent(pointer);

    expect(button.dataset.planloopPressFeedback).toBe("true");
    expect(icon.style.backgroundImage).not.toBe(idleAsset);

    vi.advanceTimersByTime(900);

    expect(button.dataset.planloopPressFeedback).toBeUndefined();
    expect(icon.style.backgroundImage).toBe(idleAsset);
  });

  it("cancels press feedback when the pointer becomes a drag", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const handle = createFloatingLogo(dom.window.document, { onOpen: vi.fn() });
    const button = handle!.element;
    const icon = button.querySelector(".planloop-floating-logo__icon") as HTMLElement;
    const idleAsset = icon.style.backgroundImage;
    const pointer = (type: string, clientX: number, clientY: number): PointerEvent => {
      const event = new dom!.window.Event(type, { bubbles: true }) as PointerEvent;
      Object.defineProperties(event, {
        pointerId: { value: 7 },
        clientX: { value: clientX },
        clientY: { value: clientY },
      });
      return event;
    };

    button.dispatchEvent(pointer("pointerdown", 10, 10));
    expect(button.dataset.planloopPressFeedback).toBe("true");
    button.dispatchEvent(pointer("pointermove", 30, 30));

    expect(button.dataset.planloopPressFeedback).toBeUndefined();
    expect(icon.style.backgroundImage).toBe(idleAsset);
  });

  it("swallows invalidated extension storage errors", async () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    const handle = createFloatingLogo(dom.window.document, {
      onOpen: vi.fn(),
      storage: {
        read: async () => {
          throw new Error("Extension context invalidated");
        },
        write: async () => {
          throw new Error("Extension context invalidated");
        },
      },
    });
    const button = handle!.element;
    const pointer = (type: string, clientX: number, clientY: number): PointerEvent => {
      const event = new dom!.window.Event(type, { bubbles: true }) as PointerEvent;
      Object.defineProperties(event, {
        pointerId: { value: 7 },
        clientX: { value: clientX },
        clientY: { value: clientY },
      });
      return event;
    };

    button.dispatchEvent(pointer("pointerdown", 10, 10));
    button.dispatchEvent(pointer("pointermove", 30, 30));
    button.dispatchEvent(pointer("pointerup", 30, 30));
    await new Promise(resolve => setTimeout(resolve, 0));
    process.off("unhandledRejection", onUnhandledRejection);

    expect(unhandled).toEqual([]);
    handle?.destroy();
  });

  it("destroys only the logo element", () => {
    dom = new JSDOM("<!doctype html><body><div id='existing'></div></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const handle = createFloatingLogo(dom.window.document, { onOpen: vi.fn() });
    handle!.destroy();

    expect(dom.window.document.querySelector("[data-planloop-floating-logo]")).toBeNull();
    expect(dom.window.document.querySelector("#existing")).not.toBeNull();
  });
});
