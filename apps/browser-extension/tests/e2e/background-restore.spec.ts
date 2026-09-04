import { test, expect } from "./extension.fixture.js";

test("restore latch survives visibility reconciliation without launcher leaks", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html");
  await page.locator("[data-planloop-floating-logo]").click();
  await page.getByRole("menuitem", { name: "恢復全部" }).click();
  await expect(page.locator("[data-planloop-floating-logo] .planloop-floating-logo__badge")).toBeHidden();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator("[data-planloop-floating-logo] .planloop-floating-logo__badge")).toBeHidden();
});
