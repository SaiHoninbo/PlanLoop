import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getBuiltInRegistry } from "../src/registry.js";
import { verifyGovernanceIntegrity } from "../src/governanceIntegrity.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("governance integrity requires an explicit root and verifies the canonical repo references", async () => {
  const notChecked = await verifyGovernanceIntegrity(getBuiltInRegistry(), "relative-root");
  assert.equal(notChecked.status, "INVALID");

  const verified = await verifyGovernanceIntegrity(getBuiltInRegistry(), repoRoot);
  assert.equal(verified.status, "VERIFIED");
  assert.deepEqual(verified.findings, []);
});
