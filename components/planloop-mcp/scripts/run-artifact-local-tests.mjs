import { readdir, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testsRoot = path.join(packageRoot, "tests");
const excludedArtifactLocalTests = new Set([
  "controlPlaneClient.cloud.integration.test.ts",
  "controlledAuthorityCrossLane.e2e.test.ts",
  // This monorepo test imports a Shared Contracts test fixture outside the packaged MCP closure.
  "orchestrator.crossRepoAccelerationCandidatePack.test.ts",
]);
const outsideClosurePatterns = [
  /(?:^|\/)apps\/cloud(?:\/|$)/u,
  /^(?:@prisma\/|prisma$)/u,
];

function importedSpecifiers(source) {
  const specifiers = [];
  const pattern = /\b(?:from\s*|import\s*\(|require\s*\()\s*["']([^"']+)["']/gu;
  for (const match of source.matchAll(pattern)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

function isOutsideDeclaredClosure(testFile, specifier) {
  if (outsideClosurePatterns.some(pattern => pattern.test(specifier))) return true;
  if (!specifier.startsWith(".")) return false;
  const resolved = path.resolve(path.dirname(testFile), specifier);
  const relative = path.relative(packageRoot, resolved);
  return relative === ".." || relative.startsWith(`..${path.sep}`);
}

const testFiles = (await readdir(testsRoot, { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith(".test.ts") && !excludedArtifactLocalTests.has(entry.name))
  .map(entry => path.join(testsRoot, entry.name))
  .sort();

if (testFiles.length === 0) {
  console.error("Artifact-local test boundary resolved no test files.");
  process.exit(1);
}

const violations = [];
for (const testFile of testFiles) {
  const source = await readFile(testFile, "utf8");
  for (const specifier of importedSpecifiers(source)) {
    if (isOutsideDeclaredClosure(testFile, specifier)) {
      violations.push(`${path.relative(packageRoot, testFile)} imports ${specifier}`);
    }
  }
}

if (violations.length > 0) {
  console.error("Artifact-local test boundary violation:");
  for (const violation of violations) console.error(`- ${violation}`);
  process.exit(1);
}

console.log(`Artifact-local test boundary: PASS (${testFiles.length} files; ${excludedArtifactLocalTests.size} monorepo tests excluded)`);
const result = await new Promise(resolve => {
  const child = spawn(process.execPath, ["--import", "tsx", "--test", ...testFiles], {
    cwd: packageRoot,
    stdio: "inherit",
  });
  child.once("error", error => resolve({ error }));
  child.once("exit", (code, signal) => resolve({ code, signal }));
});

if (result.error) {
  console.error(`Artifact-local test process failed: ${result.error.message}`);
  process.exit(1);
}
if (result.signal) {
  console.error(`Artifact-local test process terminated by ${result.signal}.`);
  process.exit(1);
}
process.exit(result.code ?? 1);
