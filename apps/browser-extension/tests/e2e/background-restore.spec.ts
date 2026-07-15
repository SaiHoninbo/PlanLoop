import { test, expect } from "./extension.fixture.js";

test("restore latch survives visibility reconciliation without control leaks", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html");
  await page.getByRole("button", { name: "恢復全部" }).click();
  await expect(page.locator("[data-planloop-companion-restore-control-v1]")).toHaveCount(0);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator("[data-planloop-companion-restore-control-v1]")).toHaveCount(0);
});
