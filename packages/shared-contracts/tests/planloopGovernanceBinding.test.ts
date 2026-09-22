import { describe, expect, it } from "vitest";
import {
  comparePlanLoopGovernanceBindings,
  createPlanLoopGovernanceBinding,
  parsePlanLoopGovernanceBinding,
  planLoopGovernanceBindingDigest,
  type PlanLoopGovernanceBinding,
} from "../src/planloopGovernanceBinding.js";

function binding(overrides: Partial<Parameters<typeof createPlanLoopGovernanceBinding>[0]> = {}): PlanLoopGovernanceBinding {
  return createPlanLoopGovernanceBinding({
    goalId: "goal-1",
    goalVersionId: "goal-version-1",
    authorityRevision: 4,
    observedAt: "2026-09-20T00:00:00.000Z",
    freshness: "FRESH",
    sourceAuthority: "PLANLOOP_CONTROL_PLANE",
    semanticIdentity: {
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      repositoryId: "repo-1",
      repositoryBindingId: "binding-1",
      worktreeIdentity: "worktree-1",
      writerCustody: "lease-1",
      capabilityScope: ["TEST_BUILD", "LOCAL_REPO_READONLY"],
      runtimeIdentity: "runtime-1",
      evidenceFreshness: "FRESH",
      verifierState: "READY",
      lifecyclePhase: "EXECUTION",
      checkpoint: "checkpoint-1",
      nextExecutableLane: "lane-a",
      materialGate: false,
      humanIntent: "GO",
    },
    ...overrides,
  });
}

describe("PlanLoopGovernanceBinding", () => {
  it("binds a canonical semantic digest independent of observation timestamp", () => {
    const first = binding();
    const second = binding({ observedAt: "2026-09-20T01:00:00.000Z" });
    expect(first.contentDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(second.contentDigest).toBe(first.contentDigest);
    expect(planLoopGovernanceBindingDigest(first)).toBe(first.contentDigest);
    expect(parsePlanLoopGovernanceBinding(first)).toEqual(first);
  });

  it("detects same-Goal revision/digest staleness without treating it as a new Goal", () => {
    const old = binding();
    const current = binding({ authorityRevision: 5, semanticIdentity: { ...old.semanticIdentity, authorityRevision: 5 } });
    expect(comparePlanLoopGovernanceBindings(old, current)).toBe("STALE_GOVERNANCE_BINDING");
    expect(current.goalId).toBe(old.goalId);
  });

  it("classifies changed lane or material semantics as superseded", () => {
    const old = binding();
    expect(comparePlanLoopGovernanceBindings(old, binding({ semanticIdentity: { ...old.semanticIdentity, nextExecutableLane: "lane-b" } }))).toBe("SUPERSEDED_EXECUTION_SEMANTICS");
    expect(comparePlanLoopGovernanceBindings(old, binding({ semanticIdentity: { ...old.semanticIdentity, materialGate: true } }))).toBe("SUPERSEDED_EXECUTION_SEMANTICS");
  });

  it("rejects old-chat/repository text as governance authority", () => {
    expect(() => createPlanLoopGovernanceBinding({
      goalId: "goal-1",
      authorityRevision: 4,
      observedAt: "2026-09-20T00:00:00.000Z",
      freshness: "FRESH",
      sourceAuthority: "HISTORICAL_CHAT_CONTEXT" as never,
      semanticIdentity: { goalId: "goal-1" },
    })).toThrow(/sourceAuthority/u);
  });
});
