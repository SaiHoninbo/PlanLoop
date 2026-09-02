import test from "node:test";
import assert from "node:assert/strict";
import { canonicalizeToolDescriptor, fingerprintToolSurface, FROZEN_TOOL_NAMES } from "../src/toolSurface.js";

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

test("frozen surface names remain exactly seventeen", () => {
  assert.equal(FROZEN_TOOL_NAMES.length, 17);
  assert.equal(new Set(FROZEN_TOOL_NAMES).size, 17);
});

test("a seventeen-tool payload must use the frozen names", () => {
  const tools = Array.from({ length: 17 }, (_, index) => ({ name: `fake_${index}` }));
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

test("duplicate and missing tool names fail closed", () => {
  assert.throws(() => fingerprintToolSurface({ tools: [{ name: "read_file" }, { name: "read_file" }] }), /duplicate tool name/);
  assert.throws(() => fingerprintToolSurface({ tools: [{ description: "missing name" }] }), /missing a name/);
});
