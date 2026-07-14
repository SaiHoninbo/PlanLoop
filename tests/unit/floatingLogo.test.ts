import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createFloatingLogo } from "../../src/content/chatgpt/floatingLogo.js";

describe("floating logo tool menu state", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window.close();
    dom = undefined;
  });

  it("keeps menu state separate from native Side Panel state", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const onDestination = vi.fn();
    const handle = createFloatingLogo(dom.window.document, { onDestination });
    expect(handle).not.toBeNull();

    const button = handle!.element;
    expect(button.dataset.planloopPanelOpen).toBe("false");
    expect(button.getAttribute("aria-pressed")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("展開 PlanLoop 工具盤");

    handle!.setPanelOpen(true);
    expect(button.dataset.planloopPanelOpen).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("展開 PlanLoop 工具盤");

    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("收合 PlanLoop 工具盤");
    expect(dom.window.document.querySelector("#planloop-floating-tool-menu")).not.toHaveProperty("hidden", true);

    handle!.setPanelOpen(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("收合 PlanLoop 工具盤");
    handle!.destroy();
  });

  it("uses the locked DOM order and routes a tool selection", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const onDestination = vi.fn();
    const handle = createFloatingLogo(dom.window.document, { onDestination });
    const button = handle!.element;

    button.click();
    const items = [...dom.window.document.querySelectorAll<HTMLButtonElement>("[role='menuitem']")];
    expect(items.map(item => item.dataset.destination)).toEqual(["quick_actions", "overview", "performance"]);
    expect(dom.window.document.activeElement).toBe(items[0]);

    items[1]!.click();
    expect(onDestination).toHaveBeenCalledOnce();
    expect(onDestination).toHaveBeenCalledWith("overview");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(dom.window.document.activeElement).toBe(button);
  });

  it("uses cumulative pointer distance and suppresses the post-drag click", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const onDestination = vi.fn();
    const write = vi.fn(async () => undefined);
    const handle = createFloatingLogo(dom.window.document, {
      onDestination,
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

    expect(onDestination).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(write).toHaveBeenCalledOnce();
  });

  it("closes on Escape and restores focus to the logo", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const handle = createFloatingLogo(dom.window.document, { onDestination: vi.fn() });
    const button = handle!.element;
    button.click();
    const firstItem = dom.window.document.querySelector<HTMLButtonElement>("[role='menuitem']");
    firstItem!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(dom.window.document.activeElement).toBe(button);
  });
});
