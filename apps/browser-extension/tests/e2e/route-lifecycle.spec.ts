import { expect, test } from "./extension.fixture.js";

test("unknown routes use root generation and replacement reconciles once", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/new");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(300);
  await page.evaluate(() => {
    const old = document.querySelector("main")!;
    old.replaceWith(old.cloneNode(true));
  });
  await expect(page.locator("[data-planloop-companion-marker]")).toHaveAttribute("data-planloop-state", "ACTIVE");
});

test("conversation replacement waits for a burst of messages to settle", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/settle-fixture");
  const collapsed = page.locator('[data-planloop-companion-collapsed-v1="true"]');
  await expect(collapsed).toHaveCount(300);

  await page.evaluate(() => {
    const previousRoot = document.querySelector("main")!;
    const nextRoot = document.createElement("main");
    previousRoot.replaceWith(nextRoot);

    for (let batch = 0; batch < 5; batch += 1) {
      window.setTimeout(() => {
        const fragment = document.createDocumentFragment();
        for (let offset = 0; offset < 12; offset += 1) {
          const message = document.createElement("div");
          const ordinal = batch * 12 + offset;
          message.dataset.messageAuthorRole = ordinal % 2 === 0 ? "user" : "assistant";
          message.dataset.messageId = `settle-${ordinal}`;
          message.textContent = `settling message ${ordinal}`;
          fragment.append(message);
        }
        nextRoot.append(fragment);
      }, batch * 100);
    }
  });

  await page.waitForTimeout(300);
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(40, { timeout: 2_000 });
});

test("rebuilds the composer toolbar after a hidden composer becomes usable", async ({ loadFixture }) => {
  const page = await loadFixture("short.html", "/c/composer-readiness");
  const toolbar = page.locator('[data-planloop-quick-action-location="composer"]');
  await expect(toolbar).toHaveCount(1);

  await page.evaluate(() => {
    document.querySelector('[data-planloop-quick-actions="true"]')?.remove();
    const composer = document.querySelector<HTMLElement>("textarea[aria-label='Message']");
    if (!composer) throw new Error("composer missing");
    composer.style.display = "none";
    const root = document.querySelector("main");
    if (!root) throw new Error("conversation root missing");
    root.replaceWith(root.cloneNode(true));
  });
  await expect(toolbar).toHaveCount(0);

  await page.evaluate(() => {
    const composer = document.querySelector<HTMLElement>("textarea[aria-label='Message']");
    if (!composer) throw new Error("composer missing");
    composer.style.display = "block";
  });
  await expect(toolbar).toHaveCount(1, { timeout: 5_000 });
});
