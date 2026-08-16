import { test as base, chromium, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { createExtensionLaunchOptions } from "./launchOptions.js";

type Fixtures = {
  extensionContext: BrowserContext;
  newExtensionContext: () => Promise<BrowserContext>;
  chatPage: Page;
  loadFixture: (name: string, route?: string) => Promise<Page>;
};

export const test = base.extend<Fixtures>({
  extensionContext: async ({}, use, testInfo) => {
    const userData = path.join("test-results", `profile-${testInfo.workerIndex}-${Date.now()}`);
    const extension = path.resolve("dist");
    let context: BrowserContext | undefined;
    try {
      context = await chromium.launchPersistentContext(userData, createExtensionLaunchOptions(extension));
      await use(context);
    } finally {
      try { await context?.close(); }
      finally { await fs.rm(userData, { recursive: true, force: true }).catch(() => undefined); }
      }
  },
  newExtensionContext: async ({}, use, testInfo) => {
    const contexts: Array<{ context: BrowserContext; userData: string }> = [];
    let serial = 0;
    try {
      await use(async () => {
        const userData = path.join("test-results", `profile-${testInfo.workerIndex}-${Date.now()}-${serial++}`);
        const extension = path.resolve("dist");
        let context: BrowserContext | undefined;
        try {
          context = await chromium.launchPersistentContext(userData, createExtensionLaunchOptions(extension));
          contexts.push({ context, userData });
          return context;
        } catch (error) {
          await fs.rm(userData, { recursive: true, force: true }).catch(() => undefined);
          throw error;
        }
      });
    } finally {
      for (const { context, userData } of contexts) {
        try { await context.close(); }
        finally { await fs.rm(userData, { recursive: true, force: true }).catch(() => undefined); }
      }
    }
  },
  chatPage: async ({ extensionContext }, use) => {
    const page = extensionContext.pages()[0] ?? await extensionContext.newPage();
    await use(page);
  },
  loadFixture: async ({ chatPage }, use) => {
    await use(async (name, route = "/c/fixture") => {
      const html = await fs.readFile(path.resolve("tests/fixtures/chatgpt", name), "utf8");
      await chatPage.route("https://chatgpt.com/**", routeRequest => routeRequest.fulfill({ status: 200, contentType: "text/html", body: html }));
      await chatPage.goto(`https://chatgpt.com${route}`);
      await chatPage.locator("[data-planloop-companion-marker]").waitFor({ state: "attached" });
      return chatPage;
    });
  },
});

export { expect } from "@playwright/test";
