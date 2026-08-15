import { describe, expect, it } from "vitest";
import { isSelectedContextCaptureResponse } from "../../src/shared/panelProtocol.js";

describe("selected-context handoff protocol", () => {
  it("accepts only the bounded capture response shape", () => {
    expect(isSelectedContextCaptureResponse({
      type: "SELECTED_CONTEXT_CAPTURE_RESULT",
      ok: true,
      text: "selected",
    })).toBe(true);
    expect(isSelectedContextCaptureResponse({
      type: "SELECTED_CONTEXT_CAPTURE_RESULT",
      ok: false,
      code: "EMPTY_SELECTION",
      message: "Select something first",
    })).toBe(true);
    expect(isSelectedContextCaptureResponse({ type: "SELECTED_CONTEXT_CAPTURE_RESULT", ok: true, text: 42 })).toBe(false);
    expect(isSelectedContextCaptureResponse({ type: "FULL_SNAPSHOT", snapshot: {} })).toBe(false);
  });
});
