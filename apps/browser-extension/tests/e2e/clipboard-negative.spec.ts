import type { Page } from "@playwright/test";
import { expect, test } from "./extension.fixture.js";

const CLIPBOARD_STATUS = "請直接點擊按鈕；未讀取剪貼簿。";

function clipboardSend(page: Page) {
  return page.locator('[data-planloop-clipboard-action="true"] [data-planloop-clipboard-mode="send"]');
}

test("synthetic activation fails closed without requesting, reading, mutating, or sending", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-permission-denied");

  await page.evaluate(() => {
    const send = document.createElement("button");
    send.type = "button";
    send.setAttribute("aria-label", "傳送訊息");
    send.addEventListener("click", () => { document.body.dataset.clipboardSendCount = "1"; });
    document.querySelector("main")?.append(send);
  });
  const composer = page.locator("textarea[aria-label='Message']");
  await composer.fill("保留這份草稿");
  await composer.focus();
  await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>('[data-planloop-clipboard-mode="send"]');
    if (!button) throw new Error("clipboard send button missing");
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  await expect(composer).toHaveValue("保留這份草稿");
  await expect(page.locator('[data-planloop-transient-status="true"]')).toHaveText(CLIPBOARD_STATUS);
  await expect(page.locator("body")).not.toHaveAttribute("data-clipboard-send-count");
});

test("synthetic clipboard activation preserves existing composer text", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-empty");
  await page.evaluate(() => {
    const send = document.createElement("button");
    send.type = "button";
    send.setAttribute("aria-label", "傳送訊息");
    send.addEventListener("click", () => { document.body.dataset.clipboardSendCount = "1"; });
    document.querySelector("main")?.append(send);
  });

  const composer = page.locator("textarea[aria-label='Message']");
  await composer.fill("既有內容");
  await composer.focus();
  await composer.evaluate(element => element.setSelectionRange(1, 1));
  await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>('[data-planloop-clipboard-mode="send"]');
    if (!button) throw new Error("clipboard send button missing");
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  await expect(composer).toHaveValue("既有內容");
  await expect(page.locator('[data-planloop-transient-status="true"]')).toHaveText(CLIPBOARD_STATUS);
  await expect(page.locator("body")).not.toHaveAttribute("data-clipboard-send-count");
});

test("synthetic double-send race is rejected without insertion or host send", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-double-send");
  await page.evaluate(() => {
    const send = document.createElement("button");
    send.type = "button";
    send.setAttribute("aria-label", "傳送訊息");
    send.addEventListener("click", () => {
      const count = Number(document.body.dataset.clipboardSendCount ?? "0");
      document.body.dataset.clipboardSendCount = String(count + 1);
    });
    document.querySelector("main")?.append(send);
  });

  const composer = page.locator("textarea[aria-label='Message']");
  const sendButton = clipboardSend(page);
  await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>('[data-planloop-clipboard-mode="send"]');
    if (!button) throw new Error("clipboard send button missing");
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  await expect(composer).toHaveValue("");
  await expect(page.locator("body")).not.toHaveAttribute("data-clipboard-send-count");
  await expect(sendButton).toBeEnabled();
});
