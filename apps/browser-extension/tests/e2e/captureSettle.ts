import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import type { Page, Worker } from "@playwright/test";

const DEFAULT_QUICK_ACTION_IDS = [
  "note",
  "continue",
  "quality",
  "summary",
  "reflect",
  "retry",
  "translate-zh-tw",
  "translate-en",
  "facebook",
  "shorter",
  "longer",
  "rewrite",
  "markmap",
] as const;

const DEFAULT_QUICK_ACTIONS = DEFAULT_QUICK_ACTION_IDS.map(id => ({
  id,
  label: id,
  prompt: `prompt:${id}`,
  enabled: true,
  clickMode: "fill" as const,
}));

export const SIDE_PANEL_SETTINGS_SEED = {
  safeCollapseEnabled: true,
  retainedMessages: 20,
  collapseThreshold: 21,
  mutationDebounceMs: 350,
  skipWhileStreaming: true,
  diagnosticsEnabled: false,
  quickActions: DEFAULT_QUICK_ACTIONS,
  // Keep the legacy reply key in the deterministic storage seed; it is no
  // longer rendered or read as a user-facing control.
  quickActionToolbarCollapse: { reply: false, composer: false },
  pinnedAssistantMessages: [],
  pinnedPreviewLength: 120,
} as const;

export const SIDE_PANEL_SETTING_KEYS = Object.keys(SIDE_PANEL_SETTINGS_SEED).sort();

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map(key => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function settingsSeedDigest(value: unknown = SIDE_PANEL_SETTINGS_SEED): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

export type CaptureSettleSnapshot = {
  ready: boolean;
  fingerprint: string;
  identity: string;
  settings: Record<string, string | boolean>;
  geometry: Array<{ id: string; x: number; y: number; width: number; height: number; scrollHeight: number; scrollWidth: number; scrollTop: number; scrollLeft: number }>;
  fontStatus: string;
  fontCheck: boolean;
  fontFamily: string;
  fontWeight: string;
  activeAnimationCount: number;
  activeElement: string;
  focusVisible: boolean;
  viewport: { width: number; height: number; deviceScaleFactor: number };
  generatedIdentifiers: string[];
  quickActionIds: string[];
  quickActionFields: Array<{ id: string; label: string; prompt: string; enabled: boolean }>;
};

export class CaptureInvalidError extends Error {
  readonly code: "CAPTURE_INVALID" | "BLOCKED_RUNTIME_PROFILE_UNAVAILABLE";

  constructor(message: string, code: "CAPTURE_INVALID" | "BLOCKED_RUNTIME_PROFILE_UNAVAILABLE" = "CAPTURE_INVALID") {
    super(message);
    this.name = "CaptureInvalidError";
    this.code = code;
  }
}

export class CaptureNotSettledError extends Error {
  readonly code = "CAPTURE_NOT_SETTLED";

  constructor(readonly lastSnapshot: CaptureSettleSnapshot | null, timeoutMs: number, readonly details: Record<string, unknown> = {}) {
    super(`Capture did not settle within ${timeoutMs}ms`);
    this.name = "CaptureNotSettledError";
  }
}

function decodePng(buffer: Buffer): { width: number; height: number; rgba: Buffer } {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(signature)) throw new CaptureInvalidError("PNG signature or length is invalid");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  const idat: Buffer[] = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buffer.length) throw new CaptureInvalidError("PNG chunk exceeds buffer length");
    const data = buffer.subarray(start, end);
    if (type === "IHDR") {
      if (length !== 13) throw new CaptureInvalidError("PNG IHDR length is invalid");
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") idat.push(data);
    offset = end + 4;
    if (type === "IEND") break;
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || idat.length === 0) {
    throw new CaptureInvalidError("PNG must be 8-bit RGB/RGBA with IHDR and IDAT chunks");
  }
  const channels = colorType === 6 ? 4 : 3;
  const rowBytes = width * channels;
  const inflated = inflateSync(Buffer.concat(idat));
  const stride = rowBytes + 1;
  if (inflated.length < stride * height) throw new CaptureInvalidError("PNG scanline data is truncated");
  const raw = Buffer.alloc(rowBytes * height);
  const prior = Buffer.alloc(rowBytes);
  const paeth = (left: number, up: number, upperLeft: number): number => {
    const estimate = left + up - upperLeft;
    const leftDistance = Math.abs(estimate - left);
    const upDistance = Math.abs(estimate - up);
    const upperLeftDistance = Math.abs(estimate - upperLeft);
    if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left;
    if (upDistance <= upperLeftDistance) return up;
    return upperLeft;
  };
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[row * stride];
    const source = inflated.subarray(row * stride + 1, row * stride + stride);
    const target = raw.subarray(row * rowBytes, row * rowBytes + rowBytes);
    for (let index = 0; index < rowBytes; index += 1) {
      const left = index >= channels ? target[index - channels] : 0;
      const up = prior[index] ?? 0;
      const upperLeft = index >= channels ? prior[index - channels] : 0;
      const value = source[index];
      target[index] = filter === 0 ? value
        : filter === 1 ? (value + left) & 0xff
          : filter === 2 ? (value + up) & 0xff
            : filter === 3 ? (value + Math.floor((left + up) / 2)) & 0xff
              : filter === 4 ? (value + paeth(left, up, upperLeft)) & 0xff
                : (() => { throw new CaptureInvalidError(`Unsupported PNG filter ${filter}`); })();
    }
    target.copy(prior);
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0, pixel = 0; index < raw.length; index += channels, pixel += 4) {
    rgba[pixel] = raw[index];
    rgba[pixel + 1] = raw[index + 1];
    rgba[pixel + 2] = raw[index + 2];
    rgba[pixel + 3] = channels === 4 ? raw[index + 3] : 255;
  }
  return { width, height, rgba };
}

function pixelMetrics(first: Buffer, second: Buffer): { pixelDiffCount: number; maxChannelDelta: number; width: number; height: number } {
  const a = decodePng(first);
  const b = decodePng(second);
  if (a.width !== b.width || a.height !== b.height) throw new CaptureInvalidError("PNG dimensions differ between samples");
  let pixelDiffCount = 0;
  let maxChannelDelta = 0;
  for (let index = 0; index < a.rgba.length; index += 4) {
    let differs = false;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(a.rgba[index + channel] - b.rgba[index + channel]);
      if (delta > 0) differs = true;
      if (delta > maxChannelDelta) maxChannelDelta = delta;
    }
    if (differs) pixelDiffCount += 1;
  }
  return { pixelDiffCount, maxChannelDelta, width: a.width, height: a.height };
}

/** Seed only the test profile; production settings storage is never changed by this helper. */
export async function seedSidePanelSettings(worker: Worker): Promise<void> {
  await worker.evaluate(async settings => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set(settings);
  }, SIDE_PANEL_SETTINGS_SEED);
  const readback = await worker.evaluate(async keys => await chrome.storage.local.get(keys), SIDE_PANEL_SETTING_KEYS);
  if (stableJson(readback) !== stableJson(SIDE_PANEL_SETTINGS_SEED)) {
    throw new CaptureInvalidError("Deterministic extension settings seed readback did not match");
  }
}

export async function loadSidePanelHostFixture(context: import("@playwright/test").BrowserContext, name = "short.html", route = "/c/sidepanel-settings-clean"): Promise<Page> {
  const page = context.pages()[0] ?? await context.newPage();
  const html = await fs.readFile(path.resolve("tests/fixtures/chatgpt", name), "utf8");
  await page.route("https://chatgpt.com/**", request => request.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`https://chatgpt.com${route}`);
  await page.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });
  return page;
}

async function listFiles(root: string, prefix = ""): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(root, relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files.sort();
}

export async function readExtensionRuntimeIdentity(worker: Worker, extensionRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist")) {
  let files: string[];
  try {
    files = await listFiles(extensionRoot);
  } catch (error) {
    throw new CaptureInvalidError(`Extension runtime profile is unavailable at ${extensionRoot}: ${String(error)}`, "BLOCKED_RUNTIME_PROFILE_UNAVAILABLE");
  }
  const hashes = await Promise.all(files.map(async relative => {
    const digest = createHash("sha256").update(await fs.readFile(path.join(extensionRoot, relative))).digest("hex");
    return { relative, digest };
  }));
  const aggregate = createHash("sha256");
  for (const file of hashes) aggregate.update(`${file.relative}\0${file.digest}\n`);
  const manifestHash = hashes.find(file => file.relative === "manifest.json")?.digest;
  if (!manifestHash) throw new CaptureInvalidError("Extension manifest.json is missing from dist");
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  const localManifest = JSON.parse(await fs.readFile(path.join(extensionRoot, "manifest.json"), "utf8")) as unknown;
  if (stableJson(localManifest) !== stableJson(manifest)) {
    throw new CaptureInvalidError("Local dist manifest does not match the running extension manifest");
  }
  return {
    extensionRoot,
    buildFileCount: files.length,
    buildContentAggregate: aggregate.digest("hex"),
    manifestHash,
    extensionId: new URL(worker.url()).hostname,
    serviceWorkerUrl: worker.url(),
    manifestName: manifest.name,
    manifestVersion: manifest.version,
    manifestMatchesRuntime: true,
  };
}

async function readSnapshot(page: Page): Promise<CaptureSettleSnapshot> {
  return await page.evaluate(expectedQuickActions => {
    const expectedQuickActionIds = expectedQuickActions.map(action => action.id);
    const panelIds = [
      "conversation-tab",
      "settings-tab",
      "quick-actions-tab",
      "conversation-panel",
      "settings-panel",
      "quick-actions-panel",
      "sidepanel-settings-form",
      "retainedMessages",
      "collapseThreshold",
      "mutationDebounceMs",
      "pinnedPreviewLength",
      "skipWhileStreaming",
      "safeCollapseEnabled",
      "diagnosticsEnabled",
      "composerToolbarCollapsed",
      "sidepanel-quick-actions-list",
    ];
    const visible = (element: Element | null): boolean => {
      if (!(element instanceof HTMLElement) || element.hidden) return false;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };
    const geometry = panelIds.flatMap(id => {
      const element = document.getElementById(id);
      if (!(element instanceof HTMLElement)) return [];
      const rect = element.getBoundingClientRect();
      return [{
        id,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        scrollHeight: element.scrollHeight,
        scrollWidth: element.scrollWidth,
        scrollTop: element.scrollTop,
        scrollLeft: element.scrollLeft,
      }];
    });
    const settings: Record<string, string | boolean> = {};
    for (const id of ["retainedMessages", "collapseThreshold", "mutationDebounceMs", "pinnedPreviewLength"]) {
      const element = document.getElementById(id);
      if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement) settings[id] = element.value;
    }
    for (const id of ["skipWhileStreaming", "safeCollapseEnabled", "diagnosticsEnabled", "composerToolbarCollapsed"]) {
      const element = document.getElementById(id);
      if (element instanceof HTMLInputElement) settings[id] = element.checked;
    }
    const quickActionIds = [...document.querySelectorAll<HTMLElement>("#sidepanel-quick-actions-list .quick-action-editor")]
      .map(element => element.dataset.actionId ?? "");
    const quickActionFields = [...document.querySelectorAll<HTMLElement>("#sidepanel-quick-actions-list .quick-action-editor")].map(element => ({
      id: element.dataset.actionId ?? "",
      label: element.querySelector<HTMLInputElement>('[data-field="label"]')?.value ?? "",
      prompt: element.querySelector<HTMLTextAreaElement>('[data-field="prompt"]')?.value ?? "",
      enabled: element.querySelector<HTMLInputElement>('[data-field="enabled"]')?.checked === true,
    }));
    const generatedIdentifiers = quickActionIds.filter(id => !expectedQuickActionIds.includes(id as (typeof expectedQuickActionIds)[number]));
    const animations = document.documentElement.getAnimations({ subtree: true });
    const animationStates = animations
      .map(animation => ({
        name: (animation as CSSAnimation).animationName || animation.id,
        state: animation.playState,
      }))
      .filter(animation => animation.name !== "performance-card-border-orbit");
    const animatedMedia = [...document.images, ...document.querySelectorAll<HTMLVideoElement>("video")]
      .filter(element => element instanceof HTMLImageElement
        ? /\.gif(?:$|\?)/iu.test(element.currentSrc || element.src)
        : !element.ended && !element.paused)
      .map(element => element.currentSrc || element.src);
    const activeAnimationCount = animationStates.filter(animation => animation.state !== "finished" && animation.state !== "idle").length + animatedMedia.length;
    const activeElement = document.activeElement instanceof HTMLElement
      ? document.activeElement.id || document.activeElement.getAttribute("data-action-id") || document.activeElement.tagName
      : "";
    const focusVisible = document.activeElement instanceof HTMLElement && document.activeElement.matches(":focus-visible");
    const viewport = { width: window.innerWidth, height: window.innerHeight, deviceScaleFactor: window.devicePixelRatio };
    const fontFamily = getComputedStyle(document.body).fontFamily;
    const fontWeight = getComputedStyle(document.body).fontWeight;
    const identity = JSON.stringify({
      ids: panelIds.map(id => {
        const element = document.getElementById(id);
        return {
          id,
          exists: Boolean(element),
          hidden: element instanceof HTMLElement ? element.hidden : null,
          ariaSelected: element?.getAttribute("aria-selected") ?? null,
          ariaLabel: element?.getAttribute("aria-label") ?? null,
          disabled: element instanceof HTMLButtonElement || element instanceof HTMLInputElement ? element.disabled : null,
        };
      }),
      settings,
      quickActionIds,
      quickActionFields,
      activeElement,
      focusVisible,
      viewport,
      fontFamily,
      fontWeight,
      visibility: ["conversation-panel", "settings-panel", "sidepanel-settings-form"].map(id => [id, visible(document.getElementById(id))]),
      settingsStatus: document.getElementById("settings-status")?.textContent?.trim() ?? "",
    });
    const fontStatus = document.fonts.status;
    const fontCheck = document.fonts.check(`400 12px ${fontFamily}`);
    const ready = document.readyState === "complete"
      && document.visibilityState === "visible"
      && fontStatus === "loaded"
      && fontCheck
      && visible(document.getElementById("settings-panel"))
      && visible(document.getElementById("sidepanel-settings-form"))
      && document.getElementById("conversation-panel") instanceof HTMLElement
      && document.getElementById("conversation-panel")?.hidden === true
      && document.getElementById("settings-tab")?.getAttribute("aria-selected") === "true"
      && document.getElementById("conversation-tab")?.getAttribute("aria-selected") === "false"
      && document.getElementById("quick-actions-panel")?.hidden === true
      && settings.retainedMessages === "20"
      && settings.collapseThreshold === "21"
      && settings.mutationDebounceMs === "350"
      && settings.pinnedPreviewLength === "120"
      && settings.skipWhileStreaming === true
      && settings.safeCollapseEnabled === true
      && settings.diagnosticsEnabled === false
      && settings.composerToolbarCollapsed === false
      && (document.getElementById("settings-status")?.textContent?.trim() ?? "") === ""
      && document.querySelectorAll("#settings-form").length === 0
      && quickActionIds.length === expectedQuickActionIds.length
      && new Set(quickActionIds).size === expectedQuickActionIds.length
      && quickActionIds.every((id, index) => id === expectedQuickActionIds[index])
      && quickActionFields.length === expectedQuickActionIds.length
      && quickActionFields.every((field, index) => {
        const expected = expectedQuickActions[index];
        return expected !== undefined
          && field.id === expected.id
          && field.label === expected.label
          && field.prompt === expected.prompt
          && field.enabled === expected.enabled;
      })
      && generatedIdentifiers.length === 0
      && activeAnimationCount === 0;
    const fingerprint = JSON.stringify({ identity, geometry, fontStatus, fontCheck, fontFamily, fontWeight, animationStates, animatedMedia, generatedIdentifiers, activeElement, focusVisible, viewport, quickActionFields });
    return { ready, fingerprint, identity, settings, geometry, fontStatus, fontCheck, fontFamily, fontWeight, activeAnimationCount, activeElement, focusVisible, viewport, generatedIdentifiers, quickActionIds, quickActionFields };
  }, DEFAULT_QUICK_ACTIONS.map(({ id, label, prompt, enabled }) => ({ id, label, prompt, enabled })));
}

async function nextAnimationFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
}

export async function waitForSidePanelCaptureSettle(page: Page, timeoutMs = 3000): Promise<CaptureSettleSnapshot> {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(0, deadline - Date.now());
  const fontReady = await Promise.race([
    page.evaluate(async () => { await document.fonts.ready; }),
    new Promise<false>(resolve => setTimeout(() => resolve(false), remaining())),
  ]);
  if (fontReady === false) throw new CaptureNotSettledError(null, timeoutMs, { reason: "FONT_READINESS_TIMEOUT" });
  let previousFingerprint = "";
  let consecutive = 0;
  let lastSnapshot: CaptureSettleSnapshot | null = null;
  while (Date.now() < deadline) {
    lastSnapshot = await readSnapshot(page);
    if (lastSnapshot.ready && lastSnapshot.fingerprint === previousFingerprint) consecutive += 1;
    else consecutive = lastSnapshot.ready ? 1 : 0;
    previousFingerprint = lastSnapshot.fingerprint;
    if (consecutive >= 3) return lastSnapshot;
    await nextAnimationFrame(page);
  }
  throw new CaptureNotSettledError(lastSnapshot, timeoutMs);
}

export async function captureByteStablePair(page: Page): Promise<{ png: Buffer; sha256: string; width: number; height: number; pixelDiffCount: number; maxChannelDelta: number }> {
  await page.mouse.move(1, 1);
  const viewport = page.viewportSize();
  if (!viewport || viewport.width !== 420 || viewport.height !== 900) {
    throw new CaptureInvalidError("Capture viewport is not the required 420x900 CSS viewport");
  }
  const captureStyle = await page.addStyleTag({
    content: `
      .performance-status-card::before,
      .performance-status-card.updated,
      .performance-status-card .performance-status-metric.changed,
      .performance-status-card .performance-live-dot {
        animation: none !important;
        transform: none !important;
      }
      #performance-observer-count,
      #performance-reconcile-ms,
      #performance-observer-work-ms {
        display: inline-block !important;
        width: 5ch !important;
        min-width: 5ch !important;
        text-align: right !important;
        visibility: hidden !important;
      }
    `,
  });
  let first: Buffer;
  let second: Buffer;
  try {
    first = await page.screenshot({ animations: "allow", caret: "initial", scale: "css", omitBackground: false });
    await nextAnimationFrame(page);
    await nextAnimationFrame(page);
    second = await page.screenshot({ animations: "allow", caret: "initial", scale: "css", omitBackground: false });
  } finally {
    await captureStyle.evaluate(element => element.remove()).catch(() => undefined);
  }
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!first.subarray(0, 8).equals(pngSignature) || !second.subarray(0, 8).equals(pngSignature)) {
    throw new CaptureInvalidError("Capture output is not a PNG");
  }
  const metrics = pixelMetrics(first, second);
  if (metrics.width !== 420 || metrics.height !== 900) throw new CaptureInvalidError(`Capture PNG dimensions are not 420x900: ${JSON.stringify(metrics)}`);
  const firstSha256 = createHash("sha256").update(first).digest("hex");
  const secondSha256 = createHash("sha256").update(second).digest("hex");
  if (!first.equals(second)) {
    throw new CaptureNotSettledError(null, 3000, { firstSha256, secondSha256, ...metrics });
  }
  return { png: first, sha256: firstSha256, width: metrics.width, height: metrics.height, pixelDiffCount: metrics.pixelDiffCount, maxChannelDelta: metrics.maxChannelDelta };
}
