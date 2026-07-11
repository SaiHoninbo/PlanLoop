import { describe, expect, it } from "vitest";
import fs from "node:fs";

describe("build output contract", () => {
  it("declares deterministic fixed filenames", () => {
    const source = fs.readFileSync("vite.config.ts", "utf8");
    expect(source).toContain('entryFileNames: "content.js"');
    expect(source).toContain('"content.css"');
  });

  it("audits production bundles for benchmark mark names", () => {
    const source = fs.readFileSync("scripts/verify-build-output.mts", "utf8");
    expect(source).toContain("planloop:g2m:v1");
    expect(source).toContain("planloop:observer");
    expect(source).toContain("Benchmark instrumentation leaked into production bundle");
  });
});
