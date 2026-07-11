import { expect, test } from "./extension.fixture.js";

test("unknown routes use root generation and replacement reconciles once", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/new");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(280);
  await page.evaluate(() => {
    const old = document.querySelector("main")!;
    old.replaceWith(old.cloneNode(true));
  });
  await expect(page.locator("[data-planloop-companion-marker]")).toHaveAttribute("data-planloop-state", "ACTIVE");
});
