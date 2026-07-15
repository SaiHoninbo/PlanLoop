import { expect, test } from "./extension.fixture.js";

test("renders quick-action toolbars under the reply and above the composer", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions");
  const panels = page.locator('[data-planloop-quick-actions="true"]');
  const replyPanel = page.locator('[data-planloop-quick-action-location="reply"]');
  const composerPanel = page.locator('[data-planloop-quick-action-location="composer"]');

  await expect(panels).toHaveCount(2);
  await expect(replyPanel.locator('[data-quick-action-main="true"]')).toHaveCount(13);
  await expect(composerPanel.locator('[data-quick-action-main="true"]')).toHaveCount(13);
  await expect(replyPanel.locator('[data-quick-action-main="true"]', { hasText: "重答" })).toBeVisible();
  const firstGroup = composerPanel.locator(".planloop-quick-action-group").first();
  await expect(firstGroup.locator("[data-quick-action-mode='fill']")).toHaveText("➤");
  await expect(firstGroup.locator("[data-quick-action-main='true']")).toHaveText("記事");
  await expect(firstGroup.locator("[data-quick-action-mode='send']")).toHaveText("↵");
  await expect(composerPanel).toBeVisible();
  await expect(composerPanel.locator("xpath=following-sibling::textarea")).toHaveCount(1);
});

test("inserts a quick action at the composer caret with the direct ➤ control", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-fill");
  const composer = page.locator("textarea[aria-label='Message']");
  const action = page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-mode="fill"]');
  const prompt = await page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]').getAttribute("data-quick-action-prompt");

  await composer.fill("原始草稿");
  await composer.evaluate(element => {
    const textarea = element as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(2, 2);
  });
  await action.click();
  await expect(composer).toHaveValue(`原始${prompt}草稿`);
});

test("keeps reply and composer collapse states independently across reloads", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-collapse");
  const replyPanel = page.locator('[data-planloop-quick-action-location="reply"]');
  const composerPanel = page.locator('[data-planloop-quick-action-location="composer"]');

  await replyPanel.locator("[data-planloop-quick-action-collapse='reply']").click();
  await expect(replyPanel.locator("[data-planloop-quick-actions-content]")).toBeHidden();
  await expect(replyPanel.locator("[data-quick-action-main='true']").first()).toBeHidden();
  await expect(composerPanel.locator("[data-quick-action-main='true']").first()).toBeVisible();

  await page.reload();
  await page.locator('[data-planloop-quick-action-location="reply"]').waitFor();
  await expect(page.locator('[data-planloop-quick-action-location="reply"] [data-quick-action-main="true"]').first()).toBeHidden();
  await expect(page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-main="true"]').first()).toBeVisible();
});

test("direct controls do not require changing the persisted clickMode", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-mode");
  const summaryFill = page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-mode="fill"]');
  const summarySend = page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-mode="send"]');
  await expect(summaryFill).toHaveAttribute("aria-pressed", "true");
  await expect(summarySend).toHaveAttribute("aria-pressed", "false");
  await summaryFill.click();
  await expect(summaryFill).toHaveAttribute("aria-pressed", "true");
  await expect(summarySend).toHaveAttribute("aria-pressed", "false");
});

test("inserts and sends once with the direct ↵ control", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-send");
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.testid = "send-button";
    button.addEventListener("click", () => { document.body.dataset.quickActionSent = "true"; });
    document.body.append(button);
  });

  const composer = page.locator("textarea[aria-label='Message']");
  await composer.fill("草稿");
  await composer.focus();
  await composer.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(2, 2));
  const panel = page.locator('[data-planloop-quick-action-location="composer"]');
  await panel.locator('[data-quick-action-id="summary"][data-quick-action-mode="send"]').click();

  await expect(page.locator("body")).toHaveAttribute("data-quick-action-sent", "true");
  await expect(composer).toHaveValue(/草稿請將上一則回答整理成清楚的條列摘要/);
});

test("edits a quick action label and prompt inline", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-inline-edit");
  const panel = page.locator('[data-planloop-quick-action-location="composer"]');
  await panel.locator('[data-quick-action-id="summary"][data-quick-action-main="true"]').click();
  const editor = panel.locator('[data-quick-action-editor="true"]');
  await editor.locator('[data-quick-action-edit-label="true"]').fill("快速摘要");
  await editor.locator('[data-quick-action-edit-prompt="true"]').fill("請用三點摘要");
  await editor.locator('[data-quick-action-edit-prompt="true"]').press("Enter");
  await expect(panel.locator('[data-quick-action-id="summary"][data-quick-action-main="true"]')).toHaveText("快速摘要");
  await page.reload();
  await expect(page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]')).toHaveText("快速摘要");
});

test("reorders a whole quick-action group and persists the order", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-reorder");
  const content = page.locator('[data-planloop-quick-action-location="composer"] [data-planloop-quick-actions-content]');
  const source = content.locator('[data-quick-action-id="note"].planloop-quick-action-group');
  const target = content.locator(".planloop-quick-action-group").first();
  await source.dragTo(target);
  await expect(content.locator(".planloop-quick-action-group").first()).toHaveAttribute("data-quick-action-id", "note");
  await page.reload();
  await expect(page.locator('[data-planloop-quick-action-location="composer"] [data-planloop-quick-actions-content] .planloop-quick-action-group').first()).toHaveAttribute("data-quick-action-id", "note");
});

test("pins an assistant reply with one floating control", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-pin");
  await page.getByRole("button", { name: "恢復全部" }).click();
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);

  const message = page.locator("[data-message-author-role='assistant']").first();
  await message.hover();
  const pin = page.locator('[data-planloop-pin-control="true"]');
  await expect(pin).toBeVisible();
  await pin.click();
  await expect(message).toHaveAttribute("data-planloop-pinned", "true");
});

test("hides the pin control when an assistant has no stable message id", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-pin-invalid");
  await page.getByRole("button", { name: "恢復全部" }).click();
  const message = page.locator("[data-message-author-role='assistant']").first();
  await message.evaluate(element => element.removeAttribute("data-message-id"));
  await message.hover();
  await expect(page.locator('[data-planloop-pin-control="true"]')).toBeHidden();
});
