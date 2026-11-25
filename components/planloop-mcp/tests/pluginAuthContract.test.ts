import test from "node:test";
import assert from "node:assert/strict";
import {
  PLUGIN_AUTH_MODE_ENV,
  PLUGIN_OAUTH_ISSUER_ENV,
  PLUGIN_OAUTH_SCOPES_ENV,
  buildPluginResourceMetadata,
  buildPluginResourceMetadataUri,
  buildPluginWwwAuthenticate,
  createPluginHumanBearerAdapter,
  parsePluginHumanBearer,
  resolvePluginMcpOAuth,
} from "../src/pluginAuth.js";
import { ControlledAuthorityError } from "../src/controlledAuthority.js";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { parseConfig } from "../src/config.js";

const VALID_BEARER = "Bearer external-oidc-human-token";
const ENDPOINT = "endpoint_identity_123456";
const REPOSITORY = "planloop";
const PLUGIN_ORIGIN = "https://mcp.foodiebro.tech";
const ISSUER = "https://login.example.test";

function pluginConfig() {
  return resolvePluginMcpOAuth(
    { host: "127.0.0.1", port: 8888 },
    {
      [PLUGIN_AUTH_MODE_ENV]: "human_bearer",
      MCP_PUBLIC_ORIGIN: PLUGIN_ORIGIN,
      [PLUGIN_OAUTH_ISSUER_ENV]: ISSUER,
      MCP_PLUGIN_OAUTH_SCOPES: "openid profile",
    },
  )!;
}

test("Plugin bearer parser requires the external human bearer", () => {
  assert.equal(parsePluginHumanBearer({ authorization: VALID_BEARER }), VALID_BEARER);
  for (const headers of [
    {},
    { authorization: undefined },
    { authorization: "" },
    { authorization: "Basic external-token" },
    { authorization: "Bearer" },
    { authorization: "Bearer one two" },
    { authorization: [VALID_BEARER] },
  ]) {
    assert.throws(
      () => parsePluginHumanBearer(headers),
      (error: unknown) => error instanceof ControlledAuthorityError && error.code === "PLUGIN_HUMAN_BEARER_REQUIRED" && error.httpStatus === 401,
    );
  }
});

test("Cloudflare assertion alone cannot satisfy Plugin authentication", () => {
  assert.throws(
    () => parsePluginHumanBearer({ authorization: undefined, "cf-access-jwt-assertion": "header.payload.signature" } as never),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "PLUGIN_HUMAN_BEARER_REQUIRED",
  );
});

test("Plugin metadata advertises an approved external issuer and no authority", () => {
  const config = pluginConfig();
  const metadata = buildPluginResourceMetadata(config);
  assert.deepEqual(metadata, {
    resource: `${PLUGIN_ORIGIN}/mcp`,
    authorization_servers: [ISSUER],
    scopes_supported: ["openid", "profile"],
    bearer_methods_supported: ["header"],
  });
  assert.equal(buildPluginResourceMetadataUri(config), `${PLUGIN_ORIGIN}/.well-known/oauth-protected-resource/mcp`);
  assert.equal(buildPluginWwwAuthenticate(config), `Bearer realm="planloop-plugin", resource_metadata="${PLUGIN_ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  const serialized = JSON.stringify(metadata);
  assert.doesNotMatch(serialized, /capability|repository|membership|device|session|allow|authority/i);
  assert.doesNotMatch(serialized, /cloudflareaccess\.com/i);
});

test("Cloudflare Access cannot be configured as Plugin OAuth issuer", () => {
  assert.throws(
    () => resolvePluginMcpOAuth(
      { host: "127.0.0.1", port: 8888 },
      {
        [PLUGIN_AUTH_MODE_ENV]: "human_bearer",
        MCP_PUBLIC_ORIGIN: PLUGIN_ORIGIN,
        [PLUGIN_OAUTH_ISSUER_ENV]: "https://tenant.cloudflareaccess.com",
      },
    ),
    /must identify an approved external OIDC provider, not Cloudflare Access/,
  );
});

test("Plugin human-bearer mode cannot be resolved on legacy 8787", () => {
  assert.throws(
    () => resolvePluginMcpOAuth(
      { host: "127.0.0.1", port: 8787 },
      {
        [PLUGIN_AUTH_MODE_ENV]: "human_bearer",
        MCP_PUBLIC_ORIGIN: PLUGIN_ORIGIN,
        [PLUGIN_OAUTH_ISSUER_ENV]: ISSUER,
      },
    ),
    /only valid on managed MCP port 8888/,
  );
});

test("parseConfig wires Plugin human-bearer mode without advertising Cloudflare", () => {
  const keys = [PLUGIN_AUTH_MODE_ENV, "MCP_PUBLIC_ORIGIN", PLUGIN_OAUTH_ISSUER_ENV, PLUGIN_OAUTH_SCOPES_ENV, "MCP_OAUTH_SCOPES"];
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  process.env[PLUGIN_AUTH_MODE_ENV] = "human_bearer";
  process.env.MCP_PUBLIC_ORIGIN = PLUGIN_ORIGIN;
  process.env[PLUGIN_OAUTH_ISSUER_ENV] = ISSUER;
  process.env[PLUGIN_OAUTH_SCOPES_ENV] = "openid profile";
  delete process.env.MCP_OAUTH_SCOPES;
  try {
    const config = parseConfig(["--port", "8888", "--control-plane-url", "https://cloud.example", "--endpoint-identity", ENDPOINT]);
    assert.equal(config.controlledMode, true);
    assert.equal(config.accessExchangeMode, false);
    assert.deepEqual(config.pluginMcpOAuth, {
      publicOrigin: PLUGIN_ORIGIN,
      oauthIssuer: ISSUER,
      oauthScopes: ["openid", "profile"],
    });
    assert.equal(config.cloudflareAccessAuth, undefined);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("metadata or edge reachability does not grant a capability without Cloud exchange", async () => {
  const calls: unknown[] = [];
  const adapter = createPluginHumanBearerAdapter({
    exchangeAccessAssertion: async () => {
      throw new Error("Cloudflare path must not be used by Plugin");
    },
    exchangeDiscoveryAssertion: async () => {
      throw new Error("discovery path must not be used by Plugin");
    },
    introspectCapability: async () => {
      throw new Error("introspection must not happen before exchange");
    },
    getAuthoritativeGoalRepoBindingReadback: async () => {
      throw new Error("readback must not happen before exchange");
    },
    exchangePluginHumanBearer: async (bearer, endpointIdentity, repositoryAlias) => {
      calls.push({ bearer, endpointIdentity, repositoryAlias });
      throw new ControlledAuthorityError("PLUGIN_AUTH_EXCHANGE_REJECTED", "Cloud denied the human bearer.", 401);
    },
  });

  await assert.rejects(
    () => adapter.exchangeHumanBearer(VALID_BEARER, ENDPOINT, REPOSITORY),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "PLUGIN_AUTH_EXCHANGE_REJECTED",
  );
  assert.deepEqual(calls, [{ bearer: VALID_BEARER, endpointIdentity: ENDPOINT, repositoryAlias: REPOSITORY }]);
});

test("Plugin adapter fails closed when the Cloud exchange primitive is unavailable", async () => {
  const adapter = createPluginHumanBearerAdapter({
    exchangeAccessAssertion: async () => { throw new Error("not used"); },
    exchangeDiscoveryAssertion: async () => { throw new Error("not used"); },
    introspectCapability: async () => { throw new Error("not used"); },
    getAuthoritativeGoalRepoBindingReadback: async () => { throw new Error("not used"); },
  });
  assert.throws(
    () => adapter.exchangeHumanBearer(VALID_BEARER, ENDPOINT, REPOSITORY),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "PLUGIN_AUTH_EXCHANGE_UNAVAILABLE" && error.httpStatus === 503,
  );
});

test("HTTP Plugin exchange forwards bearer to Cloud and emits sanitized trace only", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const traceEvents: Array<Record<string, unknown>> = [];
  const client = new HttpControlPlaneClient(
    "https://cloud.example",
    1000,
    async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({ url: String(input), authorization: headers.get("authorization"), cfAssertion: headers.get("cf-access-jwt-assertion"), body: String(init?.body) });
      return new Response(JSON.stringify({ exchangeVersion: 1, capabilityToken: "capability_token_123456", expiresAt: "2099-07-19T00:05:00.000Z" }), { status: 201, headers: { "content-type": "application/json" } });
    },
  );
  const result = await client.exchangePluginHumanBearer(VALID_BEARER, ENDPOINT, REPOSITORY, { requestId: "request-1", channel: { write: event => { traceEvents.push(event); } } });
  assert.deepEqual(result, { exchangeVersion: 1, capabilityToken: "capability_token_123456", expiresAt: "2099-07-19T00:05:00.000Z" });
  assert.equal(requests[0]?.url, "https://cloud.example/v1/plugin-access/exchange");
  assert.equal(requests[0]?.authorization, VALID_BEARER);
  assert.equal(requests[0]?.cfAssertion, null);
  assert.deepEqual(JSON.parse(String(requests[0]?.body)), { exchangeVersion: 1, endpointIdentity: ENDPOINT, repositoryAlias: REPOSITORY });
  assert.doesNotMatch(JSON.stringify(traceEvents), /external-oidc-human-token|capability_token_123456/);
});

test("managed Plugin exchange requests and parses the fresh Cloud V2 capability policy", async () => {
  const capabilityPolicyV2 = {
    snapshotVersion: 2,
    sessionId: "session-1",
    workspaceId: "workspace-1",
    deviceId: "device-1",
    repositoryId: "repo-1",
    canonicalAlias: "planloop",
    canonicalRepoPathHash: "a".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef: "goal-1",
    authorityRevision: 3,
    defaultEffect: "DENY",
    capabilities: [{
      capabilityId: "CLOUD_SYNC",
      effect: "ALLOW",
      binding: { workspaceId: "workspace-1", sessionId: "session-1", deviceId: "device-1", repositoryId: "repo-1", goalRef: "goal-1" },
      authorityRevision: 3,
      issuedAt: "2099-07-19T00:00:00.000Z",
      expiresAt: "2099-07-19T00:04:00.000Z",
    }],
    issuedAt: "2099-07-19T00:00:00.000Z",
    expiresAt: "2099-07-19T00:04:00.000Z",
  };
  let seenBody: unknown;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (_input, init) => {
    seenBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      exchangeVersion: 1,
      capabilityToken: "capability_token_123456",
      expiresAt: "2099-07-19T00:05:00.000Z",
      capabilityPolicyV2,
    }), { status: 201, headers: { "content-type": "application/json" } });
  });

  const result = await client.exchangePluginHumanBearer(VALID_BEARER, ENDPOINT, REPOSITORY, undefined, true);

  assert.deepEqual(seenBody, {
    exchangeVersion: 1,
    endpointIdentity: ENDPOINT,
    repositoryAlias: REPOSITORY,
    includeCapabilityPolicyV2: true,
  });
  assert.deepEqual(result.capabilityPolicyV2, capabilityPolicyV2);
});

test("HTTP Plugin exchange rejects malformed bearer before network", async () => {
  let called = false;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async () => {
    called = true;
    return new Response("unexpected", { status: 500 });
  });
  await assert.rejects(
    () => client.exchangePluginHumanBearer("Bearer token with spaces", ENDPOINT, REPOSITORY),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "PLUGIN_HUMAN_BEARER_REQUIRED" && error.httpStatus === 401,
  );
  assert.equal(called, false);
});
