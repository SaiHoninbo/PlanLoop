import { describe, expect, it } from "vitest";
import { InMemoryGoalExecutionService, type GoalAdmissionInput } from "../src/goalExecutionService.js";
import { computeEvaluationInputDigest, type AcceptanceCriterion, type AuditPrincipal, type CriterionEvaluation, type ProviderIdentity } from "@planloop/shared-contracts";

const actor: AuditPrincipal = { kind: "HUMAN_PRINCIPAL", principalId: "human-1", executorId: null, delegatedByUserId: null, channel: "WEB_UI" };
const provider: ProviderIdentity = { providerIdentityId: "provider-1", providerId: "openai", subject: "subject-1", issuer: "https://issuer.example", audience: "planloop", workspaceId: "workspace-1", principalKind: "HUMAN_PRINCIPAL", status: "ACTIVE" };
const criterion: AcceptanceCriterion = { criterionId: "criterion-1", description: "passes", required: true, verification: { verifierId: "unit", verifierVersion: "1", verifierPolicyVersion: "policy-1", typedParameters: {}, expectedResult: { passed: true } } };

function admit(service: InMemoryGoalExecutionService) {
  const input: GoalAdmissionInput = { providerIdentityId: provider.providerIdentityId, workspaceId: provider.workspaceId, sessionId: "session-1", goalId: "goal-1", goalVersionId: "version-1", goalVersion: 1, objective: "ship", acceptanceCriteria: [criterion], actor, now: Date.parse("2026-08-08T00:00:00.000Z") };
  return service.admitGoal(input);
}

function registerPlanAndRun(service: InMemoryGoalExecutionService, bindingRevision: number, planId = "plan-1", repositoryBindingId = "repo-1") {
  service.registerPlanVersion("goal-1", { planId, goalId: "goal-1", goalVersionId: "version-1", goalVersion: 1, planVersion: 1, repositoryBindings: [{ repositoryBindingId, repoId: "repo" }], tracks: [], slices: [], dependencyGraph: [], verificationMap: {} });
  const run = service.createExecutionRun("session-1", "version-1", planId, repositoryBindingId, bindingRevision, Date.parse("2026-08-08T00:00:00.000Z"));
  return service.startExecutionRun(run.executionRunId, Date.parse("2026-08-08T00:00:00.000Z"));
}

describe("remote-compatible G2 engine", () => {
  it("atomically admits one provider Goal and rejects collisions", () => {
    const service = new InMemoryGoalExecutionService(); service.registerProviderIdentity(provider); const admitted = admit(service);
    expect(admitted.binding.authorityRevision).toBe(1);
    expect(() => admit(service)).toThrowError(expect.objectContaining({ code: "ADMISSION_REJECTED_CODEX_ID_COLLISION" }));
    expect(() => service.registerProviderIdentity({ ...provider, providerIdentityId: "provider-2", issuer: " https://issuer.example/ ", audience: " PLANLOOP ", subject: " subject-1 " })).toThrowError(expect.objectContaining({ code: "PROVIDER_IDENTITY_COLLISION" }));
    expect(service.getOrphanCounts()).toMatchObject({ goals: 1, goalVersions: 1, bindings: 1 });
  });

  it("enforces GoalBinding CAS and one-repository ExecutionRun scope", () => {
    const service = new InMemoryGoalExecutionService(); service.registerProviderIdentity(provider); const admitted = admit(service);
    expect(() => service.bindGoalVersion(admitted.binding.bindingId, admitted.goalVersion.goalVersionId, 99, actor)).toThrowError(expect.objectContaining({ code: "STALE_AUTHORITY_REVISION" }));
    const run = registerPlanAndRun(service, admitted.binding.authorityRevision);
    expect(run.status).toBe("RUNNING");
  });

  it("keeps evidence Cloud-expiry and completion idempotency durable", () => {
    const service = new InMemoryGoalExecutionService(); service.registerProviderIdentity(provider); const admitted = admit(service);
    const run = registerPlanAndRun(service, admitted.binding.authorityRevision);
    service.registerVerifier({ verifierId: "unit", verifierVersion: "1", verifierDigest: "digest", runnerIdentity: "runner", parameterSchema: {}, workingDirectoryPolicy: "registered", filesystemScope: ["repo"], networkScope: [], timeoutMs: 1000, acceptedExitCodes: [0], outputJsonSchema: {}, status: "ACTIVE", freshnessMs: 60_000, verifierPolicyVersion: "policy-1" }, async () => ({ passed: true }));
    const now = Date.parse("2026-08-08T00:01:00.000Z");
    expect(() => service.ingestEvidence({ workspaceId: "workspace-1", sessionId: "session-1", goalVersionId: "version-1", planVersionId: "plan-1", executionRunId: run.executionRunId, repositoryBindingId: "repo-1", criterionId: "criterion-1", subjectDigest: "subject", producedAt: new Date(now).toISOString(), evidenceType: "TEST", payload: { passed: true }, authorityRevision: 1, idempotencyKey: "request-1", verifierId: "unit", verifierVersion: "1", expiresAt: "2099-01-01T00:00:00.000Z" })).toThrowError(expect.objectContaining({ code: "CALLER_CONTROLLED_EXPIRY_REJECTED" }));
    const evidence = service.ingestEvidence({ workspaceId: "workspace-1", sessionId: "session-1", goalVersionId: "version-1", planVersionId: "plan-1", executionRunId: run.executionRunId, repositoryBindingId: "repo-1", criterionId: "criterion-1", subjectDigest: "subject", producedAt: new Date(now).toISOString(), evidenceType: "TEST", payload: { passed: true }, authorityRevision: 1, idempotencyKey: "request-1", verifierId: "unit", verifierVersion: "1" }, now);
    const verified = service.verifyEvidence(evidence.evidenceId, true, now + 1000);
    expect(service.verifyEvidence(evidence.evidenceId, false, now + 1000)).toEqual(verified);
    expect(() => service.verifyEvidence(evidence.evidenceId, true, now + 16 * 60_000)).toThrowError(expect.objectContaining({ code: "EVIDENCE_EXPIRED" }));
    const evaluation: CriterionEvaluation = { criterionEvaluationId: "evaluation-1", goalVersionId: "version-1", planVersionId: "plan-1", criterionId: "criterion-1", state: "PASS", evidenceIds: [evidence.evidenceId], evaluationInputDigest: "placeholder", evaluatedAt: new Date(now).toISOString() };
    service.recordCriterionEvaluation(evaluation, now + 1000);
    const snapshot = { goalId: "goal-1", goalVersionId: "version-1", planVersionId: "plan-1", criterionEvaluations: [evaluation], requiredCriterionIds: ["criterion-1"] };
    const digest = service.computeEvaluationInput(snapshot, admitted.binding.bindingId, now + 1000);
    const command = { command: "REQUEST_COMPLETION_EVALUATION" as const, completionRequestId: "completion-1", workspaceId: "workspace-1", goalId: "goal-1", goalVersionId: "version-1", planVersionId: "plan-1", goalBindingId: admitted.binding.bindingId, expectedGoalProjectionRevision: 1, expectedPlanProjectionRevision: 1, expectedAuthorityRevision: 1, evaluationInputDigest: digest, actor };
    const first = service.requestCompletionEvaluation(command, snapshot, now + 1000);
    expect(first.attempt.result).toBe("COMPLETE");
    expect(service.requestCompletionEvaluation(command, snapshot, now + 1000)).toEqual(first);
    expect(computeEvaluationInputDigest).toBeTypeOf("function");
  });

  it("records material decision lifecycle and rejects caller execution fields", () => {
    const service = new InMemoryGoalExecutionService(); service.registerProviderIdentity(provider); const admitted = admit(service); const run = registerPlanAndRun(service, admitted.binding.authorityRevision, "plan-material", "repo-material");
    expect(service.markMaterialBlock("goal-1", run.executionRunId, "needs PM", Date.now()).writerLeaseReleased).toBe(true);
    service.resolveMaterialBlock("goal-1", "TERMINALIZE", actor); expect(service.getAudits().map((audit) => audit.action)).toEqual(expect.arrayContaining(["MATERIAL_DECISION_REQUIRED", "MATERIAL_DECISION_RESOLVED"]));
    expect(() => service.registerVerifier({ verifierId: "bad", verifierVersion: "1", verifierDigest: "digest", runnerIdentity: "runner", parameterSchema: {}, workingDirectoryPolicy: "registered", filesystemScope: [], networkScope: [], timeoutMs: 1000, acceptedExitCodes: [0], outputJsonSchema: {}, status: "ACTIVE", freshnessMs: 1000, free_form_arguments: "forbidden" } as never, () => ({}))).toThrowError(expect.objectContaining({ code: "VERIFIER_BOUNDARY_REJECTED" }));
  });

  it("rejects non-object verifier parameters before schema or runner execution", async () => {
    const service = new InMemoryGoalExecutionService();
    service.registerVerifier({ verifierId: "unit", verifierVersion: "1", verifierDigest: "digest", runnerIdentity: "runner", parameterSchema: {}, workingDirectoryPolicy: "registered", filesystemScope: [], networkScope: [], timeoutMs: 1000, acceptedExitCodes: [0], outputJsonSchema: {}, status: "ACTIVE", freshnessMs: 1000 }, async () => ({ ok: true }));
    for (const parameters of [null, [], "text", 42]) {
      await expect(service.runVerifier("unit", "1", parameters as never)).rejects.toThrowError(expect.objectContaining({ code: "INVALID_VERIFIER_PARAMETERS" }));
    }
  });

  it("separates identity mismatches from stale completion CAS and evaluation scope", () => {
    const service = new InMemoryGoalExecutionService(); service.registerProviderIdentity(provider); const admitted = admit(service);
    expect(() => service.recordCriterionEvaluation({ criterionEvaluationId: "scope-1", goalVersionId: "version-1", planVersionId: "missing-plan", criterionId: "criterion-1", state: "FAIL", evidenceIds: [], evaluationInputDigest: "digest", evaluatedAt: new Date().toISOString() })).toThrowError(expect.objectContaining({ code: "CRITERION_EVALUATION_SCOPE_MISMATCH" }));
    expect(() => service.requestCompletionEvaluation({ command: "REQUEST_COMPLETION_EVALUATION", completionRequestId: "identity-1", workspaceId: "wrong-workspace", goalId: "goal-1", goalVersionId: "version-1", planVersionId: "missing-plan", goalBindingId: admitted.binding.bindingId, expectedGoalProjectionRevision: 1, expectedPlanProjectionRevision: 1, expectedAuthorityRevision: 1, evaluationInputDigest: "digest", actor }, { goalId: "goal-1", goalVersionId: "version-1", planVersionId: "missing-plan", criterionEvaluations: [], requiredCriterionIds: [] })).toThrowError(expect.objectContaining({ code: "G2_IDENTITY_MISMATCH" }));
  });
});
