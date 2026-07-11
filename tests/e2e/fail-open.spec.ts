import { expect, test } from "./extension.fixture.js";

test("selector drift fails open without collapsing", async ({ loadFixture }) => {
  const page = await loadFixture("selector-drift.html");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator("[data-planloop-companion-marker]")).toHaveAttribute("data-planloop-state", "FAIL_OPEN_SELECTOR_UNHEALTHY");
});

test("duplicate identifiers fail open", async ({ loadFixture }) => {
  const page = await loadFixture("duplicate-identifiers.html");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator("[data-planloop-companion-marker]")).toHaveAttribute("data-planloop-state", "FAIL_OPEN_SELECTOR_UNHEALTHY");
});
