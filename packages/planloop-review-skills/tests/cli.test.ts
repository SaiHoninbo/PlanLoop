import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../src/cli.js";
import { getBuiltInRegistry } from "../src/registry.js";

function capture(input = "") {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (value: string) => stdout.push(value),
      stderr: (value: string) => stderr.push(value),
      stdin: async () => input,
    },
  };
}

test("CLI resolves from stdin and returns the routing exit code", async () => {
  const input = JSON.stringify({
    documentType: "review-request",
    documentVersion: 1,
    targetPaths: ["src"],
    explicitTaskType: "PLAN",
    taskSignals: {tags: []},
    repoSignals: {
      manifests: [],
      fileExtensions: [{path: "src/index.ts", extension: "ts", language: "typescript"}],
      declaredLanguages: [],
    },
    capabilityInventory: [{capabilityId: "ripgrep", status: "AVAILABLE"}],
  });
  const output = capture(input);
  const code = await runCli(["resolve", "--input", "-", "--format", "json"], output.io);
  assert.equal(code, 0);
  assert.equal(JSON.parse(output.stdout.join("" )).status, "PASS");
  assert.equal(output.stderr.join(""), "");
});

test("CLI validate cross-checks kind and documentType", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-review-skills-cli-"));
  try {
    const file = path.join(tempDir, "request.json");
    await fs.writeFile(file, JSON.stringify({documentType: "review-resolution", documentVersion: 1}), "utf8");
    const output = capture();
    const code = await runCli(["validate", "--kind", "request", "--input", file], output.io);
    assert.equal(code, 1);
    assert.match(output.stdout.join(""), /DOCUMENT_TYPE_MISMATCH/);
  } finally {
    await fs.rm(tempDir, {recursive: true, force: true});
  }
});

test("CLI registry validation reports NOT_CHECKED without governance root", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-review-skills-registry-"));
  try {
    const file = path.join(tempDir, "registry.json");
    await fs.writeFile(file, JSON.stringify(getBuiltInRegistry()), "utf8");
    const output = capture();
    const code = await runCli(["validate", "--kind", "registry", "--input", file], output.io);
    assert.equal(code, 0);
    assert.match(output.stdout.join(""), /NOT_CHECKED/);
  } finally {
    await fs.rm(tempDir, {recursive: true, force: true});
  }
});

test("installed npm bin runs from a disposable directory", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-review-skills-bin-"));
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const installDir = path.join(tempDir, "consumer");
  try {
    const install = spawnSync("npm", [
      "install", "--prefix", installDir, "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", packageRoot,
    ], {cwd: tempDir, encoding: "utf8"});
    assert.equal(install.status, 0, install.stderr);
    const bin = path.join(installDir, "node_modules/.bin/planloop-review-skills");
    const result = spawnSync(bin, ["list", "--kind", "compatibility"], {cwd: tempDir, encoding: "utf8"});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).documentType, "compatibility");
  } finally {
    await fs.rm(tempDir, {recursive: true, force: true});
  }
});
