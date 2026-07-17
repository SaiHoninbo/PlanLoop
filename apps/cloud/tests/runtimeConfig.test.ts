import { describe, expect, it } from "vitest";
import { loadRuntimeConfig } from "../src/runtimeConfig.js";

describe("cloud runtime configuration", () => {
  it("requires database and subject hash secrets outside test", () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: "staging" })).toThrowError("DATABASE_URL");
    expect(() => loadRuntimeConfig({ NODE_ENV: "staging", DATABASE_URL: "postgresql://staging" })).toThrowError("SUBJECT_HASH_SECRET_V1");
  });

  it("loads bounded JWKS defaults for a valid non-test environment", () => {
    const config = loadRuntimeConfig({
      NODE_ENV: "staging",
      DATABASE_URL: "postgresql://staging",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
    });

    expect(config.jwksCacheTtlSeconds).toBe(300);
    expect(config.jwksTimeoutMs).toBe(5000);
    expect(config.jwksMaxResponseBytes).toBeGreaterThan(0);
  });
});
