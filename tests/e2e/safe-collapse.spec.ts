import { expect, test } from "./extension.fixture.js";

test("collapses with the extension data marker and restores without host behavioral attributes", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html");
  const collapsed = page.locator('[data-planloop-companion-collapsed-v1="true"]');
  await expect(collapsed).toHaveCount(280);
  await expect(collapsed.first()).toBeHidden();
  await expect(collapsed.first()).not.toHaveAttribute("inert", "");
  await expect(collapsed.first()).not.toHaveAttribute("aria-hidden", "true");
  await page.getByRole("button", { name: "恢復全部" }).click();
  await expect(collapsed).toHaveCount(0);
  await expect(page.getByRole("link", { name: "message 0" })).toBeVisible();
});
