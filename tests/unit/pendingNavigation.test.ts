import { describe, expect, it } from "vitest";
import { createPendingNavigationStore, targetPathForConversation } from "../../src/background/pendingNavigation.js";

function createMemoryStorage() {
  let value: unknown;
  return {
    read: async () => value,
    write: async (next: Record<string, unknown>) => { value = next; },
  };
}

describe("pending navigation", () => {
  it("binds targets to a tab, retries before acknowledgement, and expires them", async () => {
    let timestamp = 1000;
    const storage = createMemoryStorage();
    const store = createPendingNavigationStore(storage, () => timestamp, 45_000);
    const target = await store.set({
      requestId: "r1",
      tabId: 7,
      conversationKey: "/c/target",
      messageId: "m1",
      targetPath: "https://chatgpt.com/c/target",
    });

    expect(await store.peekForContentReady(8, "/c/target")).toBeUndefined();
    expect(await store.peekForContentReady(7, "/c/target")).toMatchObject({ requestId: "r1" });
    expect(await store.peekForContentReady(7, "/c/target")).toMatchObject({ requestId: "r1" });
    expect(await store.acknowledgeConsumed(7, "wrong-request")).toBe(false);
    expect(await store.acknowledgeConsumed(7, "r1")).toBe(true);
    expect(await store.peekForContentReady(7, "/c/target")).toBeUndefined();

    await store.set({ ...target, requestId: "r2", createdAt: timestamp, expiresAt: timestamp + 45_000 });
    expect(await store.peekForContentReady(7, "/c/other")).toBeUndefined();
    expect(await store.peekForContentReady(7, "/c/target")).toBeUndefined();
    await store.set({ ...target, requestId: "r2", createdAt: timestamp, expiresAt: timestamp + 45_000 });
    expect(await store.peekForContentReady(7, "/c/target")).toMatchObject({ requestId: "r2" });
    expect(await store.acknowledgeConsumed(7, "r2")).toBe(true);
    expect(await store.acknowledgeConsumed(7, "r2")).toBe(false);

    await store.set({ ...target, requestId: "r3", createdAt: timestamp, expiresAt: timestamp + 45_000 });
    timestamp += 45_001;
    await store.purgeExpired();
    expect(await store.peekForContentReady(7, "/c/target")).toBeUndefined();
  });

  it("only creates same-origin ChatGPT paths", () => {
    expect(targetPathForConversation("/c/demo")).toBe("https://chatgpt.com/c/demo");
    expect(targetPathForConversation("https://evil.example/c/demo")).toBeUndefined();
    expect(targetPathForConversation("/c/../settings")).toBeUndefined();
    expect(targetPathForConversation("/c/demo?x=1")).toBeUndefined();
  });
});
