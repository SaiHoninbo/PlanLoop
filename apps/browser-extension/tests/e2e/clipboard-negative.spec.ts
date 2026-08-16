import type { Page } from "@playwright/test";
import { expect, test } from "./extension.fixture.js";

const CLIPBOARD_STATUS = "無法讀取剪貼簿，請確認權限後再試。";

function clipboardSend(page: Page) {
  return page.locator('[data-planloop-clipboard-action="true"] [data-planloop-clipboard-mode="send"]');
}

test("permission denied fails closed without mutating the composer or sending", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-permission-denied");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Browser.setPermission", {
    permission: { name: "clipboard-read" },
    setting: "denied",
    origin: "https://chatgpt.com",
  });
  await expect.poll(async () => page.evaluate(async () => {
    const permission = await navigator.permissions.query({ name: "clipboard-read" as PermissionName });
    return permission.state;
  })).toBe("denied");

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
  await clipboardSend(page).click();

  await expect(composer).toHaveValue("保留這份草稿");
  await expect(page.locator('[data-planloop-transient-status="true"]')).toHaveText(CLIPBOARD_STATUS);
  await expect(page.locator("body")).not.toHaveAttribute("data-clipboard-send-count");
});

test("empty clipboard fails closed without changing existing composer text", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-empty");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://chatgpt.com" });
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("");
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
  await clipboardSend(page).click();

  await expect(composer).toHaveValue("既有內容");
  await expect(page.locator('[data-planloop-transient-status="true"]')).toHaveText(CLIPBOARD_STATUS);
  await expect(page.locator("body")).not.toHaveAttribute("data-clipboard-send-count");
});

test("double-send race produces one insertion and one host send", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-double-send");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://chatgpt.com" });
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("競速內容");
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

  await expect(composer).toHaveValue("競速內容");
  await expect(page.locator("body")).toHaveAttribute("data-clipboard-send-count", "1");
  await expect(sendButton).toBeEnabled();
});
