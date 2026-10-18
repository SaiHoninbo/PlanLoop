import { expect, test } from "./extension.fixture.js";
import type { BrowserContext, Page } from "@playwright/test";

const GPL_MA_PROMPT = "GPL MA fill-only verification draft";

async function configureGplMaAction(extensionContext: BrowserContext): Promise<void> {
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  await worker.evaluate(async prompt => {
    await chrome.storage.local.set({
      safeCollapseEnabled: false,
      quickActions: [{
        id: "gpl-ma-verification",
        label: "GPL MA",
        prompt,
        enabled: true,
        clickMode: "fill",
      }],
      pinnedAssistantMessages: [],
      quickActionToolbarCollapse: { reply: false, composer: false },
    });
  }, GPL_MA_PROMPT);
}

async function recordQuickActionHostEvents(page: Page, actionId = "gpl-ma-verification"): Promise<void> {
  await page.evaluate(id => {
    document.body.dataset.quickActionClickEvents = "[]";
    document.body.dataset.quickActionNativeSendClicks = "0";
    document.body.dataset.quickActionSubmitEvents = "0";
    document.body.dataset.quickActionLineBreakEvents = "0";
    document.addEventListener("click", event => {
      const path = event.composedPath();
      const button = path.find(node => node instanceof HTMLButtonElement && node.dataset.quickActionId === id);
      if (button instanceof HTMLButtonElement) {
        const events = JSON.parse(document.body.dataset.quickActionClickEvents ?? "[]") as Array<Record<string, unknown>>;
        events.push({
          trusted: event.isTrusted,
          targetTag: event.target instanceof Element ? event.target.tagName : "unknown",
          targetIsButton: event.target === button,
          targetIsMain: button.dataset.quickActionMain === "true",
          commandMode: button.dataset.quickActionMode,
          pathHasButton: path.includes(button),
        });
        document.body.dataset.quickActionClickEvents = JSON.stringify(events);
      }
      if (path.some(node => node instanceof HTMLButtonElement && node.dataset.testid === "send-button")) {
        document.body.dataset.quickActionNativeSendClicks = String(Number(document.body.dataset.quickActionNativeSendClicks ?? "0") + 1);
      }
    }, true);
    document.querySelector("form[data-chatgpt-composer]")?.addEventListener("submit", () => {
      document.body.dataset.quickActionSubmitEvents = String(Number(document.body.dataset.quickActionSubmitEvents ?? "0") + 1);
    }, true);
    document.querySelector("form[data-chatgpt-composer] textarea")?.addEventListener("beforeinput", event => {
      const inputType = (event as InputEvent).inputType;
      if (inputType === "insertLineBreak" || inputType === "insertParagraph" || inputType === "insertHTML") {
        document.body.dataset.quickActionLineBreakEvents = String(Number(document.body.dataset.quickActionLineBreakEvents ?? "0") + 1);
      }
    }, true);
    document.querySelector("form[data-chatgpt-composer] textarea")?.addEventListener("input", event => {
      const inputType = (event as InputEvent).inputType;
      if (inputType === "insertLineBreak" || inputType === "insertParagraph" || inputType === "insertHTML") {
        document.body.dataset.quickActionLineBreakEvents = String(Number(document.body.dataset.quickActionLineBreakEvents ?? "0") + 1);
      }
    }, true);
  }, actionId);
}

async function userMessageCount(page: Page): Promise<number> {
  return page.locator("main > article[data-message-author-role='user']").count();
}

async function settleLayout(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

async function toolbarGeometry(page: Page): Promise<{
  viewportWidth: number;
  main: { left: number; right: number; width: number };
  composer: { left: number; right: number; width: number };
  toolbar: { left: number; right: number; width: number };
}> {
  return page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("main");
    const composer = document.querySelector<HTMLElement>("textarea[aria-label='Message'], [contenteditable='true']");
    const toolbar = document.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']");
    if (!main || !composer || !toolbar) throw new Error("RWD geometry surface missing");
    const rect = (element: HTMLElement) => {
      const value = element.getBoundingClientRect();
      return { left: value.left, right: value.right, width: value.width };
    };
    return { viewportWidth: document.documentElement.clientWidth, main: rect(main), composer: rect(composer), toolbar: rect(toolbar) };
  });
}

test("expands the composer toolbar across the verified main bounds", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-rwd-wide");
  await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("main");
    const composer = document.querySelector<HTMLElement>("textarea[aria-label='Message']");
    const composerForm = document.querySelector<HTMLElement>("form[data-chatgpt-composer]");
    const panel = main?.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']");
    if (!main || !composer || !composerForm || !panel) throw new Error("RWD fixture surface missing");
    main.style.width = "1200px";
    main.style.margin = "0 auto";
    const shell = document.createElement("div");
    shell.style.cssText = "width:640px;margin:0 auto;overflow:visible";
    main.insertBefore(shell, panel);
    shell.append(panel, composerForm);
    composerForm.style.width = "100%";
    composer.style.display = "block";
    composer.style.width = "100%";
    composer.style.margin = "0";
  });
  await settleLayout(page);

  const metrics = await toolbarGeometry(page);
  const safeMargin = Math.min(32, Math.max(12, metrics.viewportWidth * 0.02));
  expect(metrics.toolbar.width).toBeGreaterThan(metrics.composer.width);
  expect(Math.abs(metrics.toolbar.left - (Math.max(0, metrics.main.left) + safeMargin))).toBeLessThan(2);
  expect(metrics.toolbar.right).toBeLessThanOrEqual(Math.min(metrics.main.right, metrics.viewportWidth) - safeMargin + 2);
});

test("recomputes toolbar geometry after a viewport resize without translation oscillation", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-rwd-resize");
  await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("main");
    const composer = document.querySelector<HTMLElement>("textarea[aria-label='Message']");
    const composerForm = document.querySelector<HTMLElement>("form[data-chatgpt-composer]");
    const panel = main?.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']");
    if (!main || !composer || !composerForm || !panel) throw new Error("RWD fixture surface missing");
    main.style.width = "1200px";
    main.style.margin = "0 auto";
    const shell = document.createElement("div");
    shell.style.cssText = "width:640px;margin:0 auto;overflow:visible";
    main.insertBefore(shell, panel);
    shell.append(panel, composerForm);
    composerForm.style.width = "100%";
    composer.style.display = "block";
    composer.style.width = "100%";
    composer.style.margin = "0";
  });
  await settleLayout(page);
  const before = await toolbarGeometry(page);

  await page.setViewportSize({ width: 900, height: 900 });
  await settleLayout(page);
  const after = await toolbarGeometry(page);
  await settleLayout(page);
  const stable = await toolbarGeometry(page);
  const safeMargin = Math.min(32, Math.max(12, after.viewportWidth * 0.02));

  expect(after.toolbar.width).toBeLessThan(before.toolbar.width);
  expect(Math.abs(after.toolbar.left - (Math.max(0, after.main.left) + safeMargin))).toBeLessThan(2);
  expect(Math.abs(stable.toolbar.left - (Math.max(0, stable.main.left) + safeMargin))).toBeLessThan(1);
  expect(Math.abs(after.toolbar.left - stable.toolbar.left)).toBeLessThan(1);
  expect(Math.abs(after.toolbar.width - stable.toolbar.width)).toBeLessThan(1);
  expect(after.toolbar.right).toBeLessThanOrEqual(Math.min(after.main.right, after.viewportWidth) - safeMargin + 2);
});

test("wraps narrow content-width actions and preserves the send control for long labels", async ({ extensionContext, loadFixture }) => {
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      safeCollapseEnabled: false,
      quickActions: [{
        id: "long-label",
        label: "超長快捷鈕標籤".repeat(8),
        prompt: "請保留這個測試提示",
        enabled: true,
        clickMode: "fill",
      }],
      quickActionToolbarCollapse: { reply: false, composer: false },
    });
  });
  const page = await loadFixture("short.html", "/c/quick-actions-rwd-narrow");
  await page.setViewportSize({ width: 360, height: 900 });
  await settleLayout(page);

  const result = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']");
    const label = panel?.querySelector<HTMLElement>("[data-quick-action-main='true']");
    const send = panel?.querySelector<HTMLElement>("[data-quick-action-mode='send']");
    const groups = panel ? [...panel.querySelectorAll<HTMLElement>(".planloop-quick-action-group")] : [];
    if (!panel || !label || !send) throw new Error("narrow RWD surface missing");
    const tops = new Set(groups.map(group => Math.round(group.getBoundingClientRect().top)));
    return {
      viewportWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      panelWidth: panel.getBoundingClientRect().width,
      labelClientWidth: label.clientWidth,
      labelScrollWidth: label.scrollWidth,
      sendWidth: send.getBoundingClientRect().width,
      rowCount: tops.size,
    };
  });

  expect(result.panelWidth).toBeLessThanOrEqual(result.viewportWidth - 24 + 2);
  expect(result.scrollWidth).toBeLessThanOrEqual(result.viewportWidth + 1);
  expect(result.rowCount).toBeGreaterThan(1);
  expect(result.labelScrollWidth).toBeGreaterThan(result.labelClientWidth);
  expect(result.sendWidth).toBeGreaterThan(0);
});

test("renders only the input quick-action toolbar above the composer", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions");
  const panels = page.locator('[data-planloop-quick-actions="true"]');
  const composerPanel = page.locator('[data-planloop-quick-action-location="composer"]');

  await expect(panels).toHaveCount(1);
  await expect(page.locator('[data-planloop-quick-action-location="reply"]')).toHaveCount(0);
  await expect(composerPanel.locator('[data-quick-action-main="true"]')).toHaveCount(14);
  const firstGroup = composerPanel.locator(".planloop-quick-action-group").first();
  await expect(firstGroup.locator("[data-quick-action-main='true']")).toHaveText("記事");
  await expect(firstGroup.locator("[data-quick-action-main='true']")).toHaveAttribute("data-quick-action-mode", "fill");
  await expect(firstGroup.locator("[data-quick-action-main='true']")).toHaveAttribute("title", /只填入，不送出/);
  await expect(firstGroup.locator("[data-quick-action-mode='send']")).toHaveText("↵");
  await expect(composerPanel.locator("[data-quick-action-edit='true']")).toHaveCount(0);
  await expect(composerPanel.locator(".planloop-quick-action-group[draggable='true']")).toHaveCount(0);
  await expect(composerPanel).toBeVisible();
  await expect(composerPanel.locator("xpath=following-sibling::form[@data-chatgpt-composer]")).toHaveCount(1);
});
test("renders the fixed clipboard action after configured quick actions", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard");
  const clipboardGroup = page.locator('[data-planloop-clipboard-action="true"]');

  await expect(clipboardGroup).toHaveCount(1);
  await expect(clipboardGroup.locator("[data-planloop-clipboard-main='true']")).toHaveText("貼上剪貼簿");
  await expect(clipboardGroup.locator("[data-planloop-clipboard-main='true']")).toHaveAttribute("data-planloop-clipboard-mode", "fill");
  await expect(clipboardGroup.locator("[data-planloop-clipboard-main='true']")).toHaveAttribute("title", /只貼上.*不送出/);
  await expect(clipboardGroup.locator("[data-planloop-clipboard-mode='send']")).toHaveText("↵");
});

test("keeps the fixed clipboard action available with zero configured actions and no assistant reply", async ({ extensionContext, loadFixture }) => {
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      safeCollapseEnabled: false,
      quickActions: [],
      pinnedAssistantMessages: [],
      quickActionToolbarCollapse: { reply: false, composer: false },
    });
  });
  const page = await loadFixture("short.html", "/c/quick-actions-zero-config");
  await page.evaluate(() => {
    document.querySelector("[data-message-author-role=\"assistant\"]")?.remove();
  });

  const clipboardGroup = page.locator("[data-planloop-clipboard-action=\"true\"]");
  await expect(clipboardGroup).toHaveCount(1);
  await expect(clipboardGroup.locator("[data-planloop-clipboard-main=\"true\"]")).toHaveText("貼上剪貼簿");
  await expect(page.locator("[data-message-author-role=\"assistant\"]")).toHaveCount(0);
});

test("clipboard send waits for the composer form's delayed native send button", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-send");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://chatgpt.com" });
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("第一行\n第二行");
    const send = document.querySelector<HTMLButtonElement>("form[data-chatgpt-composer] [data-testid='send-button']");
    if (!send) throw new Error("composer form send control missing");
    send.disabled = true;
    window.setTimeout(() => { send.disabled = false; }, 75);
  });

  const composer = page.locator("textarea[aria-label='Message']");
  await composer.focus();
  const initialUserMessages = await userMessageCount(page);
  const clipboardGroup = page.locator('[data-planloop-clipboard-action="true"]');
  await clipboardGroup.locator("[data-planloop-clipboard-mode='send']").click();
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "1");
  await expect(page.locator("main > article[data-testid='host-user-message']").last()).toHaveText("第一行\n第二行");
  expect(await userMessageCount(page)).toBe(initialUserMessages + 1);
});

test("clipboard send uses an external host send control associated with the composer form", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-send");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://chatgpt.com" });
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("第一行\n第二行");
    const form = document.querySelector<HTMLFormElement>("form[data-chatgpt-composer]");
    const nativeSend = form?.querySelector<HTMLButtonElement>("[data-testid='send-button']");
    if (!form || !nativeSend || !form.id) throw new Error("composer form send control missing");
    nativeSend.disabled = true;
    const send = document.createElement("button");
    send.type = "button";
    send.setAttribute("aria-label", "Send message");
    send.setAttribute("form", form.id);
    send.disabled = true;
    send.addEventListener("click", () => {
      form.requestSubmit();
    });
    document.querySelector("main")?.append(send);
    window.setTimeout(() => { send.disabled = false; }, 75);
  });

  const composer = page.locator("textarea[aria-label='Message']");
  await composer.focus();
  const initialUserMessages = await userMessageCount(page);
  const clipboardGroup = page.locator('[data-planloop-clipboard-action="true"]');
  await clipboardGroup.locator("[data-planloop-clipboard-mode='send']").click();
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "1");
  await expect(page.locator("main > article[data-testid='host-user-message']").last()).toHaveText("第一行\n第二行");
  expect(await userMessageCount(page)).toBe(initialUserMessages + 1);
});

test("sends long clipboard text after host readiness and DOM replacement in the original click", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-long-clipboard-send");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://chatgpt.com" });
  const clipboardText = "Long clipboard report line.\n".repeat(80);
  await page.evaluate(async text => {
    await navigator.clipboard.writeText(text);
    const form = document.querySelector<HTMLFormElement>("form[data-chatgpt-composer]");
    const send = form?.querySelector<HTMLButtonElement>("[data-testid='send-button']");
    const textInput = form?.querySelector<HTMLInputElement>("input[type='file'][accept*='.txt']");
    if (!form || !send || !textInput) throw new Error("long clipboard fixture surface missing");
    send.disabled = true;
    send.addEventListener("click", () => {
      document.body.dataset.clipboardSendControlClickCount = String(Number(document.body.dataset.clipboardSendControlClickCount ?? "0") + 1);
    });
    textInput.addEventListener("change", () => {
      document.body.dataset.longClipboardChars = String(textInput.files?.[0]?.size ?? 0);
      document.body.dataset.clipboardPasteCount = String(Number(document.body.dataset.clipboardPasteCount ?? "0") + 1);
      window.setTimeout(() => { send.disabled = false; }, 100);
    });
    document.addEventListener("click", event => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-planloop-clipboard-mode='send']")) return;
      document.body.dataset.clipboardActionClickCount = String(Number(document.body.dataset.clipboardActionClickCount ?? "0") + 1);
    }, true);
  }, clipboardText);

  const composer = page.locator("textarea[aria-label='Message']");
  await composer.focus();
  const initialUserMessages = await userMessageCount(page);
  await page.locator("[data-planloop-clipboard-mode='send']").click();
  await expect(page.locator("[data-testid='pasted-text-card']")).not.toHaveAttribute("aria-busy", "true");
  await expect(page.locator("body")).toHaveAttribute("data-long-clipboard-chars", /[1-9][0-9]*/);
  await expect(page.locator("body")).toHaveAttribute("data-clipboard-paste-count", "1");
  await expect(page.locator("body")).toHaveAttribute("data-clipboard-action-click-count", "1");
  await expect(page.locator("body")).toHaveAttribute("data-clipboard-send-control-click-count", "1");
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "1");
  expect(await userMessageCount(page)).toBe(initialUserMessages + 1);
});

test("uses the clipboard main label to fill without sending", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-fill");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://chatgpt.com" });
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("fill only");
  });

  const composer = page.locator("textarea[aria-label='Message']");
  await composer.focus();
  const initialUserMessages = await userMessageCount(page);
  await page.locator("[data-planloop-clipboard-action='true'] [data-planloop-clipboard-main='true']").click();
  await expect(composer).toHaveValue("fill only");
  await page.waitForTimeout(400);
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "0");
  expect(await userMessageCount(page)).toBe(initialUserMessages);
});

test("valid clipboard image attaches without submitting a ChatGPT message", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-clipboard-image-fill");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://chatgpt.com" });
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 2;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("synthetic clipboard image canvas is unavailable");
    context.fillStyle = "#e11d48";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const image = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("synthetic PNG encoding failed")), "image/png");
    });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
  });
  const clipboardTypes = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    return items.flatMap(item => item.types);
  });
  expect(clipboardTypes).toContain("image/png");

  const initialUserMessages = await userMessageCount(page);
  const clipboardFill = page.locator("[data-planloop-clipboard-action='true'] [data-planloop-clipboard-main='true']");
  await clipboardFill.click();
  await expect(clipboardFill).not.toHaveAttribute("aria-busy", "true", { timeout: 15_000 });
  const composerForm = page.locator("form[data-chatgpt-composer]");
  await expect(composerForm.locator("[data-testid='image-attachment']")).toBeVisible();
  await expect(composerForm.locator("img[data-testid='image-attachment-preview']")).toHaveCount(1);
  await expect(page.locator("body")).toHaveAttribute("data-host-attachment-count", "1");
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "0");
  expect(await userMessageCount(page)).toBe(initialUserMessages);
});

test("the GPL MA label fills the form composer and leaves host submission unchanged beyond 1.31 seconds", async ({ extensionContext, loadFixture }) => {
  await configureGplMaAction(extensionContext);
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-gpl-ma-fill-only");
  await recordQuickActionHostEvents(page);
  const composer = page.locator("form[data-chatgpt-composer] textarea[aria-label='Message']");
  const initialUserMessages = await userMessageCount(page);
  const label = page.locator("[data-planloop-quick-action-location='composer'] [data-quick-action-id='gpl-ma-verification'][data-quick-action-main='true']");

  await expect(label).toHaveText("GPL MA");
  await expect(label).toHaveAttribute("title", "GPL MA（只填入，不送出）");
  await label.click();
  await expect(composer).toHaveValue(GPL_MA_PROMPT);
  await page.waitForTimeout(1_700);

  const clickEvents = JSON.parse((await page.locator("body").getAttribute("data-quick-action-click-events")) ?? "[]") as Array<Record<string, unknown>>;
  expect(clickEvents).toHaveLength(1);
  expect(clickEvents[0]).toMatchObject({ trusted: true, targetTag: "BUTTON", targetIsButton: true, targetIsMain: true, commandMode: "fill", pathHasButton: true });
  await expect(page.locator("body")).toHaveAttribute("data-quick-action-submit-events", "0");
  await expect(page.locator("body")).toHaveAttribute("data-quick-action-native-send-clicks", "0");
  await expect(page.locator("body")).toHaveAttribute("data-quick-action-line-break-events", "0");
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "0");
  expect(await userMessageCount(page)).toBe(initialUserMessages);

  // A later trusted user click on ChatGPT's native Send control must still work.
  await page.locator("form[data-chatgpt-composer] [data-testid='send-button']").click();
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "1");
  await expect(page.locator("main > article[data-testid='host-user-message']").last()).toHaveText(GPL_MA_PROMPT);
  expect(await userMessageCount(page)).toBe(initialUserMessages + 1);
});

test("GPL MA clicks at the main-button edge and after hover still target fill only", async ({ extensionContext, loadFixture }) => {
  await configureGplMaAction(extensionContext);
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-gpl-ma-hit-regions");
  await recordQuickActionHostEvents(page);
  const label = page.locator("[data-planloop-quick-action-location='composer'] [data-quick-action-id='gpl-ma-verification'][data-quick-action-main='true']");
  const initialUserMessages = await userMessageCount(page);
  const box = await label.boundingBox();
  if (!box) throw new Error("GPL MA button bounds are unavailable");

  await label.click({ position: { x: Math.max(1, box.width - 1), y: box.height / 2 } });
  await page.waitForTimeout(1_400);
  await label.hover();
  await label.click();
  await page.waitForTimeout(1_400);

  const clickEvents = JSON.parse((await page.locator("body").getAttribute("data-quick-action-click-events")) ?? "[]") as Array<Record<string, unknown>>;
  expect(clickEvents).toHaveLength(2);
  for (const event of clickEvents) {
    expect(event).toMatchObject({ trusted: true, targetTag: "BUTTON", targetIsButton: true, targetIsMain: true, commandMode: "fill", pathHasButton: true });
  }
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "0");
  await expect(page.locator("body")).toHaveAttribute("data-quick-action-submit-events", "0");
  expect(await userMessageCount(page)).toBe(initialUserMessages);
});

test("rapid GPL MA double click targets the button twice and never submits", async ({ extensionContext, loadFixture }) => {
  await configureGplMaAction(extensionContext);
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-gpl-ma-double-click");
  await recordQuickActionHostEvents(page);
  const label = page.locator("[data-planloop-quick-action-location='composer'] [data-quick-action-id='gpl-ma-verification'][data-quick-action-main='true']");
  const initialUserMessages = await userMessageCount(page);

  await label.dblclick({ delay: 40 });
  await page.waitForTimeout(1_700);

  const clickEvents = JSON.parse((await page.locator("body").getAttribute("data-quick-action-click-events")) ?? "[]") as Array<Record<string, unknown>>;
  expect(clickEvents).toHaveLength(2);
  for (const event of clickEvents) {
    expect(event).toMatchObject({ trusted: true, targetTag: "BUTTON", targetIsButton: true, targetIsMain: true, commandMode: "fill", pathHasButton: true });
  }
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "0");
  await expect(page.locator("body")).toHaveAttribute("data-quick-action-submit-events", "0");
  expect(await userMessageCount(page)).toBe(initialUserMessages);
});

test("GPL MA fill remains safe when the host replaces the composer during its input render", async ({ extensionContext, loadFixture }) => {
  await configureGplMaAction(extensionContext);
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-gpl-ma-host-rerender");
  await recordQuickActionHostEvents(page);
  await page.locator("form[data-chatgpt-composer] textarea[aria-label='Message']").evaluate(element => {
    const composer = element as HTMLTextAreaElement;
    composer.addEventListener("input", () => {
      if (document.body.dataset.hostComposerRenders) return;
      const replacement = composer.cloneNode() as HTMLTextAreaElement;
      replacement.value = composer.value;
      composer.replaceWith(replacement);
      document.body.dataset.hostComposerRenders = "1";
    }, { once: true });
  });
  const initialUserMessages = await userMessageCount(page);
  await page.locator("[data-planloop-quick-action-location='composer'] [data-quick-action-id='gpl-ma-verification'][data-quick-action-main='true']").click();
  await expect(page.locator("form[data-chatgpt-composer] textarea[aria-label='Message']")).toHaveValue(GPL_MA_PROMPT);
  await page.waitForTimeout(1_700);

  await expect(page.locator("body")).toHaveAttribute("data-host-composer-renders", "1");
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "0");
  await expect(page.locator("body")).toHaveAttribute("data-quick-action-submit-events", "0");
  await expect(page.locator("[data-planloop-quick-action-location='composer']")).toHaveCount(1);
  expect(await userMessageCount(page)).toBe(initialUserMessages);
});

test("the right quick-action arrow submits exactly one message through the host form", async ({ extensionContext, loadFixture }) => {
  await configureGplMaAction(extensionContext);
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-gpl-ma-send");
  const initialUserMessages = await userMessageCount(page);
  await page.locator("[data-planloop-quick-action-location='composer'] [data-quick-action-id='gpl-ma-verification'][data-quick-action-main='true']").hover();
  await page.locator("[data-planloop-quick-action-location='composer'] [data-quick-action-id='gpl-ma-verification'][data-quick-action-mode='send']").click();

  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "1");
  await expect(page.locator("main > article[data-testid='host-user-message']").last()).toHaveText(GPL_MA_PROMPT);
  expect(await userMessageCount(page)).toBe(initialUserMessages + 1);
});

test("renders the input quick-action toolbar without a divider line", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-no-divider");
  const composerPanel = page.locator('[data-planloop-quick-action-location="composer"]');

  await expect(composerPanel).toHaveCSS("border-bottom-width", "0px");
  await expect(composerPanel).toHaveCSS("border-bottom-style", "none");
});

test("inserts a quick action at the composer caret by clicking its text label", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-fill");
  const composer = page.locator("textarea[aria-label='Message']");
  const action = page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]');
  const prompt = await page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]').getAttribute("data-quick-action-prompt");

  await composer.fill("原始草稿");
  await composer.evaluate(element => {
    const textarea = element as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(2, 2);
  });
  await action.click();
  await expect(composer).toHaveValue(`原始${prompt}草稿`);
  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "0");
});

test("appends a quick action when the composer has no cursor", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-append");
  const composer = page.locator("textarea[aria-label='Message']");
  const action = page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]');
  const prompt = await action.getAttribute("data-quick-action-prompt");

  await composer.fill("原始草稿");
  await composer.blur();
  await action.click();
  await expect(composer).toHaveValue(`原始草稿${prompt}`);
});

test("inserts into the visible composer when a hidden textarea remains in the DOM", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-hidden-composer");
  await page.evaluate(() => {
    const visible = document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Message']");
    if (!visible) throw new Error("visible composer missing");
    const hidden = document.createElement("textarea");
    hidden.setAttribute("aria-label", "Message");
    hidden.style.display = "none";
    visible.before(hidden);
  });

  const composers = page.locator("textarea[aria-label='Message']");
  const visibleComposer = composers.last();
  await visibleComposer.fill("原始草稿");
  await visibleComposer.focus();
  await visibleComposer.evaluate(element => element.setSelectionRange(element.value.length, element.value.length));
  await page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]').click();

  await expect(visibleComposer).toHaveValue(/原始草稿請將上一則回答整理成清楚的條列摘要/);
  await expect(composers.first()).toHaveValue("");
});

test("inserts into a current-style prompt contenteditable", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-contenteditable");
  const textarea = page.locator("textarea[aria-label='Message']");
  await textarea.evaluate(element => {
    const composer = document.createElement("div");
    composer.id = "prompt-textarea";
    composer.contentEditable = "true";
    composer.setAttribute("role", "textbox");
    composer.textContent = "原始草稿";
    element.replaceWith(composer);
  });

  const composer = page.locator("#prompt-textarea");
  await composer.focus();
  await composer.evaluate(element => {
    const text = element.firstChild;
    if (!text) throw new Error("contenteditable text missing");
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 2);
    const selection = window.getSelection();
    if (!selection) throw new Error("selection unavailable");
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]').click();

  await expect(composer).toHaveText(/原始.*草稿/);
  await expect(composer).toContainText("請將上一則回答整理成清楚的條列摘要");
});

test("keeps the input toolbar collapse state across reloads", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-collapse");
  const composerPanel = page.locator('[data-planloop-quick-action-location="composer"]');

  await composerPanel.locator("[data-planloop-quick-action-collapse='composer']").click();
  await expect(composerPanel.locator("[data-planloop-quick-actions-content]")).toBeHidden();
  await expect(composerPanel.locator("[data-quick-action-main='true']").first()).toBeHidden();

  await page.reload();
  await page.locator('[data-planloop-quick-action-location="composer"]').waitFor();
  await expect(page.locator('[data-planloop-quick-action-location="reply"]')).toHaveCount(0);
  await expect(page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-main="true"]').first()).toBeHidden();
});

test("the main quick action fills and the right control sends", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-mode");
  const summaryLabel = page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-main="true"]');
  const summarySend = page.locator('[data-planloop-quick-action-location="composer"] [data-quick-action-id="summary"][data-quick-action-mode="send"]');
  await expect(summaryLabel).toHaveAttribute("data-quick-action-mode", "fill");
  await expect(summaryLabel).toHaveAttribute("title", /只填入，不送出/);
  await expect(summarySend).toHaveText("↵");
});

test("sends once from the right quick-action control", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-send");
  const composer = page.locator("textarea[aria-label='Message']");
  await composer.fill("草稿");
  await composer.focus();
  await composer.press("ArrowLeft");
  const panel = page.locator('[data-planloop-quick-action-location="composer"]');
  const summaryMain = panel.locator('[data-quick-action-id="summary"][data-quick-action-main="true"]');
  const prompt = await summaryMain.getAttribute("data-quick-action-prompt");
  const initialUserMessages = await userMessageCount(page);
  await summaryMain.hover();
  await panel.locator('[data-quick-action-id="summary"][data-quick-action-mode="send"]').click();

  await expect(page.locator("body")).toHaveAttribute("data-host-submit-count", "1");
  await expect(page.locator("main > article[data-testid='host-user-message']").last()).toHaveText(`草${prompt}稿`);
  expect(await userMessageCount(page)).toBe(initialUserMessages + 1);
});

test("saves an assistant reply for later viewing with one floating control", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-pin");
  await page.locator("[data-planloop-floating-logo]").click();
  await page.getByRole("menuitem", { name: "恢復全部" }).click();
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);

  const message = page.locator("[data-message-author-role='assistant']").first();
  await message.hover();
  const save = page.locator('[data-planloop-pin-control="true"]');
  await expect(save).toBeVisible();
  await expect(save).toHaveText("收藏");
  await save.click();
  await expect(message).toHaveAttribute("data-planloop-pinned", "true");
});

test("hides the pin control when an assistant has no stable message id", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/quick-actions-pin-invalid");
  await page.locator("[data-planloop-floating-logo]").click();
  await page.getByRole("menuitem", { name: "恢復全部" }).click();
  const message = page.locator("[data-message-author-role='assistant']").first();
  await message.evaluate(element => element.removeAttribute("data-message-id"));
  await message.hover();
  await expect(page.locator('[data-planloop-pin-control="true"]')).toBeHidden();
});
