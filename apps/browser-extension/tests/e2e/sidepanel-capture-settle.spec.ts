import { expect, test } from "./extension.fixture.js";
import type { Page } from "@playwright/test";
import fs from "node:fs/promises";
import { captureByteStablePair, loadSidePanelHostFixture, readExtensionRuntimeIdentity, seedSidePanelSettings, settingsSeedDigest, SIDE_PANEL_SETTING_KEYS, SIDE_PANEL_SETTINGS_SEED, waitForSidePanelCaptureSettle } from "./captureSettle.js";

type CaptureRow = {
  run: number;
  coldFingerprint: string;
  warmFingerprint: string;
  coldCaptureSha256: string;
  warmCaptureSha256: string;
  coldPixelDiffCount: number;
  warmPixelDiffCount: number;
  coldMaxChannelDelta: number;
  warmMaxChannelDelta: number;
  consoleErrors: string[];
  hostConsoleErrors: string[];
  hostPageErrors: string[];
  panelConsoleErrors: string[];
  panelPageErrors: string[];
  [key: string]: unknown;
};

async function expectLivePerformanceMetrics(panel: Page): Promise<void> {
  await expect(panel.locator("#performance-observer-count")).toHaveText(/^\d+ 次$/);
  await expect(panel.locator("#performance-reconcile-ms")).toHaveText(/^\d+(?:\.\d+)?$/);
  await expect(panel.locator("#performance-observer-work-ms")).toHaveText(/^\d+(?:\.\d+)?$/);
}

test.use({ trace: "off" });

test("sidepanel-settings-clean capture settles deterministically in cold and warm state", async ({ newExtensionContext }, testInfo) => {
  test.setTimeout(120_000);
  const captures: CaptureRow[] = [];
  for (let run = 0; run < 3; run += 1) {
    const extensionContext = await newExtensionContext();
    const hostPage = await loadSidePanelHostFixture(extensionContext);
    const hostConsoleErrors: string[] = [];
    const hostPageErrors: string[] = [];
    hostPage.on("console", message => { if (message.type() === "error") hostConsoleErrors.push(message.text()); });
    hostPage.on("pageerror", error => hostPageErrors.push(error.message));
    const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
    await seedSidePanelSettings(worker);
    const runtimeIdentity = await readExtensionRuntimeIdentity(worker);
    expect(runtimeIdentity.buildFileCount).toBeGreaterThan(0);
    expect(runtimeIdentity.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(runtimeIdentity.extensionId).toMatch(/^[a-p]{32}$/);
    const browserVersion = extensionContext.browser()?.version() ?? "";
    expect(browserVersion).not.toBe("");
    const panel = await extensionContext.newPage();
    const consoleErrors: string[] = [];
    const panelPageErrors: string[] = [];
    panel.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    panel.on("pageerror", error => panelPageErrors.push(error.message));
    await panel.setViewportSize({ width: 420, height: 900 });
    await panel.goto(`chrome-extension://${runtimeIdentity.extensionId}/sidepanel.html`, { waitUntil: "domcontentloaded" });
    await expect(panel.locator("#conversation-panel")).toBeVisible();
    await panel.locator("#settings-tab").click();
    await expect(panel.locator("#sidepanel-settings-form")).toBeVisible();
    await panel.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await panel.mouse.move(1, 1);
    const coldSnapshot = await waitForSidePanelCaptureSettle(panel);
    await expectLivePerformanceMetrics(panel);
    const coldCapture = await captureByteStablePair(panel);

    await panel.reload({ waitUntil: "domcontentloaded" });
    const warmStorage = await worker.evaluate(async keys => await chrome.storage.local.get(keys), SIDE_PANEL_SETTING_KEYS);
    expect(warmStorage).toEqual(SIDE_PANEL_SETTINGS_SEED);
    await expect(panel.locator("#conversation-panel")).toBeVisible();
    await panel.locator("#settings-tab").click();
    await expect(panel.locator("#sidepanel-settings-form")).toBeVisible();
    await panel.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await panel.mouse.move(1, 1);
    const warmSnapshot = await waitForSidePanelCaptureSettle(panel);
    await expectLivePerformanceMetrics(panel);
    const warmCapture = await captureByteStablePair(panel);
    captures.push({
      run,
      runtimeIdentity,
      browserVersion,
      profileState: "disposable-cold-then-warm-reload",
      settingsSeedDigest: settingsSeedDigest(),
      coldFingerprint: coldSnapshot.fingerprint,
      warmFingerprint: warmSnapshot.fingerprint,
      coldCaptureSha256: coldCapture.sha256,
      warmCaptureSha256: warmCapture.sha256,
      coldPixelDiffCount: coldCapture.pixelDiffCount,
      warmPixelDiffCount: warmCapture.pixelDiffCount,
      coldMaxChannelDelta: coldCapture.maxChannelDelta,
      warmMaxChannelDelta: warmCapture.maxChannelDelta,
      captureTimestamps: { cold: new Date().toISOString(), warm: new Date().toISOString() },
      consoleErrors: [...hostConsoleErrors, ...hostPageErrors, ...consoleErrors, ...panelPageErrors],
      hostConsoleErrors: [...hostConsoleErrors],
      hostPageErrors: [...hostPageErrors],
      panelConsoleErrors: [...consoleErrors],
      panelPageErrors: [...panelPageErrors],
      screenshot: { animations: "allow", caret: "initial", scale: "css", omitBackground: false, exactPngBytes: true },
    });
    const coldPath = testInfo.outputPath(`sidepanel-settings-clean-${run}-cold.png`);
    const warmPath = testInfo.outputPath(`sidepanel-settings-clean-${run}-warm.png`);
    await fs.writeFile(coldPath, coldCapture.png);
    await fs.writeFile(warmPath, warmCapture.png);
    await testInfo.attach(`sidepanel-settings-clean-${run}-cold.png`, { path: coldPath, contentType: "image/png" });
    await testInfo.attach(`sidepanel-settings-clean-${run}-warm.png`, { path: warmPath, contentType: "image/png" });
    await panel.close();
    await hostPage.close();
  }
  const captureHashes = captures.flatMap(capture => [capture.coldCaptureSha256, capture.warmCaptureSha256]);
  const settledFingerprints = captures.flatMap(capture => [capture.coldFingerprint, capture.warmFingerprint]);
  const pixelDiffCounts = captures.flatMap(capture => [capture.coldPixelDiffCount, capture.warmPixelDiffCount]);
  const maxChannelDeltas = captures.flatMap(capture => [capture.coldMaxChannelDelta, capture.warmMaxChannelDelta]);
  const consoleErrors = captures.flatMap(capture => capture.consoleErrors);
  const aggregateAssertions = {
    expectedRunCount: captures.length === 3,
    expectedCaptureCount: captures.length * 2 === 6,
    uniqueCaptureSha256Count: new Set(captureHashes).size,
    allCaptureSha256Identical: new Set(captureHashes).size === 1,
    uniqueSettledFingerprintCount: new Set(settledFingerprints).size,
    allSettledFingerprintsIdentical: new Set(settledFingerprints).size === 1,
    allPixelDiffCountZero: pixelDiffCounts.every(value => value === 0),
    allMaxChannelDeltaZero: maxChannelDeltas.every(value => value === 0),
    allConsoleErrorsEmpty: consoleErrors.length === 0,
    allHostConsoleErrorsEmpty: captures.every(capture => capture.hostConsoleErrors.length === 0),
    allHostPageErrorsEmpty: captures.every(capture => capture.hostPageErrors.length === 0),
    allPanelConsoleErrorsEmpty: captures.every(capture => capture.panelConsoleErrors.length === 0),
    allPanelPageErrorsEmpty: captures.every(capture => capture.panelPageErrors.length === 0),
  };
  const matrix = {
    captureNormalization: [
      "#performance-observer-count",
      "#performance-reconcile-ms",
      "#performance-observer-work-ms",
    ],
    captures,
    coldCount: captures.length,
    warmCount: captures.length,
    aggregateAssertions,
    captureSha256: captureHashes,
    settledFingerprintCount: new Set(settledFingerprints).size,
    pairwiseNullCount: 0,
    pairwiseMismatchCount: aggregateAssertions.allCaptureSha256Identical && aggregateAssertions.allSettledFingerprintsIdentical ? 0 : 1,
  };
  const matrixPath = testInfo.outputPath("sidepanel-settings-clean-capture-matrix.json");
  await fs.writeFile(matrixPath, JSON.stringify(matrix, null, 2));
  await testInfo.attach("sidepanel-settings-clean-capture-matrix.json", { path: matrixPath, contentType: "application/json" });
  expect(aggregateAssertions.expectedRunCount).toBe(true);
  expect(aggregateAssertions.expectedCaptureCount).toBe(true);
  expect(aggregateAssertions.uniqueCaptureSha256Count).toBe(1);
  expect(aggregateAssertions.uniqueSettledFingerprintCount).toBe(1);
  expect(aggregateAssertions.allPixelDiffCountZero).toBe(true);
  expect(aggregateAssertions.allMaxChannelDeltaZero).toBe(true);
  expect(aggregateAssertions.allConsoleErrorsEmpty).toBe(true);
  expect(aggregateAssertions.allHostConsoleErrorsEmpty).toBe(true);
  expect(aggregateAssertions.allHostPageErrorsEmpty).toBe(true);
  expect(aggregateAssertions.allPanelConsoleErrorsEmpty).toBe(true);
  expect(aggregateAssertions.allPanelPageErrorsEmpty).toBe(true);
});
