import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { createSettingsDefaults } from "../../src/shared/settingsDefaults.js";
import {
  readQuickActionEditIntent,
  readQuickActionEditors,
  renderQuickActionEditors,
  readSettingsDrawer,
  renderSettingsDrawer,
} from "../../src/ui/settingsFormController.js";

describe("settings drawer controller", () => {
  it("renders shared settings and keeps Quick Action toolbar changes out of the generic writer", () => {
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
    expect(readSettingsDrawer(form, settings)).toMatchObject({ retainedMessages: 25 });
    expect(readSettingsDrawer(form, settings)).not.toHaveProperty("quickActionToolbarCollapse");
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
    expect(readSettingsDrawer(form, settings)).toMatchObject({ pinnedPreviewLength: 220 });
    expect(readSettingsDrawer(form, settings)).not.toHaveProperty("quickActions");
    expect(readQuickActionEditors(form)).toEqual([
      { id: "a", label: "重答", displayLabel: "重新回答", prompt: "整理重點", enabled: true, clickMode: "send" },
    ]);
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
    expect(readQuickActionEditors(form)).toEqual([
      { id: "a", label: "摘要", displayLabel: "摘要", prompt: "整理重點", enabled: true, clickMode: "send" },
    ]);
  });

  it("moves existing editor cards without replacing focused input, selection, or pending text", () => {
    const document = new JSDOM(`<form><div id="sidepanel-quick-actions-list"></div><span id="sidepanel-quick-action-count"></span></form>`).window.document;
    const form = document.querySelector<HTMLFormElement>("form")!;
    const actions = [
      { id: "a", label: "A", prompt: "原始 A", enabled: true, clickMode: "fill" as const },
      { id: "b", label: "B", prompt: "原始 B", enabled: true, clickMode: "fill" as const },
    ];
    renderQuickActionEditors(form, actions);
    const promptA = form.querySelector<HTMLTextAreaElement>('[data-action-id="a"] [data-field="prompt"]')!;
    promptA.focus();
    promptA.value = "正在編輯的草稿";
    promptA.setSelectionRange(3, 8, "forward");

    renderQuickActionEditors(form, [...actions].reverse(), { preserveFields: new Set(["a\u0000prompt"]) });

    expect([...form.querySelectorAll<HTMLElement>(".quick-action-editor")].map(card => card.dataset.actionId)).toEqual(["b", "a"]);
    expect(form.ownerDocument.activeElement).toBe(promptA);
    expect(promptA.value).toBe("正在編輯的草稿");
    expect(promptA.selectionStart).toBe(3);
    expect(promptA.selectionEnd).toBe(7);
  });

  it("rejects missing or duplicate editor IDs instead of creating replacement IDs", () => {
    const document = new JSDOM(`<form><div id="sidepanel-quick-actions-list"></div><span id="sidepanel-quick-action-count"></span></form>`).window.document;
    const form = document.querySelector<HTMLFormElement>("form")!;
    const actions = [
      { id: "a", label: "A", prompt: "保留", enabled: true, clickMode: "fill" as const },
      { id: "b", label: "B", prompt: "仍保留", enabled: true, clickMode: "fill" as const },
    ];
    renderQuickActionEditors(form, actions);
    const [first, second] = [...form.querySelectorAll<HTMLElement>(".quick-action-editor")];
    first!.removeAttribute("data-action-id");
    expect(() => renderQuickActionEditors(form, actions)).toThrow(/缺失或重複/u);
    first!.dataset.actionId = "a";
    second!.dataset.actionId = "a";
    expect(() => readQuickActionEditors(form)).toThrow(/缺失或重複/u);
  });

  it("uses Unicode code points consistently and never truncates an existing over-limit prompt", () => {
    const document = new JSDOM(`<form><div id="sidepanel-quick-actions-list"></div><span id="sidepanel-quick-action-count"></span></form>`).window.document;
    const form = document.querySelector<HTMLFormElement>("form")!;
    const longPrompt = "🙂".repeat(4001);
    const action = { id: "long", label: "🙂".repeat(32), prompt: longPrompt, enabled: true, clickMode: "fill" as const };
    renderQuickActionEditors(form, [action]);
    const label = form.querySelector<HTMLInputElement>('[data-field="label"]')!;
    const prompt = form.querySelector<HTMLTextAreaElement>('[data-field="prompt"]')!;
    expect(label.maxLength).toBe(-1);
    expect(prompt.maxLength).toBe(-1);
    expect(prompt.value).toBe(longPrompt);
    expect(readQuickActionEditIntent(form, label, [action])).toMatchObject({ value: "🙂".repeat(32) });
    prompt.value = "🙂".repeat(4002);
    expect(() => readQuickActionEditIntent(form, prompt, [action])).toThrow(/未截斷或儲存/u);
    expect(prompt.value).toBe("🙂".repeat(4002));
  });
});
