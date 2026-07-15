import { expect, test } from "./extension.fixture.js";

test("binds one existing native rail without changing its geometry or marker order", async ({ loadFixture }) => {
  const page = await loadFixture("native-rail-lite.html", "/c/rail-lite-binding");
  const rail = page.locator("[data-planloop-native-conversation-rail='true']");
  const track = page.locator("[data-planloop-native-conversation-track='true']");
  const buttons = page.locator("[data-planloop-rail-button='true']");

  await expect(rail).toHaveCount(1);
  await expect(track).toHaveCount(1);
  await expect(buttons).toHaveCount(12);
  await expect(page.locator("[data-planloop-rail-preview='true']")).toHaveCount(0);

  const nativeState = await track.locator("button").evaluateAll(nodes => nodes.map(button => ({
    label: button.getAttribute("aria-label"),
    current: button.getAttribute("aria-current"),
  })));
  expect(nativeState).toEqual(Array.from({ length: 12 }, (_, index) => ({
    label: `Prompt ${index + 1}`,
    current: null,
  })));
});

test("unknown marker hover stays native and a gap delegates exactly once", async ({ loadFixture }) => {
  const page = await loadFixture("native-rail-lite.html", "/c/rail-lite-interaction");
  const track = page.locator("[data-planloop-native-conversation-track='true']");
  const box = await track.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect(page.locator("[data-planloop-rail-preview='true'][data-visible='true']")).toHaveCount(0);

  await page.evaluate(() => {
    const nativeTrack = document.querySelector<HTMLElement>(".no-scrollbar");
    if (!nativeTrack) throw new Error("native track missing");
    const rect = nativeTrack.getBoundingClientRect();
    nativeTrack.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }));
  });
  await expect(page.locator("body")).toHaveAttribute("data-native-clicks", "1");
});
