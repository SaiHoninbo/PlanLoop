import { describe, expect, it } from "vitest";
import { createExtensionLaunchOptions, MACOS_EDGE_EXECUTABLE_PATH, resolveE2ERuntime } from "../../tests/e2e/launchOptions.js";

describe("extension E2E launch options", () => {
  it("starts off-screen when display information is unavailable", () => {
    const options = createExtensionLaunchOptions(
      "/tmp/planloop-dist",
      {},
      () => null,
    );

    expect(options.headless).toBe(false);
    expect(options.viewport).toEqual({ width: 1440, height: 900 });
    expect(options.args).toContain("--window-position=-32000,-32000");
    expect(options.args).not.toContain("--start-minimized");
    expect(options.channel).toBe("chromium");
    expect(options).not.toHaveProperty("executablePath");
  });

  it("preserves bundled Chromium when no runtime selector is set", () => {
    expect(resolveE2ERuntime({})).toEqual({ browser: "chromium", channel: "chromium" });
  });

  it("passes an exact absolute executable path to Playwright", () => {
    const executablePath = process.execPath;
    const options = createExtensionLaunchOptions("/tmp/planloop-dist", { PLANLOOP_E2E_EXECUTABLE_PATH: executablePath }, () => null);
    expect(options.executablePath).toBe(executablePath);
    expect(options).not.toHaveProperty("channel");
  });

  it("resolves the macOS Edge shortcut to the expected executable", () => {
    expect(resolveE2ERuntime({ PLANLOOP_E2E_BROWSER: "edge" }, "darwin")).toEqual({ browser: "edge", executablePath: MACOS_EDGE_EXECUTABLE_PATH });
  });

  it("fails closed for missing Edge, invalid paths, unsupported selectors, and ambiguous selectors", () => {
    expect(() => resolveE2ERuntime({ PLANLOOP_E2E_BROWSER: "edge" }, "darwin", ["/tmp/planloop-edge-does-not-exist"])).toThrow(/Microsoft Edge was requested.*no runnable executable/);
    expect(() => resolveE2ERuntime({ PLANLOOP_E2E_EXECUTABLE_PATH: "relative/browser" })).toThrow(/absolute executable path/);
    expect(() => resolveE2ERuntime({ PLANLOOP_E2E_EXECUTABLE_PATH: "/tmp/planloop-edge-does-not-exist" })).toThrow(/does not exist/);
    expect(() => resolveE2ERuntime({ PLANLOOP_E2E_BROWSER: "chrome" })).toThrow(/Unsupported PLANLOOP_E2E_BROWSER/);
    expect(() => resolveE2ERuntime({ PLANLOOP_E2E_BROWSER: "edge", PLANLOOP_E2E_EXECUTABLE_PATH: process.execPath })).toThrow(/ambiguous browser runtime/);
  });

  it("uses a display away from the pointer when a second display is available", () => {
    const options = createExtensionLaunchOptions(
      "/tmp/planloop-dist",
      {},
      () => ({
        pointer: { x: 500, y: 300 },
        displays: [
          { x: 0, y: 0, width: 1440, height: 900 },
          { x: 1440, y: 0, width: 1440, height: 900 },
        ],
      }),
    );

    expect(options.args).toContain("--window-position=1440,0");
    expect(options.args).not.toContain("--window-position=-32000,-32000");
  });

  it("uses the other display when the pointer is on the second display", () => {
    const options = createExtensionLaunchOptions(
      "/tmp/planloop-dist",
      {},
      () => ({
        pointer: { x: 1800, y: 300 },
        displays: [
          { x: 0, y: 0, width: 1440, height: 900 },
          { x: 1440, y: 0, width: 1440, height: 900 },
        ],
      }),
    );

    expect(options.args).toContain("--window-position=0,0");
  });

  it("keeps visible QA away from the pointer display when possible", () => {
    const options = createExtensionLaunchOptions(
      "/tmp/planloop-dist",
      { PLANLOOP_E2E_VISIBLE: "1" },
      () => ({
        pointer: { x: 500, y: 300 },
        displays: [
          { x: 0, y: 0, width: 1440, height: 900 },
          { x: 1440, y: 0, width: 1440, height: 900 },
        ],
      }),
    );

    expect(options.args).toContain("--window-position=1440,0");
    expect(options.args).not.toContain("--start-minimized");
    expect(options.viewport).toEqual({ width: 1440, height: 900 });
  });

  it("shows a normal browser window in visible mode when no alternate display exists", () => {
    const options = createExtensionLaunchOptions(
      "/tmp/planloop-dist",
      { PLANLOOP_E2E_VISIBLE: "1" },
      () => null,
    );

    expect(options.args).not.toContain("--window-position=-32000,-32000");
    expect(options.args).not.toContain("--start-minimized");
  });
});
