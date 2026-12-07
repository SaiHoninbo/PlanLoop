import test from "node:test";
import assert from "node:assert/strict";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME,
  registerEngineeringIntentTools,
  type EngineeringIntentMcpContext,
} from "../src/pm/engineeringIntentMcp.js";
import {
  managedRepositoryAdmissionReadbackSchema,
  type EngineeringIntentCloudClient,
  type ManagedRepositoryAdmissionReadback,
} from "../src/pm/engineeringIntentCloudClient.js";

const workspaceId = "00000000-0000-4000-8000-000000000002";
const sessionId = "00000000-0000-4000-8000-000000000005";
const diagnostic: ManagedRepositoryAdmissionReadback = {
  authority: "NOT_PROVEN",
  source: "cloud_control_plane",
  requestId: "00000000-0000-4000-8000-000000000006",
  observedAt: "2026-12-06T06:00:00.000Z",
  executionAuthority: false,
  requestScope: { status: "NOT_PROVEN", callerMembershipMatchesSession: null },
  checks: {
    sessionSelection: { status: "FAILED", candidateCount: 0 },
    goalRepoBinding: { status: "NOT_PROVEN", consistent: null },
    formalGoalAuthority: { status: "NOT_PROVEN" },
    deviceLease: { status: "NOT_PROVEN", active: null },
    endpointRegistration: { status: "NOT_PROVEN", active: null, unique: null },
    repositoryAlias: { status: "NOT_PROVEN", unique: null, matchesBoundRepository: null },
    revisions: { status: "NOT_PROVEN", locationRegistryAuthorityMatch: null },
    managedTunnelBinding: { status: "NOT_PROVEN", active: null, hostnameMatches: null },
    effectiveCapabilityPolicy: { status: "NOT_PROVEN", localRepoReadonlyAllowed: null },
    dispatchRecheck: { status: "NOT_PROVEN", reason: "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC" },
  },
  failureCode: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
};

test("request-scope and revision results require evidence-consistent status values", () => {
  const parse = (
    requestScope: unknown,
    revisions: unknown,
  ) => managedRepositoryAdmissionReadbackSchema.safeParse({
    ...diagnostic,
    requestScope,
    checks: { ...diagnostic.checks, revisions },
  });

  assert.equal(parse(
    { status: "CONFIRMED", callerMembershipMatchesSession: true },
    { status: "CONFIRMED", locationRegistryAuthorityMatch: true },
  ).success, true);
  assert.equal(parse(
    { status: "FAILED", callerMembershipMatchesSession: false },
    { status: "FAILED", locationRegistryAuthorityMatch: false },
  ).success, true);
  assert.equal(parse(
    { status: "NOT_PROVEN", callerMembershipMatchesSession: null },
    { status: "NOT_PROVEN", locationRegistryAuthorityMatch: null },
  ).success, true);

  // A workspace Owner may diagnose a same-workspace target Session whose
  // membership differs from the caller; the target's internal checks remain
  // separate from the caller's request-scope result.
  assert.equal(parse(
    { status: "FAILED", callerMembershipMatchesSession: false },
    { status: "CONFIRMED", locationRegistryAuthorityMatch: true },
  ).success, true);
  assert.equal(parse(
    { status: "CONFIRMED", callerMembershipMatchesSession: false },
    { status: "NOT_PROVEN", locationRegistryAuthorityMatch: null },
  ).success, false);
  assert.equal(parse(
    { status: "NOT_PROVEN", callerMembershipMatchesSession: true },
    { status: "FAILED", locationRegistryAuthorityMatch: true },
  ).success, false);
  assert.equal(parse(
    undefined as never,
    { status: "NOT_PROVEN", locationRegistryAuthorityMatch: null },
  ).success, false);
});

test("every managed admission check rejects contradictory status and evidence values", () => {
  const parseCheck = (name: string, check: unknown) => managedRepositoryAdmissionReadbackSchema.safeParse({
    ...diagnostic,
    checks: { ...diagnostic.checks, [name]: check },
  });

  assert.equal(parseCheck("goalRepoBinding", { status: "CONFIRMED", consistent: false }).success, false);
  assert.equal(parseCheck("formalGoalAuthority", { status: "FAILED", failureCode: "ATTESTATION_STALE" }).success, true);
  assert.equal(parseCheck("formalGoalAuthority", { status: "CONFIRMED", failureCode: "GOAL_TERMINAL" }).success, false);
  assert.equal(parseCheck("deviceLease", { status: "FAILED", active: true }).success, false);
  assert.equal(parseCheck("endpointRegistration", { status: "CONFIRMED", active: true, unique: false }).success, false);
  assert.equal(parseCheck("endpointRegistration", { status: "FAILED", active: false, unique: null }).success, true);
  assert.equal(parseCheck("repositoryAlias", { status: "CONFIRMED", unique: true, matchesBoundRepository: false }).success, false);
  assert.equal(parseCheck("repositoryAlias", { status: "FAILED", unique: false, matchesBoundRepository: null }).success, true);
  assert.equal(parseCheck("managedTunnelBinding", { status: "CONFIRMED", active: false, hostnameMatches: true }).success, false);
  assert.equal(parseCheck("effectiveCapabilityPolicy", { status: "FAILED", localRepoReadonlyAllowed: true }).success, false);
  assert.equal(parseCheck("sessionSelection", { status: "CONFIRMED", candidateCount: 2 }).success, false);
  assert.equal(parseCheck("sessionSelection", { status: "FAILED", candidateCount: 1 }).success, true);
});

type RegisteredTool = {
  config: Record<string, any>;
  handler: (input: Record<string, unknown>) => Promise<Record<string, any>>;
};

function captureTools(context: EngineeringIntentMcpContext): Map<string, RegisteredTool> {
  const registrations = new Map<string, RegisteredTool>();
  const server = {
    registerTool: (name: string, config: Record<string, any>, handler: RegisteredTool["handler"]) => {
      registrations.set(name, { config, handler });
    },
  } as unknown as McpServer;
  registerEngineeringIntentTools(server, context);
  return registrations;
}

function context(role: string, cloudClient: Partial<EngineeringIntentCloudClient>): EngineeringIntentMcpContext {
  return {
    bearer: "Bearer request-scoped-test-bearer",
    oauthScopes: ["planloop.workspace"],
    cloudNativeWorkspaceMcp: true,
    workspaceContext: {
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      workspaces: [{
        organizationId: "00000000-0000-4000-8000-000000000001",
        workspaceId,
        membershipId: "00000000-0000-4000-8000-000000000003",
        role,
        displayName: "Internal Beta",
      }],
      executionAuthorized: false,
    },
    cloudClient: cloudClient as EngineeringIntentCloudClient,
  };
}

test("managed admission diagnostic is absent without request-scoped workspace context", () => {
  const client = { readManagedRepositoryAdmissionDiagnostic: async () => diagnostic } as Partial<EngineeringIntentCloudClient>;
  const withoutWorkspace = captureTools({ bearer: "Bearer test", cloudClient: client as EngineeringIntentCloudClient });
  const memberWorkspace = captureTools(context("member", client));
  const withWorkspace = captureTools(context("workspace_owner", client));
  assert.equal(withoutWorkspace.has(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME), false);
  assert.equal(memberWorkspace.has(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME), true);
  assert.equal(withWorkspace.has(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME), true);
  const legacyWorkspaceContext = captureTools({ ...context("workspace_owner", client), cloudNativeWorkspaceMcp: false });
  assert.equal(legacyWorkspaceContext.has(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME), false);
});

test("owner diagnostic call rechecks through Cloud and returns only bounded non-authoritative projection", async () => {
  const calls: Array<{ bearer: string; input: unknown }> = [];
  const cloudClient = {
    readManagedRepositoryAdmissionDiagnostic: async (bearer: string, input: unknown) => {
      calls.push({ bearer, input });
      return diagnostic;
    },
  } as Partial<EngineeringIntentCloudClient>;
  const tool = captureTools(context("workspace_owner", cloudClient)).get(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME);
  assert.ok(tool);
  assert.deepEqual(tool.config.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  assert.deepEqual(tool.config.inputSchema.safeParse({ workspace_id: workspaceId, session_id: sessionId, repository_alias: "planloop" }).success, true);
  assert.equal(tool.config.inputSchema.safeParse({ workspace_id: workspaceId, session_id: sessionId, repository_alias: "planloop", capability: "not-allowed" }).success, false);

  const result = await tool.handler({ workspace_id: workspaceId, session_id: sessionId, repository_alias: "planloop" });
  assert.deepEqual(calls, [{
    bearer: "Bearer request-scoped-test-bearer",
    input: { workspaceId, sessionId, repositoryAlias: "planloop" },
  }]);
  assert.deepEqual(result.structuredContent, diagnostic);
  assert.deepEqual(JSON.parse(result.content[0]!.text), diagnostic);
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.executionAuthority, false);
  assert.equal(result.structuredContent.checks.dispatchRecheck.reason, "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC");
});

test("non-admin and cross-workspace diagnostic requests fail before Cloud", async () => {
  let cloudCalls = 0;
  const cloudClient = {
    readManagedRepositoryAdmissionDiagnostic: async () => { cloudCalls += 1; return diagnostic; },
  } as Partial<EngineeringIntentCloudClient>;
  const memberTool = captureTools(context("member", cloudClient)).get(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME);
  const adminTool = captureTools(context("workspace_admin", cloudClient)).get(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME);
  assert.ok(memberTool);
  assert.ok(adminTool);

  const memberDenied = await memberTool.handler({ workspace_id: workspaceId, session_id: sessionId, repository_alias: "planloop" });
  const otherWorkspaceDenied = await adminTool.handler({ workspace_id: "00000000-0000-4000-8000-000000000098", session_id: sessionId, repository_alias: "planloop" });

  assert.equal(cloudCalls, 0);
  assert.equal(memberDenied.isError, true);
  assert.equal(otherWorkspaceDenied.isError, true);
  assert.equal(JSON.parse(memberDenied.content[0]!.text).error, "FORBIDDEN");
  assert.equal(JSON.parse(otherWorkspaceDenied.content[0]!.text).error, "FORBIDDEN");
});
