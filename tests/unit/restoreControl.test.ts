import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { createRestoreControl } from "../../src/content/chatgpt/restoreControl.js";

describe("restore control", () => {
  it("is extension-owned, hidden by default, and removable without touching the conversation root", () => {
    const document = new JSDOM("<main id=conversation></main>").window.document;
    const restore = vi.fn();

    const control = createRestoreControl(document, 2, restore);

    expect(control).not.toBeNull();
    expect(control!.host.hidden).toBe(true);
    expect(control!.host.dataset.planloopOwned).toBe("restore-control");
    expect(control!.host.parentElement).toBe(document.body);
    expect(document.querySelector("#conversation")!.children).toHaveLength(0);
    control!.button.click();
    expect(restore).toHaveBeenCalledOnce();
    control!.destroy();
    expect(document.querySelector("[data-planloop-companion-restore-control-v1]")).toBeNull();
  });
});
