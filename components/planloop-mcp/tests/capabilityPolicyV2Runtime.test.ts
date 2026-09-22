import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCapabilityPolicyV2 } from "@planloop/shared-contracts";
import { parseConfig } from "../src/config.js";
import { enforceFormalCapabilityPolicy, type RequestPolicyContext } from "../src/index.js";
import { PolicyError } from "../src/policy.js";
import { resolvePluginMcpOAuth } from "../src/pluginAuth.js";

const authority = {
  snapshotVersion: 1 as const,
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
  scope: ["readonly_filesystem"] as const,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

const policy = {
  snapshotVersion: 2 as const,
  sessionId: authority.sessionId,
  workspaceId: authority.workspaceId,
  deviceId: authority.deviceId,
  repositoryId: authority.repositoryId,
  canonicalAlias: authority.canonicalAlias,
  canonicalRepoPathHash: authority.canonicalRepoPathHash,
  locationRevision: authority.locationRevision,
  registryRevision: authority.registryRevision,
  activeGoalRef: authority.activeGoalRef,
  authorityRevision: authority.authorityRevision,
  defaultEffect: "DENY" as const,
  capabilities: [{
    capabilityId: "LOCAL_REPO_READONLY" as const,
    effect: "ALLOW" as const,
    binding: {
      workspaceId: authority.workspaceId,
      sessionId: authority.sessionId,
      deviceId: authority.deviceId,
      repositoryId: authority.repositoryId,
      goalRef: authority.activeGoalRef,
    },
    authorityRevision: authority.authorityRevision,
    issuedAt: "2026-09-18T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  }],
  issuedAt: "2026-09-18T00:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
};

function formalContext(policyValue: unknown = policy): RequestPolicyContext {
  const config = parseConfig([
    "--root", "/tmp/planloop-phase4-policy-test",
    "--port", "8888",
    "--controlled",
    "--control-plane-url", "https://cloud.example",
    "--endpoint-identity", "endpoint_identity_123456",
  ]);
  const pluginMcpOAuth = resolvePluginMcpOAuth(
    { host: config.host, port: config.port },
    {
      MCP_PLUGIN_AUTH_MODE: "human_bearer",
      MCP_PUBLIC_ORIGIN: "https://mcp.example.test",
      MCP_PLUGIN_OAUTH_ISSUER: "https://login.example.test",
      MCP_PLUGIN_OAUTH_SCOPES: "openid profile",
    },
  );
  return {
    config: { ...config, pluginMcpOAuth },
    authority,
    capabilityPolicyV2: policyValue as RequestPolicyContext["capabilityPolicyV2"],
  } as RequestPolicyContext;
}

test("formal 8888 tools/call uses the authoritative V2 evaluator", () => {
  assert.doesNotThrow(() => enforceFormalCapabilityPolicy(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_file" } },
    formalContext(),
    "read_file",
  ));

  assert.throws(
    () => enforceFormalCapabilityPolicy(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_file" } },
      formalContext({ ...policy, capabilities: [] }),
      "read_file",
    ),
    error => error instanceof PolicyError && error.code === "CAPABILITY_POLICY_DENIED",
  );
});

test("formal runtime config parses only the strict Cloud V2 policy payload", () => {
  const previous = process.env.MCP_CAPABILITY_POLICY_V2_JSON;
  process.env.MCP_CAPABILITY_POLICY_V2_JSON = JSON.stringify(policy);
  try {
    const parsed = parseConfig([
      "--root", "/tmp/planloop-phase4-policy-test",
      "--port", "8888",
      "--controlled",
      "--control-plane-url", "https://cloud.example",
      "--endpoint-identity", "endpoint_identity_123456",
    ]);
    assert.equal(parsed.capabilityPolicyV2?.snapshotVersion, 2);
    assert.equal(parsed.capabilityPolicyV2?.capabilities[0]?.capabilityId, "LOCAL_REPO_READONLY");
  } finally {
    if (previous === undefined) delete process.env.MCP_CAPABILITY_POLICY_V2_JSON;
    else process.env.MCP_CAPABILITY_POLICY_V2_JSON = previous;
  }
});

test("formal V2 admission fails closed when policy is missing or identity drifts", () => {
  assert.throws(
    () => enforceFormalCapabilityPolicy(
      { method: "tools/call" },
      formalContext(null),
      "read_file",
    ),
    error => error instanceof PolicyError && error.code === "CAPABILITY_POLICY_REQUIRED",
  );
  const mismatchedAuthority = { ...authority, deviceId: "other-device" };
  assert.equal(evaluateCapabilityPolicyV2(policy, {
    capabilityId: "LOCAL_REPO_READONLY",
    workspaceId: mismatchedAuthority.workspaceId,
    sessionId: mismatchedAuthority.sessionId,
    deviceId: mismatchedAuthority.deviceId,
    repositoryId: mismatchedAuthority.repositoryId,
    goalRef: mismatchedAuthority.activeGoalRef,
    authorityRevision: mismatchedAuthority.authorityRevision,
  }).reason, "BINDING_MISMATCH");
});

test("legacy 8787 never becomes a V2 authority path", () => {
  const legacy = parseConfig(["--root", "/tmp/planloop-phase4-policy-test"]);
  const context = { ...formalContext(undefined), config: legacy } as RequestPolicyContext;
  assert.doesNotThrow(() => enforceFormalCapabilityPolicy(
    { method: "tools/call" },
    context,
    "read_file",
  ));
});
