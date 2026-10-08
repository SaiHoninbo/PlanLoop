import { describe, expect, it } from "vitest";
import { normalizeExtensionSettings } from "../../src/shared/settingsNormalization.js";
import { getQuickActionPriorityOrder } from "../../src/content/chatgpt/settings.js";
import type { QuickAction } from "../../src/shared/quickActions.js";

function action(id: string, enabled = true): QuickAction {
  return { id, label: id, prompt: `prompt:${id}`, enabled, clickMode: "fill" };
}

describe("quick-action priority metadata", () => {
  it("normalizes pins and usage without changing quick-action definitions", () => {
    const quickActions = ["a", "b", "c", "d", "e", "f", "disabled"].map(id => action(id, id !== "disabled"));
    const normalized = normalizeExtensionSettings({
      quickActions,
      quickActionPinnedIds: ["a", "a", "missing", "b", "c", "d", "e", "f"],
      quickActionUsage: {
        a: 3,
        b: -1,
        c: 2.5,
        d: Number.POSITIVE_INFINITY,
        e: Number.NaN,
        disabled: 8,
        missing: 100,
      },
    });

    expect(normalized.quickActionPinnedIds).toEqual(["a", "b", "c", "d", "e"]);
    expect(normalized.quickActionUsage).toEqual({ a: 3, b: 0, c: 0, d: 0, e: 0, disabled: 8 });
    expect(normalized.quickActions).toEqual(quickActions.map(action => ({ ...action, displayLabel: action.label })));
    expect(quickActions).toEqual(["a", "b", "c", "d", "e", "f", "disabled"].map(id => action(id, id !== "disabled")));

    const disabledPin = normalizeExtensionSettings({
      quickActions,
      quickActionPinnedIds: ["disabled"],
      quickActionUsage: { disabled: 8 },
    });
    expect(disabledPin.quickActionPinnedIds).toEqual([]);
    expect(disabledPin.quickActionUsage).toEqual({ disabled: 8 });
  });

  it("orders pins by pin sequence, then usage descending with configured order as a stable tie-breaker", () => {
    const quickActions = [
      action("first"),
      action("same-a"),
      action("pinned-a"),
      action("disabled", false),
      action("same-b"),
      action("pinned-b"),
    ];

    const result = getQuickActionPriorityOrder(
      quickActions,
      ["pinned-b", "pinned-a"],
      { "same-a": 4, "same-b": 4, first: 1, disabled: 99 },
    );

    expect(result.map(candidate => candidate.id)).toEqual([
      "pinned-b",
      "pinned-a",
      "same-a",
      "same-b",
      "first",
    ]);
    expect(quickActions.map(candidate => candidate.id)).toEqual([
      "first",
      "same-a",
      "pinned-a",
      "disabled",
      "same-b",
      "pinned-b",
    ]);
  });
});
