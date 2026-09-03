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
  await expect(panel.locator('input[name="performanceProfile"][value="balanced"]')).toBeChecked();
  await expect(panel.locator("#performance-status-card")).toHaveAttribute("data-state", "ready");
  await panel.locator('input[name="performanceProfile"][value="eco"]').check();
  await expect(panel.locator("#retainedMessages")).toHaveValue("12");
  await expect(panel.locator("#mutationDebounceMs")).toHaveValue("700");

  await panel.locator("#quick-actions-tab").click();
  await expect(panel.locator("#settings-panel")).toBeHidden();
  await expect(panel.locator("#quick-actions-panel")).toBeVisible();
  await expect(panel.locator("#sidepanel-quick-actions-list .quick-action-editor")).toHaveCount(13);
  await panel.close();
});

test("auto-saves quick-action edits and starts with the engineering AI template", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/sidepanel-quick-action-persistence");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#quick-actions-tab").click();

  await expect(panel.locator("#sidepanel-template-pack")).toHaveValue("engineering-ai");
  await panel.locator('.quick-action-editor [data-field="label"]').first().fill("我的快捷鈕");
  await expect.poll(async () => await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get("quickActions");
    return (stored.quickActions as Array<{ label?: string }> | undefined)?.[0]?.label;
  })).toBe("我的快捷鈕");

  await panel.reload();
  await panel.locator("#quick-actions-tab").click();
  await expect(panel.locator('.quick-action-editor [data-field="label"]').first()).toHaveValue("我的快捷鈕");
  await panel.close();
});

test("copies all quick-action names and prompts in numbered multiline format", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/sidepanel-copy-quick-actions");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#quick-actions-tab").click();
  await expect(panel.locator('[data-panel-tab-target="conversation"]')).toHaveCount(0);

  await panel.locator('.quick-action-editor [data-field="label"]').first().fill("摘要整理");
  await panel.locator('.quick-action-editor [data-field="prompt"]').first().fill("第一行\n第二行");
  await panel.evaluate(() => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => { copied = value; } },
    });
    Object.defineProperty(window, "__planloopCopiedQuickActions", {
      configurable: true,
      get: () => copied,
    });
  });
  await panel.locator("#sidepanel-copy-quick-actions").click();
  await expect(panel.locator("#settings-status")).toContainText("已複製 13 顆快速鈕");
  const copied = await panel.evaluate(() => (window as Window & { __planloopCopiedQuickActions?: string }).__planloopCopiedQuickActions ?? "");
  expect(copied).toContain("1. 快捷鈕名稱：摘要整理\n   指令內容：\n   第一行\n   第二行");
  expect(copied).toMatch(/\n\n2\. 快捷鈕名稱：/);

  await panel.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => { throw new Error("clipboard denied"); } },
    });
  });
  await panel.locator("#sidepanel-copy-quick-actions").click();
  await expect(panel.locator("#settings-status")).toHaveText("複製失敗，請檢查瀏覽器剪貼簿權限。");
  await expect(panel.locator('.quick-action-editor [data-field="label"]').first()).toHaveValue("摘要整理");
  await expect(panel.locator('.quick-action-editor [data-field="prompt"]').first()).toHaveValue("第一行\n第二行");
  await panel.close();
});

test("keeps the performance card open and explains its existing metrics", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/sidepanel-performance-readability");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator("#settings-tab").click();

  const card = panel.locator("#performance-status-card");
  await expect(card).toBeVisible();
  await expect(card.locator("details, summary")).toHaveCount(0);
  await expect(panel.locator("#performance-status-disclaimer")).toHaveText("這些數據反映擴充功能處理頁面的效率，不是 ChatGPT 回覆速度。");
  await expect(card.locator("dt")).toHaveText([
    "效能策略",
    "目前對話訊息",
    "已自動收起",
    "變更偵測次數（Observer callbacks）",
    "最近處理耗時（reconcile）",
    "累計處理時間（Observer work）",
    "回覆狀態",
    "最後更新",
  ]);
  await expect(card.locator("small")).toHaveCount(8);
  await expect(card.locator("#performance-message-count")).toContainText("則");
  await expect(card.locator("#performance-collapsed-count")).toContainText("則");
  await expect(card.locator("#performance-observer-count")).toHaveText(/^\d+ 次$/);
  await expect(card.locator("#performance-reconcile-ms")).toHaveText(/^\d+(?:\.\d+)?$/);
  await expect(card.locator("#performance-observer-work-ms")).toHaveText(/^\d+(?:\.\d+)?$/);
  await expect(card.locator(".performance-metric-unit")).toHaveCount(2);
  await expect(card.locator(".performance-metric-unit").first()).toHaveText("毫秒（ms）");
  await expect(card.locator("#performance-streaming-state")).toHaveAttribute("role", "status");
  await expect(card.locator("#performance-streaming-state")).toHaveAttribute("aria-live", "polite");
  await expect(panel.locator(".performance-status-group[aria-live]")).toHaveCount(0);
  await expect(card.locator("#performance-updated-at")).toHaveAttribute("aria-label", /最後更新：/);
  await expect(card.locator("#performance-updated-at")).toHaveAttribute("title", /.+/);

  const nodeIdentity = await card.evaluate(cardElement => {
    const ids = [
      "performance-profile-value",
      "performance-message-count",
      "performance-collapsed-count",
      "performance-observer-count",
      "performance-reconcile-ms",
      "performance-observer-work-ms",
      "performance-streaming-state",
      "performance-updated-at",
    ];
    return Object.fromEntries(ids.map(id => [id, cardElement.querySelector(`#${id}`)]));
  });
  expect(Object.values(nodeIdentity).every(Boolean)).toBe(true);

  const motionReadback = await card.evaluate(cardElement => {
    const metric = cardElement.querySelector<HTMLElement>('[data-performance-metric="messageCount"]')!;
    const streamingMetric = cardElement.querySelector<HTMLElement>('[data-performance-metric="streaming"]')!;
    const dot = cardElement.querySelector<HTMLElement>(".performance-live-dot")!;
    cardElement.dataset.motionProfile = "balanced";
    metric.classList.add("changed");
    const balancedDuration = getComputedStyle(metric).animationDuration;
    cardElement.dataset.motionProfile = "responsive";
    const responsiveDuration = getComputedStyle(metric).animationDuration;
    cardElement.classList.add("updated");
    streamingMetric.classList.add("live");
    const normal = {
      balancedDuration,
      responsiveDuration,
      cardAnimation: getComputedStyle(cardElement).animationName,
      liveAnimation: getComputedStyle(dot).animationName,
      borderAnimation: getComputedStyle(cardElement, "::before").animationName,
      borderDuration: getComputedStyle(cardElement, "::before").animationDuration,
    };
    return normal;
  });
  expect(motionReadback.balancedDuration).toBe("0.17s");
  expect(motionReadback.responsiveDuration).toBe("0.12s");
  expect(motionReadback.cardAnimation).toContain("performance-card-updated");
  expect(motionReadback.liveAnimation).toContain("performance-live-pulse");
  expect(motionReadback.borderAnimation).toContain("performance-card-border-orbit");
  expect(motionReadback.borderDuration).toBe("4s");

  const borderOrbit = await card.evaluate(async cardElement => {
    const readPseudo = () => {
      const pseudo = getComputedStyle(cardElement, "::before");
      const rect = cardElement.getBoundingClientRect();
      return {
        angle: pseudo.getPropertyValue("--performance-card-border-angle").trim(),
        backgroundImage: pseudo.backgroundImage,
        opacity: pseudo.opacity,
        transform: pseudo.transform,
        inset: pseudo.inset,
        top: pseudo.top,
        right: pseudo.right,
        bottom: pseudo.bottom,
        left: pseudo.left,
        padding: pseudo.padding,
        borderRadius: pseudo.borderRadius,
        maskImage: pseudo.maskImage,
        webkitMaskImage: pseudo.webkitMaskImage,
        maskComposite: pseudo.maskComposite,
        webkitMaskComposite: pseudo.webkitMaskComposite,
        filter: pseudo.filter,
        pointerEvents: pseudo.pointerEvents,
        cardRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    };
    const animations = [
      ...document.getAnimations(),
      ...cardElement.getAnimations({ subtree: true }),
    ];
    const animation = animations.find(candidateAnimation => (
      (candidateAnimation as CSSAnimation).animationName === "performance-card-border-orbit"
    )) as CSSAnimation | undefined;
    if (!animation) {
      throw new Error("performance-card-border-orbit CSSAnimation was not found");
    }
    const propertyRuleText = Array.from(document.styleSheets).flatMap(sheet => {
      try {
        return Array.from(sheet.cssRules);
      } catch {
        return [];
      }
    }).map(rule => rule.cssText).find(text => text.includes("--performance-card-border-angle")) ?? "";
    const propertyRule = Array.from(document.styleSheets).flatMap(sheet => {
      try {
        return Array.from(sheet.cssRules);
      } catch {
        return [];
      }
    }).find(rule => rule.cssText.trim().startsWith("@property --performance-card-border-angle"));
    const propertyRegistration = propertyRule ? {
      name: String((propertyRule as CSSRule & Record<string, unknown>)["name"] ?? ""),
      syntax: String((propertyRule as CSSRule & Record<string, unknown>)["syntax"] ?? ""),
      inherits: String((propertyRule as CSSRule & Record<string, unknown>)["inherits"] ?? ""),
      initialValue: String((propertyRule as CSSRule & Record<string, unknown>)["initialValue"] ?? ""),
    } : null;
    const keyframes = animation.effect?.getKeyframes().map(frame => {
      const record = frame as Keyframe & Record<string, unknown>;
      return {
        angle: record["--performance-card-border-angle"] ?? "",
        hasTransform: Object.prototype.hasOwnProperty.call(record, "transform"),
      };
    }) ?? [];
    const playStateBeforePause = animation.playState;
    const checkpoints: Array<ReturnType<typeof readPseudo> & { currentTime: number }> = [];
    cardElement.classList.remove("updated");
    animation.pause();
    try {
      for (const currentTime of [0, 1000, 2000, 3000, 4000]) {
        animation.currentTime = currentTime;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        checkpoints.push({ currentTime, ...readPseudo() });
      }
    } finally {
      await animation.play();
    }
    return {
      animationName: animation.animationName,
      duration: getComputedStyle(cardElement, "::before").animationDuration,
      playStateBeforePause,
      propertyRuleText,
      propertyRegistration,
      supportsConicGradient: CSS.supports("background-image", "conic-gradient(from 0deg, red, blue)"),
      keyframes,
      checkpoints,
    };
  });
  expect(borderOrbit.animationName).toBe("performance-card-border-orbit");
  expect(borderOrbit.duration).toBe("4s");
  expect(borderOrbit.playStateBeforePause).toBe("running");
  expect(borderOrbit.propertyRuleText).toContain("--performance-card-border-angle");
  expect(borderOrbit.propertyRegistration).toEqual({
    name: "--performance-card-border-angle",
    syntax: "<angle>",
    inherits: "false",
    initialValue: "44deg",
  });
  expect(borderOrbit.supportsConicGradient).toBe(true);
  expect(borderOrbit.keyframes.every(frame => !frame.hasTransform)).toBe(true);
  expect(borderOrbit.checkpoints).toHaveLength(5);

  const normalizeAngle = (value: string) => {
    const degrees = Number.parseFloat(value);
    return ((degrees % 360) + 360) % 360;
  };
  const sampledAngles = borderOrbit.checkpoints.map(checkpoint => normalizeAngle(checkpoint.angle));
  expect(Math.abs(sampledAngles[0] - 44)).toBeLessThanOrEqual(3);
  expect(Math.abs(sampledAngles[1] - 134)).toBeLessThanOrEqual(3);
  expect(Math.abs(sampledAngles[2] - 224)).toBeLessThanOrEqual(3);
  expect(Math.abs(sampledAngles[3] - 314)).toBeLessThanOrEqual(3);
  expect(Math.abs(sampledAngles[4] - 44)).toBeLessThanOrEqual(3);
  expect(new Set(borderOrbit.checkpoints.map(checkpoint => checkpoint.backgroundImage)).size).toBeGreaterThan(1);
  expect(new Set(borderOrbit.checkpoints.map(checkpoint => checkpoint.opacity)).size).toBeGreaterThan(1);
  expect(borderOrbit.checkpoints.every(checkpoint => checkpoint.transform === "none")).toBe(true);
  const firstGeometry = borderOrbit.checkpoints[0];
  expect(borderOrbit.checkpoints.every(checkpoint => (
    checkpoint.inset === firstGeometry.inset &&
    checkpoint.top === firstGeometry.top &&
    checkpoint.right === firstGeometry.right &&
    checkpoint.bottom === firstGeometry.bottom &&
    checkpoint.left === firstGeometry.left &&
    checkpoint.padding === firstGeometry.padding &&
    checkpoint.borderRadius === firstGeometry.borderRadius &&
    checkpoint.maskImage === firstGeometry.maskImage &&
    checkpoint.webkitMaskImage === firstGeometry.webkitMaskImage &&
    checkpoint.maskComposite === firstGeometry.maskComposite &&
    checkpoint.webkitMaskComposite === firstGeometry.webkitMaskComposite &&
    checkpoint.pointerEvents === firstGeometry.pointerEvents &&
    checkpoint.cardRect.x === firstGeometry.cardRect.x &&
    checkpoint.cardRect.y === firstGeometry.cardRect.y &&
    checkpoint.cardRect.width === firstGeometry.cardRect.width &&
    checkpoint.cardRect.height === firstGeometry.cardRect.height
  ))).toBe(true);

  await panel.emulateMedia({ reducedMotion: "reduce" });
  const reducedMotion = await card.evaluate(async cardElement => {
    const metric = cardElement.querySelector<HTMLElement>('[data-performance-metric="messageCount"]')!;
    const dot = cardElement.querySelector<HTMLElement>(".performance-live-dot")!;
    const read = () => ({
      cardAnimation: getComputedStyle(cardElement).animationName,
      cardTransform: getComputedStyle(cardElement).transform,
      metricAnimation: getComputedStyle(metric).animationName,
      metricTransform: getComputedStyle(metric).transform,
      liveAnimation: getComputedStyle(dot).animationName,
      borderAnimation: getComputedStyle(cardElement, "::before").animationName,
      borderTransform: getComputedStyle(cardElement, "::before").transform,
      borderAngle: getComputedStyle(cardElement, "::before").getPropertyValue("--performance-card-border-angle").trim(),
    });
    const first = read();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const second = read();
    return { first, second };
  });
  expect(reducedMotion.first.cardAnimation).toBe("none");
  expect(reducedMotion.first.cardTransform).toBe("none");
  expect(reducedMotion.first.metricAnimation).toBe("none");
  expect(reducedMotion.first.metricTransform).toBe("none");
  expect(reducedMotion.first.liveAnimation).toBe("none");
  expect(reducedMotion.first.borderAnimation).toBe("none");
  expect(reducedMotion.first.borderTransform).toBe("none");
  expect(reducedMotion.first.borderAngle).toBe(reducedMotion.second.borderAngle);
  expect(normalizeAngle(reducedMotion.first.borderAngle)).toBeCloseTo(44, 0);
  await panel.setViewportSize({ width: 320, height: 720 });
  const overflow = await panel.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth);
  await expect(card).toHaveAttribute("data-state", "ready");
  await panel.close();
});

test("orbits a border around only the current conversation node", async ({ extensionContext, loadFixture }) => {
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  const page = await loadFixture("short.html", "/c/sidepanel-active-node-orbit");
  await page.reload();
  await page.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });

  const active = panel.locator(".node-button.active");
  await expect(panel.locator("#node-count")).toHaveText("2");
  await expect(active).toHaveCount(1);
  await expect(active).toHaveAttribute("aria-current", "true");
  await expect(active.locator(".node-role-label")).toHaveText("目前");
  await expect(panel.locator('.node-button[aria-current="true"]')).toHaveCount(1);
  await expect(panel.locator(".node-button:not(.active)")).toHaveCount(1);

  const orbit = await active.evaluate(async button => {
    const animationName = "planloop-active-node-border-orbit";
    const animation = document.getAnimations().find(candidate => (
      "animationName" in candidate
      && (candidate as Animation & { animationName?: string }).animationName === animationName
    ));
    if (!animation) throw new Error(`Missing ${animationName} CSS animation`);
    const propertyRule = Array.from(document.styleSheets)
      .flatMap(sheet => {
        try { return Array.from(sheet.cssRules); } catch { return []; }
      })
      .find(rule => rule.cssText.includes("@property --planloop-active-node-border-angle")) as (CSSRule & {
        name?: string;
        syntax?: string;
        inherits?: boolean;
        initialValue?: string;
      }) | undefined;
    const frames: Array<{
      angle: string;
      backgroundImage: string;
      opacity: string;
      transform: string;
      rect: { left: number; top: number; width: number; height: number };
    }> = [];
    const read = () => {
      const pseudo = getComputedStyle(button, "::before");
      const rect = button.getBoundingClientRect();
      frames.push({
        angle: pseudo.getPropertyValue("--planloop-active-node-border-angle").trim(),
        backgroundImage: pseudo.backgroundImage,
        opacity: pseudo.opacity,
        transform: pseudo.transform,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      });
    };
    const initialPlayState = animation.playState;
    const initialGeometry = (() => {
      const pseudo = getComputedStyle(button, "::before");
      return {
        content: pseudo.content,
        pointerEvents: pseudo.pointerEvents,
        inset: pseudo.inset,
        padding: pseudo.padding,
        borderRadius: pseudo.borderRadius,
        maskImage: pseudo.webkitMaskImage || pseudo.maskImage,
        maskComposite: pseudo.webkitMaskComposite || pseudo.maskComposite,
        animationDuration: pseudo.animationDuration,
      };
    })();
    animation.pause();
    try {
      for (const currentTime of [0, 1500, 3000, 4500, 6000]) {
        animation.currentTime = currentTime;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        read();
      }
    } finally {
      animation.play();
    }
    return {
      initialPlayState,
      initialGeometry,
      frames,
      propertyRule: propertyRule
        ? { name: propertyRule.name, syntax: propertyRule.syntax, inherits: propertyRule.inherits, initialValue: propertyRule.initialValue }
        : null,
    };
  });
  expect(orbit.initialPlayState).toBe("running");
  expect(orbit.initialGeometry).toMatchObject({ content: '""', pointerEvents: "none", padding: "2px", animationDuration: "6s" });
  expect(orbit.initialGeometry.maskImage).toContain("linear-gradient");
  expect(orbit.initialGeometry.maskComposite).toMatch(/exclude|xor/);
  expect(orbit.propertyRule).toEqual({ name: "--planloop-active-node-border-angle", syntax: "<angle>", inherits: false, initialValue: "44deg" });
  expect(orbit.frames).toHaveLength(5);
  const expectedAngles = [44, 134, 224, 314, 44];
  const normalize = (value: string) => ((Number.parseFloat(value) % 360) + 360) % 360;
  const first = orbit.frames[0];
  for (const [index, frame] of orbit.frames.entries()) {
    expect(Math.abs(normalize(frame.angle) - expectedAngles[index])).toBeLessThan(3);
    expect(frame.transform).toBe("none");
    expect(frame.backgroundImage).toContain("conic-gradient");
    expect(Math.abs(frame.rect.left - first.rect.left)).toBeLessThan(0.5);
    expect(Math.abs(frame.rect.top - first.rect.top)).toBeLessThan(0.5);
    expect(Math.abs(frame.rect.width - first.rect.width)).toBeLessThan(0.5);
    expect(Math.abs(frame.rect.height - first.rect.height)).toBeLessThan(0.5);
  }
  expect(new Set(orbit.frames.map(frame => frame.opacity)).size).toBeGreaterThan(1);
  const inactiveRing = await panel.locator(".node-button:not(.active)").evaluate(button => {
    const pseudo = getComputedStyle(button, "::before");
    return { content: pseudo.content, animationName: pseudo.animationName };
  });
  expect(inactiveRing).toEqual({ content: "none", animationName: "none" });
  await panel.mouse.move(1, 1);
  await expect(panel.locator(".node-button:not(.active)")).toHaveCSS("border-color", "rgb(220, 226, 239)");

  await panel.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await active.evaluate(async button => {
    const read = () => {
      const pseudo = getComputedStyle(button, "::before");
      return {
        animationName: pseudo.animationName,
        angle: pseudo.getPropertyValue("--planloop-active-node-border-angle").trim(),
        transform: pseudo.transform,
        running: document.getAnimations().filter(candidate => (
          "animationName" in candidate
          && (candidate as Animation & { animationName?: string }).animationName === "planloop-active-node-border-orbit"
          && candidate.playState === "running"
        )).length,
      };
    };
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const first = read();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return { first, second: read() };
  });
  expect(reduced.first.animationName).toBe("none");
  expect(reduced.first.angle).toBe(reduced.second.angle);
  expect(normalize(reduced.first.angle)).toBe(44);
  expect(reduced.first.transform).toBe("none");
  expect(reduced.first.running).toBe(0);
  await panel.emulateMedia({ reducedMotion: "no-preference" });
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
  await expect(icon).toHaveCSS("display", "none");
  const center = logo.locator(".planloop-floating-logo__center");
  await expect(center).toHaveCSS("display", "block");

  const structure = await logo.evaluate(button => {
    const icon = button.querySelector(".planloop-floating-logo__icon");
    const center = button.querySelector(".planloop-floating-logo__center");
    return {
      buttonBackgroundImage: (button as HTMLElement).style.backgroundImage,
      iconClass: icon?.className ?? "",
      iconBackgroundImage: (icon as HTMLElement | null)?.style.backgroundImage ?? "",
      centerBackgroundImage: (center as HTMLElement | null)?.style.backgroundImage ?? "",
    };
  });
  expect(structure.buttonBackgroundImage).toBe("");
  expect(structure.iconClass).toBe("planloop-floating-logo__icon");
  expect(structure.iconBackgroundImage).toMatch(/^url\(/);
  expect(structure.centerBackgroundImage).toMatch(/^url\(/);

  const borderOrbit = await logo.evaluate(async button => {
    const animationName = "planloop-floating-logo-border-orbit";
    const animation = document.getAnimations().find(candidate => (
      "animationName" in candidate
      && (candidate as Animation & { animationName?: string }).animationName === animationName
    ));
    if (!animation) {
      throw new Error(`Missing ${animationName} CSS animation`);
    }
    const before = getComputedStyle(button, "::before");
    const initialPlayState = animation.playState;
    const initialDuration = before.animationDuration;
    const frames = [] as Array<{
      time: number;
      angle: string;
      backgroundImage: string;
      opacity: string;
      transform: string;
      rect: { left: number; top: number; width: number; height: number };
      geometry: {
        inset: string;
        top: string;
        right: string;
        bottom: string;
        left: string;
        padding: string;
        borderRadius: string;
        maskImage: string;
        maskComposite: string;
      };
      content: string;
      pointerEvents: string;
      animationIterationCount: string;
    }>;
    const readFrame = (time: number) => {
      const styles = getComputedStyle(button, "::before");
      const rect = button.getBoundingClientRect();
      frames.push({
        time,
        angle: styles.getPropertyValue("--planloop-floating-logo-border-angle").trim(),
        backgroundImage: styles.backgroundImage,
        opacity: styles.opacity,
        transform: styles.transform,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        geometry: {
          inset: styles.inset,
          top: styles.top,
          right: styles.right,
          bottom: styles.bottom,
          left: styles.left,
          padding: styles.padding,
          borderRadius: styles.borderRadius,
          maskImage: styles.webkitMaskImage || styles.maskImage,
          maskComposite: styles.webkitMaskComposite || styles.maskComposite,
        },
        content: styles.content,
        pointerEvents: styles.pointerEvents,
        animationIterationCount: styles.animationIterationCount,
      });
    };

    animation.pause();
    try {
      for (const time of [0, 1500, 3000, 4500, 6000]) {
        animation.currentTime = time;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        readFrame(time);
      }
    } finally {
      animation.play();
    }

    const propertyRule = Array.from(document.styleSheets)
      .flatMap(sheet => {
        try {
          return Array.from(sheet.cssRules);
        } catch {
          return [];
        }
      })
      .find(rule => (
        rule.cssText.includes("@property --planloop-floating-logo-border-angle")
      )) as (CSSRule & { name?: string; syntax?: string; inherits?: boolean; initialValue?: string }) | undefined;

    return {
      initialPlayState,
      initialDuration,
      frames,
      registeredAngle: getComputedStyle(button, "::before")
        .getPropertyValue("--planloop-floating-logo-border-angle").trim(),
      propertyRule: propertyRule
        ? {
          name: propertyRule.name,
          syntax: propertyRule.syntax,
          inherits: propertyRule.inherits,
          initialValue: propertyRule.initialValue,
        }
        : null,
    };
  });
  expect(borderOrbit.initialPlayState).toBe("running");
  expect(borderOrbit.initialDuration).toBe("6s");
  expect(borderOrbit.registeredAngle).toMatch(/deg$/);
  expect(borderOrbit.propertyRule).toEqual({
    name: "--planloop-floating-logo-border-angle",
    syntax: "<angle>",
    inherits: false,
    initialValue: "44deg",
  });
  expect(borderOrbit.frames).toHaveLength(5);

  const normalizeAngle = (value: string) => {
    const degrees = Number.parseFloat(value);
    return ((degrees % 360) + 360) % 360;
  };
  const expectedAngles = [44, 134, 224, 314, 44];
  const firstGeometry = borderOrbit.frames[0].geometry;
  const firstRect = borderOrbit.frames[0].rect;
  for (const [index, frame] of borderOrbit.frames.entries()) {
    expect(Math.abs(normalizeAngle(frame.angle) - expectedAngles[index])).toBeLessThan(3);
    expect(frame.transform).toBe("none");
    expect(frame.geometry).toEqual(firstGeometry);
    expect(Math.abs(frame.rect.left - firstRect.left)).toBeLessThan(0.5);
    expect(Math.abs(frame.rect.top - firstRect.top)).toBeLessThan(0.5);
    expect(Math.abs(frame.rect.width - firstRect.width)).toBeLessThan(0.5);
    expect(Math.abs(frame.rect.height - firstRect.height)).toBeLessThan(0.5);
    expect(frame.geometry.padding).toContain("2px");
    expect(frame.geometry.maskImage).toContain("linear-gradient");
    expect(frame.geometry.maskComposite).toMatch(/exclude|xor/);
    expect(frame.content).toBe('""');
    expect(frame.pointerEvents).toBe("none");
    expect(frame.animationIterationCount).toBe("infinite");
  }
  expect(new Set(borderOrbit.frames.map(frame => frame.backgroundImage)).size).toBeGreaterThan(1);
  expect(new Set(borderOrbit.frames.map(frame => frame.opacity)).size).toBeGreaterThan(1);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reducedMotion = await logo.evaluate(async button => {
    const read = () => {
      const styles = getComputedStyle(button, "::before");
      return {
        animationName: styles.animationName,
        angle: styles.getPropertyValue("--planloop-floating-logo-border-angle").trim(),
        transform: styles.transform,
        runningOrbitAnimations: document.getAnimations().filter(candidate => (
          "animationName" in candidate
          && (candidate as Animation & { animationName?: string }).animationName === "planloop-floating-logo-border-orbit"
          && candidate.playState === "running"
        )).length,
      };
    };
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const first = read();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return { first, second: read() };
  });
  expect(reducedMotion.first.animationName).toBe("none");
  expect(reducedMotion.first.transform).toBe("none");
  expect(reducedMotion.first.angle).toBe(reducedMotion.second.angle);
  expect(normalizeAngle(reducedMotion.first.angle)).toBe(44);
  expect(reducedMotion.first.runningOrbitAnimations).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });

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

  await page.locator("[data-planloop-floating-logo]").evaluate(element => element.remove());
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.locator("[data-planloop-floating-logo]")).toHaveCount(1);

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
  await logo.click();
  await expect(logo).toHaveAttribute("data-planloop-panel-open", "false", { timeout: 5000 });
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

  // Replacing the Side Panel document forces the client port to disconnect;
  // the new lifecycle must bind and rehydrate without a stale snapshot.
  await panel.reload();
  await expect(panel.locator("#node-count")).toHaveText("2", { timeout: 5000 });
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

test("reconnects the Side Panel after a hidden port disconnect on visible resume", async ({ extensionContext, loadFixture }) => {
  await loadFixture("short.html", "/c/sidepanel-visible-resume");
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");
  const extensionId = new URL(worker.url()).hostname;
  const panel = await extensionContext.newPage();

  await panel.addInitScript(() => {
    const originalConnect = chrome.runtime.connect.bind(chrome.runtime);
    let connectionCount = 0;
    let disconnectCount = 0;
    let currentPort: chrome.runtime.Port | null = null;
    let currentDisconnectHandlers: Array<() => void> = [];
    const connect = (...args: Parameters<typeof chrome.runtime.connect>): chrome.runtime.Port => {
      const port = originalConnect(...args);
      connectionCount += 1;
      currentPort = port;
      currentDisconnectHandlers = [];
      const originalAddListener = port.onDisconnect.addListener.bind(port.onDisconnect);
      port.onDisconnect.addListener = listener => {
        currentDisconnectHandlers.push(listener);
        originalAddListener(listener);
      };
      return port;
    };
    Object.defineProperty(chrome.runtime, "connect", { configurable: true, writable: true, value: connect });
    Object.defineProperty(window, "__planloopResumeTest", {
      configurable: true,
      value: {
        get connectionCount() { return connectionCount; },
        get disconnectCount() { return disconnectCount; },
        disconnect() {
          if (!currentPort) return;
          disconnectCount += 1;
          currentPort = null;
          for (const listener of currentDisconnectHandlers) listener();
        },
      },
    });
  });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(panel.locator("#node-count")).toHaveText("2");
  await expect(panel.locator("#performance-status-card")).toHaveAttribute("data-state", "ready");

  const initialConnectionCount = await panel.evaluate(() => (
    window as typeof window & { __planloopResumeTest: { connectionCount: number } }
  ).__planloopResumeTest.connectionCount);
  expect(initialConnectionCount).toBe(1);

  await panel.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    (window as typeof window & { __planloopResumeTest: { disconnect: () => void } }).__planloopResumeTest.disconnect();
  });
  await expect.poll(() => panel.evaluate(() => document.visibilityState)).toBe("hidden");
  await panel.waitForTimeout(900);
  await expect.poll(() => panel.evaluate(() => (
    window as typeof window & { __planloopResumeTest: { disconnectCount: number } }
  ).__planloopResumeTest.disconnectCount), { timeout: 5000 }).toBe(1);
  const hiddenConnectionCount = await panel.evaluate(() => (
    window as typeof window & { __planloopResumeTest: { connectionCount: number } }
  ).__planloopResumeTest.connectionCount);
  expect(hiddenConnectionCount).toBe(initialConnectionCount);

  await panel.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
  });
  await expect.poll(
    () => panel.evaluate(() => (
      window as typeof window & { __planloopResumeTest: { connectionCount: number } }
    ).__planloopResumeTest.connectionCount),
    { timeout: 5000 },
  ).toBeGreaterThan(initialConnectionCount);
  await expect(panel.locator("#node-count")).toHaveText("2", { timeout: 5000 });
  await expect(panel.locator("#performance-status-card")).toHaveAttribute("data-state", "ready", { timeout: 5000 });
  expect(await panel.locator("#conversation-list .node-button").count()).toBe(2);

  await panel.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    (window as typeof window & { __planloopResumeTest: { disconnect: () => void } }).__planloopResumeTest.disconnect();
  });
  await panel.waitForTimeout(900);
  const repeatedHiddenConnectionCount = await panel.evaluate(() => (
    window as typeof window & { __planloopResumeTest: { connectionCount: number } }
  ).__planloopResumeTest.connectionCount);
  expect(repeatedHiddenConnectionCount).toBeGreaterThan(initialConnectionCount);
  await panel.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
  });
  await expect.poll(
    () => panel.evaluate(() => (
      window as typeof window & { __planloopResumeTest: { connectionCount: number } }
    ).__planloopResumeTest.connectionCount),
    { timeout: 5000 },
  ).toBeGreaterThan(repeatedHiddenConnectionCount);
  await expect(panel.locator("#node-count")).toHaveText("2", { timeout: 5000 });

  // A visible disconnect can queue a backoff retry just before the document is
  // hidden. Resuming must cancel that stale timer and reconnect immediately.
  const beforePendingTimer = await panel.evaluate(() => (
    window as typeof window & { __planloopResumeTest: { connectionCount: number } }
  ).__planloopResumeTest.connectionCount);
  await panel.evaluate(() => {
    const test = (window as typeof window & { __planloopResumeTest: { disconnect: () => void } }).__planloopResumeTest;
    test.disconnect();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await panel.waitForTimeout(10);
  await expect.poll(
    () => panel.evaluate(() => (
      window as typeof window & { __planloopResumeTest: { connectionCount: number } }
    ).__planloopResumeTest.connectionCount),
    { timeout: 500 },
  ).toBe(beforePendingTimer);
  await panel.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(panel.locator("#context-label")).toHaveText("目前對話", { timeout: 5000 });
  await expect(panel.locator("#node-count")).toHaveText("2", { timeout: 5000 });
  const resumedConnectionCount = await panel.evaluate(() => (
    window as typeof window & { __planloopResumeTest: { connectionCount: number } }
  ).__planloopResumeTest.connectionCount);
  expect(resumedConnectionCount).toBeGreaterThan(beforePendingTimer);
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
  const windowAHtml = '<!doctype html><meta charset="utf-8"><main><article data-message-author-role="user" data-message-id="a-user"><a href="#a-user">A user preview</a></article><article data-message-author-role="assistant" data-message-id="a-assistant"><button>A assistant preview</button></article><textarea aria-label="Message"></textarea></main>';
  const windowANextHtml = '<!doctype html><meta charset="utf-8"><main><article data-message-author-role="user" data-message-id="a-next-user"><a href="#a-next-user">A next user preview</a></article><article data-message-author-role="assistant" data-message-id="a-next-assistant"><button>A next assistant preview</button></article><textarea aria-label="Message"></textarea></main>';
  const windowBHtml = '<!doctype html><meta charset="utf-8"><main><article data-message-author-role="user" data-message-id="b-user"><a href="#b-user">B user preview</a></article><article data-message-author-role="assistant" data-message-id="b-assistant"><button>B assistant preview</button></article><textarea aria-label="Message"></textarea></main>';
  await pageA.route("https://chatgpt.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: route.request().url().includes("window-a-next") ? windowANextHtml : windowAHtml }));
  await pageA.goto("https://chatgpt.com/c/window-a");
  await expect(pageA.locator("[data-message-author-role]")).toHaveCount(2);
  const worker = extensionContext.serviceWorkers()[0] ?? await extensionContext.waitForEvent("serviceworker");

  const pageBPromise = extensionContext.waitForEvent("page");
  const windowIds = await worker.evaluate(async () => {
    const active = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (typeof active?.windowId !== "number") throw new Error("window A is unavailable");
    const created = await chrome.windows.create({ url: "about:blank" });
    if (typeof created.id !== "number") throw new Error("window B is unavailable");
    return { windowAId: active.windowId, windowBId: created.id };
  });
  const pageB = await pageBPromise;
  await pageB.route("https://chatgpt.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: windowBHtml }));

  await worker.evaluate(async ({ windowAId, windowBId }) => {
    await chrome.tabs.create({ windowId: windowBId, url: `${chrome.runtime.getURL("sidepanel.html")}?window=b` });
  }, windowIds);
  await pageB.goto("https://chatgpt.com/c/window-b");
  await expect(pageB.locator("[data-message-author-role]")).toHaveCount(2);
  await worker.evaluate(async ({ windowAId }) => {
    await chrome.tabs.create({ windowId: windowAId, url: `${chrome.runtime.getURL("sidepanel.html")}?window=a` });
  }, windowIds);
  await expect.poll(() => extensionContext.pages().filter(page => page.url().includes("sidepanel.html?window=")).length).toBe(2);
  const panelA = extensionContext.pages().find(page => page.url().includes("sidepanel.html?window=a"));
  const panelB = extensionContext.pages().find(page => page.url().includes("sidepanel.html?window=b"));
  expect(panelA).toBeDefined();
  expect(panelB).toBeDefined();
  await expect(panelA!.locator('[data-node-key="a-user"]')).toContainText("A user preview");
  await expect(panelA!.locator('[data-node-key="a-assistant"]')).toContainText("A assistant preview");
  await expect(panelA!.locator('[data-node-key^="b-"]')).toHaveCount(0);
  await expect(panelB!.locator('[data-node-key="b-user"]')).toContainText("B user preview");
  await expect(panelB!.locator('[data-node-key="b-assistant"]')).toContainText("B assistant preview");
  await expect(panelB!.locator('[data-node-key^="a-"]')).toHaveCount(0);

  await pageA.bringToFront();
  await pageA.goto("https://chatgpt.com/c/window-a-next");
  await expect(pageA.locator('[data-message-id="a-next-assistant"]')).toBeVisible();
  await expect(panelA!.locator('[data-node-key="a-next-user"]')).toContainText("A next user preview");
  await expect(panelA!.locator('[data-node-key="a-next-assistant"]')).toContainText("A next assistant preview");
  await expect(panelA!.locator('[data-node-key^="b-"]')).toHaveCount(0);
  await expect(panelB!.locator('[data-node-key="b-user"]')).toContainText("B user preview");
  await expect(panelB!.locator('[data-node-key="b-assistant"]')).toContainText("B assistant preview");
  await expect(panelB!.locator('[data-node-key^="a-"]')).toHaveCount(0);

  await panelA!.close();
  await panelB!.close();
  await pageB.close();
});
