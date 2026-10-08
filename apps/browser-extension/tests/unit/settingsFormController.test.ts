import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { createSettingsDefaults } from "../../src/shared/settingsDefaults.js";
import { readSettingsDrawer, renderSettingsDrawer } from "../../src/ui/settingsFormController.js";

describe("settings drawer controller", () => {
  it("renders and reads shared performance and toolbar settings", () => {
    const document = new JSDOM(`<form>
      <input name="performanceProfile" type="radio" value="eco" />
      <input name="performanceProfile" type="radio" value="balanced" />
      <input name="performanceProfile" type="radio" value="responsive" />
      <input name="performanceProfile" type="radio" value="custom" />
      <input name="retainedMessages" />
      <input name="collapseThreshold" />
      <input name="mutationDebounceMs" />
      <input name="skipWhileStreaming" type="checkbox" />
      <input name="safeCollapseEnabled" type="checkbox" />
      <input name="diagnosticsEnabled" type="checkbox" />
      <input name="composerToolbarCollapsed" type="checkbox" />
    </form>`).window.document;
    const form = document.querySelector<HTMLFormElement>("form")!;
    const settings = createSettingsDefaults({ performanceProfile: "custom", retainedMessages: 40, quickActionToolbarCollapse: { reply: true, composer: false } });

    renderSettingsDrawer(form, settings);
    expect((form.elements.namedItem("retainedMessages") as HTMLInputElement).value).toBe("40");
    expect(form.elements.namedItem("replyToolbarCollapsed")).toBeNull();
    expect((form.querySelector('input[name="performanceProfile"][value="custom"]') as HTMLInputElement).checked).toBe(true);

    (form.elements.namedItem("retainedMessages") as HTMLInputElement).value = "25";
    (form.elements.namedItem("composerToolbarCollapsed") as HTMLInputElement).checked = true;
    expect(readSettingsDrawer(form, settings)).toMatchObject({
      retainedMessages: 25,
      quickActionToolbarCollapse: { reply: true, composer: true },
    });

    // The obsolete reply value remains untouched in persisted settings even
    // though the Side Panel no longer renders a corresponding control.
    expect((readSettingsDrawer(form, settings).quickActionToolbarCollapse as { reply: boolean; composer: boolean }).reply).toBe(true);
  });

  it("renders and reads quick-action CRUD fields and pinned preview length", () => {
    const document = new JSDOM(`<form>
      <input name="retainedMessages" />
      <input name="collapseThreshold" />
      <input name="mutationDebounceMs" />
      <input name="pinnedPreviewLength" />
      <input name="skipWhileStreaming" type="checkbox" />
      <input name="safeCollapseEnabled" type="checkbox" />
      <input name="diagnosticsEnabled" type="checkbox" />
      <input name="composerToolbarCollapsed" type="checkbox" />
      <span id="sidepanel-quick-action-count"></span>
      <div id="sidepanel-quick-actions-list"></div>
    </form>`).window.document;
    const form = document.querySelector<HTMLFormElement>("form")!;
    const settings = createSettingsDefaults({
      pinnedPreviewLength: 180,
      quickActions: [{ id: "a", label: "摘要", prompt: "整理重點", enabled: true, clickMode: "send" }],
    });

    renderSettingsDrawer(form, settings);
    expect(form.querySelectorAll(".quick-action-editor")).toHaveLength(1);
    expect((form.elements.namedItem("pinnedPreviewLength") as HTMLInputElement).value).toBe("180");

    (form.elements.namedItem("pinnedPreviewLength") as HTMLInputElement).value = "220";
    const label = form.querySelector<HTMLInputElement>('[data-field="label"]')!;
    const displayLabel = form.querySelector<HTMLInputElement>('[data-field="displayLabel"]')!;
    label.value = "重答";
    displayLabel.value = "重新回答";
    expect(readSettingsDrawer(form, settings)).toMatchObject({
      pinnedPreviewLength: 220,
      quickActions: [{ id: "a", label: "重答", displayLabel: "重新回答", clickMode: "send", enabled: true }],
    });
  });

  it("does not render the obsolete execution mode setting and preserves legacy data", () => {
    const document = new JSDOM(`
      <form>
        <div id="sidepanel-quick-actions-list"></div>
        <span id="sidepanel-quick-action-count"></span>
      </form>
    `, { url: "https://chatgpt.com" }).window.document;
    const form = document.querySelector<HTMLFormElement>("form")!;
    const settings = createSettingsDefaults({
      quickActions: [{ id: "a", label: "摘要", prompt: "整理重點", enabled: true, clickMode: "send" }],
    });

    renderSettingsDrawer(form, settings);

    expect(form.querySelector('[data-field="clickMode"]')).toBeNull();
    expect(readSettingsDrawer(form, settings).quickActions).toEqual([
      { id: "a", label: "摘要", displayLabel: "摘要", prompt: "整理重點", enabled: true, clickMode: "send" },
    ]);
  });
});
