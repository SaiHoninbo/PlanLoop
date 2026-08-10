import test from "node:test";
import assert from "node:assert/strict";
import { isBinaryBuffer } from "../src/policy.js";

test("valid UTF-8 multilingual text is not treated as binary", () => {
  const content = Buffer.from("# AGENTS.md\n這是 PlanLoop 的中文契約。\n", "utf8");

  assert.equal(isBinaryBuffer(content), false);
});

test("invalid UTF-8 and NUL-containing buffers remain binary", () => {
  assert.equal(isBinaryBuffer(Buffer.from([0xc3, 0x28])), true);
  assert.equal(isBinaryBuffer(Buffer.from("text\u0000data", "utf8")), true);
});

test("text with a high proportion of control characters remains binary", () => {
  assert.equal(isBinaryBuffer(Buffer.from("\u0001\u0002\u0003\u0004\n", "utf8")), true);
});
