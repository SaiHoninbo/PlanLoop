import { spawnSync } from "node:child_process";

// A minimized Chromium window does not receive Playwright hover input on macOS.
// Keep the interactive page away from the pointer display so real E2E pointer
// events still work without covering the user's active workspace.
const OFFSCREEN_BROWSER_ARGS = [
  "--window-position=-32000,-32000",
] as const;

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayLayout {
  pointer: { x: number; y: number };
  displays: DisplayBounds[];
}

const MAC_DISPLAY_LAYOUT_SCRIPT = String.raw`
ObjC.import("AppKit");

const screens = $.NSScreen.screens;
const mouse = $.NSEvent.mouseLocation;
const rawDisplays = [];

for (let index = 0; index < screens.count; index += 1) {
  const frame = screens.objectAtIndex(index).frame;
  rawDisplays.push({
    x: Number(frame.origin.x),
    y: Number(frame.origin.y),
    width: Number(frame.size.width),
    height: Number(frame.size.height),
  });
}

const desktopTop = Math.max(
  0,
  ...rawDisplays.map((display) => display.y + display.height),
);
const displays = rawDisplays.map((display) => ({
  x: display.x,
  y: desktopTop - display.y - display.height,
  width: display.width,
  height: display.height,
}));

console.log(JSON.stringify({
  pointer: {
    x: Number(mouse.x),
    y: desktopTop - Number(mouse.y),
  },
  displays,
}));
`;

export interface ExtensionLaunchOptions {
  channel: "chromium";
  headless: false;
  ignoreDefaultArgs: string[];
  args: string[];
  viewport: { width: 1440; height: 900 };
}

function readMacDisplayLayout(): DisplayLayout | null {
  if (process.platform !== "darwin") {
    return null;
  }

  try {
    const result = spawnSync(
      "osascript",
      ["-l", "JavaScript", "-e", MAC_DISPLAY_LAYOUT_SCRIPT],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (result.status !== 0) {
      return null;
    }

    // JXA's console.log writes to stderr when launched non-interactively.
    const output = result.stderr.trim();
    return output ? (JSON.parse(output) as DisplayLayout) : null;
  } catch {
    return null;
  }
}

function getWindowPositionArg(
  layout: DisplayLayout | null,
  visible: boolean,
): string | null {
  if (!layout || layout.displays.length < 2) {
    return visible ? null : OFFSCREEN_BROWSER_ARGS[0];
  }

  const pointerDisplayIndex = layout.displays.findIndex((display) => {
    return (
      layout.pointer.x >= display.x &&
      layout.pointer.x < display.x + display.width &&
      layout.pointer.y >= display.y &&
      layout.pointer.y < display.y + display.height
    );
  });
  const targetDisplay =
    layout.displays.find(
      (_, displayIndex) => displayIndex !== pointerDisplayIndex,
    ) ?? layout.displays[0];

  return `--window-position=${Math.round(targetDisplay.x)},${Math.round(targetDisplay.y)}`;
}

export function createExtensionLaunchOptions(
  extension: string,
  env: NodeJS.ProcessEnv = process.env,
  displayLayoutReader: () => DisplayLayout | null = readMacDisplayLayout,
): ExtensionLaunchOptions {
  const visible = env.PLANLOOP_E2E_VISIBLE === "1";
  const windowPositionArg = getWindowPositionArg(
    displayLayoutReader(),
    visible,
  );

  return {
    channel: "chromium",
    headless: false,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--no-first-run",
      "--no-default-browser-check",
      ...(windowPositionArg ? [windowPositionArg] : []),
    ],
    viewport: { width: 1440, height: 900 },
  };
}
