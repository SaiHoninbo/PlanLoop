import { expect, test } from "./extension.fixture.js";

test("selector drift fails open without collapsing", async ({ loadFixture }) => {
  const page = await loadFixture("selector-drift.html");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator("[data-planloop-companion-marker]")).toHaveAttribute("data-planloop-state", "FAIL_OPEN_SELECTOR_UNHEALTHY");
  await expect(page.locator("[data-planloop-transient-status]")).toHaveText(/沒有隱藏任何內容/);
  await expect(page.locator("[data-planloop-transient-status]")).toHaveCount(1);
});

test("duplicate identifiers fail open", async ({ loadFixture }) => {
  const page = await loadFixture("duplicate-identifiers.html");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator("[data-planloop-companion-marker]")).toHaveAttribute("data-planloop-state", "FAIL_OPEN_SELECTOR_UNHEALTHY");
  await expect(page.locator("[data-planloop-transient-status]")).toHaveText(/你仍可正常使用 ChatGPT/);
});

test("does not issue external requests while running the fixture", async ({ loadFixture }) => {
  const page = await loadFixture("short.html", "/c/no-external-requests");
  const externalRequests: string[] = [];
  page.on("request", request => {
    const url = request.url();
    if (url.startsWith("http") && !url.startsWith("https://chatgpt.com/")) externalRequests.push(url);
  });
  await page.waitForTimeout(300);
  expect(externalRequests).toEqual([]);
});
