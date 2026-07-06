import test from "node:test";
import assert from "node:assert/strict";
import { parseConfig } from "../src/config.js";

test("parseConfig assigns the default single active profile", () => {
  const config = parseConfig([]);

  assert.equal(config.profileName, "default");
  assert.equal(config.rootLabel, "MCP_TEST");
});

test("parseConfig preserves the public bind guard", () => {
  assert.throws(
    () => parseConfig(["--host", "0.0.0.0"]),
    /Refusing to bind to 0\.0\.0\.0 without --unsafe-allow-public-bind\./,
  );
});

test("parseConfig preserves dangerous root protection", () => {
  assert.throws(
    () => parseConfig(["--root", "/"]),
    /Refusing to use dangerous root path:/,
  );
});
