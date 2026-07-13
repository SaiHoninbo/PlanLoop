import { describe, expect, it } from "vitest";
import fs from "node:fs";

describe("build output contract", () => {
    it("declares deterministic fixed filenames", () => {
      const source = fs.readFileSync("vite.config.ts", "utf8");
      expect(source).toContain('return `${chunk.name}.js`;');
      expect(source).toContain('"options.css"');
      const contentSource = fs.readFileSync("vite.content.config.ts", "utf8");
      expect(contentSource).toContain('input: "src/content/chatgpt/index.ts"');
      expect(contentSource).toContain('format: "iife"');
      expect(contentSource).toContain('entryFileNames: "content.js"');
      const optionsSource = fs.readFileSync("vite.options.config.ts", "utf8");
      expect(optionsSource).toContain('input: "options.html"');
      expect(optionsSource).toContain('format: "iife"');
      expect(optionsSource).toContain('entryFileNames: "options.js"');
    });

  it("audits production bundles for benchmark mark names", () => {
    const source = fs.readFileSync("scripts/verify-build-output.mts", "utf8");
    expect(source).toContain("planloop:g2m:v1");
    expect(source).toContain("planloop:observer");
    expect(source).toContain("Benchmark instrumentation leaked into production bundle");
  });

  it("declares the two-tab options and quick-action management surface", () => {
    const source = fs.readFileSync("options.html", "utf8");
    expect(source).toContain('id="performance-tab"');
    expect(source).toContain('id="quick-actions-tab"');
    expect(source).toContain('id="quick-actions-list"');
    expect(source).toContain("↵／➤");
    expect(source).toContain('id="quick-action-template-pack"');
    expect(source).toContain('id="apply-quick-action-template-replace"');
    expect(source).toContain('id="apply-quick-action-template-append"');
  });

  it("keeps shared settings authority in content, options, and side panel entries", () => {
    const contentSettings = fs.readFileSync("src/content/chatgpt/settings.ts", "utf8");
    const optionsSource = fs.readFileSync("src/options/options.ts", "utf8");
    const sidepanelSource = fs.readFileSync("src/sidepanel/sidepanel.ts", "utf8");
    expect(contentSettings).toContain("settingsNormalization.js");
    expect(optionsSource).toContain("quickActions.js?options");
    expect(sidepanelSource).toContain("settingsStorage.js");
  });
});
