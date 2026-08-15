import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const componentRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifactRoot = path.join(componentRoot, "docs", "mcp-compatibility");
const artifactNames = [
  "PL_MCP_2026_07_28_COMPATIBILITY_AUDIT_V1.yaml",
  "PL_MCP_2026_07_28_CHANGE_MATRIX_V1.yaml",
  "PL_MCP_DUAL_PROTOCOL_ARCHITECTURE_V1.md",
  "PL_MCP_2026_07_28_TEST_AND_ROLLOUT_PLAN_V1.yaml",
  "PL_MCP_2026_07_28_EXECUTION_EVIDENCE_V1.yaml",
  "PL_MCP_2026_07_28_PM_READBACK_V1.yaml",
];

test("stable compatibility artifact bundle retains the six required names", async () => {
  const entries = (await fs.readdir(artifactRoot)).filter(name => name.startsWith("PL_MCP_"));
  for (const name of artifactNames) assert.ok(entries.includes(name), `missing required artifact: ${name}`);
  assert.equal(entries.some(name => name.includes("RC_COMPATIBILITY")), false);
  for (const name of artifactNames) {
    const content = await fs.readFile(path.join(artifactRoot, name), "utf8");
    assert.match(content, /PL_MCP_(?:2026_07_28|DUAL_PROTOCOL)/);
    assert.equal(content.includes(["RC", "COMPATIBILITY"].join("_")), false);
    assert.equal(content.includes(["defer-until", "final"].join("-")), false);
  }
});

test("artifact bundle records stable and previous protocol versions and the dependency gate", async () => {
  const audit = await fs.readFile(path.join(artifactRoot, artifactNames[0]), "utf8");
  const evidence = await fs.readFile(path.join(artifactRoot, "PL_MCP_2026_07_28_EXECUTION_EVIDENCE_V1.yaml"), "utf8");
  assert.match(audit, /stable_protocol_version: 2026-07-28/);
  assert.match(audit, /previous_stable_protocol_version: 2025-11-25/);
  assert.match(audit, /modern_artifact_available_locally: false/);
  assert.match(evidence, /package_changed: false/);
  assert.match(evidence, /lockfile_changed: false/);
  assert.match(evidence, /source_matches: \/Users\/md\/Antigravity MD\/PlanLoop\/components\/planloop-mcp/);
});
