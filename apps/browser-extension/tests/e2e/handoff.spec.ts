import fs from "node:fs/promises";
import { expect, test } from "./extension.fixture.js";

test("captures only an explicit selection and exports the local handoff", async ({ extensionContext, loadFixture }) => {
  const page = await loadFixture("short.html", "/c/selected-context-handoff");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#onboarding-dismiss").click();
  await panel.locator("#handoff-tab").click();

  await expect(panel.locator("#handoff-panel")).toBeVisible();
  await expect(panel.locator("#handoff-preview")).toBeHidden();
  await panel.locator("#capture-selected-context").click();
  await expect(panel.locator("#handoff-status")).toContainText("反白選取內容");

  await page.evaluate(() => {
    const target = document.querySelector<HTMLElement>('[data-message-id="m2"]');
    if (!target) throw new Error("fixture selection target missing");
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await panel.bringToFront();
  await panel.locator("#capture-selected-context").click();
  await expect(panel.locator("#handoff-preview")).toBeVisible();
  await expect(panel.locator("#handoff-selected-context")).toHaveValue("two");
  await expect(panel.locator("#handoff-selected-context")).not.toContainText("one");
  await expect(panel.locator("#handoff-status")).toContainText("尚未儲存或上傳");

  await panel.locator("#handoff-title").fill("Selected answer review");
  await panel.locator("#handoff-goal").fill("Summarize the selected answer.");
  const markdownDownloadPromise = panel.waitForEvent("download");
  await panel.locator("#export-handoff-markdown").click();
  const markdownDownload = await markdownDownloadPromise;
  expect(markdownDownload.suggestedFilename()).toMatch(/planloop-Selected-answer-review\.md$/);
  const markdownPath = await markdownDownload.path();
  expect(markdownPath).not.toBeNull();
  const markdown = await fs.readFile(markdownPath!, "utf8");
  expect(markdown).toContain("# Selected answer review");
  expect(markdown).toContain("> two");
  expect(markdown).not.toContain("/c/selected-context-handoff");

  const jsonDownloadPromise = panel.waitForEvent("download");
  await panel.locator("#export-handoff-json").click();
  const jsonDownload = await jsonDownloadPromise;
  expect(jsonDownload.suggestedFilename()).toMatch(/planloop-Selected-answer-review\.json$/);
  const jsonPath = await jsonDownload.path();
  expect(jsonPath).not.toBeNull();
  const json = JSON.parse(await fs.readFile(jsonPath!, "utf8")) as {
    selectedContext: string;
    executionAuthorization: boolean;
    filesystemAuthorization: boolean;
    repositoryAuthority: boolean;
  };
  expect(json.selectedContext).toBe("two");
  expect(json.executionAuthorization).toBe(false);
  expect(json.filesystemAuthorization).toBe(false);
  expect(json.repositoryAuthority).toBe(false);

  await panel.locator("#clear-handoff").click();
  await expect(panel.locator("#handoff-preview")).toBeHidden();
  await panel.close();
});
