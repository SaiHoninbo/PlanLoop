import { describe, expect, it } from "vitest";
import {
  acceptsClipboardPermissionStateResponse,
  nextClipboardPermissionStateRevision,
} from "../../src/content/chatgpt/clipboardPermissionState.js";

describe("clipboard permission state race guard", () => {
  it("rejects a bootstrap response captured before a user gesture request", () => {
    const bootstrapRevision = 0;
    const userGestureRevision = nextClipboardPermissionStateRevision(bootstrapRevision);

    expect(acceptsClipboardPermissionStateResponse(bootstrapRevision, userGestureRevision)).toBe(false);
    expect(acceptsClipboardPermissionStateResponse(userGestureRevision, userGestureRevision)).toBe(true);
  });
});
