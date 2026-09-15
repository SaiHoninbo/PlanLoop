import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const buildScript = path.join(root, "tools/release/build-mainline-runtime-bundle.mjs");
const verifyScript = path.join(root, "tools/release/verify-mainline-runtime-bundle.mjs");

function run(script, output) {
  return execFileSync(process.execPath, [script, "--source-root", root, "--output", output], { encoding: "utf8" });
}

test("release bundle is allowlisted, deterministic, and fail-closed", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-release-artifact-test-"));
  const first = path.join(tempRoot, "first");
  const second = path.join(tempRoot, "second");
  try {
    run(buildScript, first);
    run(verifyScript, first);
    run(buildScript, second);
    run(verifyScript, second);
    const firstManifest = JSON.parse(await fs.readFile(path.join(first, "manifest/release-manifest.json"), "utf8"));
    const secondManifest = JSON.parse(await fs.readFile(path.join(second, "manifest/release-manifest.json"), "utf8"));
    assert.equal(firstManifest.releaseUnitId, "PLANLOOP_MAINLINE_RUNTIME_UNIT_V1");
    assert.equal(firstManifest.releaseContract.versionPolicy, "PM_SELECTED_SEMVER");
    assert.equal(firstManifest.releaseContract.tagPolicy, "planloop-v<PM-selected-semver>");
    assert.equal(firstManifest.releaseContract.releaseAuthority, "GITHUB_AUTHORIZED_REPOSITORY_MAINTAINER");
    assert.equal(firstManifest.version, null);
    assert.equal(firstManifest.tag, null);
    assert.equal(firstManifest.manifestDigest, secondManifest.manifestDigest);
    assert.deepEqual(firstManifest.artifacts, secondManifest.artifacts);
    const deniedFiles = [
      "cloudflared/tunnel-token.txt",
      "components/planloop-mcp/.mcp-runtime/runtime-state.json",
      "components/planloop-mcp/node_modules/rogue.js",
    ];
    for (const deniedFile of deniedFiles) {
      const deniedPath = path.join(first, deniedFile);
      await fs.mkdir(path.dirname(deniedPath), { recursive: true });
      await fs.writeFile(deniedPath, "must-not-ship\n");
      assert.throws(() => run(verifyScript, first));
      await fs.rm(path.dirname(deniedPath), { recursive: true, force: true });
    }
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
