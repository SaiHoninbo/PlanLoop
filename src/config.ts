import os from "node:os";
import path from "node:path";

export interface AppConfig {
  profileName: string;
  root: string;
  rootLabel: string;
  port: number;
  host: string;
  allowPublicBind: boolean;
  mcpPath: string;
  maxFileBytes: number;
  maxOutputBytes: number;
  maxSearchResults: number;
  maxQueryLength: number;
  readPreviewBytes: number;
  maxPreviewBytesPerMatch: number;
  maxStructuredContentBytes: number;
}

const DEFAULT_ROOT = "~/mcp-test";
const DEFAULT_PROFILE_NAME = "default";
const DEFAULT_ROOT_LABEL = "MCP_TEST";
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_MCP_PATH = "/mcp";
const DANGEROUS_BASENAMES = new Set(["Desktop", "Downloads"]);

function expandHome(input: string): string {
  if (input === "~") {
    return os.homedir();
  }

  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }

  return input;
}

function parsePort(raw: string | undefined): number {
  if (!raw) {
    return DEFAULT_PORT;
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid --port value: ${raw}`);
  }

  return port;
}

function isDangerousRootCandidate(rootPath: string): boolean {
  const normalized = path.resolve(rootPath);
  const home = path.resolve(os.homedir());

  if (normalized === "/") {
    return true;
  }

  if (normalized === home) {
    return true;
  }

  if (normalized === "/Users/md") {
    return true;
  }

  return DANGEROUS_BASENAMES.has(path.basename(normalized));
}

export function parseConfig(argv: string[]): AppConfig {
  let root = DEFAULT_ROOT;
  let port = DEFAULT_PORT;
  let host = DEFAULT_HOST;
  let allowPublicBind = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    switch (token) {
      case "--root":
        root = argv[index + 1] ?? "";
        index += 1;
        break;
      case "--port":
        port = parsePort(argv[index + 1]);
        index += 1;
        break;
      case "--host":
        host = argv[index + 1] ?? "";
        index += 1;
        break;
      case "--unsafe-allow-public-bind":
        allowPublicBind = true;
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (!host) {
    throw new Error("Missing value for --host");
  }

  if (host === "0.0.0.0" && !allowPublicBind) {
    throw new Error(
      "Refusing to bind to 0.0.0.0 without --unsafe-allow-public-bind.",
    );
  }

  const expandedRoot = expandHome(root);
  if (isDangerousRootCandidate(expandedRoot)) {
    throw new Error(
      `Refusing to use dangerous root path: ${path.resolve(expandedRoot)}`,
    );
  }

  return {
    profileName: DEFAULT_PROFILE_NAME,
    root: expandedRoot,
    rootLabel: DEFAULT_ROOT_LABEL,
    port,
    host,
    allowPublicBind,
    mcpPath: DEFAULT_MCP_PATH,
    maxFileBytes: 256 * 1024,
    maxOutputBytes: 64 * 1024,
    maxSearchResults: 50,
    maxQueryLength: 256,
    readPreviewBytes: 8 * 1024,
    maxPreviewBytesPerMatch: 512,
    maxStructuredContentBytes: 64 * 1024,
  };
}
