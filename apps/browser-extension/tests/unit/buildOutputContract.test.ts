import { describe, expect, it } from "vitest";
import fs from "node:fs";

describe("build output contract", () => {
    it("declares deterministic fixed filenames", () => {
      const source = fs.readFileSync("vite.config.ts", "utf8");
      expect(source).toContain('return `${chunk.name}.js`;');
      expect(source).toContain('"sidepanel.css"');
      expect(source).toContain('offscreen: "offscreen.html"');
      const contentSource = fs.readFileSync("vite.content.config.ts", "utf8");
      expect(contentSource).toContain('input: "src/content/chatgpt/index.ts"');
      expect(contentSource).toContain('format: "iife"');
      expect(contentSource).toContain('entryFileNames: "content.js"');
      const geminiSource = fs.readFileSync("vite.gemini.config.ts", "utf8");
      expect(geminiSource).toContain('input: "src/content/gemini/index.ts"');
      expect(geminiSource).toContain('entryFileNames: "gemini.js"');
      expect(fs.existsSync("vite.options.config.ts")).toBe(false);
    });

  it("audits production bundles for benchmark mark names", () => {
    const source = fs.readFileSync("scripts/verify-build-output.mts", "utf8");
    expect(source).toContain("planloop:g2m:v1");
    expect(source).toContain("planloop:observer");
    expect(source).toContain("Benchmark instrumentation leaked into production bundle");
  });

  it("declares the Side Panel tabbed settings and quick-action surface", () => {
    const source = fs.readFileSync("sidepanel.html", "utf8");
    expect(source).toContain('id="settings-tab"');
    expect(source).toContain('id="quick-actions-tab"');
    expect(source).toContain('id="sidepanel-quick-actions-list"');
    expect(source).toContain("按文字插入到游標；沒有游標時加到內容最後。右側「↵」會插入後送出。");
    expect(source).toContain('id="sidepanel-template-pack"');
    expect(source).toContain('id="sidepanel-template-replace"');
    expect(source).toContain('id="sidepanel-template-append"');
  });

  it("keeps shared settings authority in content and Side Panel entries", () => {
    const contentSettings = fs.readFileSync("src/content/chatgpt/settings.ts", "utf8");
    const sidepanelSource = fs.readFileSync("src/sidepanel/sidepanel.ts", "utf8");
    expect(contentSettings).toContain("settingsNormalization.js");
    expect(sidepanelSource).toContain("settingsStorage.js");
    expect(sidepanelSource).toContain("setActivePanelTab");
  });
});
