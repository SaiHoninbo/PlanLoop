import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { access } from "node:fs/promises";
import { canonicalJson, canonicalResolutionText } from "../src/canonicalize.js";
import { resolveReviewRequest } from "../src/index.js";
import type { ReviewRequest } from "../src/contracts.js";

const request: ReviewRequest = {
  documentType: "review-request",
  documentVersion: 1,
  targetPaths: ["src"],
  explicitTaskType: "PLAN",
  taskSignals: {tags: []},
  repoSignals: {
    manifests: [{path: "src/package.json", manifestId: "package-json", language: "typescript"}],
    fileExtensions: [{path: "src/index.ts", extension: "ts", language: "typescript"}],
    declaredLanguages: [],
  },
  capabilityInventory: [{capabilityId: "ripgrep", status: "UNKNOWN"}],
};

test("canonical JSON and text output are stable and versioned", () => {
  const resolution = resolveReviewRequest(request);
  const firstJson = canonicalJson(resolution);
  const secondJson = canonicalJson(JSON.parse(firstJson));
  assert.equal(firstJson, secondJson);
  assert.match(canonicalResolutionText(resolution), /^textFormatVersion: 1\n/);
  assert.doesNotMatch(firstJson, /safe_to_proceed|execution_authorized|human_approval|formalAcceptanceDecision/);
});

test("independent Node processes produce byte-identical resolution output", async () => {
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const cliPath = path.join(packageRoot, "src/cli.ts");
  const fixturePath = path.join(packageRoot, "fixtures/valid-request.json");
  await access(cliPath);
  const args = ["--import", "tsx/esm", cliPath, "resolve", "--input", fixturePath, "--format", "json"];
  const first = spawnSync(process.execPath, args, {cwd: packageRoot, encoding: "utf8"});
  const second = spawnSync(process.execPath, args, {cwd: packageRoot, encoding: "utf8"});
  assert.equal(first.status, 0);
  assert.equal(second.status, 0);
  assert.equal(first.stderr, "");
  assert.equal(second.stderr, "");
  assert.equal(first.stdout, second.stdout);
});
