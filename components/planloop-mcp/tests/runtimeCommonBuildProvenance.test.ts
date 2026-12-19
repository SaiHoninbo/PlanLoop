import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFile = promisify(execFileCallback);

test("MCP build provenance ignores AppleDouble metadata but detects compiler source changes", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-build-provenance-"));
  const fixtureRoot = path.join(tempRoot, "components", "planloop-mcp");
  const helperSource = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/runtime-common.sh");
  const helperTarget = path.join(fixtureRoot, "scripts", "runtime-common.sh");

  try {
    await fs.mkdir(path.join(fixtureRoot, "src"), { recursive: true });
    await fs.mkdir(path.join(fixtureRoot, "dist"), { recursive: true });
    await fs.mkdir(path.dirname(helperTarget), { recursive: true });
    await fs.copyFile(helperSource, helperTarget);
    await fs.writeFile(path.join(fixtureRoot, "src", "probe.ts"), "export const value = 1;\n", "utf8");
    await fs.writeFile(path.join(fixtureRoot, "src", "._probe.ts"), "sidecar-v1", "utf8");
    await fs.mkdir(path.join(fixtureRoot, "src", "__MACOSX"), { recursive: true });
    await fs.writeFile(path.join(fixtureRoot, "src", "__MACOSX", "._probe.ts"), "archive-sidecar-v1", "utf8");
    await fs.writeFile(path.join(fixtureRoot, "dist", "index.js"), "export const value = 1;\n", "utf8");
    await fs.writeFile(path.join(fixtureRoot, "package.json"), "{}\n", "utf8");
    await fs.writeFile(path.join(fixtureRoot, "package-lock.json"), "{}\n", "utf8");
    await fs.writeFile(path.join(fixtureRoot, "tsconfig.json"), "{}\n", "utf8");

    const run = (mode: "write" | "verify") => execFile("/bin/bash", [
      "-c",
      'source "$1"; mcp_build_provenance_readback "$2"',
      "planloop-build-provenance-test",
      helperTarget,
      mode,
    ], {
      cwd: fixtureRoot,
      env: { ...process.env, NODE_BIN: process.execPath },
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 32 * 1024,
    });

    await run("write");
    await run("verify");
    await fs.writeFile(path.join(fixtureRoot, "src", "._probe.ts"), "sidecar-v2", "utf8");
    await fs.writeFile(path.join(fixtureRoot, "src", "__MACOSX", "._probe.ts"), "archive-sidecar-v2", "utf8");
    await run("verify");

    await fs.writeFile(path.join(fixtureRoot, "src", "probe.ts"), "export const value = 2;\n", "utf8");
    await assert.rejects(run("verify"), error => String((error as NodeJS.ErrnoException & { stderr?: string }).stderr).includes("sourceSnapshotDigest"));
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("dependency staging omits only an exact node_modules self-reference", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-dependency-self-link-"));
  const dependencyRoot = path.join(tempRoot, "source-node_modules");
  const stagedRoot = path.join(tempRoot, "bundle", "node_modules");
  const externalRoot = path.join(tempRoot, "external-node_modules");
  const helperSource = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/runtime-common.sh");
  const normalize = (source: string, staged: string) => execFile("/bin/bash", [
    "-c",
    'set -euo pipefail; source "$1"; mcp_normalize_dependency_root_self_link "$2" "$3"',
    "planloop-dependency-self-link-test",
    helperSource,
    source,
    staged,
  ], {
    cwd: tempRoot,
    env: { ...process.env, NODE_BIN: process.execPath },
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: 32 * 1024,
  });

  try {
    await fs.mkdir(dependencyRoot, { recursive: true });
    await fs.mkdir(stagedRoot, { recursive: true });
    await fs.symlink(dependencyRoot, path.join(dependencyRoot, "node_modules"), "dir");
    await fs.symlink(dependencyRoot, path.join(stagedRoot, "node_modules"), "dir");

    const { stdout } = await normalize(dependencyRoot, stagedRoot);
    assert.equal(stdout.trim(), "SELF_REFERENCE_NODE_MODULES_LINK_OMITTED");
    assert.equal((await fs.lstat(path.join(stagedRoot, "node_modules")).catch(() => null)), null);
    assert.equal(await fs.realpath(path.join(dependencyRoot, "node_modules")), await fs.realpath(dependencyRoot));

    await fs.mkdir(externalRoot, { recursive: true });
    const unsafeSource = path.join(tempRoot, "unsafe-source");
    const unsafeStaged = path.join(tempRoot, "unsafe-bundle", "node_modules");
    await fs.mkdir(unsafeSource, { recursive: true });
    await fs.mkdir(unsafeStaged, { recursive: true });
    await fs.symlink(externalRoot, path.join(unsafeSource, "node_modules"), "dir");
    await fs.symlink(externalRoot, path.join(unsafeStaged, "node_modules"), "dir");

    await assert.rejects(normalize(unsafeSource, unsafeStaged), error =>
      String((error as NodeJS.ErrnoException & { stderr?: string }).stderr).includes("not an exact self-reference"),
    );
    assert.equal((await fs.lstat(path.join(unsafeStaged, "node_modules"))).isSymbolicLink(), true);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("8787 trace path crosses the Server environment allowlist but is not passed to 8888", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-trace-env-"));
  const runtimeDir = path.join(tempRoot, "bundle", ".mcp-runtime");
  const helperSource = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/runtime-common.sh");
  const run = (port: string, tracePath: string, capturePath: string) => execFile("/bin/bash", [
    "-c",
    [
      "set -euo pipefail",
      'source "$1"',
      'RUNTIME_DIR="$2"',
      'CAPTURE_FILE="$3"',
      'find_ripgrep_bin() { printf "/usr/bin/rg\\n"; }',
      'submit_launchctl_job() { printf "%s\\n" "$@" > "$CAPTURE_FILE"; }',
      'PORT="$4"',
      'PLANLOOP_MCP_TRACE_PATH="$5"',
      'submit_mcp_server_job "snapshot-test" "$2/stdout.log" "$2/stderr.log" "$6" "dist/index.js"',
    ].join("\n"),
    "planloop-trace-env-test",
    helperSource,
    runtimeDir,
    capturePath,
    port,
    tracePath,
    process.execPath,
  ], {
    cwd: tempRoot,
    env: { ...process.env },
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: 32 * 1024,
  });

  try {
    await fs.mkdir(runtimeDir, { recursive: true });
    const tracePath = path.join(runtimeDir, "mcp-trace.jsonl");
    const capture8787 = path.join(tempRoot, "launch-8787.txt");
    await run("8787", tracePath, capture8787);
    assert.equal((await fs.readFile(capture8787, "utf8")).split("\n").includes(`PLANLOOP_MCP_TRACE_PATH=${tracePath}`), true);

    const capture8888 = path.join(tempRoot, "launch-8888.txt");
    await run("8888", tracePath, capture8888);
    assert.equal((await fs.readFile(capture8888, "utf8")).includes("PLANLOOP_MCP_TRACE_PATH="), false);

    await assert.rejects(run("8787", path.join(tempRoot, "arbitrary.jsonl"), path.join(tempRoot, "launch-invalid.txt")), error =>
      String((error as NodeJS.ErrnoException & { stderr?: string }).stderr).includes("must match the managed 8787 runtime trace file"),
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
