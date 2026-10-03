import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: packageRoot,
  encoding: "utf8",
}).trim();
const packagePath = "apps/browser-extension/package.json";
const productionInputs = [
  "apps/browser-extension/src",
  "apps/browser-extension/manifests",
  "apps/browser-extension/assets",
  "apps/browser-extension/sidepanel.html",
  "apps/browser-extension/offscreen.html",
  "apps/browser-extension/vite.config.ts",
  "apps/browser-extension/vite.content.config.ts",
  "apps/browser-extension/vite.gemini.config.ts",
  "apps/browser-extension/scripts/build-manifest.mts",
  "apps/browser-extension/scripts/package-extension.mts",
  "apps/browser-extension/package.json",
  "apps/browser-extension/package-lock.json",
];

function gitLines(args: string[]): string[] {
  const output = execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  return output.split("\n").map(line => line.trim()).filter(Boolean);
}

function packageVersionAt(revision: string): unknown {
  const source = execFileSync("git", ["show", `${revision}:${packagePath}`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return (JSON.parse(source) as { version?: unknown }).version;
}

function parseReleaseVersion(version: unknown, source: string): [number, number, number] {
  if (typeof version !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(version)) {
    throw new Error(`${source} must use a stable MAJOR.MINOR.PATCH version; received ${String(version)}`);
  }
  return version.split(".").map(Number) as [number, number, number];
}

function isStrictlyNewer(current: [number, number, number], baseline: [number, number, number]): boolean {
  for (let index = 0; index < current.length; index += 1) {
    if (current[index] !== baseline[index]) return current[index]! > baseline[index]!;
  }
  return false;
}

const changedInputs = new Set([
  ...gitLines(["diff", "--name-only", "HEAD", "--", ...productionInputs]),
  ...gitLines(["ls-files", "--others", "--exclude-standard", "--", ...productionInputs]),
]);

const headVersion = parseReleaseVersion(packageVersionAt("HEAD"), `HEAD:${packagePath}#/version`);
const currentPackage = JSON.parse(await fs.readFile(path.join(packageRoot, "package.json"), "utf8")) as { version?: unknown };
const current = parseReleaseVersion(currentPackage.version, "package.json#/version");
const versionIsNewerThanHead = isStrictlyNewer(current, headVersion);
const versionIsOlderThanHead = isStrictlyNewer(headVersion, current);
if (versionIsOlderThanHead) {
  throw new Error(`Extension version cannot move backwards: HEAD=${headVersion.join(".")} current=${current.join(".")}`);
}

let latestVersionCommit: string | null = null;
for (const commit of gitLines(["log", "-G", '"version":', "--format=%H", "--", packagePath])) {
  let parentVersion: unknown;
  try {
    parentVersion = packageVersionAt(`${commit}^`);
  } catch {
    continue;
  }
  const versionAtCommit = parseReleaseVersion(packageVersionAt(commit), `${commit}:${packagePath}#/version`);
  const parent = parseReleaseVersion(parentVersion, `${commit}^:${packagePath}#/version`);
  if (versionAtCommit.join(".") === headVersion.join(".") && parent.join(".") !== headVersion.join(".")) {
    latestVersionCommit = commit;
    break;
  }
}
if (!latestVersionCommit) {
  latestVersionCommit = gitLines(["log", "--format=%H", "--", packagePath]).at(-1) ?? "HEAD";
}
const committedInputsSinceVersion = new Set(
  gitLines(["diff", "--name-only", `${latestVersionCommit}..HEAD`, "--", ...productionInputs]),
);
const changedSinceVersion = new Set([...changedInputs, ...committedInputsSinceVersion]);

if (changedSinceVersion.size === 0 || versionIsNewerThanHead) {
  const reason = changedSinceVersion.size === 0
    ? "no production inputs changed"
    : "release version advanced from HEAD";
  console.log(JSON.stringify({ versionGuard: "PASS", reason }));
} else {
  throw new Error(
    `Production inputs changed after the last release version increase: `
    + `version=${current.join(".")} `
    + `changed=${JSON.stringify([...changedSinceVersion].sort())}`,
  );
}

console.log(JSON.stringify({
  baselineVersion: headVersion.join("."),
  releaseVersion: current.join("."),
  changedProductionInputs: [...changedSinceVersion].sort(),
}));
