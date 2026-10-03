import { describe, expect, it, vi } from "vitest";
import {
  computeSideBySideBounds,
  createDiscussionLayout,
  resolveOpenDiscussionRouteTabs,
  restoreDiscussionLayout,
  type DiscussionLayoutApi,
} from "../../src/background/discussionWindowLayout.js";

const A = { tabId: 1, route: "/c/a", contentRuntimeId: "runtime-a-1", bindingGeneration: 0 };
const B = { tabId: 2, route: "/c/b", contentRuntimeId: "runtime-b-1", bindingGeneration: 0 };

function api(): DiscussionLayoutApi {
  const boundsById = new Map<number, { left: number; top: number; width: number; height: number }>([
    [10, { left: 0, top: 0, width: 1600, height: 900 }],
    [11, { left: 0, top: 0, width: 1600, height: 900 }],
  ]);
  return {
    windows: {
      get: vi.fn(async (id: number) => {
        const bounds = boundsById.get(id) ?? { left: 800, top: 0, width: 800, height: 900 };
        return { id, type: "normal" as const, ...bounds, state: "normal" as const, tabs: [{ id: id === 10 ? 1 : id === 21 ? 22 : 2, index: 0, pinned: false, groupId: -1, url: id === 10 ? "https://chatgpt.com/c/a" : "https://chatgpt.com/c/b" }] };
      }),
      create: vi.fn(async (options: { tabId?: number; left?: number; top?: number; width?: number; height?: number }) => {
        const id = options.tabId === 2 ? 20 : 21;
        boundsById.set(id, { left: options.left ?? 0, top: options.top ?? 0, width: options.width ?? 0, height: options.height ?? 0 });
        return { id, type: "normal" as const, left: options.left, top: options.top, width: options.width, height: options.height, tabs: [{ id: options.tabId ?? 22, index: 0, pinned: false, groupId: -1, url: "https://chatgpt.com/c/b" }] };
      }),
      update: vi.fn(async (id: number, options: { left?: number; top?: number; width?: number; height?: number }) => {
        const previous = boundsById.get(id) ?? { left: 0, top: 0, width: 0, height: 0 };
        boundsById.set(id, { left: options.left ?? previous.left, top: options.top ?? previous.top, width: options.width ?? previous.width, height: options.height ?? previous.height });
        return { id };
      }),
      remove: vi.fn(async (id: number) => { boundsById.delete(id); }),
    },
    tabs: { move: vi.fn(async () => undefined) },
  };
}

describe("discussion window layout", () => {
  it("computes deterministic side-by-side bounds without display permission", () => {
    expect(computeSideBySideBounds({ availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 })).toEqual({
      a: { left: 0, top: 0, width: 800, height: 900 },
      b: { left: 800, top: 0, width: 800, height: 900 },
    });
    expect(computeSideBySideBounds({ availLeft: 0, availTop: 0, availWidth: 400, availHeight: 900 })).toBeNull();
  });

  it("creates a dedicated window from the exact B tab and updates only A", async () => {
    const browser = api();
    const result = await createDiscussionLayout(browser, A, B, 10, 11, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    expect(result.ok).toBe(true);
    expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ tabId: 2, left: 800, width: 800 }));
    expect(browser.windows.update).toHaveBeenCalledWith(10, expect.objectContaining({ left: 0, width: 800 }));
  });

  it("returns manual assist for pinned/grouped B and never moves it", async () => {
    const browser = api();
    browser.windows.get = vi.fn(async (id: number) => ({ id, tabs: [{ id: id === 10 ? 1 : 2, index: 0, pinned: id !== 10, groupId: -1 }] }));
    const result = await createDiscussionLayout(browser, A, B, 10, 11, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    expect(result).toMatchObject({ ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED" });
    expect(browser.windows.create).not.toHaveBeenCalled();
  });

  it("rejects an explicit B tab whose URL is not the verified ChatGPT origin", async () => {
    const browser = api();
    browser.windows.get = vi.fn(async (id: number) => ({
      id,
      type: "normal" as const,
      left: 0,
      top: 0,
      width: 800,
      height: 900,
      tabs: [{ id: id === 10 ? 1 : 2, index: 0, pinned: false, groupId: -1, url: id === 10 ? "https://chatgpt.com/c/a" : "https://evil.example/c/b" }],
    }));
    const result = await createDiscussionLayout(browser, A, B, 10, 11, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    expect(result).toMatchObject({ ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED" });
    expect(browser.windows.create).not.toHaveBeenCalled();
  });

  it("restores only the snapshotted windows and selected B tab", async () => {
    const browser = api();
    const result = await createDiscussionLayout(browser, A, B, 10, 11, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    if (!result.ok) return;
    const restored = await restoreDiscussionLayout(browser, result.snapshot, result.bWindowId, B.tabId);
    expect(restored.ok).toBe(true);
    expect(browser.tabs.move).toHaveBeenCalledWith(2, { windowId: 11, index: 0 });
  });

  it("does not restore when a snapshotted tab is navigated to a foreign origin", async () => {
    const browser = api();
    const result = await createDiscussionLayout(browser, A, B, 10, 11, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    browser.windows.get = vi.fn(async (id: number) => ({
      id,
      type: "normal" as const,
      left: id === 10 ? 0 : 800,
      top: 0,
      width: 800,
      height: 900,
      state: "normal" as const,
      tabs: [{ id: id === 10 ? 1 : 2, index: 0, pinned: false, groupId: -1, url: id === 10 ? "https://chatgpt.com/c/a" : "https://evil.example/c/b" }],
    }));
    const restored = await restoreDiscussionLayout(browser, result.snapshot, result.bWindowId, B.tabId, B.route);
    expect(restored).toMatchObject({ ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED" });
    expect(browser.tabs.move).not.toHaveBeenCalled();
  });

  it("creates and restores a non-open catalog route without a fabricated binding", async () => {
    const browser = api();
    const result = await createDiscussionLayout(browser, A, { route: "/c/b" }, 10, undefined, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.bWasOpen).toBe(false);
    expect(result.snapshot.createdBRoute).toBe("/c/b");
    expect(result.snapshot.createdBTabId).toBe(22);
    const restored = await restoreDiscussionLayout(browser, result.snapshot, result.bWindowId, 22, "/c/b");
    expect(restored.ok).toBe(true);
    expect(browser.windows.remove).toHaveBeenCalledWith(result.bWindowId);
  });

  it("does not remove a created catalog window after its route changes", async () => {
    const browser = api();
    const result = await createDiscussionLayout(browser, A, { route: "/c/b" }, 10, undefined, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    browser.windows.get = vi.fn(async (id: number) => ({ id, type: "normal" as const, left: 800, top: 0, width: 800, height: 900, state: "normal" as const, tabs: [{ id: 22, index: 0, pinned: false, groupId: -1, url: "https://chatgpt.com/c/other" }] }));
    const restored = await restoreDiscussionLayout(browser, result.snapshot, result.bWindowId, 22, "/c/b");
    expect(restored).toMatchObject({ ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED" });
    expect(browser.windows.remove).not.toHaveBeenCalled();
  });

  it("resolves only one safe ChatGPT tab and never treats a foreign host as B", () => {
    expect(resolveOpenDiscussionRouteTabs([
      { id: 4, windowId: 12, url: "https://evil.example/c/b" },
      { id: 5, windowId: 13, url: "https://chatgpt.com/c/b", pinned: false, groupId: -1 },
    ], "/c/b", 1)).toEqual({ kind: "ONE", tabId: 5, windowId: 13, pinned: false, grouped: false, url: "https://chatgpt.com/c/b" });
    expect(resolveOpenDiscussionRouteTabs([
      { id: 5, windowId: 13, url: "https://chatgpt.com/c/b" },
      { id: 6, windowId: 14, url: "https://chatgpt.com/c/b" },
    ], "/c/b", 1)).toEqual({ kind: "AMBIGUOUS" });
    expect(resolveOpenDiscussionRouteTabs([
      { id: 5, windowId: 13, url: "https://chatgpt.com/c/b", pinned: true },
    ], "/c/b", 1)).toEqual({ kind: "UNSAFE" });
  });

  it("resolves Gemini only on its verified host and creates its provider-specific URL", async () => {
    expect(resolveOpenDiscussionRouteTabs([
      { id: 5, windowId: 13, url: "https://chatgpt.com/app/conversation_123" },
      { id: 6, windowId: 14, url: "https://gemini.google.com/app/conversation_123", pinned: false, groupId: -1 },
    ], "/app/conversation_123", 1)).toEqual({ kind: "ONE", tabId: 6, windowId: 14, pinned: false, grouped: false, url: "https://gemini.google.com/app/conversation_123" });

    const browser = api();
    browser.windows.create = vi.fn(async options => ({
      id: 21,
      type: "normal" as const,
      left: options.left,
      top: options.top,
      width: options.width,
      height: options.height,
      tabs: [{ id: 22, index: 0, pinned: false, groupId: -1, url: options.url }],
    }));
    const result = await createDiscussionLayout(browser, A, {
      providerId: "gemini",
      conversationIdentity: "gemini:conversation_123",
      route: "/app/conversation_123",
    }, 10, undefined, { availLeft: 0, availTop: 0, availWidth: 1600, availHeight: 900 });
    expect(result.ok).toBe(true);
    expect(browser.windows.create).toHaveBeenCalledWith(expect.objectContaining({ url: "https://gemini.google.com/app/conversation_123" }));
  });
});
