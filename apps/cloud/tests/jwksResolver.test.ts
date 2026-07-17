import { describe, expect, it } from "vitest";
import { JwksResolver } from "../src/jwksResolver.js";

const keyOne = { kty: "oct", alg: "HS256", kid: "key-1", k: "c2VjcmV0LWtleS0x" } as const;
const keyTwo = { kty: "oct", alg: "HS256", kid: "key-2", k: "c2VjcmV0LWtleS0y" } as const;

function response(keys: readonly object[]): Response {
  return new Response(JSON.stringify({ keys }), { status: 200, headers: { "content-type": "application/json" } });
}

describe("JWKS resolver", () => {
  it("uses a fresh cache hit without a second request", async () => {
    let requests = 0;
    const resolver = new JwksResolver({
      fetchImpl: async () => {
        requests += 1;
        return response([keyOne]);
      },
      now: () => 1_000,
    });

    await expect(resolver.resolve("https://idp.example/jwks", "key-1")).resolves.toHaveLength(1);
    await expect(resolver.resolve("https://idp.example/jwks", "key-1")).resolves.toHaveLength(1);
    expect(requests).toBe(1);
  });

  it("refreshes once for an unknown kid", async () => {
    let requests = 0;
    const resolver = new JwksResolver({
      fetchImpl: async () => {
        requests += 1;
        return response(requests === 1 ? [keyOne] : [keyOne, keyTwo]);
      },
      now: () => 1_000,
    });

    await expect(resolver.resolve("https://idp.example/jwks", "key-2")).resolves.toEqual([keyTwo]);
    expect(requests).toBe(2);
  });

  it("rejects non-HTTPS JWKS URLs before network access", async () => {
    let requests = 0;
    const resolver = new JwksResolver({
      fetchImpl: async () => {
        requests += 1;
        return response([keyOne]);
      },
    });

    await expect(resolver.resolve("http://idp.example/jwks", "key-1")).rejects.toThrow("HTTPS");
    expect(requests).toBe(0);
  });
});
