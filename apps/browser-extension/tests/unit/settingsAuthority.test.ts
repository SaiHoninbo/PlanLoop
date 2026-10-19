import { describe, expect, it } from "vitest";
import {
  createSettingsDefaults,
  normalizeExtensionSettings,
} from "../../src/shared/settingsNormalization.js";

describe("shared settings authority", () => {
  it("normalizes legacy click mode and preserves all current settings groups", () => {
    const settings = normalizeExtensionSettings({
      quickActionClickMode: "send",
      quickActions: [{ id: "a", label: " A ", prompt: " P ", enabled: true }],
      quickActionToolbarCollapse: { reply: true, composer: false },
      retainedMessages: 40,
    }, createSettingsDefaults({ buildId: "test" }));

    expect(settings.retainedMessages).toBe(40);
    expect(settings.quickActions).toEqual([{
      id: "a",
      label: " A ",
      displayLabel: " A ",
      prompt: " P ",
      enabled: true,
      clickMode: "send",
    }]);
    expect(settings.quickActionToolbarCollapse).toEqual({ reply: true, composer: false });
    expect(settings.pinnedAssistantMessages).toEqual([]);
    expect(settings.pinnedPreviewLength).toBe(120);
  });

  it("keeps pinned preview length within the locked range", () => {
    expect(normalizeExtensionSettings({ pinnedPreviewLength: 10 }).pinnedPreviewLength).toBe(40);
    expect(normalizeExtensionSettings({ pinnedPreviewLength: 999 }).pinnedPreviewLength).toBe(300);
  });
});
