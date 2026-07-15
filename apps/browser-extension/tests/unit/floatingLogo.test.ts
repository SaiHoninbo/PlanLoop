import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createFloatingLogo } from "../../src/content/chatgpt/floatingLogo.js";

describe("floating logo direct Side Panel entry", () => {
  let dom: JSDOM | undefined;

  afterEach(() => {
    dom?.window.close();
    dom = undefined;
  });

  it("opens directly and does not create a radial menu", () => {
    dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const onOpen = vi.fn();
    const handle = createFloatingLogo(dom.window.document, { onOpen });
    expect(handle).not.toBeNull();

    const button = handle!.element;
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

  it("destroys only the logo element", () => {
    dom = new JSDOM("<!doctype html><body><div id='existing'></div></body>", { pretendToBeVisual: true, url: "https://chatgpt.com/c/test" });
    const handle = createFloatingLogo(dom.window.document, { onOpen: vi.fn() });
    handle!.destroy();

    expect(dom.window.document.querySelector("[data-planloop-floating-logo]")).toBeNull();
    expect(dom.window.document.querySelector("#existing")).not.toBeNull();
  });
});
