import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const allowed = new Set(["content.js", "gemini.js", "background.js", "offscreen.js", "offscreen.html", "sidepanel.js", "sidepanel.css", "sidepanel.html", "shared-quickActionMutations.js", "manifest.json", "icon16.png", "icon48.png", "icon128.png"]);
const files = (await fs.readdir("dist")).sort();
for (const file of files) if (!allowed.has(file)) throw new Error(`Unexpected build output: ${file}`);
for (const expected of allowed) if (!files.includes(expected)) throw new Error(`Missing build output: ${expected}`);
const manifest = JSON.parse(await fs.readFile("dist/manifest.json", "utf8"));
const packageJson = JSON.parse(await fs.readFile("package.json", "utf8"));
const packageLock = JSON.parse(await fs.readFile("package-lock.json", "utf8"));
const baseManifest = JSON.parse(await fs.readFile("manifests/manifest.base.json", "utf8"));
const versionSources = {
  "package.json#/version": packageJson.version,
  "package-lock.json#/version": packageLock.version,
  "package-lock.json#/packages/\"\"/version": packageLock.packages?.[""].version,
  "manifests/manifest.base.json#/version": baseManifest.version,
  "dist/manifest.json#/version": manifest.version,
};
const releaseVersion = packageJson.version;
if (Object.values(versionSources).some((version) => version !== releaseVersion)) {
  throw new Error(`Release version mismatch: ${JSON.stringify(versionSources)}`);
}
if (!manifest.background || !manifest.action || !manifest.side_panel) throw new Error("Missing runtime manifest capability");
if (JSON.stringify(manifest.permissions) !== JSON.stringify(["storage", "sidePanel", "activeTab", "offscreen"])) throw new Error("Unexpected permissions");
if (JSON.stringify(manifest.optional_permissions) !== JSON.stringify(["clipboardRead"])) throw new Error("Unexpected optional permissions");
if (JSON.stringify(manifest.host_permissions) !== JSON.stringify(["https://chatgpt.com/*", "https://gemini.google.com/*"])) throw new Error("Unexpected host permissions");
if (JSON.stringify(manifest.content_scripts) !== JSON.stringify([
  { matches: ["https://chatgpt.com/*"], js: ["content.js"], run_at: "document_idle", all_frames: false },
  { matches: ["https://gemini.google.com/*"], js: ["gemini.js"], run_at: "document_idle", all_frames: false },
])) throw new Error("Unexpected content script provider routing");
if (manifest.side_panel.default_path !== "sidepanel.html") throw new Error("Unexpected side panel path");
if (Object.hasOwn(manifest, "options_ui")) throw new Error("Options page must not be shipped; settings are Side Panel only");
if (manifest.name !== "PlanLoop Extension") throw new Error("Unexpected extension name");
if (JSON.stringify(manifest.icons) !== JSON.stringify({ "16": "icon16.png", "48": "icon48.png", "128": "icon128.png" })) throw new Error("Unexpected extension icons");
if (JSON.stringify(manifest.action.default_icon) !== JSON.stringify({ "16": "icon16.png", "48": "icon48.png", "128": "icon128.png" })) throw new Error("Unexpected toolbar icons");
const js = await fs.readFile("dist/content.js", "utf8");
const nativeRailLiteMarkers = {
  root: js.includes("data-planloop-native-conversation-rail"),
  track: js.includes("data-planloop-native-conversation-track"),
  preview: js.includes("data-planloop-rail-preview"),
};
if (Object.values(nativeRailLiteMarkers).some((present) => !present)) {
  throw new Error(`Native Rail Lite markers missing: ${JSON.stringify(nativeRailLiteMarkers)}`);
}
if (/^\s*(?:import|export)\b/mu.test(js)) throw new Error("Content script must be a self-contained classic bundle");
if (/\b(?:eval|Function)\s*\(|import\s*\(\s*["']https?:|https?:\/\/(?!chatgpt\.com|gemini\.google\.com)/u.test(js)) throw new Error("Remote code or unexpected endpoint detected");
if (js.includes("data-planloop-companion-restore-control-v1") || js.includes("檢視後恢復")) {
  throw new Error("Removed restore card surface leaked into production bundle");
}
const benchmarkMarkNames = ["planloop:g2m:v1", "planloop:observer", "planloop:collapse", "planloop:restore"];
if (benchmarkMarkNames.some(markName => js.includes(markName))) throw new Error("Benchmark instrumentation leaked into production bundle");
const geminiJs = await fs.readFile("dist/gemini.js", "utf8");
if (/^\s*(?:import|export)\b/mu.test(geminiJs)) throw new Error("Gemini content script must be a self-contained classic bundle");
if (/\b(?:eval|Function)\s*\(|import\s*\(\s*["']https?:|https?:\/\/(?!chatgpt\.com|gemini\.google\.com)/u.test(geminiJs)) throw new Error("Remote code or unexpected endpoint detected in Gemini content script");
console.log(JSON.stringify({
  releaseVersion,
  versionAlignment: true,
  versionSources,
  nativeRailLiteMarkers,
  files,
  sha256: Object.fromEntries(await Promise.all(files.map(async file => [file, createHash("sha256").update(await fs.readFile(path.join("dist", file))).digest("hex")])))
}));
