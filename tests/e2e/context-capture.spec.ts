import { expect, test } from "./extension.fixture.js";

test("captures only an in-conversation selection and confirms editable redacted memory", async ({ loadFixture }) => {
  const page = await loadFixture("short.html");

  await page.locator("article").first().evaluate(article => {
    const text = article.querySelector("a")?.firstChild ?? article.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error("fixture message has no text node");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, text.textContent?.length ?? 0);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    article.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });

  const dialog = page.locator("[data-planloop-companion-context-capture-v1]");
  await expect(dialog).toHaveAttribute("role", "dialog");
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  const preview = dialog.locator("[data-planloop-companion-context-capture-preview]");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveValue("one");

  await preview.fill("redacted in memory");
  await dialog.locator("[data-planloop-companion-context-capture-confirm]").click();
  await expect(dialog).toHaveCount(0);
});

test("rejects selection outside a verified conversation message", async ({ loadFixture }) => {
  const page = await loadFixture("short.html");

  await page.evaluate(() => {
    const outside = document.createElement("aside");
    outside.textContent = "outside";
    document.body.append(outside);
    const text = outside.firstChild!;
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    outside.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });

  await expect(page.locator("[data-planloop-companion-context-capture-v1]")).toHaveCount(0);
});
