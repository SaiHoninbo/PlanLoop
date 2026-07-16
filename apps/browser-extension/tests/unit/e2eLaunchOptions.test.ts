import { describe, expect, it } from "vitest";
import { createExtensionLaunchOptions } from "../../tests/e2e/launchOptions.js";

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
