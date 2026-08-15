import { expect, test } from "./extension.fixture.js";

test("creates, edits, blocks, and clears local workflow cards", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/workflow-status");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#onboarding-dismiss").click();
  await panel.locator("#workflow-status-tab").click();

  await expect(panel.locator("#workflow-status-empty")).toBeVisible();
  await expect(panel.locator("#workflow-status-panel")).toContainText("不代表 Codex、Repo 或 PlanLoop Cloud");
  await panel.locator("#create-workflow-card").click();
  await panel.locator("#workflow-card-title").fill("Edge review");
  await panel.locator("#workflow-card-goal").fill("確認 Edge runtime parity");
  await panel.locator("#workflow-card-status").selectOption("ACTIVE");
  await panel.locator("#workflow-card-next-action").fill("執行完整 E2E");
  await panel.locator("#workflow-card-form").getByRole("button", { name: "儲存工作卡" }).click();
  await expect(panel.locator("#workflow-status-list")).toContainText("Edge review");
  await expect(panel.locator("#workflow-status-list")).toContainText("ACTIVE");
  await expect(panel.locator("#workflow-status-list")).toContainText("更新：");

  const card = panel.locator(".workflow-status-card").first();
  await card.getByRole("button", { name: "編輯" }).click();
  await panel.locator("#workflow-card-status").selectOption("BLOCKED");
  await panel.locator("#workflow-card-blocker").fill("等待 managed runtime prerequisite");
  await panel.locator("#workflow-card-form").getByRole("button", { name: "儲存工作卡" }).click();
  await expect(card).toContainText("BLOCKED");
  await expect(card).toContainText("等待 managed runtime prerequisite");

  const stored = await worker.evaluate(async () => (await chrome.storage.local.get("planloopWorkflowStatusCardsV1")).planloopWorkflowStatusCardsV1 as Array<Record<string, unknown>>);
  expect(stored).toHaveLength(1);
  expect(stored[0]?.selectedContext).toBeUndefined();
  expect(stored[0]?.executionAuthorization).toBe(false);
  expect(stored[0]?.filesystemAuthorization).toBe(false);
  expect(stored[0]?.repositoryAuthority).toBe(false);
  expect(stored[0]?.cloudAuthority).toBe(false);

  panel.once("dialog", dialog => void dialog.dismiss());
  await panel.locator("#clear-workflow-cards").click();
  await expect(panel.locator(".workflow-status-card")).toHaveCount(1);
  panel.once("dialog", dialog => void dialog.accept());
  await panel.locator("#clear-workflow-cards").click();
  await expect(panel.locator("#workflow-status-empty")).toBeVisible();
  await panel.close();
});

test("converts the current Handoff draft into a planned card without storing selected context", async ({ extensionContext, loadFixture }) => {
  const page = await loadFixture("short.html", "/c/workflow-handoff");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#onboarding-dismiss").click();
  await panel.locator("#handoff-tab").click();

  await page.evaluate(() => {
    const target = document.querySelector<HTMLElement>('[data-message-id="m2"]');
    if (!target) throw new Error("selection target missing");
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await panel.bringToFront();
  await panel.locator("#capture-selected-context").click();
  await expect(panel.locator("#handoff-preview")).toBeVisible();
  await panel.locator("#handoff-title").fill("Handoff card");
  await panel.locator("#handoff-goal").fill("整理選取內容");
  await panel.locator("#create-workflow-card-from-handoff").click();
  await expect(panel.locator("#workflow-status-panel")).toBeVisible();
  await expect(panel.locator("#workflow-card-title")).toHaveValue("Handoff card");
  await panel.locator("#workflow-card-form").getByRole("button", { name: "儲存工作卡" }).click();
  await expect(panel.locator("#workflow-status-list")).toContainText("Handoff card");
  await expect(panel.locator("#workflow-status-list")).toContainText("PLANNED");

  const stored = await worker.evaluate(async () => (await chrome.storage.local.get("planloopWorkflowStatusCardsV1")).planloopWorkflowStatusCardsV1 as Array<Record<string, unknown>>);
  expect(stored[0]?.sourceKind).toBe("HANDOFF_DRAFT");
  expect(stored[0]?.selectedContext).toBeUndefined();
  await panel.close();
});
