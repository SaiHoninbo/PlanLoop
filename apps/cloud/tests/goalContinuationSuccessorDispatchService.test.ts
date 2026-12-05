import { describe, expect, it, vi } from "vitest";
import { engineeringIntentDigest, parseEngineeringIntentV3 } from "@planloop/shared-contracts";
import { createGoalContinuationSuccessorForCurrentSession } from "../src/goalContinuationSuccessorDispatchService.js";
import { createGoalContinuationSuccessorIntentJobInTransaction } from "../src/engineeringIntentService.js";
import { readGoalContinuationTerminalAuthorityInTransaction } from "../src/candidateVerifierAuthorityService.js";
import { readGoalClaimGraphInTransaction } from "../src/claimEvidenceService.js";
import { compileGoalContinuationSuccessorCandidateV1 } from "../src/goalContinuationDagReevaluationV1.js";
import { readWriterLeaseCustody } from "../src/writerLeaseRecoveryService.js";
import { CloudDomainError } from "../src/errors.js";

vi.mock("../src/candidateVerifierAuthorityService.js", () => ({ readGoalContinuationTerminalAuthorityInTransaction: vi.fn() }));
vi.mock("../src/engineeringIntentService.js", () => ({ createGoalContinuationSuccessorIntentJobInTransaction: vi.fn() }));
vi.mock("../src/claimEvidenceService.js", () => ({ readGoalClaimGraphInTransaction: vi.fn() }));
vi.mock("../src/goalContinuationDagReevaluationV1.js", () => ({ compileGoalContinuationSuccessorCandidateV1: vi.fn() }));
const lockTrace = vi.hoisted(() => [] as string[]);

vi.mock("../src/writerLeaseRecoveryService.js", () => ({
  WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS",
  createWriterLeaseLedgerReaderInTransaction: () => ({ listEvents: async () => [] }),
  withWriterLeaseScopeLockInTransaction: vi.fn(async (_tx: unknown, _scope: unknown, work: (store: unknown) => Promise<unknown>) => {
    lockTrace.push("workspace-custody-lock");
    return work({ listEvents: async () => [] });
  }),
  readWriterLeaseCustody: vi.fn(),
}));

function fixture() {
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const workspaceId = "22222222-2222-4222-8222-222222222222";
  const sessionId = "33333333-3333-4333-8333-333333333333";
  const deviceId = "44444444-4444-4444-8444-444444444444";
  const membershipId = "55555555-5555-4555-8555-555555555555";
  const userId = "66666666-6666-4666-8666-666666666666";
  const goalId = "77777777-7777-4777-8777-777777777777";
  const bindingId = "88888888-8888-4888-8888-888888888888";
  const repositoryId = "99999999-9999-4999-8999-999999999999";
  const authorization = { contractVersion: 1, mode: "SAME_GOAL_BOUNDED", expiresAt: "2026-12-01T00:00:00.000Z", maxSuccessorJobs: 2, allowedCapabilities: ["LOCAL_REPO_READONLY"] };
  const root = parseEngineeringIntentV3({
    kind: "planloop.engineering-intent", version: 3, intentId: "root-intent", state: "INTENT_READY",
    originalHumanIntentReference: "request-1", problem: "A run ended.", desiredOutcome: "The Goal continues.",
    currentReality: "The previous job is terminal.", targetCapability: "Bounded continuation.",
    engineeringDelta: "Inspect the approved Goal.", requestedPaths: ["src"], nonGoals: [],
    acceptance: [{ criterionId: "claim-1", description: "The Goal is checked.", required: true,
      verification: { verifierId: "verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
    assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
    revisionIdentity: { revisionId: "root-revision", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    semanticRequirements: [{ semanticId: "goal.scope", statement: "Retain the approved scope.", semanticClass: "ASSUMPTION", closureBlocking: false }],
    successorExecutionV1: authorization,
  });
  const revision = { id: root.revisionIdentity.revisionId, intentId: root.intentId, revisionNumber: 1, payload: root, payloadDigest: engineeringIntentDigest(root) };
  const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId, status: "ACTIVE", projectRef: root.intentId, currentGoalRepoBindingId: bindingId, repositoryId, authorityRevision: 1 };
  const terminalJob = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", intentId: root.intentId, intentRevisionId: revision.id,
    executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", terminalResult: { status: "COMPLETED" }, intentRevision: revision };
  const authority = { goalId, goalVersionId: "goal-version", repositoryBindingId: bindingId, jobId: terminalJob.id,
    executionRunId: terminalJob.executionRunId, writerLeaseId: "lease-1", writerEpoch: 3, writerFencingToken: 7, goalContractPayload: {} };
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      if (strings.join("").includes('FROM "ControlSession"')) lockTrace.push("session-row-lock");
      return strings.join("").includes("COUNT(*)") ? [{ successorCount: 0n }] : [];
    }),
    controlSession: { findUnique: async () => session },
    engineeringIntent: { findUnique: async () => ({ id: root.intentId, organizationId, workspaceId, goalId, currentState: "INTENT_READY", currentRevision: 1 }) },
    engineeringIntentRevision: { findUnique: async () => revision },
    membership: { findFirst: async () => ({ id: membershipId, status: "ACTIVE" }) },
    goalRepoBinding: { findUnique: async () => ({ id: bindingId, organizationId, workspaceId, sessionId, goalId, repositoryId, authorityRevision: 1 }) },
    engineeringExecutionJob: { findMany: async ({ where }: any) => where.status === "COMPLETED" ? [terminalJob] : [] },
    executionScopeApprovalVersion: { findFirst: async () => ({ id: "scope-1", goalVersionId: authority.goalVersionId, repositoryBindingId: bindingId, scopeDigest: "a".repeat(64), allowedRelativePaths: ["src"], planPayload: {} }) },
  };
  const create = vi.fn();
  const prisma = { $transaction: async (callback: (value: unknown) => unknown) => callback(tx), create } as any;
  const input = { prisma, writerLeaseCustody: {} as any, organizationId, workspaceId, actorUserId: userId,
    actorMembershipId: membershipId, sessionId, deviceId, now: new Date("2026-11-14T00:00:00.000Z") };
  return { input, tx, root, authority, terminalJob, create };
}

describe("successor dispatch wakeup (Cloud fixture)", () => {
  it("propagates an ambiguous lease history instead of hiding it as a transient dispatch result", async () => {
    vi.clearAllMocks();
    lockTrace.length = 0;
    const f = fixture();
    vi.mocked(readGoalContinuationTerminalAuthorityInTransaction).mockRejectedValueOnce(
      new CloudDomainError("WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", "ambiguous append order", 409),
    );

    await expect(createGoalContinuationSuccessorForCurrentSession(f.input))
      .rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS", httpStatus: 409 });
    expect(createGoalContinuationSuccessorIntentJobInTransaction).not.toHaveBeenCalled();
  });

  it("materializes only the authorized WRITER plus READONLY dependency closure", async () => {
    vi.clearAllMocks();
    lockTrace.length = 0;
    const f = fixture();
    const candidate = {
      state: "READY",
      lineage: {
        dispatchPlan: [
          { laneId: "readonly:claim-1", mode: "READONLY", materialGate: false },
          { laneId: "writer:goal", mode: "WRITER", materialGate: false },
        ],
      },
    } as any;
    const materialized = {
      state: "CREATED",
      job: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      intent: { intent: { id: "successor-intent-1" } },
    };
    vi.mocked(readGoalContinuationTerminalAuthorityInTransaction).mockResolvedValue(f.authority as any);
    vi.mocked(readGoalClaimGraphInTransaction).mockResolvedValue({} as any);
    vi.mocked(readWriterLeaseCustody).mockResolvedValue({ resolutionStatus: "FENCED", writerAuthority: "RELEASED", reason: "LEASE_RELEASED",
      lease: { leaseId: f.authority.writerLeaseId, executionRunId: f.authority.executionRunId, epoch: 3, fencingToken: 7 } } as any);
    vi.mocked(compileGoalContinuationSuccessorCandidateV1).mockReturnValue(candidate);
    vi.mocked(createGoalContinuationSuccessorIntentJobInTransaction).mockResolvedValue(materialized as any);

    const result = await createGoalContinuationSuccessorForCurrentSession(f.input);

    expect(result).toEqual({ contractVersion: 1, state: "CREATED", executionAuthority: false,
      jobId: materialized.job.id, successorIntentId: materialized.intent.intent.id, reason: null });
    expect(createGoalContinuationSuccessorIntentJobInTransaction).toHaveBeenCalledTimes(1);
    expect(createGoalContinuationSuccessorIntentJobInTransaction).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
      rootIntentId: f.root.intentId,
      sessionId: "33333333-3333-4333-8333-333333333333",
      deviceId: "44444444-4444-4444-8444-444444444444",
      candidate,
      now: f.input.now,
    }));
    expect(candidate.lineage.dispatchPlan.map((lane: any) => lane.mode)).toEqual(["READONLY", "WRITER"]);
    expect(lockTrace.indexOf("workspace-custody-lock")).toBeGreaterThanOrEqual(0);
    expect(lockTrace.indexOf("workspace-custody-lock")).toBeLessThan(lockTrace.indexOf("session-row-lock"));
  });

  it("keeps a READY candidate read-only until the Runner enforces its exact plan", async () => {
    vi.clearAllMocks();
    lockTrace.length = 0;
    const f = fixture();
    vi.mocked(readGoalContinuationTerminalAuthorityInTransaction).mockResolvedValue(f.authority as any);
    vi.mocked(readGoalClaimGraphInTransaction).mockResolvedValue({} as any);
    vi.mocked(readWriterLeaseCustody).mockResolvedValue({ resolutionStatus: "FENCED", writerAuthority: "RELEASED", reason: "LEASE_RELEASED",
      lease: { leaseId: f.authority.writerLeaseId, executionRunId: f.authority.executionRunId, epoch: 3, fencingToken: 7 } } as any);
    vi.mocked(compileGoalContinuationSuccessorCandidateV1).mockReturnValue({ state: "READY", lineage: { dispatchPlan: [] } } as any);

    const result = await createGoalContinuationSuccessorForCurrentSession(f.input);
    expect(result).toMatchObject({ state: "BLOCKED", reason: "SUCCESSOR_NON_WRITER_JOB_LIFECYCLE_NOT_CONNECTED", executionAuthority: false });
    expect(compileGoalContinuationSuccessorCandidateV1).toHaveBeenCalledWith(expect.objectContaining({ predecessorLeaseStatus: "RELEASED" }));
    expect(f.create).not.toHaveBeenCalled();
  });

  it("does not call a different Run's released lease the predecessor release", async () => {
    vi.clearAllMocks();
    lockTrace.length = 0;
    const f = fixture();
    vi.mocked(readGoalContinuationTerminalAuthorityInTransaction).mockResolvedValue(f.authority as any);
    vi.mocked(readGoalClaimGraphInTransaction).mockResolvedValue({} as any);
    vi.mocked(readWriterLeaseCustody).mockResolvedValue({ resolutionStatus: "FENCED", writerAuthority: "RELEASED", reason: "LEASE_RELEASED",
      lease: { leaseId: f.authority.writerLeaseId, executionRunId: "other-run", epoch: 3, fencingToken: 7 } } as any);
    vi.mocked(compileGoalContinuationSuccessorCandidateV1).mockReturnValue({ state: "BLOCKED", blockers: ["PREDECESSOR_LEASE_NOT_CLOSED"] } as any);

    const result = await createGoalContinuationSuccessorForCurrentSession(f.input);
    expect(result).toMatchObject({ state: "BLOCKED", reason: "PREDECESSOR_LEASE_NOT_CLOSED" });
    expect(compileGoalContinuationSuccessorCandidateV1).toHaveBeenCalledWith(expect.objectContaining({ predecessorLeaseStatus: "UNKNOWN" }));
    expect(f.create).not.toHaveBeenCalled();
  });
});
