import { describe, expect, it } from "vitest";
import { isWorkflowStatusMutationResponse, isWorkflowStatusStateMessage } from "../../src/shared/panelProtocol.js";

describe("workflow status protocol", () => {
  it("accepts state and mutation responses with bounded shapes", () => {
    expect(isWorkflowStatusStateMessage({ type: "WORKFLOW_STATUS_STATE", cards: [], invalidCount: 0 })).toBe(true);
    expect(isWorkflowStatusMutationResponse({ type: "WORKFLOW_STATUS_RESULT", ok: true, cards: [] })).toBe(true);
    expect(isWorkflowStatusMutationResponse({ type: "WORKFLOW_STATUS_RESULT", ok: false, code: "CAPACITY", message: "full" })).toBe(true);
  });

  it("rejects malformed or unrelated messages", () => {
    expect(isWorkflowStatusStateMessage({ type: "WORKFLOW_STATUS_STATE", cards: "not-an-array", invalidCount: 0 })).toBe(false);
    expect(isWorkflowStatusMutationResponse({ type: "WORKFLOW_STATUS_RESULT", ok: true, cards: "not-an-array" })).toBe(false);
    expect(isWorkflowStatusMutationResponse({ type: "FULL_SNAPSHOT", snapshot: {} })).toBe(false);
  });
});
