import { describe, expect, it } from "vitest";
import {
  MAX_WORKFLOW_STATUS_CARDS,
  MAX_WORKFLOW_TITLE_LENGTH,
  createWorkflowStatusCard,
  createWorkflowStatusCardFromHandoff,
  normalizeWorkflowStatusCards,
  updateWorkflowStatusCard,
} from "../../src/shared/workflowStatus.js";

const now = () => new Date("2026-07-29T00:00:00.000Z");

describe("local workflow status card contract", () => {
  it("normalizes a user card and fixes every authority field to false", () => {
    const card = createWorkflowStatusCard({
      title: "  Review release  ",
      goal: "整理下一步\r\n",
      nextAction: "確認測試",
      status: "ACTIVE",
      executionAuthorization: true,
      filesystemAuthorization: true,
      repositoryAuthority: true,
      cloudAuthority: true,
      statusSource: "INFERRED",
    }, now);

    expect(card.title).toBe("Review release");
    expect(card.status).toBe("ACTIVE");
    expect(card.executionAuthorization).toBe(false);
    expect(card.filesystemAuthorization).toBe(false);
    expect(card.repositoryAuthority).toBe(false);
    expect(card.cloudAuthority).toBe(false);
    expect(card.statusSource).toBe("USER_LOCAL_ANNOTATION");
    expect(card.sourceKind).toBe("USER_CREATED");
  });

  it("requires a blocker only for BLOCKED and rejects oversized fields", () => {
    expect(() => createWorkflowStatusCard({ title: "blocked", status: "BLOCKED" }, now)).toThrow("阻塞原因");
    expect(() => createWorkflowStatusCard({ title: "active", status: "ACTIVE", blocker: "not allowed" }, now)).toThrow("只有 BLOCKED");
    expect(() => createWorkflowStatusCard({ title: "x".repeat(MAX_WORKFLOW_TITLE_LENGTH + 1) }, now)).toThrow("120");
  });

  it("converts only the editable Handoff summary and never stores selectedContext", () => {
    const card = createWorkflowStatusCardFromHandoff({
      title: "Selected review",
      goal: "整理重點",
      expectedResult: "列出下一步",
      nextAction: "確認清單",
      selectedContext: "secret selection that must not persist",
    } as never, now);

    expect(card.sourceKind).toBe("HANDOFF_DRAFT");
    expect(card.status).toBe("PLANNED");
    expect(card.goal).toBe("整理重點\n\n列出下一步");
    expect(card.nextAction).toBe("確認清單");
    expect(Object.prototype.hasOwnProperty.call(card, "selectedContext")).toBe(false);
  });

  it("ignores malformed entries without discarding valid cards", () => {
    const valid = createWorkflowStatusCard({ title: "Keep me" }, now);
    const result = normalizeWorkflowStatusCards([
      valid,
      { ...valid, id: valid.id },
      { schemaVersion: "1.0", id: "bad", title: "", status: "PLANNED" },
    ]);

    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]?.title).toBe("Keep me");
    expect(result.invalidCount).toBe(2);
  });

  it("enforces the 100-card read boundary and preserves card identity on update", () => {
    const cards = Array.from({ length: MAX_WORKFLOW_STATUS_CARDS + 1 }, (_, index) =>
      createWorkflowStatusCard({ title: `Card ${index}` }, now));
    const normalized = normalizeWorkflowStatusCards(cards);
    expect(normalized.cards).toHaveLength(MAX_WORKFLOW_STATUS_CARDS);
    expect(normalized.invalidCount).toBe(1);

    const updated = updateWorkflowStatusCard(normalized.cards[0]!, { title: "Updated", status: "DONE" }, () => new Date("2026-07-29T01:00:00.000Z"));
    expect(updated.id).toBe(normalized.cards[0]?.id);
    expect(updated.createdAt).toBe(normalized.cards[0]?.createdAt);
    expect(updated.updatedAt).toBe("2026-07-29T01:00:00.000Z");
    expect(updated.status).toBe("DONE");
    expect(updated.executionAuthorization).toBe(false);
  });
});
