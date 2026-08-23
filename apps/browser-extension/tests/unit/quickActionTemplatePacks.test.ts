import { describe, expect, it } from "vitest";
import {
  applyQuickActionTemplatePack,
  cloneQuickActionsFromTemplate,
  DEFAULT_QUICK_ACTION_TEMPLATE_PACK_ID,
  getQuickActionTemplatePack,
  QUICK_ACTION_TEMPLATE_PACKS,
  validateQuickActionTemplatePacks,
} from "../../src/shared/quickActionTemplatePacks.js";
import type { QuickAction } from "../../src/shared/quickActions.js";

describe("quick action template packs", () => {
  it("defaults the template picker to engineering and AI", () => {
    expect(DEFAULT_QUICK_ACTION_TEMPLATE_PACK_ID).toBe("engineering-ai");
    expect(QUICK_ACTION_TEMPLATE_PACKS[0]?.id).toBe("engineering-ai");
  });

  it("ships all ten validated department packs", () => {
    expect(QUICK_ACTION_TEMPLATE_PACKS).toHaveLength(10);
    expect(validateQuickActionTemplatePacks()).toEqual([]);
    expect(QUICK_ACTION_TEMPLATE_PACKS.every(pack => pack.actions.length <= 24)).toBe(true);
  });

  it("clones a pack with the pack recommendation mapped to each action mode", () => {
    const pack = getQuickActionTemplatePack("sales-business")!;
    const result = cloneQuickActionsFromTemplate(pack.id);

    expect(result).not.toBe(pack.actions);
    expect(result).toHaveLength(pack.actions.length);
    expect(result.every(action => action.clickMode === pack.recommendedClickMode)).toBe(true);
    expect(result[0]).not.toBe(pack.actions[0]);
  });

  it("replaces current actions without mutating them and respects the limit", () => {
    const current: QuickAction[] = [{ id: "custom", label: "自訂", prompt: "保留嗎", enabled: true, clickMode: "send" }];
    const result = applyQuickActionTemplatePack(current, "executive-management", "replace");

    expect(result).not.toBe(current);
    expect(result).toHaveLength(9);
    expect(result.every(action => action.clickMode === "fill")).toBe(true);
    expect(current).toEqual([{ id: "custom", label: "自訂", prompt: "保留嗎", enabled: true, clickMode: "send" }]);
  });

  it("appends unique template actions and caps the result at 24", () => {
    const pack = getQuickActionTemplatePack("engineering-ai")!;
    const current: QuickAction[] = [
      { id: pack.actions[0]!.id, label: "已存在", prompt: "保留目前版本", enabled: true, clickMode: "send" },
      ...Array.from({ length: 23 }, (_, index) => ({
        id: `custom-${index}`,
        label: `自訂${index}`,
        prompt: "自訂提示",
        enabled: true,
        clickMode: "fill" as const,
      })),
    ];

    const result = applyQuickActionTemplatePack(current, pack.id, "append");
    expect(result).toHaveLength(24);
    expect(result.filter(action => action.id === pack.actions[0]!.id)).toHaveLength(1);
    expect(result[0]).toEqual(current[0]);
    expect(result).not.toBe(current);
  });

  it("returns undefined for an unknown pack and throws when applying it", () => {
    expect(getQuickActionTemplatePack("missing-pack")).toBeUndefined();
    expect(() => cloneQuickActionsFromTemplate("missing-pack")).toThrow("Unknown quick action template pack");
    expect(() => applyQuickActionTemplatePack([], "missing-pack", "replace")).toThrow("Unknown quick action template pack");
  });
});
