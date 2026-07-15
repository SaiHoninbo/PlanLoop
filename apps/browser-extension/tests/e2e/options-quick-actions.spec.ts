import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "./extension.fixture.js";

test("applies department quick-action templates before saving options", async ({ extensionContext }) => {
  const page = await extensionContext.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const state: Record<string, unknown> = {};
    (window as unknown as { __planloopStorage: Record<string, unknown> }).__planloopStorage = state;
    const chromeLike = (window as unknown as { chrome?: Record<string, unknown> }).chrome ?? {};
    chromeLike.storage = {
      local: {
        get: async () => ({ ...state }),
        set: async (value: Record<string, unknown>) => Object.assign(state, value),
        remove: async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete state[key];
        },
      },
    };
    (window as unknown as { chrome: Record<string, unknown> }).chrome = chromeLike;
  });
  await page.goto(pathToFileURL(path.resolve("dist/options.html")).href);
  await page.addScriptTag({ path: path.resolve("dist/options.js") });
  await page.locator("#settings-form").waitFor();
  if (pageErrors.length > 0) throw new Error(pageErrors.join("\n"));

  await page.locator("#quick-actions-tab").click();
  const templateSelect = page.locator("#quick-action-template-pack");
  await expect(templateSelect.locator("option")).toHaveCount(10);
  await templateSelect.selectOption("sales-business");
  await expect(page.locator("#quick-action-template-description")).toContainText("需求訪談");

  let confirmationSeen = false;
  page.once("dialog", async dialog => {
    confirmationSeen = true;
    await dialog.dismiss();
  });
  await page.locator("#apply-quick-action-template-replace").click();
  expect(confirmationSeen).toBe(true);
  await expect(page.locator(".quick-action-editor")).toHaveCount(13);

  await page.locator("#apply-quick-action-template-append").click();
  const actionCount = await page.locator(".quick-action-editor").count();
  expect(actionCount).toBeGreaterThan(13);
  expect(actionCount).toBeLessThanOrEqual(24);
  await expect(page.locator(".quick-action-mode-hint").first()).toContainText("預設高亮：➤ 只插入游標");

  await page.locator("#settings-form button[type='submit']").click();
  await expect.poll(() => page.evaluate(() => {
    const state = (window as unknown as { __planloopStorage: Record<string, unknown> }).__planloopStorage;
    return Array.isArray(state.quickActions) ? state.quickActions.length : 0;
  })).toBe(actionCount);

  await page.close();
});
