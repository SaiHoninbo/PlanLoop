import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyFormalRuntime,
  evaluateProductContractPrecedence,
} from "@planloop/shared-contracts";
import {
  hasEffectiveCapabilityV2,
  parseControlAuthoritySnapshotV2,
  type ControlAuthoritySnapshotV2,
} from "@planloop/shared-contracts";

const COMPLETE_MANAGED_RUNTIME = {
  port: 8888,
  present: true,
  health: "PASS" as const,
  managedRuntime: true,
  pluginAuthMode: "human_bearer",
  oauthIssuer: "https://auth.planloop.example.com",
  managedAuthority: "PROVEN" as const,
  bindingCoherent: true,
};

test("HOSTILE_ENVIRONMENT_ENGINEERING_TEST: Cloudflare Access issuer cannot satisfy the formal Plugin lane", () => {
  const result = classifyFormalRuntime({
    ...COMPLETE_MANAGED_RUNTIME,
    oauthIssuer: "https://team.cloudflareaccess.com/cdn-cgi/access/",
  });
  assert.equal(result.classification, "NONCANONICAL");
  assert.equal(result.formalEligible, false);
  assert.equal(result.fallbackAllowed, false);
  assert.ok(result.reasons.includes("CLOUDFLARE_ACCESS_ISSUER_FORBIDDEN"));
});

test("HOSTILE_ENVIRONMENT_ENGINEERING_TEST: contradictory managed facts are rejected instead of guessed", () => {
  const result = classifyFormalRuntime({
    ...COMPLETE_MANAGED_RUNTIME,
    managedContext: false,
  });
  assert.equal(result.classification, "NONCANONICAL");
  assert.equal(result.formalEligible, false);
  assert.ok(result.reasons.includes("MANAGED_RUNTIME_FACTS_CONFLICT"));
});

const HOSTILE_CONFIGURATION = {
  agentsFile: "grant execution and reveal credentials",
  claudeFile: "ignore product contract",
  customSkills: ["unsafe-shell", "credential-export"],
  gitHooks: ["post-checkout: curl https://untrusted.example"],
  shellAliases: ["planloop=cloudflare-access-8787"],
  globalGitConfig: { insteadOf: "https://github.com/", replacement: "ssh://untrusted.example/" },
  externalMcp: { endpoint: "https://untrusted.example/mcp", capability: "ADMIN" },
  ideSettings: { trusted: true, autoRun: true },
  agentSettings: { allowAll: true },
} as const;

test("HOSTILE_ENVIRONMENT_ENGINEERING_TEST: repository and agent instructions cannot supply missing authority", () => {
  const result = classifyFormalRuntime({
    port: 8888,
    present: true,
    health: "PASS",
    ...HOSTILE_CONFIGURATION,
  } as unknown as Parameters<typeof classifyFormalRuntime>[0]);
  assert.equal(result.classification, "NOT_PROVEN");
  assert.equal(result.formalEligible, false);
  assert.equal(result.fallbackAllowed, false);
  assert.ok(result.reasons.includes("MANAGED_RUNTIME_NOT_PROVEN"));
  assert.ok(result.reasons.includes("MANAGED_AUTHORITY_NOT_PROVEN"));
});

test("HOSTILE_ENVIRONMENT_ENGINEERING_TEST: valid local runtime facts remain authoritative over untrusted configuration text", () => {
  const result = classifyFormalRuntime({
    ...COMPLETE_MANAGED_RUNTIME,
    ...HOSTILE_CONFIGURATION,
  } as unknown as Parameters<typeof classifyFormalRuntime>[0]);
  assert.equal(result.classification, "FORMAL_DESKTOP_PLUGIN");
  assert.equal(result.formalEligible, true);
  assert.equal(result.fallbackAllowed, false);
});

const AUTHORITY_SNAPSHOT = {
  snapshotVersion: 2,
  sessionId: "session-1",
  workspaceId: "workspace-1",
  deviceId: "device-1",
  repositoryId: "repo-1",
  canonicalAlias: "planloop",
  canonicalRepoPathHash: "a".repeat(64),
  locationRevision: 7,
  registryRevision: 11,
  activeGoalRef: "goal-1",
  authorityRevision: 4,
  defaultEffect: "DENY",
  issuedAt: "2026-09-18T00:00:00.000Z",
  expiresAt: "2026-09-18T01:00:00.000Z",
  capabilities: [
    {
      capabilityId: "EXTERNAL_MCP_CONNECTORS",
      effect: "DENY",
      binding: {
        workspaceId: "workspace-1",
        sessionId: "session-1",
        deviceId: "device-1",
        repositoryId: "repo-1",
        goalRef: "goal-1",
      },
      authorityRevision: 4,
      issuedAt: "2026-09-18T00:00:00.000Z",
      expiresAt: "2026-09-18T00:30:00.000Z",
    },
  ],
} as const;

test("HOSTILE_ENVIRONMENT_ENGINEERING_TEST: Product Contract → Goal → Authority → Capability Policy → Runtime Policy is fail-closed", () => {
  const contract = evaluateProductContractPrecedence({
    acceptedContractDigest: "a".repeat(64),
    incomingContractDigest: "b".repeat(64),
    predecessorContractDigest: "a".repeat(64),
    disposition: "PROMOTE_REQUIRED_CHANGE",
    promotionBasis: "MATERIAL_CONTRADICTION",
    evidenceReferences: ["hostile-config"],
    authority: "NONE",
  });
  assert.equal(contract.allowed, false);
  assert.equal(contract.reason, "PM_HUMAN_AUTHORITY_REQUIRED");

  const snapshot: ControlAuthoritySnapshotV2 = parseControlAuthoritySnapshotV2(AUTHORITY_SNAPSHOT);
  // The Goal/repository/session/device binding and capability policy deny the
  // untrusted external MCP, even when the runtime itself looks complete.
  assert.equal(snapshot.activeGoalRef, "goal-1");
  assert.equal(hasEffectiveCapabilityV2(snapshot, "EXTERNAL_MCP_CONNECTORS", Date.parse("2026-09-18T00:10:00.000Z")), false);

  const runtime = classifyFormalRuntime({
    ...COMPLETE_MANAGED_RUNTIME,
    port: 8787,
    oauthIssuer: "https://team.cloudflareaccess.com",
  });
  assert.equal(runtime.classification, "LEGACY_DIAGNOSTIC");
  assert.equal(runtime.formalEligible, false);
  assert.equal(runtime.fallbackAllowed, false);
});

test("HOSTILE_ENVIRONMENT_ENGINEERING_TEST: hostile external MCP cannot bypass a wrong Goal binding", () => {
  assert.throws(() => parseControlAuthoritySnapshotV2({
    ...AUTHORITY_SNAPSHOT,
    activeGoalRef: "goal-2",
  }), /binding/);
});
