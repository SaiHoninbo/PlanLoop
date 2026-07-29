import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, statSync } from "node:fs";
import path from "node:path";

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
  channel?: "chromium";
  executablePath?: string;
  headless: false;
  ignoreDefaultArgs: string[];
  args: string[];
  viewport: { width: 1440; height: 900 };
}

export const MACOS_EDGE_EXECUTABLE_PATH = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";

export type E2ERuntimeSelection =
  | { browser: "chromium"; channel: "chromium"; executablePath?: undefined }
  | { browser: "edge" | "explicit"; executablePath: string; channel?: undefined };

function assertRunnableExecutable(candidate: string, variableName: string): string {
  if (!path.isAbsolute(candidate)) throw new Error(`${variableName} must be an absolute executable path; received ${JSON.stringify(candidate)}.`);
  try {
    if (!statSync(candidate).isFile()) throw new Error(`${variableName} must point to a file: ${candidate}`);
  } catch (error) {
    if (error instanceof Error && error.message.includes("must point")) throw error;
    throw new Error(`${variableName} does not exist: ${candidate}`);
  }
  try { accessSync(candidate, fsConstants.X_OK); } catch { throw new Error(`${variableName} is not executable: ${candidate}`); }
  return candidate;
}

export function resolveE2ERuntime(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  edgeCandidates: readonly string[] = [MACOS_EDGE_EXECUTABLE_PATH],
): E2ERuntimeSelection {
  const explicitPath = env.PLANLOOP_E2E_EXECUTABLE_PATH;
  const browser = env.PLANLOOP_E2E_BROWSER;
  if (explicitPath !== undefined && browser !== undefined) {
    throw new Error("Set only one of PLANLOOP_E2E_EXECUTABLE_PATH or PLANLOOP_E2E_BROWSER; refusing an ambiguous browser runtime.");
  }
  if (explicitPath !== undefined) return { browser: "explicit", executablePath: assertRunnableExecutable(explicitPath, "PLANLOOP_E2E_EXECUTABLE_PATH") };
  if (browser === undefined) return { browser: "chromium", channel: "chromium" };
  if (browser !== "edge") throw new Error(`Unsupported PLANLOOP_E2E_BROWSER=${JSON.stringify(browser)}; expected "edge" or an unset variable.`);
  if (platform !== "darwin") throw new Error(`PLANLOOP_E2E_BROWSER=edge is only configured for the macOS Edge executable; current platform is ${platform}. Set PLANLOOP_E2E_EXECUTABLE_PATH to an absolute runnable path instead.`);
  const candidate = edgeCandidates.find(entry => {
    try { assertRunnableExecutable(entry, "Microsoft Edge executable"); return true; } catch { return false; }
  });
  if (!candidate) throw new Error(`Microsoft Edge was requested with PLANLOOP_E2E_BROWSER=edge, but no runnable executable was found. Checked: ${edgeCandidates.join(", ")}`);
  return { browser: "edge", executablePath: assertRunnableExecutable(candidate, "Microsoft Edge executable") };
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
  const runtime = resolveE2ERuntime(env);
  const visible = env.PLANLOOP_E2E_VISIBLE === "1";
  const windowPositionArg = getWindowPositionArg(
    displayLayoutReader(),
    visible,
  );

  return {
    ...(runtime.browser === "chromium" ? { channel: runtime.channel } : { executablePath: runtime.executablePath }),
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
