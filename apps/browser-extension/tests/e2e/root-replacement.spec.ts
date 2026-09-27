import { expect, test } from "./extension.fixture.js";
import type { Page } from "@playwright/test";

async function settleLayout(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

test("remounts one composer toolbar after replacing a nested conversation root", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-nested-root-replacement");
  const toolbarSelector = '[data-planloop-quick-action-location="composer"]';
  await expect(page.locator(toolbarSelector)).toHaveCount(1);

  await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("main");
    if (!main) throw new Error("initial conversation root missing");
    const stableBodyChild = document.createElement("div");
    stableBodyChild.id = "stable-chat-shell";
    const nestedShell = document.createElement("div");
    nestedShell.id = "nested-chat-shell";
    main.before(stableBodyChild);
    stableBodyChild.append(nestedShell);
    nestedShell.append(main);
  });
  await expect(page.locator("#stable-chat-shell #nested-chat-shell main")).toHaveCount(1);
  await settleLayout(page);

  await page.evaluate(() => {
    const nestedShell = document.querySelector<HTMLElement>("#nested-chat-shell");
    if (!nestedShell) throw new Error("nested conversation shell missing");
    const replacementShell = document.createElement("div");
    replacementShell.id = "nested-chat-shell";
    const replacementMain = document.createElement("main");
    replacementMain.id = "replacement-main";
    const assistant = document.createElement("article");
    assistant.dataset.messageAuthorRole = "assistant";
    assistant.dataset.messageId = "replacement-answer";
    assistant.textContent = "Replacement conversation";
    const composer = document.createElement("textarea");
    composer.setAttribute("aria-label", "Message");
    replacementMain.append(assistant, composer);
    replacementShell.append(replacementMain);
    nestedShell.replaceWith(replacementShell);
  });

  const replacementToolbar = page.locator(`#replacement-main ${toolbarSelector}`);
  await expect(replacementToolbar).toHaveCount(1);
  await expect(page.locator(toolbarSelector)).toHaveCount(1);
  expect(await replacementToolbar.evaluate(toolbar => toolbar.nextElementSibling?.matches("textarea[aria-label='Message']"))).toBe(true);
});
