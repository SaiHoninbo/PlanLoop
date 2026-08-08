import { describe, expect, it } from "vitest";
import {
  computeGoalVersionContentDigest,
  parseGoalVersion,
  parsePlanVersion,
  parsePMDecisionCommand,
  type AcceptanceCriterion,
} from "../src/goalDrivenExecution.js";

const criterion: AcceptanceCriterion = {
  criterionId: "criterion-1",
  description: "the verifier passes",
  required: true,
  verification: { verifierId: "unit", verifierVersion: "1", verifierPolicyVersion: "policy-1", typedParameters: {}, expectedResult: { passed: true } },
};

describe("goal-driven execution contracts", () => {
  it("computes a stable semantic GoalVersion digest and parses strict input", () => {
    const semantic = { goalVersionId: "version-1", goalId: "goal-1", goalVersion: 1, objective: "ship", acceptanceCriteria: [criterion], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {}, status: "ACTIVE" as const, createdByUserId: "human-1", createdAt: "2026-08-08T00:00:00.000Z" };
    const parsed = parseGoalVersion({ ...semantic, contentDigest: computeGoalVersionContentDigest(semantic) });
    expect(parsed.contentDigest).toBe(computeGoalVersionContentDigest(semantic));
    expect(() => parseGoalVersion({ ...semantic, contentDigest: parsed.contentDigest, unexpected: true })).toThrow();
  });

  it("rejects cross-repository slices and non-human PM actors", () => {
    expect(() => parsePlanVersion({ planId: "plan-1", goalId: "goal-1", goalVersionId: "version-1", goalVersion: 1, planVersion: 1, repositoryBindings: [{ repositoryBindingId: "repo-1", repoId: "repo" }], tracks: [], slices: [{ repositoryBindingIds: ["repo-1", "repo-2"] }], dependencyGraph: [], verificationMap: {} })).toThrow();
    expect(() => parsePMDecisionCommand({ command: "REQUEST_COMPLETION_EVALUATION", completionRequestId: "request-1", workspaceId: "workspace-1", goalId: "goal-1", goalVersionId: "version-1", planVersionId: "plan-1", goalBindingId: "binding-1", expectedGoalProjectionRevision: 1, expectedPlanProjectionRevision: 1, expectedAuthorityRevision: 1, evaluationInputDigest: "digest", actor: { kind: "WEB_GPT", principalId: "model", channel: "CODEX" } })).toThrow();
  });
});
