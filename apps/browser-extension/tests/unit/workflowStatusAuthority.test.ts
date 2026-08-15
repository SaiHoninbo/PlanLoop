import { describe, expect, it } from "vitest";
import { createWorkflowStatusAuthority } from "../../src/background/workflowStatusAuthority.js";
import { MAX_WORKFLOW_STATUS_CARDS, createWorkflowStatusCard } from "../../src/shared/workflowStatus.js";

describe("workflow status service-worker authority", () => {
  it("serializes concurrent creates without losing cards", async () => {
    let stored: unknown = [];
    const authority = createWorkflowStatusAuthority({
      read: async () => stored,
      write: async next => {
        await new Promise(resolve => setTimeout(resolve, 1));
        stored = next;
      },
    }, () => new Date("2026-07-29T00:00:00.000Z"));

    await Promise.all(Array.from({ length: MAX_WORKFLOW_STATUS_CARDS }, (_, index) =>
      authority.create({ title: `Card ${index}`, status: index % 2 === 0 ? "PLANNED" : "ACTIVE" })));

    const loaded = await authority.load();
    expect(loaded.cards).toHaveLength(MAX_WORKFLOW_STATUS_CARDS);
    expect(new Set(loaded.cards.map(card => card.title)).size).toBe(MAX_WORKFLOW_STATUS_CARDS);
  });

  it("rejects the 101st card instead of evicting an existing card", async () => {
    let stored: unknown = [];
    const authority = createWorkflowStatusAuthority({
      read: async () => stored,
      write: async next => { stored = next; },
    });
    await Promise.all(Array.from({ length: MAX_WORKFLOW_STATUS_CARDS }, (_, index) => authority.create({ title: `Card ${index}` })));

    await expect(authority.create({ title: "Overflow" })).rejects.toThrow("100");
    const loaded = await authority.load();
    expect(loaded.cards[0]?.title).toBe("Card 0");
    expect(loaded.cards).toHaveLength(MAX_WORKFLOW_STATUS_CARDS);
  });

  it("keeps valid data when storage also contains malformed data", async () => {
    const valid = createWorkflowStatusCard({ title: "Valid" });
    let stored: unknown = [valid, { corrupt: true }];
    const authority = createWorkflowStatusAuthority({
      read: async () => stored,
      write: async next => { stored = next; },
    });

    const loaded = await authority.load();
    expect(loaded.cards).toHaveLength(1);
    expect(loaded.invalidCount).toBe(1);
    await authority.createFromHandoff({ title: "From handoff", goal: "Goal", expectedResult: "Result" });
    const after = await authority.load();
    expect(after.cards).toHaveLength(2);
    expect(after.cards[1]?.sourceKind).toBe("HANDOFF_DRAFT");
    expect(Object.prototype.hasOwnProperty.call(after.cards[1], "selectedContext")).toBe(false);
  });

  it("serializes update and delete mutations against the latest card set", async () => {
    let stored: unknown = [];
    const authority = createWorkflowStatusAuthority({
      read: async () => stored,
      write: async next => { stored = next; },
    });
    await authority.create({ title: "Original" });
    const card = (await authority.load()).cards[0]!;
    await Promise.all([
      authority.update(card.id, { title: "Updated", status: "DONE" }),
      authority.create({ title: "Second" }),
    ]);

    const afterUpdate = await authority.load();
    expect(afterUpdate.cards.map(item => item.title)).toEqual(["Updated", "Second"]);
    await authority.remove(card.id);
    expect((await authority.load()).cards.map(item => item.title)).toEqual(["Second"]);
  });
});
