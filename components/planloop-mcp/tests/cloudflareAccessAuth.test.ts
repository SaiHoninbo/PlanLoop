import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  buildCloudflareResourceMetadata,
  buildCloudflareResourceMetadataUri,
  buildCloudflareWwwAuthenticate,
  cloudflareAccessAssertionMatches,
  type CloudflareAccessAuthConfig,
} from "../src/cloudflareAccessAuth.js";

function encodeSegment(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function makeAssertion(
  privateKey: Parameters<typeof sign>[2],
  payload: Record<string, unknown>,
  kid = "access-key-1",
): string {
  const header = encodeSegment({ alg: "RS256", kid, typ: "JWT" });
  const body = encodeSegment(payload);
  const signingInput = `${header}.${body}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput, "ascii"), privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

function makeFixture(teamDomain = "https://team.cloudflareaccess.test") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const config: CloudflareAccessAuthConfig = {
    teamDomain,
    audience: "mcp-audience-tag",
    publicOrigin: "https://mcp.foodiebro.tech",
    oauthScopes: ["openid", "profile"],
  };
  const fetcher = async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: "access-key-1", alg: "RS256", use: "sig" }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  const now = Math.floor(Date.now() / 1000);
  const token = makeAssertion(privateKey, {
    iss: config.teamDomain,
    aud: [config.audience],
    exp: now + 300,
    nbf: now - 1,
  });
  return { config, fetcher, token, privateKey };
}

test("Cloudflare Access assertion verifies with the configured issuer and audience", async () => {
  const fixture = makeFixture();
  assert.equal(
    await cloudflareAccessAssertionMatches(
      { "cf-access-jwt-assertion": fixture.token },
      fixture.config,
      fixture.fetcher,
    ),
    true,
  );
});

test("Cloudflare Access assertion rejects missing, expired, or mismatched claims", async () => {
  const fixture = makeFixture("https://team-claims.cloudflareaccess.test");
  const now = Math.floor(Date.now() / 1000);
  const cases = [
    {},
    { iss: "https://another-team.cloudflareaccess.test", aud: fixture.config.audience, exp: now + 300 },
    { iss: fixture.config.teamDomain, aud: "wrong-audience", exp: now + 300 },
    { iss: fixture.config.teamDomain, aud: fixture.config.audience, exp: now - 300 },
  ];

  assert.equal(
    await cloudflareAccessAssertionMatches({}, fixture.config, fixture.fetcher),
    false,
  );
  for (const payload of cases.slice(1)) {
    const token = makeAssertion(fixture.privateKey, payload);
    assert.equal(
      await cloudflareAccessAssertionMatches(
        { "cf-access-jwt-assertion": token },
        fixture.config,
        fixture.fetcher,
      ),
      false,
    );
  }
});

test("Cloudflare resource metadata points clients at the public MCP origin", () => {
  const fixture = makeFixture("https://team-metadata.cloudflareaccess.test");
  assert.deepEqual(buildCloudflareResourceMetadata(fixture.config), {
    resource: "https://mcp.foodiebro.tech/mcp",
    authorization_servers: ["https://mcp.foodiebro.tech"],
    scopes_supported: ["openid", "profile"],
    bearer_methods_supported: ["header"],
  });
  assert.equal(
    buildCloudflareResourceMetadataUri(fixture.config),
    "https://mcp.foodiebro.tech/.well-known/oauth-protected-resource/mcp",
  );
  assert.equal(
    buildCloudflareWwwAuthenticate(fixture.config),
    'Bearer resource_metadata="https://mcp.foodiebro.tech/.well-known/oauth-protected-resource/mcp"',
  );
});
