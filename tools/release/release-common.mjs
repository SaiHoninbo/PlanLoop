import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const execFileAsync = promisify(execFile);

export const RELEASE_UNIT_ID = "PLANLOOP_MAINLINE_RUNTIME_UNIT_V1";
export const MANIFEST_SCHEMA_VERSION = 1;
export const RELEASE_CONTRACT = {
  releaseUnitId: RELEASE_UNIT_ID,
  versionPolicy: "PM_SELECTED_SEMVER",
  tagPolicy: "planloop-v<PM-selected-semver>",
  releaseAuthority: "GITHUB_AUTHORIZED_REPOSITORY_MAINTAINER",
  excludedScopes: [
    "apps/desktop-macos",
    "apps/browser-extension",
    "apps/cloud",
    "prisma/migrations",
    "prisma/schema.prisma",
    "production-infrastructure",
  ],
  validation: [
    "clean-rebuild",
    "generated-allowlist-packaging",
    "secret-and-runtime-residue-exclusion",
    "deterministic-manifest",
    "source-and-artifact-sha256",
    "ci-evidence",
    "independent-verifier",
  ],
};

export const COMPONENTS = [
  {
    id: "@planloop/shared-contracts",
    root: "packages/shared-contracts",
    packageFile: "package.json",
    lockFile: "package-lock.json",
    artifactRoots: ["src", "dist"],
  },
  {
    id: "@planloop/review-skills",
    root: "packages/planloop-review-skills",
    packageFile: "package.json",
    lockFile: "package-lock.json",
    artifactRoots: ["src", "dist"],
  },
  {
    id: "readonly-filesystem-mcp",
    root: "components/planloop-mcp",
    packageFile: "package.json",
    lockFile: "package-lock.json",
    artifactRoots: ["src", "dist"],
  },
  {
    id: "@planloop/codex-companion",
    root: "runtimes/codex-companion",
    packageFile: "package.json",
    lockFile: "package-lock.json",
    artifactRoots: ["src", "dist"],
  },
];

export const DENIED_SEGMENTS = new Set([
  ".git",
  ".mcp-runtime",
  ".orchestrator",
  "node_modules",
  "cloudflared",
]);

export const DENIED_FILE_PATTERNS = [
  /^\.env(?:\.|$)/i,
  /(?:^|[-_.])token(?:[-_.]|$)/i,
  /(?:^|[-_.])credential(?:[-_.]|$)/i,
  /\.(?:pem|key|p12|pfx|log)$/i,
];

export function assertSafeRelativePath(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error(`unsafe artifact path: ${relativePath}`);
  }
  const normalized = relativePath.split(path.sep).join("/");
  const parts = normalized.split("/");
  if (parts.some((part) => part === ".." || DENIED_SEGMENTS.has(part))) {
    throw new Error(`denied artifact path: ${relativePath}`);
  }
  const basename = parts.at(-1) ?? "";
  if (DENIED_FILE_PATTERNS.some((pattern) => pattern.test(basename))) {
    throw new Error(`secret-like artifact path: ${relativePath}`);
  }
  return normalized;
}

export function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export async function sha256File(filePath) {
  return sha256(await fs.readFile(filePath));
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

export function canonicalJson(value) {
  return `${JSON.stringify(canonicalize(value))}\n`;
}

export function manifestDigest(manifest) {
  const { manifestDigest: _ignored, builtAt: _builtAt, ...identity } = manifest;
  return sha256(canonicalJson(identity));
}

export async function listFiles(root, relative = "") {
  const absolute = path.join(root, relative);
  const entries = await fs.readdir(absolute, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const childRelative = path.join(relative, entry.name);
    const safeRelative = assertSafeRelativePath(childRelative);
    if (entry.isDirectory()) files.push(...await listFiles(root, safeRelative));
    else if (entry.isFile()) files.push(safeRelative);
    else throw new Error(`unsupported artifact filesystem entry: ${childRelative}`);
  }
  return files;
}

export async function copyTree(sourceRoot, destinationRoot, relative = "") {
  const source = path.join(sourceRoot, relative);
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) throw new Error(`symlink is not allowed in release artifact: ${relative}`);
  if (stat.isDirectory()) {
    await fs.mkdir(destinationRoot, { recursive: true });
    for (const entry of (await fs.readdir(source, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = path.join(relative, entry.name);
      assertSafeRelativePath(child);
      await copyTree(sourceRoot, destinationRoot, child);
    }
    return;
  }
  if (!stat.isFile()) throw new Error(`unsupported release source entry: ${relative}`);
  await fs.mkdir(path.dirname(path.join(destinationRoot, relative)), { recursive: true });
  await fs.copyFile(source, path.join(destinationRoot, relative));
}

export async function gitValue(sourceRoot, args) {
  const { stdout } = await execFileAsync("git", ["-C", sourceRoot, ...args], { maxBuffer: 1024 * 1024 * 8 });
  return stdout.trim();
}

export async function gitScopedPaths(sourceRoot) {
  const roots = COMPONENTS.map((component) => component.root);
  const value = await gitValue(sourceRoot, ["ls-tree", "-r", "--name-only", "HEAD", "--", ...roots]);
  const trackedPaths = value ? value.split("\n").map((item) => item.trim()).filter(Boolean) : [];
  return trackedPaths.filter((trackedPath) => COMPONENTS.some((component) => {
    const allowedRoots = component.artifactRoots.map((artifactRoot) => `${component.root}/${artifactRoot}/`);
    return allowedRoots.some((allowedRoot) => trackedPath.startsWith(allowedRoot))
      || trackedPath === `${component.root}/${component.packageFile}`
      || trackedPath === `${component.root}/${component.lockFile}`;
  })).sort();
}

export function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help") return { help: true };
    if (!argument.startsWith("--")) throw new Error(`unexpected argument: ${argument}`);
    const [key, inlineValue] = argument.slice(2).split("=", 2);
    result[key] = inlineValue ?? argv[++index];
  }
  return result;
}

export function usage(command) {
  return `Usage: node ${command} --source-root <repo> --output <directory> [--evidence-file <json>]`;
}
