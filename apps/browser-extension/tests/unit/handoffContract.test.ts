import { describe, expect, it } from "vitest";
import {
  HANDOFF_CAPTURE_MODE,
  HANDOFF_KIND,
  HANDOFF_SCHEMA_VERSION,
  normalizeHandoffDraft,
  renderHandoffMarkdown,
  serializeHandoffJson,
} from "../../src/shared/handoffContract.js";

describe("selected-context handoff contract", () => {
  it("normalizes editable fields and forces all authority flags to false", () => {
    const handoff = normalizeHandoffDraft({
      title: "  Review  ",
      goal: "整理下一步\r\n",
      selectedContext: "  Selected\r\ncontext  ",
      constraints: " local only ",
      expectedResult: " actionable list ",
      executionAuthorization: true,
      filesystemAuthorization: true,
      repositoryAuthority: true,
      sourceSurface: "OTHER",
      captureMode: "FULL_TRANSCRIPT",
    }, () => new Date("2026-07-29T00:00:00.000Z"));

    expect(handoff).toEqual({
      schemaVersion: HANDOFF_SCHEMA_VERSION,
      kind: HANDOFF_KIND,
      title: "Review",
      goal: "整理下一步",
      selectedContext: "Selected\ncontext",
      constraints: "local only",
      expectedResult: "actionable list",
      createdAt: "2026-07-29T00:00:00.000Z",
      sourceSurface: "CHATGPT",
      captureMode: HANDOFF_CAPTURE_MODE,
      executionAuthorization: false,
      filesystemAuthorization: false,
      repositoryAuthority: false,
    });
  });

  it("renders Markdown and JSON from the same normalized data", () => {
    const handoff = normalizeHandoffDraft({ selectedContext: "selected\ncontent", goal: "make a plan" }, () => new Date("2026-07-29T00:00:00.000Z"));
    const markdown = renderHandoffMarkdown(handoff);
    const json = JSON.parse(serializeHandoffJson(handoff)) as typeof handoff;

    expect(json).toEqual(handoff);
    expect(markdown).toContain("# ChatGPT 選取內容 Handoff");
    expect(markdown).toContain("> selected");
    expect(markdown).toContain("> content");
    expect(markdown).toContain("- Execution authorization: false");
  });

  it("rejects an empty or over-sized selection", () => {
    expect(() => normalizeHandoffDraft({ selectedContext: "   " })).toThrow("請先選取");
    expect(() => normalizeHandoffDraft({ selectedContext: "x".repeat(50_001) })).toThrow("50,000");
  });
});
