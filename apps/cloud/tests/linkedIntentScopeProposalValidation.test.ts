import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalGoalVersionBytes,
  canonicalJson,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  ENGINEERING_PROPOSAL_POLICY_VERSION,
  GOAL_CONTRACT_SCHEMA_VERSION_V2,
  type EngineeringIntent,
} from "@planloop/shared-contracts";
import { buildLinkedIntentScopeProposal, validateLinkedIntentScopeProposal } from "../src/linkedIntentScopeProposalValidation.js";
import { readLinkedIntentScopeProposalEvidence } from "../src/engineeringIntentService.js";

const desktopPaths = [
  "apps/desktop-macos/Sources/PlanLoopDesktop/Services/DesktopIdentityLifecycleService.swift",
  "apps/desktop-macos/Sources/PlanLoopDesktop/Stores/DesktopStore.swift",
  "apps/desktop-macos/Sources/PlanLoopDesktop/Services/CloudDeviceClient.swift",
  "apps/desktop-macos/Tests/PlanLoopDesktopTests/DesktopIdentityLifecycleServiceTests.swift",
  "apps/desktop-macos/Tests/PlanLoopDesktopTests/DesktopStoreTests.swift",
];

function fixture() {
  const rootPayload: EngineeringIntent = {
    kind: "planloop.engineering-intent", version: 1, intentId: "intent-m2c", state: "INTENT_READY",
    originalHumanIntentReference: "human-request", problem: "Resume the same session",
    desiredOutcome: "Preserve the Goal", currentReality: "A session locator may be absent",
    targetCapability: "Session recovery", engineeringDelta: "Preserve authority provenance",
    requestedPaths: ["components/planloop-mcp/src/policy.ts"], nonGoals: ["Change execution authority"],
    acceptance: [{ criterionId: "same-session", description: "Preserve session", required: true,
      verification: { verifierId: "planloop.verifier", verifierVersion: "1", verifierPolicyVersion: "1",
        typedParameters: { mode: "bounded" }, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
    assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "VERIFICATION_GAP" },
  };
  const proposedPayload = buildLinkedIntentScopeProposal({
    rootPayload, revisionId: "revision-3", reason: "VERIFICATION_GAP",
  }).payload;
  const rootPayloadDigest = engineeringIntentDigest(rootPayload);
  const contractPayload = engineeringIntentToGoalContractPayloadV2(rootPayload);
  const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
  return {
    rootPayload, proposedPayload, rootPayloadDigest,
    goalVersion: { id: "goal-version-1", goalId: "goal-1", contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2, contractPayload, contractDigest },
    expectedGoalId: "goal-1",
    decision: {
      id: "decision-1", intentId: rootPayload.intentId, baseRevision: 2, intentRevision: 3,
      proposalDigest: engineeringIntentDigest(proposedPayload), frozenScopeDigest: rootPayloadDigest,
      disposition: "PROMOTE_REQUIRED_CHANGE", policyVersion: ENGINEERING_PROPOSAL_POLICY_VERSION,
      promotionBasis: "NEW_EVIDENCE", evidenceReferences: ["evidence-1"], decisionDigest: "e".repeat(64),
    },
    frozenScopeDigest: rootPayloadDigest,
    job: { id: "job-1", intentId: rootPayload.intentId, intentRevisionId: "revision-2", goalId: "goal-1", goalVersionId: "goal-version-1", executionRunId: null as string | null, writerLeaseId: null as string | null },
    expectedJobId: "job-1",
    expectedRunId: null as string | null,
    expectedWriterLeaseId: null as string | null,
  };
}

describe("linked Intent scope proposal validation", () => {
  it("validates bounded proposal as evidence without granting execution authority", () => {
    const input = fixture();
    const original = structuredClone(input);
    const result = validateLinkedIntentScopeProposal(input);
    expect(result).toMatchObject({ status: "VALIDATED_EVIDENCE_ONLY", requestedPaths: [...desktopPaths].sort(), executionAuthority: false,
      scopeAmendment: { schema: "planloop.linked-intent-scope-amendment", version: 1, disposition: "PROPOSAL_ONLY",
        rootRevision: 2, proposedRevision: 3, goalId: "goal-1", goalVersionId: "goal-version-1",
        decisionId: "decision-1", jobId: "job-1", executionAuthority: false, addedPaths: [...desktopPaths].sort() } });
    expect(result.scopeAmendment.amendmentDigest).toMatch(/^[a-f0-9]{64}$/);
    const { amendmentDigest, ...amendmentCore } = result.scopeAmendment;
    expect(amendmentDigest).toBe(createHash("sha256").update(canonicalJson(amendmentCore), "utf8").digest("hex"));
    expect(input).toEqual(original);
  });

  it("rejects a path outside the five Desktop files even with matching proposal digest", () => {
    const input = fixture();
    input.proposedPayload = { ...input.proposedPayload, requestedPaths: [...(input.rootPayload.requestedPaths ?? []), ...desktopPaths, "apps/cloud/src/app.ts"] };
    input.decision.proposalDigest = engineeringIntentDigest(input.proposedPayload);
    expect(() => validateLinkedIntentScopeProposal(input)).toThrow();
  });

  it("rejects changes to acceptance even when the proposal digest matches", () => {
    const input = fixture();
    input.proposedPayload = { ...input.proposedPayload, acceptance: [{ ...input.rootPayload.acceptance[0], description: "Permit another session" }] };
    input.decision.proposalDigest = engineeringIntentDigest(input.proposedPayload);
    expect(() => validateLinkedIntentScopeProposal(input)).toThrow();
  });

  it("rejects removal of a root path and incomplete or duplicate additions", () => {
    for (const paths of [
      desktopPaths,
      ["components/planloop-mcp/src/policy.ts", ...desktopPaths.slice(1)],
      ["components/planloop-mcp/src/policy.ts", ...desktopPaths, desktopPaths[0]],
    ]) {
      const input = fixture();
      input.proposedPayload = { ...input.proposedPayload, requestedPaths: paths };
      input.decision.proposalDigest = engineeringIntentDigest(input.proposedPayload);
      expect(() => validateLinkedIntentScopeProposal(input)).toThrow();
    }
  });

  it("rejects revision, intent, and proposal digest drift", () => {
    const mutations = [
      (x: ReturnType<typeof fixture>) => { x.decision.baseRevision = 1; },
      (x: ReturnType<typeof fixture>) => { x.decision.intentRevision = 4; },
      (x: ReturnType<typeof fixture>) => { x.decision.intentId = "other-intent"; },
      (x: ReturnType<typeof fixture>) => { x.decision.proposalDigest = "a".repeat(64); },
      (x: ReturnType<typeof fixture>) => { x.decision.frozenScopeDigest = "b".repeat(64); },
      (x: ReturnType<typeof fixture>) => { x.rootPayloadDigest = "c".repeat(64); },
    ];
    for (const mutate of mutations) {
      const input = fixture();
      mutate(input);
      expect(() => validateLinkedIntentScopeProposal(input)).toThrow();
    }
  });

  it("rejects GoalVersion, Job, and decision drift", () => {
    const mutations = [
      (x: ReturnType<typeof fixture>) => { x.expectedGoalId = "other-goal"; },
      (x: ReturnType<typeof fixture>) => { x.goalVersion.contractDigest = "d".repeat(64); },
      (x: ReturnType<typeof fixture>) => { x.job.goalVersionId = "other-version"; },
      (x: ReturnType<typeof fixture>) => { x.job.intentRevisionId = "revision-3"; },
      (x: ReturnType<typeof fixture>) => { x.expectedRunId = "run-1"; },
      (x: ReturnType<typeof fixture>) => { x.job.executionRunId = "run-1"; },
      (x: ReturnType<typeof fixture>) => { x.expectedWriterLeaseId = "lease-1"; },
      (x: ReturnType<typeof fixture>) => { x.job.writerLeaseId = "lease-1"; },
      (x: ReturnType<typeof fixture>) => { x.expectedJobId = "other-job"; },
      (x: ReturnType<typeof fixture>) => { x.decision.disposition = "KEEP_AS_DISCOVERY"; },
      (x: ReturnType<typeof fixture>) => { (x.decision as unknown as { policyVersion: unknown }).policyVersion = 2; },
    ];
    for (const mutate of mutations) {
      const input = fixture();
      mutate(input);
      expect(() => validateLinkedIntentScopeProposal(input)).toThrow();
    }
  });
});

function readbackFixture() {
  const f = fixture();
  const organizationId = "org-1";
  const workspaceId = "workspace-1";
  const scope = { organizationId, workspaceId };
  const time = new Date("2026-01-01T00:00:00Z");
  const head = { ...scope, id: f.rootPayload.intentId, currentRevision: 2, currentState: "INTENT_READY", goalId: f.expectedGoalId, frozenScopeDigest: f.frozenScopeDigest, createdAt: time, updatedAt: time };
  const revision = { ...scope, id: f.rootPayload.revisionIdentity.revisionId, intentId: head.id, revisionNumber: 2, payload: f.rootPayload, payloadDigest: f.rootPayloadDigest };
  const goal = { ...scope, id: f.expectedGoalId };
  const goalVersion = { ...scope, ...f.goalVersion, status: "ACTIVE", version: 1 };
  const job = { ...scope, ...f.job };
  const decision = { ...scope, ...f.decision, id: "decision-1", decisionDigest: "e".repeat(64), decidedAt: time };
  const decisionAudit = {
    id: "decision-audit-1", organizationId, resourceType: "EngineeringIntent", resourceId: head.id,
    action: "ENGINEERING_PROPOSAL_DECISION_RECORDED", actorUserId: "owner-user", createdAt: time,
    metadata: {
      intentRevision: decision.intentRevision, proposalDigest: decision.proposalDigest,
      frozenScopeDigest: decision.frozenScopeDigest, disposition: decision.disposition,
      promotionBasis: decision.promotionBasis, policyVersion: decision.policyVersion,
      evidenceReferences: decision.evidenceReferences,
    },
  };
  const decisionActor = { id: "owner-user", active: true };
  const actorMembership = { userId: "owner-user", workspaceId, status: "ACTIVE", role: "workspace_owner" };
  const evidenceEvent = { id: "evidence-1", organizationId, resourceType: "EngineeringIntent", resourceId: head.id, action: "ENGINEERING_EVIDENCE_RECORDED" };
  const rows = { head, revision, goal, goalVersion, job, decision, decisionAudit, decisionAudits: [decisionAudit], decisionActor, actorMembership, evidenceEvent, evidenceEvents: [evidenceEvent] };
  const calls: string[] = [];
  const auditReadCalls: string[] = [];
  const lookup = <T extends { id: string }>(name: string, row: T) => ({
    findUnique: async ({ where }: { where: { id: string } }) => {
      calls.push(name);
      return where.id === row.id ? row : null;
    },
  });
  const tx = {
    engineeringIntent: lookup("intent", head),
    engineeringIntentRevision: { findUnique: async ({ where }: { where: { intentId_revisionNumber: { intentId: string; revisionNumber: number } } }) => {
      calls.push("revision");
      return where.intentId_revisionNumber.intentId === head.id && where.intentId_revisionNumber.revisionNumber === 2 ? revision : null;
    } },
    goal: lookup("goal", goal),
    goalVersion: { ...lookup("goalVersion", goalVersion), findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      calls.push("activeVersion");
      return Object.entries(where).every(([key, value]) => (goalVersion as Record<string, unknown>)[key] === value)
        ? goalVersion : null;
    } },
    engineeringExecutionJob: lookup("job", job),
    engineeringProposalDecision: lookup("decision", decision),
    user: lookup("decisionActor", decisionActor),
    membership: { findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      calls.push("actorMembership");
      return Object.entries(where).every(([key, value]) => (actorMembership as Record<string, unknown>)[key] === value)
        ? actorMembership : null;
    } },
    auditEvent: { findMany: async ({ where, take }: { where: Record<string, any>; take?: number }) => {
      const matchingDecisionAudit = where.action === "ENGINEERING_PROPOSAL_DECISION_RECORDED";
      const kind = matchingDecisionAudit ? "decisionAudit" : "evidence";
      auditReadCalls.push(kind);
      calls.push(kind === "decisionAudit" ? "decisionAudit" : "evidenceEvents");
      const source = matchingDecisionAudit ? rows.decisionAudits : rows.evidenceEvents;
      const filtered = source.filter(event => event.organizationId === where.organizationId
        && event.resourceType === where.resourceType && event.resourceId === where.resourceId
        && (where.action === undefined || event.action === where.action)
        && (where.id?.in === undefined || where.id.in.includes(event.id)));
      return typeof take === "number" ? filtered.slice(0, take) : filtered;
    } },
  };
  const prisma = { $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx) } as unknown as Parameters<typeof readLinkedIntentScopeProposalEvidence>[0];
  const input = { ...scope, intentId: head.id, goalId: goal.id, goalVersionId: goalVersion.id, jobId: job.id, expectedRunId: f.expectedRunId, expectedWriterLeaseId: f.expectedWriterLeaseId, decisionId: decision.id, proposedPayload: f.proposedPayload };
  return { rows, calls, auditReadCalls, prisma, tx, input };
}

describe("linked Intent scope evidence readback", () => {
  it("reads the pinned records without writing or granting execution", async () => {
    const f = readbackFixture();
    const before = structuredClone(f.rows);
    const result = await readLinkedIntentScopeProposalEvidence(f.prisma, f.input);
    expect(result).toMatchObject({ status: "VALIDATED_EVIDENCE_ONLY", requestedPaths: [...desktopPaths].sort(), executionAuthority: false,
      intentId: f.input.intentId, rootRevisionId: "revision-2", goalId: f.input.goalId,
      goalVersionId: f.input.goalVersionId, jobId: f.input.jobId, decisionId: f.input.decisionId });
    expect(f.rows).toEqual(before);
    expect(new Set(f.calls)).toEqual(new Set(["intent", "revision", "goal", "activeVersion", "goalVersion", "job", "decision", "decisionActor", "actorMembership", "decisionAudit", "evidenceEvents"]));
    expect(f.auditReadCalls).toEqual(["decisionAudit", "evidence"]);
    expect("create" in f.tx.engineeringIntentRevision).toBe(false);
    expect("update" in f.tx.engineeringIntent).toBe(false);
  });

  it("rejects tenant, version, job and decision drift", async () => {
    const mutations = [
      (f: ReturnType<typeof readbackFixture>) => { f.rows.head.workspaceId = "other-workspace"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.goalVersion.organizationId = "other-org"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.goalVersion.status = "SUPERSEDED"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.job.workspaceId = "other-workspace"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.job.intentRevisionId = "revision-3"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decision.organizationId = "other-org"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decision.baseRevision = 1; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decision.proposalDigest = "f".repeat(64); },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decisionAudit.actorUserId = "inactive-user"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decisionAudit.metadata.proposalDigest = "a".repeat(64); },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.actorMembership.role = "workspace_member"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decisionActor.active = false; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.evidenceEvent.action = "UNRELATED_EVENT"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.evidenceEvent.resourceId = "other-intent"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.evidenceEvent.organizationId = "other-org"; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decision.evidenceReferences = []; },
      (f: ReturnType<typeof readbackFixture>) => { f.rows.decisionAudits = []; },
    ];
    for (const mutate of mutations) {
      const f = readbackFixture();
      mutate(f);
      const before = structuredClone(f.rows);
      await expect(readLinkedIntentScopeProposalEvidence(f.prisma, f.input)).rejects.toThrow();
      expect(f.rows).toEqual(before);
    }
  });

  it("rejects multiple matching Owner/Admin decision audit events", async () => {
    const f = readbackFixture();
    f.rows.decisionAudits.push({ ...f.rows.decisionAudit, id: "decision-audit-duplicate" });
    await expect(readLinkedIntentScopeProposalEvidence(f.prisma, f.input)).rejects.toThrow();
    expect(f.rows.decisionAudits).toHaveLength(2);
  });

  it("requires the exact Job Run and a Writer Lease when a Run exists", async () => {
    const noRun = readbackFixture();
    await expect(readLinkedIntentScopeProposalEvidence(noRun.prisma, noRun.input)).resolves.toMatchObject({ executionAuthority: false });

    const run = readbackFixture();
    run.input.expectedRunId = "run-1";
    run.input.expectedWriterLeaseId = "lease-1";
    run.rows.job.executionRunId = "run-1";
    run.rows.job.writerLeaseId = "lease-1";
    const before = structuredClone(run.rows);
    await expect(readLinkedIntentScopeProposalEvidence(run.prisma, run.input)).resolves.toMatchObject({ executionAuthority: false });
    expect(run.rows).toEqual(before);

    run.input.expectedRunId = "other-run";
    await expect(readLinkedIntentScopeProposalEvidence(run.prisma, run.input)).rejects.toThrow();
    run.input.expectedRunId = "run-1";
    run.rows.job.writerLeaseId = null;
    await expect(readLinkedIntentScopeProposalEvidence(run.prisma, run.input)).rejects.toThrow();
    run.rows.job.writerLeaseId = "lease-1";
    run.input.expectedWriterLeaseId = "other-lease";
    await expect(readLinkedIntentScopeProposalEvidence(run.prisma, run.input)).rejects.toThrow();
    run.input.expectedRunId = null;
    await expect(readLinkedIntentScopeProposalEvidence(run.prisma, run.input)).rejects.toThrow();
  });
});
