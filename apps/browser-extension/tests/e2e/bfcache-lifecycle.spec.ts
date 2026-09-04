import { expect, test } from "./extension.fixture.js";

test("BFCache suspend and resume preserves restore latch without duplicate controls", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/bfcache-fixture");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(300);
  await page.locator("[data-planloop-floating-logo]").click();
  await page.getByRole("menuitem", { name: "恢復全部" }).click();
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator("[data-planloop-floating-logo] .planloop-floating-logo__badge")).toBeHidden();
});
