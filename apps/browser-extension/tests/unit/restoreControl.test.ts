import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { createRestoreControl } from "../../src/content/chatgpt/restoreControl.js";

describe("restore control", () => {
  it("is extension-owned, exposes the real count, and is removable without touching the conversation root", () => {
    const document = new JSDOM("<main id=conversation></main>").window.document;
    const restore = vi.fn();

    const control = createRestoreControl(document, 2, restore);

    expect(control).not.toBeNull();
    expect(control!.host.hidden).toBe(false);
    expect(control!.host.dataset.planloopOwned).toBe("restore-control");
    expect(control!.host.dataset.planloopCollapsedCount).toBe("2");
    expect(control!.button.getAttribute("aria-label")).toBe("恢復全部");
    expect(control!.confirmationButton.getAttribute("aria-label")).toBe("開啟恢復確認");
    expect(control!.host.parentElement).toBe(document.body);
    expect(document.querySelector("#conversation")!.children).toHaveLength(0);
    control!.confirmationButton.click();
    expect(restore).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>("[data-planloop-restore-confirm='true']")!.click();
    expect(restore).toHaveBeenCalledOnce();
    control!.updateCollapsedCount(1);
    expect(control!.host.dataset.planloopCollapsedCount).toBe("1");
    control!.destroy();
    expect(document.querySelector("[data-planloop-companion-restore-control-v1]")).toBeNull();
  });

  it("cancels confirmation without changing the content root or invoking restore", () => {
    const document = new JSDOM("<main id=conversation></main>").window.document;
    const restore = vi.fn();
    const control = createRestoreControl(document, 3, restore)!;
    control.confirmationButton.click();
    document.querySelector<HTMLButtonElement>("[data-planloop-restore-cancel='true']")!.click();
    expect(restore).not.toHaveBeenCalled();
    expect(document.querySelector("#conversation")!.children).toHaveLength(0);
    control.destroy();
  });
});
