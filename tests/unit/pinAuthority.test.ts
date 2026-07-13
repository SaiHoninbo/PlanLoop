import { describe, expect, it } from "vitest";
import { createPinAuthority } from "../../src/background/pinAuthority.js";

describe("service worker pin authority", () => {
  it("serializes concurrent mutations and keeps at most five normalized pins", async () => {
    let stored: unknown[] = [];
    const authority = createPinAuthority({
      read: async () => stored,
      write: async next => {
        await new Promise(resolve => setTimeout(resolve, 1));
        stored = next;
      },
    });

    await Promise.all(Array.from({ length: 7 }, (_, index) => authority.setPin({
      role: "assistant",
      conversationKey: "/c/demo",
      messageId: `m${index}`,
      preview: `  回覆   ${index}  `,
    })));

    expect(stored).toEqual([
      { conversationKey: "/c/demo", messageId: "m2", preview: "回覆 2" },
      { conversationKey: "/c/demo", messageId: "m3", preview: "回覆 3" },
      { conversationKey: "/c/demo", messageId: "m4", preview: "回覆 4" },
      { conversationKey: "/c/demo", messageId: "m5", preview: "回覆 5" },
      { conversationKey: "/c/demo", messageId: "m6", preview: "回覆 6" },
    ]);
  });

  it("rejects non-assistant and unstable pin requests", async () => {
    const authority = createPinAuthority({ read: async () => [], write: async () => undefined });
    await expect(authority.setPin({ role: "user", conversationKey: "/c/demo", messageId: "m1" })).rejects.toThrow();
    await expect(authority.setPin({ role: "assistant", conversationKey: "/c/demo", messageId: "" })).rejects.toThrow();
  });
});
