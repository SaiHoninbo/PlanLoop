import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  classifyD11Continuity,
  classifyD11Observations,
  D11_CONTINUITY_ORDER,
  D11_DIAGNOSTIC_ALGORITHM,
  d11Digest,
  type D11ComparableObservation,
} from "../src/d11Diagnostics.js";

const surface = (digest = "surface-a") => ({
  digest,
  tool_names: ["list_dir", "read_file"],
  per_tool_digest: { list_dir: "a", read_file: "b" },
});

function observations(overrides: Partial<{ source: Partial<D11ComparableObservation>; runtime: Partial<D11ComparableObservation>; host: Parameters<typeof classifyD11Observations>[0]["host"] }> = {}) {
  const base: D11ComparableObservation = {
    tool_surface: surface(),
    config_digest: "config-a",
    sidecar_digest: "sidecar-a",
    root_set_digest: "roots-a",
    classified_active_target_set_digest: "targets-a",
    active_alias_canary: ["planloop", "crm"],
  };
  return {
    source: { ...base, ...overrides.source },
    runtime: { ...base, ...overrides.runtime },
    host: overrides.host ?? { availability: "OBSERVED", tool_surface: surface(), conversation_binding: "FRESH" },
  };
}

test("D11 aligned observations pass only when host is concrete and fresh", () => {
  const result = classifyD11Observations(observations());
  assert.equal(result.algorithm, D11_DIAGNOSTIC_ALGORITHM);
  assert.equal(result.primary, "HOST_ADOPTION_PASS");
  assert.deepEqual(result.mismatches, []);
});

test("D11 distinguishes runtime surface staleness from classification drift", () => {
  const runtimeStale = classifyD11Observations(observations({ runtime: { tool_surface: surface("surface-b") } }));
  assert.equal(runtimeStale.primary, "RUNTIME_STALE");
  assert.deepEqual(runtimeStale.mismatches, ["tool_surface"]);

  const classificationDrift = classifyD11Observations(observations({ runtime: { sidecar_digest: "sidecar-b" } }));
  assert.equal(classificationDrift.primary, "CLASSIFICATION_DRIFT");
  assert.deepEqual(classificationDrift.mismatches, ["sidecar"]);
});

test("D11 reports concrete host and conversation binding staleness", () => {
  const hostSchemaStale = classifyD11Observations(observations({ host: { availability: "OBSERVED", tool_surface: surface("surface-b"), conversation_binding: "FRESH" } }));
  assert.equal(hostSchemaStale.primary, "HOST_SCHEMA_STALE");

  const conversationStale = classifyD11Observations(observations({ host: { availability: "OBSERVED", tool_surface: surface(), conversation_binding: "STALE" } }));
  assert.equal(conversationStale.primary, "CONVERSATION_BINDING_STALE");
});

test("D11 never classifies an unavailable host field as stale", () => {
  const result = classifyD11Observations(observations({ host: { availability: "NOT_OBSERVABLE" } }));
  assert.equal(result.primary, "NOT_OBSERVABLE");
  assert.deepEqual(result.mismatches, ["host"]);
});

test("D11 CLI is readonly, bounded, and explicit about unavailable host data", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-d11-cli-"));
  const source = { tool_surface: surface(), config_digest: "config-a" };
  const runtime = { tool_surface: surface(), config_digest: "config-a" };
  const sourcePath = path.join(root, "source.json");
  const runtimePath = path.join(root, "runtime.json");
  await fs.writeFile(sourcePath, JSON.stringify(source), "utf8");
  await fs.writeFile(runtimePath, JSON.stringify(runtime), "utf8");
  try {
    const output = execFileSync(process.execPath, ["scripts/d11-runtime-diagnostics.mjs", sourcePath, runtimePath], { encoding: "utf8" });
    const parsed = JSON.parse(output) as { diagnosis?: { primary?: string } };
    assert.equal(parsed.diagnosis?.primary, "NOT_OBSERVABLE");
    assert.doesNotMatch(output, /\/private\/tmp|source\.json|runtime\.json/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("D11 CLI accepts an optional bounded continuity snapshot", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-d11-chain-"));
  const sourcePath = path.join(root, "source.json");
  const runtimePath = path.join(root, "runtime.json");
  const continuityPath = path.join(root, "continuity.json");
  await fs.writeFile(sourcePath, JSON.stringify({ tool_surface: surface() }), "utf8");
  await fs.writeFile(runtimePath, JSON.stringify({ tool_surface: surface() }), "utf8");
  await fs.writeFile(continuityPath, JSON.stringify({
    LOCAL_REPO: { state: "PASS" },
    LOCAL_RUNTIME: { state: "PASS" },
    TUNNEL_CONNECTOR: { state: "FAIL", reason: "UNAVAILABLE" },
    PUBLIC_ENDPOINT: { state: "FAIL", reason: "UNAVAILABLE" },
  }), "utf8");
  try {
    const output = execFileSync(process.execPath, ["scripts/d11-runtime-diagnostics.mjs", sourcePath, runtimePath, "", continuityPath], { encoding: "utf8" });
    const parsed = JSON.parse(output) as { diagnosis?: { continuity?: { primary?: string; earliest_failure?: string } } };
    assert.equal(parsed.diagnosis?.continuity?.primary, "TUNNEL_CONNECTOR_UNAVAILABLE");
    assert.equal(parsed.diagnosis?.continuity?.earliest_failure, "TUNNEL_CONNECTOR");
    assert.doesNotMatch(output, /continuity\.json|\/private\/tmp/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("D11 digest is deterministic and does not expose the input projection", () => {
  const value = { aliases: ["crm", "planloop"], status: "ACTIVE" };
  assert.equal(d11Digest(value), d11Digest({ status: "ACTIVE", aliases: ["crm", "planloop"] }));
  assert.match(d11Digest(value), /^[a-f0-9]{64}$/);
});

test("D11 continuity reports an all-pass chain only with six explicit observations", () => {
  const input = Object.fromEntries(D11_CONTINUITY_ORDER.map(node => [node, { state: "PASS" as const }]));
  const result = classifyD11Continuity(input);
  assert.equal(result.primary, "CONTINUITY_PASS");
  assert.deepEqual(result.nodes.map(node => node.node), D11_CONTINUITY_ORDER);
  assert.deepEqual(result.mismatches, []);
});

test("D11 continuity stops at the earliest explicit failure", () => {
  for (const [index, node] of D11_CONTINUITY_ORDER.entries()) {
    const input = Object.fromEntries(D11_CONTINUITY_ORDER.map((candidate, candidateIndex) => [
      candidate,
      { state: candidateIndex >= index ? "FAIL" : "PASS" },
    ]));
    const result = classifyD11Continuity(input);
    assert.equal(result.earliest_failure, node);
    assert.equal(result.nodes.at(-1)?.node, node);
    assert.notEqual(result.primary, "NOT_OBSERVABLE");
  }
});

test("D11 continuity never promotes a downstream failure past an unknown node", () => {
  for (const [index, node] of D11_CONTINUITY_ORDER.entries()) {
    const input = Object.fromEntries(D11_CONTINUITY_ORDER.map((candidate, candidateIndex) => [
      candidate,
      { state: candidateIndex === index ? "NOT_OBSERVABLE" : candidateIndex > index ? "FAIL" : "PASS" },
    ]));
    const result = classifyD11Continuity(input);
    assert.equal(result.primary, "NOT_OBSERVABLE");
    assert.equal(result.earliest_unproven, node);
    assert.deepEqual(result.mismatches, [`continuity.${node}`]);
  }
});

test("D11 continuity maps stale ChatGPT connector evidence to HOST_SCHEMA_STALE", () => {
  const result = classifyD11Continuity({
    LOCAL_REPO: { state: "PASS" },
    LOCAL_RUNTIME: { state: "PASS" },
    TUNNEL_CONNECTOR: { state: "PASS" },
    PUBLIC_ENDPOINT: { state: "PASS" },
    CHATGPT_CONNECTOR: { state: "FAIL", reason: "STALE" },
    CONVERSATION_BINDING: { state: "FAIL", reason: "STALE" },
  });
  assert.equal(result.primary, "HOST_SCHEMA_STALE");
  assert.equal(result.earliest_failure, "CHATGPT_CONNECTOR");
});

test("D11 continuity treats malformed or missing snapshots as unavailable", () => {
  const malformed = classifyD11Continuity({ LOCAL_REPO: { state: "PASS" }, LOCAL_RUNTIME: { state: "wat" } });
  assert.equal(malformed.primary, "NOT_OBSERVABLE");
  assert.equal(malformed.earliest_unproven, "LOCAL_RUNTIME");
  const missing = classifyD11Continuity(null);
  assert.equal(missing.primary, "NOT_OBSERVABLE");
  assert.equal(missing.earliest_unproven, "LOCAL_REPO");
});
