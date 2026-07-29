import { expect, test } from "./extension.fixture.js";

test("shows first-use onboarding once and keeps local privacy copy visible", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/onboarding");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(panel.locator("#onboarding-card")).toBeVisible();
  await expect(panel.locator("#privacy-note")).toContainText("對話內容不會上傳");
  await panel.locator("#onboarding-dismiss").click();
  await expect(panel.locator("#onboarding-card")).toBeHidden();
  await panel.reload();
  await expect(panel.locator("#onboarding-card")).toBeHidden();
  await panel.close();
});

test("supports keyboard tab navigation and keeps optional diagnostics closed", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/accessibility");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#onboarding-dismiss").click();
  const conversationTab = panel.locator("#conversation-tab");
  await conversationTab.focus();
  await conversationTab.press("ArrowRight");
  await expect(panel.locator("#settings-tab")).toHaveAttribute("aria-selected", "true");
  await expect(panel.locator("#optional-diagnostics")).not.toHaveAttribute("open", "true");
  await expect(panel.locator("#diagnosticsEnabled")).toBeHidden();
  await panel.close();
});

test("shows actual collapsed count and confirms restore without mutating on cancel", async ({ loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/restore-confirmation");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(300);
  const control = page.locator("[data-planloop-companion-restore-control-v1]");
  await expect(control).toContainText("300");
  await control.getByRole("button", { name: "開啟恢復確認" }).click();
  await expect(page.locator("[role='alertdialog']")).toBeVisible();
  await page.getByRole("button", { name: "取消" }).click();
  await expect(page.locator("[role='alertdialog']")).toHaveCount(0);
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(300);
  await control.getByRole("button", { name: "開啟恢復確認" }).click();
  await page.getByRole("button", { name: "恢復全部" }).last().click();
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(0);
});

test("loads the MV3 background runtime for Side Panel routing", async ({ extensionContext }) => {
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  expect(new URL(worker.url()).pathname).toContain("background.js");
});

test("keeps conversation, performance settings, and quick actions in one tabbed Side Panel", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/sidepanel-tabs");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

  await expect(panel.locator("#conversation-panel")).toBeVisible();
  await expect(panel.locator("#context-label")).toHaveText("目前對話");
  await expect(panel.locator("#context-label")).not.toContainText("/c/");
  await expect(panel.locator("#settings-form")).toHaveCount(0);
  await expect(panel.locator("#sidepanel-settings-form")).toBeHidden();

  await panel.locator("#settings-tab").click();
  await expect(panel.locator("#conversation-panel")).toBeHidden();
  await expect(panel.locator("#sidepanel-settings-form")).toBeVisible();
  await expect(panel.locator("#settings-panel")).toBeVisible();
  await expect(panel.locator("#retainedMessages")).toHaveValue("20");

  await panel.locator("#quick-actions-tab").click();
  await expect(panel.locator("#settings-panel")).toBeHidden();
  await expect(panel.locator("#quick-actions-panel")).toBeVisible();
  await expect(panel.locator("#sidepanel-quick-actions-list .quick-action-editor")).toHaveCount(13);
  await panel.close();
});

test("keeps the quick-action count badge on one line", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/sidepanel-count-badge");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#quick-actions-tab").click();

  const badge = panel.locator("#sidepanel-quick-action-count");
  await expect(badge).toHaveCSS("white-space", "nowrap");
  await expect(badge).toHaveCSS("flex-shrink", "0");
  await panel.close();
});

test("renders one draggable floating logo and persists its position", async ({ loadFixture }, testInfo) => {
  const page = await loadFixture("short.html", "/c/sidepanel-logo");
  const logo = page.locator("[data-planloop-floating-logo]");
  await expect(logo).toHaveCount(1);
  await expect(logo).toHaveCSS("width", "42px");
  await expect(logo).toHaveCSS("height", "42px");
  const icon = logo.locator(".planloop-floating-logo__icon");
  await expect(icon).toHaveCount(1);
  await expect(icon).toHaveCSS("width", "96px");
  await expect(icon).toHaveCSS("height", "96px");

  const structure = await logo.evaluate(button => {
    const icon = button.querySelector(".planloop-floating-logo__icon");
    return {
      buttonBackgroundImage: (button as HTMLElement).style.backgroundImage,
      iconClass: icon?.className ?? "",
      iconBackgroundImage: (icon as HTMLElement | null)?.style.backgroundImage ?? "",
    };
  });
  expect(structure.buttonBackgroundImage).toBe("");
  expect(structure.iconClass).toBe("planloop-floating-logo__icon");
  expect(structure.iconBackgroundImage).toMatch(/^url\(/);

  const readMaterial = () => logo.evaluate(button => {
    const styles = getComputedStyle(button);
    const after = getComputedStyle(button, "::after");
    return {
      backgroundColor: styles.backgroundColor,
      backdropFilter: styles.backdropFilter,
      afterContent: after.content,
    };
  });
  const idleMaterial = await readMaterial();
  expect(idleMaterial.backgroundColor).toContain("rgba(0, 0, 0, 0)");
  expect(idleMaterial.backdropFilter).toContain("blur(1px)");
  expect(idleMaterial.backdropFilter).toContain("saturate(1.08)");
  expect(idleMaterial.afterContent).toBe("none");
  const idleBox = await logo.boundingBox();
  expect(idleBox).not.toBeNull();
  await page.mouse.move(idleBox!.x + idleBox!.width / 2, idleBox!.y + idleBox!.height / 2);
  const selectedMaterial = await readMaterial();
  expect(selectedMaterial.backdropFilter).toContain("blur(3px)");
  expect(selectedMaterial.backdropFilter).toContain("saturate(1.12)");
  await page.mouse.move(0, 0);

  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  await logo.evaluate(button => {
    button.style.left = "calc(50% - 21px)";
    button.style.top = "calc(50% - 21px)";
    button.style.right = "auto";
    button.style.bottom = "auto";
  });
  const visualBox = await logo.boundingBox();
  expect(visualBox).not.toBeNull();
  const reviewClip = {
    x: Math.max(0, visualBox!.x - 96),
    y: Math.max(0, visualBox!.y - 96),
    width: Math.min(viewport!.width - Math.max(0, visualBox!.x - 96), visualBox!.width + 192),
    height: Math.min(viewport!.height - Math.max(0, visualBox!.y - 96), visualBox!.height + 192),
  };
  const setReviewSurface = async (surface: "white" | "split" | "content") => {
    await page.evaluate(({ kind, centerX }) => {
      document.querySelector("[data-planloop-visual-review]")?.remove();
      document.body.style.background = "";
      if (kind === "white") return;
      const review = document.createElement("div");
      review.dataset.planloopVisualReview = "true";
      review.style.cssText = "position:fixed;inset:0;z-index:2147483645;pointer-events:none;overflow:hidden";
      if (kind === "split") {
        review.style.background = `linear-gradient(to right,#202124 0 ${centerX}px,#f5f5f5 ${centerX}px 100%)`;
      } else {
        review.style.background = "linear-gradient(135deg,#111827 0%,#3730a3 42%,#0f766e 68%,#f59e0b 100%)";
        review.innerHTML = `<div style="position:absolute;left:${centerX - 180}px;top:calc(50% - 70px);color:white;font:600 20px system-ui;letter-spacing:.08em">PLANLOOP GLASS</div><div style="position:absolute;left:${centerX - 210}px;top:calc(50% - 24px);width:420px;height:2px;background:rgba(255,255,255,.7);box-shadow:0 34px 0 rgba(255,255,255,.4),0 68px 0 rgba(255,255,255,.25)"></div>`;
      }
      document.body.append(review);
    }, { kind: surface, centerX: visualBox!.x + visualBox!.width / 2 });
  };
  const attachReview = async (name: string) => {
    await testInfo.attach(`floating-logo-${name}`, {
      body: await page.screenshot({ clip: reviewClip, animations: "disabled" }),
      contentType: "image/png",
    });
  };
  await setReviewSurface("white");
  await attachReview("white");
  await setReviewSurface("split");
  await attachReview("split");
  await setReviewSurface("content");
  await attachReview("content");
  await logo.hover();
  await attachReview("hover");
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    document.querySelector("[data-planloop-visual-review]")?.remove();
    document.body.style.background = "";
  });
  await logo.evaluate(button => {
    button.style.left = "auto";
    button.style.top = "auto";
    button.style.right = "18px";
    button.style.bottom = "140px";
  });

  const dragBefore = await logo.boundingBox();
  expect(dragBefore).not.toBeNull();
  const centerX = dragBefore!.x + dragBefore!.width / 2;
  const centerY = dragBefore!.y + dragBefore!.height / 2;
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX - 30, centerY - 25);
  await page.mouse.up();

  const after = await logo.boundingBox();
  expect(after).not.toBeNull();
  expect(Math.abs(after!.x - dragBefore!.x) + Math.abs(after!.y - dragBefore!.y)).toBeGreaterThan(5);

  expect(after!.x).toBeGreaterThanOrEqual(4);
  expect(after!.y).toBeGreaterThanOrEqual(4);
  expect(after!.x + after!.width).toBeLessThanOrEqual(viewport!.width - 4);
  expect(after!.y + after!.height).toBeLessThanOrEqual(viewport!.height - 4);

  await page.reload();
  await expect(page.locator("[data-planloop-floating-logo]")).toHaveCount(1);
  const restored = await page.locator("[data-planloop-floating-logo]").boundingBox();
  expect(restored).not.toBeNull();
  expect(Math.abs(restored!.x - after!.x) + Math.abs(restored!.y - after!.y)).toBeLessThan(8);
});

test("toggles the Side Panel from the floating logo", async ({ loadFixture }) => {
  const page = await loadFixture("short.html", "/c/sidepanel-toggle");
  const logo = page.locator("[data-planloop-floating-logo]");

  await expect(logo).toHaveAttribute("data-planloop-panel-open", "false");
  await logo.click();
  await expect(logo).toHaveAttribute("data-planloop-panel-open", "true", { timeout: 5000 });
  await logo.click();
  await expect(logo).toHaveAttribute("data-planloop-panel-open", "false", { timeout: 5000 });
  await logo.click();
  await expect(logo).toHaveAttribute("data-planloop-panel-open", "true", { timeout: 5000 });
  await expect(logo).not.toHaveAttribute("aria-expanded", /./);
  await expect(page.locator("#planloop-floating-tool-menu")).toHaveCount(0);
  await expect(page.locator("[role='menu'], [role='menuitem']")).toHaveCount(0);
});

test("targeted navigation reveals one collapsed message without restoring the session", async ({ extensionContext, loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/targeted-reveal");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(300);
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const response = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(candidate => candidate.url?.includes("chatgpt.com/c/targeted-reveal"));
    if (typeof tab?.id !== "number") return { ok: false };
    return await chrome.tabs.sendMessage(tab.id, { type: "NAVIGATE_TO_MESSAGE", messageId: "m0" });
  });

  expect(response).toEqual({ ok: true });
  await expect(page.locator('[data-message-id="m0"]')).not.toHaveAttribute("data-planloop-companion-collapsed-v1", "true");
  await expect(page.locator('[data-planloop-companion-collapsed-v1="true"]')).toHaveCount(299);
  await expect(page.locator('[data-planloop-companion-restore-control-v1]')).toHaveCount(1);
});

test("loads 300 plus conversation nodes and preserves node elements during active updates", async ({ extensionContext, loadFixture }) => {
  const page = await loadFixture("long-300plus.html", "/c/sidepanel-300");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await page.bringToFront();
  await expect(panel.locator("#node-count")).toHaveText("320");
  await expect(panel.locator("#conversation-list .node-button")).toHaveCount(320);

  const targetButton = panel.locator('[data-node-key="m0"]');
  await targetButton.evaluate(element => { element.setAttribute("data-preserved", "true"); });
  const response = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(candidate => candidate.url?.includes("chatgpt.com/c/sidepanel-300"));
    if (typeof tab?.id !== "number") return { ok: false };
    return await chrome.tabs.sendMessage(tab.id, { type: "NAVIGATE_TO_MESSAGE", messageId: "m0" });
  });
  expect(response).toEqual({ ok: true });

  await expect(targetButton).toHaveClass(/active/, { timeout: 3000 });
  await expect(targetButton).toHaveAttribute("data-preserved", "true");
  await expect(panel.locator("#conversation-list .node-button")).toHaveCount(320);

  await worker.evaluate(async () => {
    const panelTab = (await chrome.tabs.query({})).find(tab => tab.url?.endsWith("/sidepanel.html"));
    if (typeof panelTab?.id === "number") await chrome.tabs.sendMessage(panelTab.id, { type: "PIN_CHANGED", pinned: [] });
  });
  await expect(targetButton).toHaveAttribute("data-preserved", "true");
  await expect(panel.locator("#conversation-list .node-button")).toHaveCount(320);

  await worker.evaluate(async () => {
    await chrome.storage.local.set({ pinnedAssistantMessages: [{ conversationKey: "/c/sidepanel-300", messageId: "m319", preview: "latest" }] });
  });
  await expect(panel.locator("#pinned-count")).toHaveText("1 / 10");
  await expect(targetButton).toHaveAttribute("data-preserved", "true");
  await expect(panel.locator("#conversation-list .node-button")).toHaveCount(320);
  await panel.close();
});

test("keeps the new snapshot after a conversation route switch", async ({ extensionContext, loadFixture }) => {
  const page = await loadFixture("short.html", "/c/route-one");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await page.bringToFront();
  await expect(panel.locator("#node-count")).toHaveText("2");

  await page.goto("https://chatgpt.com/c/route-two");
  await page.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });
  await expect(panel.locator("#context-label")).toHaveText("目前對話", { timeout: 5000 });
  await expect(panel.locator("#context-label")).not.toContainText("/c/");
  await expect(panel.locator("#node-count")).toHaveText("2", { timeout: 5000 });
  await expect(panel.locator("#conversation-list .node-button")).toHaveCount(2);
  await panel.close();
});

test("replaces the Side Panel snapshot after a same-url page reload", async ({ extensionContext, chatPage }) => {
  const firstHtml = `<!doctype html><main>
    <article data-message-author-role="user" data-message-id="old-user">舊問題</article>
    <article data-message-author-role="assistant" data-message-id="old-assistant">舊回答</article>
    <textarea aria-label="Message"></textarea>
  </main>`;
  const secondHtml = `<!doctype html><main>
    <article data-message-author-role="user" data-message-id="new-user">新問題</article>
    <article data-message-author-role="assistant" data-message-id="new-assistant">新回答</article>
    <textarea aria-label="Message"></textarea>
  </main>`;
  let responseCount = 0;
  await chatPage.route("https://chatgpt.com/**", route => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: responseCount++ === 0 ? firstHtml : secondHtml,
  }));
  await chatPage.goto("https://chatgpt.com/c/reload-sync");
  await chatPage.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });

  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(panel.locator("#node-count")).toHaveText("2");
  await expect(panel.locator('[data-node-key="old-assistant"]')).toHaveCount(1);

  await chatPage.reload();
  await chatPage.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });
  await expect(panel.locator("#node-count")).toHaveText("2", { timeout: 5000 });
  await expect(panel.locator('[data-node-key="new-assistant"]')).toHaveCount(1);
  await expect(panel.locator('[data-node-key="old-assistant"]')).toHaveCount(0);
  await expect(panel.locator("#context-label")).toHaveText("目前對話");
  await expect(panel.locator("#context-label")).not.toContainText("/c/");
  await panel.close();
});

test("syncs delayed text previews during continuous streaming without interaction", async ({ extensionContext, loadFixture }) => {
  const page = await loadFixture("short.html", "/c/delayed-node");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(panel.locator("#node-count")).toHaveText("2");

  await page.evaluate(() => {
    const shell = document.createElement("article");
    shell.dataset.messageAuthorRole = "user";
    shell.dataset.messageId = "delayed-user";
    const mediaShell = document.createElement("article");
    mediaShell.dataset.messageAuthorRole = "user";
    mediaShell.dataset.messageId = "delayed-media";
    mediaShell.append(document.createElement("img"));
    document.querySelector("main")?.append(shell, mediaShell);
  });
  await expect(panel.locator('[data-node-key="delayed-user"]')).toHaveCount(1, { timeout: 5000 });
  await expect(panel.locator('[data-node-key="delayed-user"]')).toContainText("訊息載入中…");
  await expect(panel.locator('[data-node-key="delayed-media"]')).toContainText("非文字訊息");

  await page.evaluate(() => {
    const streaming = document.createElement("article");
    streaming.dataset.messageAuthorRole = "assistant";
    streaming.dataset.messageId = "streaming-assistant";
    streaming.dataset.messageStreaming = "true";
    document.querySelector("main")?.append(streaming);
    let token = 0;
    (window as typeof window & { planloopStreamingTimer?: number }).planloopStreamingTimer = window.setInterval(() => {
      streaming.textContent = `token ${token++}`;
    }, 40);

    const shell = document.querySelector<HTMLElement>('[data-message-id="delayed-user"]');
    if (shell) shell.textContent = "延遲載入的使用者訊息";
    const mediaShell = document.querySelector<HTMLElement>('[data-message-id="delayed-media"]');
    if (mediaShell) mediaShell.textContent = "含附件的使用者訊息";
  });
  await expect(panel.locator('[data-node-key="delayed-user"]')).toContainText("延遲載入的使用者訊息", { timeout: 1500 });
  await expect(panel.locator('[data-node-key="delayed-media"]')).toContainText("含附件的使用者訊息", { timeout: 1500 });
  await page.evaluate(() => {
    const timer = (window as typeof window & { planloopStreamingTimer?: number }).planloopStreamingTimer;
    if (timer !== undefined) window.clearInterval(timer);
  });
  await panel.close();
});

test("navigates a pinned message across conversations and acknowledges the pending target", async ({ extensionContext, loadFixture }) => {
  const page = await loadFixture("short.html", "/c/source");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await page.bringToFront();
  await expect(panel.locator("#node-count")).toHaveText("2");

  await worker.evaluate(async () => {
    await chrome.storage.local.set({ pinnedAssistantMessages: [{ conversationKey: "/c/target", messageId: "m2", preview: "target reply" }] });
  });
  await expect(panel.locator(".pinned-button")).toHaveCount(1);
  await panel.locator(".pinned-button").click();

  await expect(page).toHaveURL(/chatgpt\.com\/c\/target$/);
  await page.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });
  await expect.poll(async () => await worker.evaluate(async () => {
    const value = (await chrome.storage.session.get("planloopPendingNavigationTargets")).planloopPendingNavigationTargets;
    return Object.keys(value ?? {}).length;
  })).toBe(0);
  await panel.close();
});

test("isolates context delivery between two Chrome windows", async ({ extensionContext, loadFixture }) => {
  const pageA = await loadFixture("short.html", "/c/window-a");
  const shortHtml = '<!doctype html><meta charset="utf-8"><main><article data-message-author-role="user" data-message-id="m1"><a href="#one">one</a></article><article data-message-author-role="assistant" data-message-id="m2"><button>two</button></article><textarea aria-label="Message"></textarea></main>';
  await extensionContext.route("https://chatgpt.com/**", request => request.fulfill({ status: 200, contentType: "text/html", body: shortHtml }));
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");

  const pageBPromise = extensionContext.waitForEvent("page");
  const windowIds = await worker.evaluate(async () => {
    const active = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (typeof active?.windowId !== "number") throw new Error("window A is unavailable");
    const created = await chrome.windows.create({ url: "https://chatgpt.com/c/window-b" });
    if (typeof created.id !== "number") throw new Error("window B is unavailable");
    return { windowAId: active.windowId, windowBId: created.id };
  });
  const pageB = await pageBPromise;
  await pageB.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });

  await worker.evaluate(async ({ windowAId, windowBId }) => {
    await chrome.tabs.create({ windowId: windowAId, url: `${chrome.runtime.getURL("sidepanel.html")}?window=a` });
    await chrome.tabs.create({ windowId: windowBId, url: `${chrome.runtime.getURL("sidepanel.html")}?window=b` });
  }, windowIds);
  await expect.poll(() => extensionContext.pages().filter(page => page.url().includes("sidepanel.html?window=")).length).toBe(2);
  const panelA = extensionContext.pages().find(page => page.url().includes("sidepanel.html?window=a"));
  const panelB = extensionContext.pages().find(page => page.url().includes("sidepanel.html?window=b"));
  expect(panelA).toBeDefined();
  expect(panelB).toBeDefined();
  await expect(panelA!.locator("#context-label")).toHaveText("目前對話");
  await expect(panelB!.locator("#context-label")).toHaveText("目前對話");

  await pageA.bringToFront();
  await pageA.goto("https://chatgpt.com/c/window-a-next");
  await pageA.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });
  await expect(panelA!.locator("#context-label")).toHaveText("目前對話");
  await expect(panelB!.locator("#context-label")).toHaveText("目前對話");

  await panelA!.close();
  await panelB!.close();
  await pageB.close();
});
