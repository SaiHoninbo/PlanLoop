import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createFreshSessionWorkContextReadback, engineeringEvidenceApplicabilityDigest, engineeringReconciliationDigest, parseEngineeringPreExecutionContextProjection } from "@planloop/shared-contracts";
import { registerEngineeringWorkStatusTool } from "../src/tools/engineeringWorkStatus.js";
import { ControlledAuthorityError } from "../src/controlledAuthority.js";

type Handler = (input: Record<string, unknown>) => Promise<{ structuredContent: Record<string, any>; isError?: boolean }>;

const authority = {
  snapshotVersion: 1 as const,
  sessionId: "44444444-4444-4444-8444-444444444444",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  deviceId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
  canonicalAlias: "planloop",
  canonicalRepoPathHash: "a".repeat(64),
  locationRevision: 1,
  registryRevision: 1,
  activeGoalRef: "goal-1",
  authorityRevision: 1,
  scope: ["readonly_filesystem"] as const,
  expiresAt: "2099-07-19T00:05:00.000Z",
};

function context() {
  return {
    authority,
    capabilityToken: "capability-token-1234567890",
    serverMode: "readonly" as const,
    repositoryAlias: "planloop",
    config: { maxStructuredContentBytes: 32_000 },
  } as any;
}

function register(client: any): Handler {
  let handler: Handler | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: Handler) { handler = callback; } };
  registerEngineeringWorkStatusTool(server as never, context(), client);
  assert.ok(handler);
  return handler;
}

function authoritativeStatusReadback(): Record<string, unknown> {
  const evidence = { applicability: "NOT_PROVEN" as const, reasons: ["DEPENDENCY_METADATA_MISSING"], contentDigest: "" };
  evidence.contentDigest = engineeringEvidenceApplicabilityDigest(evidence);
  const reconciliation = { decision: "PM_DECISION_REQUIRED" as const, reasons: ["REQUIRED_FACT_NOT_PROVEN"], contentDigest: "" };
  reconciliation.contentDigest = engineeringReconciliationDigest(reconciliation);
  const value = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-11T00:00:00.000Z",
    freshness: "NOT_PROVEN",
    identity: { organizationId: "org", workspaceId: authority.workspaceId, sessionId: authority.sessionId, deviceId: authority.deviceId, membershipId: null, authorityRevision: 1, sessionStatus: "ACTIVE" },
    goal: { goalId: null, goalRef: "goal-1", goalVersionId: null, goalVersion: null, intentId: "intent-unique", intentRevision: 1, intentRevisionId: "revision-1", intentState: "INTENT_DRAFT", frozenScopeDigest: null, terminal: null },
    providerThread: null,
    repositoryExecutions: [],
    repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: 0, truncated: false },
    repository: { repositoryId: authority.repositoryId, repositoryBindingId: null, canonicalRemoteIdentity: null, branch: null, inheritedHead: null, inheritedStatusDigest: null, currentBranch: null, currentHead: null, currentStatusDigest: null },
    writer: { status: "UNPROVEN", writerAuthority: "UNPROVEN", leaseId: null, epoch: null, fencingToken: null, expiresAt: null, reason: "not observed" },
    authorityRevision: { value: 1, status: "MATCH", reason: "matched" },
    runtime: { status: "NOT_PROVEN", reason: "not observed" },
    localObservationAttestation: { status: "NOT_PROVEN", requestId: null, issuedAt: null, reason: "not observed" },
    evidence,
    evidenceCeiling: { level: "IDENTIFIED_ONLY", reason: "identified" },
    reconciliation,
    provenance: [],
    executionAuthority: false,
    automaticContinuation: false,
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return { ...value, contentDigest: createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex") };
}

test("engineering work status auto-binds the only fresh-session Intent", async () => {
  let resolverCalls = 0;
  let seenIntent = "";
  const handler = register({
    resolveFreshSessionWorkContext: async () => {
      resolverCalls += 1;
      return createFreshSessionWorkContextReadback({
        kind: "planloop.fresh-session-work-context-resolution",
        version: 1,
        authority: "CLOUD_AUTHORITATIVE",
        source: "CLOUD_CONTROL_PLANE",
        observedAt: "2026-09-11T00:00:00.000Z",
        workspaceId: authority.workspaceId,
        sessionId: authority.sessionId,
        repositoryId: authority.repositoryId,
        projectRef: null,
        identityClassification: "NONE",
        workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
        workspaces: [{
          workspaceId: authority.workspaceId,
          displayName: "Workspace",
          intentScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
          candidates: [{ intentId: "intent-unique", revision: 1, state: "INTENT_DRAFT", goalLinked: false, updatedAt: "2026-09-11T00:00:00.000Z" }],
        }],
        resolution: "AUTO_BOUND",
        selected: { workspaceId: authority.workspaceId, intentId: "intent-unique" },
        workspaceId: authority.workspaceId,
        selectedIntentId: "intent-unique",
        executionAuthorized: false,
      });
    },
    getEngineeringWorkStatus: async (_token: string, query: { intentId: string }) => {
      seenIntent = query.intentId;
      return authoritativeStatusReadback();
    },
  });
  const result = await handler({ repository_alias: "planloop" });
  assert.equal(result.isError, undefined);
  assert.equal(resolverCalls, 1);
  assert.equal(seenIntent, "intent-unique");
  assert.equal(result.structuredContent.data && (result.structuredContent.data as Record<string, unknown>).goal && ((result.structuredContent.data as Record<string, any>).goal.intentId), "intent-unique");
  const projection = parseEngineeringPreExecutionContextProjection((result.structuredContent.data as Record<string, any>).preExecutionContext);
  assert.equal(projection.executionAuthority, false);
  assert.equal(projection.canGrantExecution, false);
  assert.equal(projection.automaticContinuation, false);
  assert.deepEqual(Object.keys(projection.navigation), ["WHAT_TO_DO", "WHAT_NOT_TO_DO", "HOW_TO_DO_IT", "HOW_TO_PROVE_IT", "WHERE_TO_RESUME"]);
  assert.equal(projection.architectureConformance, "NOT_PROVEN");
  assert.equal(result.structuredContent.workContext.resolution, "AUTO_BOUND");
  assert.equal(result.structuredContent.workContext.executionAuthorized, false);
});

test("engineering work status resolves a fresh session and fails closed on ambiguity", async () => {
  let statusCalls = 0;
  const handler = register({
    resolveFreshSessionWorkContext: async () => createFreshSessionWorkContextReadback({
      kind: "planloop.fresh-session-work-context-resolution",
      version: 1,
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      observedAt: "2026-09-11T00:00:00.000Z",
      sessionId: authority.sessionId,
      repositoryId: authority.repositoryId,
      projectRef: null,
      identityClassification: "NONE",
      workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
      workspaces: [{
        workspaceId: authority.workspaceId,
        displayName: "Workspace",
        intentScope: { completeness: "COMPLETE", returnedCount: 2, truncated: false },
        candidates: [
          { intentId: "intent-1", revision: 1, state: "INTENT_DRAFT", goalLinked: false, updatedAt: "2026-09-11T00:00:00.000Z" },
          { intentId: "intent-2", revision: 1, state: "INTENT_DRAFT", goalLinked: false, updatedAt: "2026-09-11T00:00:00.000Z" },
        ],
      }],
      resolution: "AMBIGUOUS",
      selected: null,
      workspaceId: null,
      selectedIntentId: null,
      executionAuthorized: false,
    }),
    getEngineeringWorkStatus: async () => {
      statusCalls += 1;
      throw new Error("must not be called for ambiguous context");
    },
  });
  const result = await handler({ repository_alias: "planloop" });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errors[0]?.code, "AMBIGUOUS");
  assert.equal(result.structuredContent.workContext.resolution, "AMBIGUOUS");
  assert.equal(statusCalls, 0);
});

test("engineering work status preserves an upstream safe resolver failure code", async () => {
  const handler = register({
    resolveFreshSessionWorkContext: async () => {
      throw new ControlledAuthorityError("CAPABILITY_STALE", "capability no longer matches the active control authority", 401);
    },
    getEngineeringWorkStatus: async () => {
      throw new Error("must not be called after resolver failure");
    },
  });
  const result = await handler({ repository_alias: "planloop" });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errors[0]?.code, "CAPABILITY_STALE");
});

test("engineering work status preserves explicit intent behavior", async () => {
  let resolverCalls = 0;
  let seenIntent = "";
  const handler = register({
    resolveFreshSessionWorkContext: async () => { resolverCalls += 1; throw new Error("resolver must not be called for explicit intent"); },
    getEngineeringWorkStatus: async (_token: string, query: { intentId: string }) => {
      seenIntent = query.intentId;
      return null as never;
    },
  });
  const result = await handler({ repository_alias: "planloop", intent_id: "intent-explicit" });
  assert.equal(result.isError, true);
  assert.equal(resolverCalls, 0);
  assert.equal(seenIntent, "intent-explicit");
});
