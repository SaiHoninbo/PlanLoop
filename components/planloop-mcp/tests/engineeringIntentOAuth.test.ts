import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createReadonlyApp } from "../src/index.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import type { RequestPolicyContext } from "../src/index.js";
import {
  buildEngineeringIntentToolSecuritySchemes,
  ENGINEERING_INTENT_TOOL_NAMES,
  PM_INTENT_MCP_PATH,
} from "../src/pm/engineeringIntentMcp.js";
import {
  buildPmIntentHttpWwwAuthenticate,
  buildPmIntentWwwAuthenticate,
  PM_INTENT_RESOURCE_METADATA_PATH,
  PM_OAUTH_SCOPE_MAX_LENGTH,
  PM_OAUTH_SCOPES_MAX_BYTES,
  PM_OAUTH_SCOPES_MAX_COUNT,
  resolveEngineeringIntentMcpOAuth,
  type EngineeringIntentMcpOAuthConfig,
} from "../src/pm/engineeringIntentOAuth.js";
import { EngineeringIntentCloudError } from "../src/pm/engineeringIntentCloudClient.js";

const oauth: EngineeringIntentMcpOAuthConfig = {
  publicOrigin: "https://pm.example.test",
  oauthIssuer: "https://identity.example.test",
  oauthScopes: ["openid", "profile", "intent.write"],
};
const resourceMetadataUri = `${oauth.publicOrigin}${PM_INTENT_RESOURCE_METADATA_PATH}`;

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try {
      const parsed = JSON.parse(line.slice(5).trim());
      return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

async function withApp(client: unknown, run: (baseUrl: string) => Promise<void>, oauthConfig: EngineeringIntentMcpOAuthConfig | null = oauth): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-intent-oauth-"));
  const dependencies = { engineeringIntentCloudClient: client as never, ...(oauthConfig ? { engineeringIntentMcpOAuth: oauthConfig } : {}) };
  const app = createReadonlyApp(
    await createPolicyContext(parseConfig(["--root", root])),
    dependencies,
  );
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
}

const managedAuthority = {
  snapshotVersion: 1 as const,
  sessionId: "session-managed-pm",
  workspaceId: "workspace-managed-pm",
  deviceId: "device-managed-pm",
  repositoryId: "repository-managed-pm",
  canonicalAlias: "planloop",
  canonicalRepoPathHash: "a".repeat(64),
  locationRevision: 1,
  registryRevision: 1,
  activeGoalRef: "goal-managed-pm",
  authorityRevision: 7,
  scope: ["readonly_filesystem"] as const,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

function managedCapabilityPolicy(effect: "ALLOW" | "DENY" | "ABSENT") {
  const capabilities = effect === "ABSENT" ? [] : [{
    capabilityId: "CLOUD_SYNC" as const,
    effect,
    binding: {
      workspaceId: managedAuthority.workspaceId,
      sessionId: managedAuthority.sessionId,
      deviceId: managedAuthority.deviceId,
      repositoryId: managedAuthority.repositoryId,
      goalRef: managedAuthority.activeGoalRef,
    },
    authorityRevision: managedAuthority.authorityRevision,
    issuedAt: "2026-09-18T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  }];
  return {
    snapshotVersion: 2 as const,
    sessionId: managedAuthority.sessionId,
    workspaceId: managedAuthority.workspaceId,
    deviceId: managedAuthority.deviceId,
    repositoryId: managedAuthority.repositoryId,
    canonicalAlias: managedAuthority.canonicalAlias,
    canonicalRepoPathHash: managedAuthority.canonicalRepoPathHash,
    locationRevision: managedAuthority.locationRevision,
    registryRevision: managedAuthority.registryRevision,
    activeGoalRef: managedAuthority.activeGoalRef,
    authorityRevision: managedAuthority.authorityRevision,
    defaultEffect: "DENY" as const,
    capabilities,
    issuedAt: "2026-09-18T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
}

async function withManagedApp(
  client: unknown,
  capabilityPolicyV2: ReturnType<typeof managedCapabilityPolicy> | null,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-managed-pm-oauth-"));
  const config = parseConfig([
    "--root", root,
    "--port", "8888",
    "--controlled",
    "--control-plane-url", "https://cloud.example.test",
    "--endpoint-identity", "endpoint_identity_managed_pm",
  ]);
  const baseContext = await createPolicyContext(config);
  const policyContext = {
    ...baseContext,
    config: { ...config, pluginMcpOAuth: undefined },
    authority: managedAuthority,
    capabilityPolicyV2,
  } as RequestPolicyContext;
  const app = createReadonlyApp(policyContext, {
    engineeringIntentCloudClient: client as never,
    engineeringIntentMcpOAuth: oauth,
  });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function post(baseUrl: string, body: Record<string, unknown>, authorization?: string): Promise<Response> {
  return fetch(`${baseUrl}${PM_INTENT_MCP_PATH}`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

const availableClient = {
  readBootstrap: async () => ({}),
  createIntent: async () => ({ pm_context: {} }),
  appendRevision: async () => ({ pm_context: {} }),
};

test("PM OAuth resolver fails closed or preserves exact configured identities", async () => {
  assert.equal(resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, {}), undefined);
  assert.deepEqual(
    resolveEngineeringIntentMcpOAuth(
      { host: "127.0.0.1", port: 8787 },
      {
        MCP_PM_PUBLIC_ORIGIN: "https://pm.example.test/",
        MCP_PM_OAUTH_ISSUER: "https://identity.example.test/tenant/v2.0/",
        MCP_PM_OAUTH_SCOPES: "openid profile openid intent.write",
      },
    ),
    {
      publicOrigin: "https://pm.example.test",
      oauthIssuer: "https://identity.example.test/tenant/v2.0/",
      oauthScopes: ["openid", "profile", "intent.write"],
    },
  );
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { MCP_PM_PUBLIC_ORIGIN: "https://pm.example.test" }), /required/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { MCP_PM_OAUTH_ISSUER: "https://identity.example.test" }), /required/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "0.0.0.0", port: 8787 }, {}), /required/);
});

test("PM OAuth resolver rejects unsafe issuers and bounded-scope violations", async () => {
  const publicOrigin = "https://pm.example.test";
  const base = { MCP_PM_PUBLIC_ORIGIN: publicOrigin };
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { ...base, MCP_PM_OAUTH_ISSUER: "https://identity.example.test/tenant?x=1" }), /query or fragment/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { ...base, MCP_PM_OAUTH_ISSUER: "https://identity.example.test/tenant#fragment" }), /query or fragment/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { ...base, MCP_PM_OAUTH_ISSUER: "https://user:pass@identity.example.test/tenant" }), /credential-free/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { ...base, MCP_PM_OAUTH_ISSUER: "https://identity.example.test", MCP_PM_OAUTH_SCOPES: "openid bad/scope" }), /scope tokens/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { ...base, MCP_PM_OAUTH_ISSUER: "https://identity.example.test", MCP_PM_OAUTH_SCOPES: Array.from({ length: PM_OAUTH_SCOPES_MAX_COUNT + 1 }, (_, index) => `scope${index}`).join(" ") }), /scope tokens/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { ...base, MCP_PM_OAUTH_ISSUER: "https://identity.example.test", MCP_PM_OAUTH_SCOPES: `scope${"x".repeat(PM_OAUTH_SCOPE_MAX_LENGTH)}` }), /scope tokens/);
  assert.throws(() => resolveEngineeringIntentMcpOAuth({ host: "127.0.0.1", port: 8787 }, { ...base, MCP_PM_OAUTH_ISSUER: "https://identity.example.test", MCP_PM_OAUTH_SCOPES: "x".repeat(PM_OAUTH_SCOPES_MAX_BYTES + 1) }), /bytes/);
});

test("PM OAuth metadata route fails closed when loopback runtime has no OAuth config", async () => {
  await withApp(availableClient, async baseUrl => {
    const response = await fetch(`${baseUrl}${PM_INTENT_RESOURCE_METADATA_PATH}`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "OAUTH_NOT_CONFIGURED" });
  }, null);
});

test("PM MCP publishes path-specific protected-resource metadata with a fixed resource identity", async () => {
  await withApp(availableClient, async baseUrl => {
    const metadata = await fetch(`${baseUrl}${PM_INTENT_RESOURCE_METADATA_PATH}`);
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), {
      resource: "https://pm.example.test/pm/mcp",
      authorization_servers: ["https://identity.example.test"],
      scopes_supported: ["openid", "profile", "intent.write"],
      bearer_methods_supported: ["header"],
    });

    const spoofed = await fetch(`${baseUrl}${PM_INTENT_RESOURCE_METADATA_PATH}`, { headers: { host: "attacker.example.test" } });
    assert.equal(spoofed.status, 200);
    assert.equal((await spoofed.json()).resource, "https://pm.example.test/pm/mcp");
  });
});

test("PM MCP advertises canonical per-tool metadata and OAuth scopes", async () => {
  await withApp(availableClient, async baseUrl => {
    const response = await post(baseUrl, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, "Bearer pm-oauth-test");
    assert.equal(response.status, 200);
    const tools = (parseEvents(await response.text())[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(tools.map(tool => tool.name), ENGINEERING_INTENT_TOOL_NAMES);
    assert.deepEqual(tools[0]?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    const expectedSchemes = buildEngineeringIntentToolSecuritySchemes(oauth.oauthScopes);
    const idempotentByTool: Record<string, boolean> = {
      planloop_pm_context_get: true,
      planloop_engineering_intent_create: false,
      planloop_engineering_intent_revision_append: false,
      planloop_engineering_intent_goal_version_create: true,
      planloop_engineering_intent_goal_version_activate: false,
      planloop_engineering_intent_goal_link: true,
    };
    for (const tool of tools) {
      assert.deepEqual(tool.securitySchemes, expectedSchemes);
      assert.deepEqual((tool._meta as Record<string, unknown> | undefined)?.securitySchemes, expectedSchemes);
      assert.deepEqual(tool.annotations, {
        readOnlyHint: tool.name === "planloop_pm_context_get",
        destructiveHint: false,
        idempotentHint: idempotentByTool[String(tool.name)],
        openWorldHint: false,
      });
    }
  });
});

test("managed 8888 PM MCP exposes six tools and enforces CLOUD_SYNC for Goal lifecycle calls", async () => {
  const operations = [
    {
      name: "planloop_engineering_intent_goal_version_create",
      clientMethod: "createGoalVersionFromIntent",
      arguments: {
        intentId: "intent-managed-pm",
        organizationId: "00000000-0000-4000-8000-000000000011",
        workspaceId: "00000000-0000-4000-8000-000000000012",
        expectedCurrentRevision: 1,
        goalId: "00000000-0000-4000-8000-000000000013",
      },
    },
    {
      name: "planloop_engineering_intent_goal_version_activate",
      clientMethod: "activateGoalVersion",
      arguments: {
        intentId: "intent-managed-pm",
        workspaceId: "00000000-0000-4000-8000-000000000012",
        expectedCurrentRevision: 1,
        goalId: "00000000-0000-4000-8000-000000000013",
        goalVersionId: "00000000-0000-4000-8000-000000000014",
        changeReason: "managed policy test",
        diffDigest: "b".repeat(64),
        evidenceValidityImpact: "none",
        planInvalidationAssessment: "none",
      },
    },
    {
      name: "planloop_engineering_intent_goal_link",
      clientMethod: "linkGoalFromIntent",
      arguments: {
        intentId: "intent-managed-pm",
        organizationId: "00000000-0000-4000-8000-000000000011",
        workspaceId: "00000000-0000-4000-8000-000000000012",
        expectedCurrentRevision: 1,
        goalId: "00000000-0000-4000-8000-000000000013",
      },
    },
  ] as const;
  const bearer = "Bearer test-only-pm-policy-fixture";

  for (const effect of ["ALLOW", "ABSENT", "DENY"] as const) {
    const called: string[] = [];
    const client = {
      createGoalVersionFromIntent: async () => { called.push("createGoalVersionFromIntent"); throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "test fixture", 503); },
      activateGoalVersion: async () => { called.push("activateGoalVersion"); throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "test fixture", 503); },
      linkGoalFromIntent: async () => { called.push("linkGoalFromIntent"); throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "test fixture", 503); },
    };

    await withManagedApp(client, managedCapabilityPolicy(effect), async baseUrl => {
      const listResponse = await post(baseUrl, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, bearer);
      assert.equal(listResponse.status, 200);
      const listed = parseEvents(await listResponse.text())[0]?.result as { tools?: Array<{ name: string }> } | undefined;
      assert.deepEqual(listed?.tools?.map(tool => tool.name), ENGINEERING_INTENT_TOOL_NAMES);

      for (const [index, operation] of operations.entries()) {
        const response = await post(baseUrl, {
          jsonrpc: "2.0",
          id: index + 2,
          method: "tools/call",
          params: { name: operation.name, arguments: operation.arguments },
        }, bearer);
        assert.equal(response.status, 200);
        const body = await response.text();
        assert.equal(body.includes(bearer), false);
        const result = parseEvents(body)[0]?.result as { isError?: boolean; content?: Array<{ text?: string }> } | undefined;
        assert.equal(result?.isError, true);
        const errorCode = JSON.parse(result?.content?.[0]?.text ?? "{}") as { error?: string };
        assert.equal(errorCode.error, effect === "ALLOW" ? "CLOUD_UNAVAILABLE" : "FORBIDDEN");
      }
    });

    assert.deepEqual(called, effect === "ALLOW" ? operations.map(operation => operation.clientMethod) : []);
  }
});

test("PM MCP returns a resource_metadata challenge for missing bearer auth", async () => {
  await withApp(availableClient, async baseUrl => {
    const response = await post(baseUrl, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), buildPmIntentHttpWwwAuthenticate(resourceMetadataUri));

    const malformed = await post(baseUrl, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, "Basic not-a-bearer");
    assert.equal(malformed.status, 401);
    assert.equal(malformed.headers.get("www-authenticate"), buildPmIntentHttpWwwAuthenticate(resourceMetadataUri));
  });
});

test("PM MCP returns a resource_metadata challenge for an invalid Cloud bearer", async () => {
  const authRejectedClient = {
    readBootstrap: async () => { throw new EngineeringIntentCloudError("AUTH_REQUIRED", "rejected", 401); },
    createIntent: async () => { throw new EngineeringIntentCloudError("AUTH_REQUIRED", "rejected", 401); },
    appendRevision: async () => { throw new EngineeringIntentCloudError("AUTH_REQUIRED", "rejected", 401); },
  };
  await withApp(authRejectedClient, async baseUrl => {
    const response = await post(baseUrl, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "planloop_engineering_intent_create",
        arguments: { organizationId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-000000000002", payload: {}, payloadDigest: "0".repeat(64) },
      },
    }, "Bearer stale-pm-token");
    assert.equal(response.status, 200);
    const result = parseEvents(await response.text())[0]?.result as { isError?: boolean; _meta?: Record<string, unknown> } | undefined;
    assert.equal(result?.isError, true);
    assert.deepEqual(result?._meta?.["mcp/www_authenticate"], [buildPmIntentWwwAuthenticate(resourceMetadataUri)]);
  });
});
