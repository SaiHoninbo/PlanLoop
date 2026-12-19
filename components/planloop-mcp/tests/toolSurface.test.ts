import test from "node:test";
import assert from "node:assert/strict";
import {
  applyReadonlyToolContract,
  buildToolSurfaceStatusReadback,
  canonicalizeToolDescriptor,
  fingerprintToolSurface,
  FROZEN_TOOL_NAMES,
  HUMAN_TOOL_TITLES,
  HUMAN_TOOL_SURFACE_METADATA_ALGORITHM,
} from "../src/toolSurface.js";
import { PM_INTERACTIVE_SURFACE_URI } from "../src/apps/pmInteractiveSurface.js";

test("tool surface canonicalization is order independent and recursive", () => {
  const first = fingerprintToolSurface({ result: { tools: [
    { name: "read_file", description: "Read", inputSchema: { properties: { z: 1, a: 2 }, type: "object" } },
    { name: "list_dir", description: "List", inputSchema: { type: "object", properties: { a: 2, z: 1 } } },
  ] } });
  const second = fingerprintToolSurface({ tools: [
    { inputSchema: { properties: { a: 2, z: 1 }, type: "object" }, description: "List", name: "list_dir" },
    { inputSchema: { type: "object", properties: { z: 1, a: 2 } }, name: "read_file", description: "Read" },
  ] });
  assert.equal(first.digest, second.digest);
  assert.deepEqual(first.toolNames, ["list_dir", "read_file"]);
});

test("reserved descriptor keys fail closed", () => {
  assert.throws(() => canonicalizeToolDescriptor({ name: "x", __proto__: { bad: true } }));
  assert.throws(() => canonicalizeToolDescriptor({ name: "x", constructor: "bad" }));
});

test("frozen surface names remain unique and versioned", () => {
  assert.equal(FROZEN_TOOL_NAMES.length, 20);
  assert.equal(new Set(FROZEN_TOOL_NAMES).size, 20);
});

test("a twenty-tool payload must use the frozen names", () => {
  const tools = Array.from({ length: 20 }, (_, index) => ({ name: `fake_${index}` }));
  assert.throws(() => fingerprintToolSurface({ tools }));
});

test("legacy execution.taskSupport is transport-only while other execution metadata is retained", () => {
  const legacy = fingerprintToolSurface({ tools: [{ name: "read_file", execution: { taskSupport: "forbidden" } }] });
  const modern = fingerprintToolSurface({ tools: [{ name: "read_file" }] });
  assert.equal(legacy.digest, modern.digest);
  const extended = fingerprintToolSurface({ tools: [{ name: "read_file", execution: { taskSupport: "forbidden", mode: "safe" } }] });
  assert.notEqual(extended.digest, modern.digest);
});

test("identical tool names with different schemas do not pass descriptor parity", () => {
  const legacy = fingerprintToolSurface({ tools: [{ name: "read_file", inputSchema: { type: "object", properties: { path: { type: "string" } } } }] });
  const modern = fingerprintToolSurface({ tools: [{ name: "read_file", inputSchema: { type: "object", properties: { path: { type: "number" } } } }] });
  assert.notEqual(legacy.digest, modern.digest);
  assert.notEqual(legacy.perToolDigest.read_file, modern.perToolDigest.read_file);
});

test("bounded UI metadata changes the descriptor fingerprint while unrelated metadata is ignored", () => {
  const plain = fingerprintToolSurface({ tools: [{ name: "read_file" }] });
  const bound = fingerprintToolSurface({ tools: [{ name: "read_file", _meta: { ui: { resourceUri: PM_INTERACTIVE_SURFACE_URI } } }] });
  const wrongResource = fingerprintToolSurface({ tools: [{ name: "read_file", _meta: { ui: { resourceUri: "ui://other/surface.html" }, arbitrary: "ignored" } }] });
  const wrongOutputTemplate = fingerprintToolSurface({ tools: [{ name: "read_file", _meta: { "openai/outputTemplate": "ui://other/surface.html" } }] });
  assert.notEqual(bound.digest, plain.digest);
  assert.notEqual(bound.perToolDigest.read_file, plain.perToolDigest.read_file);
  assert.equal(wrongResource.digest, plain.digest);
  assert.equal(wrongOutputTemplate.digest, plain.digest);
});

test("duplicate and missing tool names fail closed", () => {
  assert.throws(() => fingerprintToolSurface({ tools: [{ name: "read_file" }, { name: "read_file" }] }), /duplicate tool name/);
  assert.throws(() => fingerprintToolSurface({ tools: [{ description: "missing name" }] }), /missing a name/);
});

test("human-readable metadata retains the frozen tool keyset", () => {
  assert.deepEqual(Object.keys(HUMAN_TOOL_TITLES).sort(), [...FROZEN_TOOL_NAMES]);
  assert.equal(HUMAN_TOOL_SURFACE_METADATA_ALGORITHM, "PLANLOOP_MCP_HUMAN_TOOL_SURFACE_METADATA_V1");
  for (const title of Object.values(HUMAN_TOOL_TITLES)) {
    assert.ok(title.length > 0 && title.length <= 96);
  }
});

test("status readback derives a bounded descriptor and human metadata fingerprint", () => {
  const server = {
    _registeredTools: Object.fromEntries(FROZEN_TOOL_NAMES.map(name => [name, {
      description: "Read-only test tool.",
      inputSchema: {},
    }])),
  };
  applyReadonlyToolContract(server);
  const readback = buildToolSurfaceStatusReadback(server);
  assert.equal(readback.descriptor_fingerprint.tool_count, 20);
  assert.deepEqual(readback.descriptor_fingerprint.tool_names, FROZEN_TOOL_NAMES);
  assert.match(readback.descriptor_fingerprint.digest, /^[a-f0-9]{64}$/);
  assert.match(readback.human_metadata_fingerprint.digest, /^[a-f0-9]{64}$/);
  assert.equal(readback.tools.length, 20);
  const contextTool = readback.tools.find(tool => tool.name === "planloop_context_get");
  assert.ok(contextTool);
  assert.match(contextTool.description, /cloud_acc2_shadow_attempt_history_v1/u);
  assert.match(contextTool.description, /NOT_PROVEN/u);
  assert.match(contextTool.when_to_use, /read-only context/u);
  assert.deepEqual(readback.readonly_annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  assert.equal(readback.pm_write_surface.configured, false);
  const withPmDraft = buildToolSurfaceStatusReadback(server, { includePluginPmDraftCreate: true });
  assert.equal(withPmDraft.descriptor_fingerprint.tool_count, 20, "supplemental PM writes do not alter the frozen readonly fingerprint");
  assert.equal(withPmDraft.pm_write_surface.configured, true);
  assert.equal(withPmDraft.pm_write_surface.grants_execution, false);
  assert.deepEqual(withPmDraft.pm_write_surface.tools.map(tool => tool.name), ["planloop_engineering_intent_create"]);
  assert.equal(withPmDraft.pm_write_surface.tools[0]?.annotations.readOnlyHint, false);
});
