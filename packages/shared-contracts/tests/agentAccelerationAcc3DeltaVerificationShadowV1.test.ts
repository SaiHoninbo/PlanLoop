import { describe, expect, it } from "vitest";
import {
  IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1,
  evaluateImpactScopedDeltaVerificationShadowV1,
  expandImpactScopedVerificationShadowV1,
  type ImpactScopedVerificationProjectionV1,
} from "../src/agentAccelerationAcc3DeltaVerificationShadowV1.js";

const at = "2026-10-04T00:00:00.000Z";
const source = { sourceRefs: ["readback-1"], sourceRevision: 1, sourceDigest: "d".repeat(64) };
function fixture(): ImpactScopedVerificationProjectionV1 {
  return {
    contractVersion: 1,
    context: { goalId: "goal-1", repositoryId: "repo-1", executionRunId: "run-1", authorityRevision: 3, observedAt: at, normalVerifierLaneIds: ["verifier:a", "verifier:b"] },
    current: { goalVersionId: "version-1", repositoryBindingId: "binding-1", authorityRevision: 3, head: "b".repeat(40), branch: "main", changedPaths: ["src/b.ts"], asOf: at },
    obligations: ["a", "b"].map(obligationId => ({ obligationId, claimId: `claim-${obligationId}`, persistedClaimId: `persisted-${obligationId}`, acceptableEvidenceClasses: ["TEST_RESULT"] })),
    testMappings: ["a", "b"].map(obligationId => ({ ...source, obligationId, verifierLaneIds: [`verifier:${obligationId}`] })),
    evidence: ["a", "b"].map(obligationId => ({
      ...source, obligationId, claimId: `claim-${obligationId}`, evidenceItemId: `evidence-${obligationId}`, verificationId: `verification-${obligationId}`,
      evidenceDigest: "e".repeat(64), verificationDigest: "f".repeat(64),
      verificationClaimId: `persisted-${obligationId}`, verificationEvidenceItemIds: [`evidence-${obligationId}`], verificationObligationIds: [obligationId], latestForClaim: true,
      evidenceClass: "TEST_RESULT", verificationQuality: { epistemicState: "SUPPORTED", independent: true, fresh: true, complete: true },
      sourceDependencyCoverage: "COMPLETE", dependencies: {
        goalVersionId: "version-1", repositoryBindingId: "binding-1", authorityRevision: 3, head: "a".repeat(40), branch: "main",
        sourcePaths: [`src/${obligationId}.ts`], observedAt: "2026-10-03T23:59:00.000Z", expiresAt: "2026-10-04T01:00:00.000Z",
      },
    })),
    obligationCoverage: { ...source, goalVersionId: "version-1", observedAt: at, unresolvedObligationIds: [], unresolvedRequiredClaimIds: [], conflictedRequiredClaimIds: [], conflictedCriticalClaimIds: [] },
    boundaryAssessment: { ...source, coverage: "COMPLETE", observedAt: at, assessedChangedPaths: ["src/b.ts"], reasons: [] },
  };
}
const evaluate = (input: ImpactScopedVerificationProjectionV1) => evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", input, fixture().context);
function change(input: ImpactScopedVerificationProjectionV1, field: "evidence" | "testMappings", index: number, updates: Record<string, unknown>): ImpactScopedVerificationProjectionV1 {
  return { ...input, [field]: input[field].map((row, i) => i === index ? { ...row, ...updates } : row) } as ImpactScopedVerificationProjectionV1;
}
function expand(input: ImpactScopedVerificationProjectionV1, reason?: string) {
  const plan = evaluate(input);
  expect(plan.disposition).toBe("EXPAND_SCOPE");
  expect(plan.proposedVerifierLaneIds).toEqual(fixture().context.normalVerifierLaneIds);
  expect(plan.proposedOmissions).toEqual([]);
  expect(plan.normalVerificationDisposition).toBe("NORMAL_VERIFICATION_UNCHANGED");
  expect(plan.verificationReductionActive).toBe(false);
  if (reason) expect(plan.reasonCodes).toContain(reason);
  return plan;
}

describe("ACC-3 deterministic Shadow plan", () => {
  it("reuses existing exact applicability: touched source is STALE/REQUIRED, disjoint HEAD change is REUSABLE", () => {
    const result = evaluate(fixture());
    expect(result.disposition).toBe("PROPOSED_MINIMUM_VERIFIER_SET");
    expect(result.obligations.map(row => [row.obligationId, row.disposition, row.applicability?.applicability])).toEqual([["a", "REUSABLE", "REUSABLE"], ["b", "REQUIRED", "STALE"]]);
    expect(result.proposedVerifierLaneIds).toEqual(["verifier:b"]);
    expect(result.proposedOmissions[0]).toMatchObject({ verifierLaneId: "verifier:a", obligations: [{ evidenceItemId: "evidence-a", verificationId: "verification-a", declaredSourcePaths: ["src/a.ts"] }] });
    expect(result.executionControl).toBe("NONE");
    expect(result.verificationReductionActive).toBe(false);
  });
  it("derives identical bytes for shuffled obligations, evidence, mappings and path/ref sets", () => {
    const input = fixture();
    const reordered = {
      ...input, obligations: [...input.obligations].reverse(), evidence: [...input.evidence].reverse(), testMappings: [...input.testMappings].reverse(),
      context: { ...input.context, normalVerifierLaneIds: [...input.context.normalVerifierLaneIds].reverse() },
    };
    expect(JSON.stringify(evaluate(reordered))).toBe(JSON.stringify(evaluate(input)));
  });
  it("INAPPLICABLE evidence retains its verifier as REQUIRED and never proposes omission", () => {
    const input = change(fixture(), "evidence", 0, { dependencies: { ...fixture().evidence[0].dependencies, environmentId: "previous-env" } });
    const result = evaluate({ ...input, current: { ...input.current, environmentId: "current-env" } });
    expect(result.obligations[0].applicability?.applicability).toBe("INAPPLICABLE");
    expect(result.obligations[0].disposition).toBe("REQUIRED");
    expect(result.proposedOmissions).toEqual([]);
    expect(result.proposedVerifierLaneIds).toEqual(fixture().context.normalVerifierLaneIds);
  });
  it("detaches and deeply freezes returned plan, proof, sourceRefs and applicability reasons", () => {
    const input = fixture();
    const result = evaluate(input);
    const snapshot = JSON.stringify(result);
    (input.evidence[0].dependencies.sourcePaths as string[]).push("late-mutated");
    (input.testMappings[0].sourceRefs as string[]).push("late-source");
    expect(JSON.stringify(result)).toBe(snapshot);
    expect(Object.isFrozen(result.proposedOmissions[0].obligations[0].evidenceSource.sourceRefs)).toBe(true);
    expect(Object.isFrozen(result.obligations[0].applicability?.reasons)).toBe(true);
    expect(Object.isFrozen(result.context?.normalVerifierLaneIds)).toBe(true);
  });
  for (const reason of IMPACT_SCOPED_VERIFICATION_FALLBACKS_V1) {
    it(`${reason} retains the complete Normal verifier plan with no omissions`, () => {
      expand({ ...fixture(), boundaryAssessment: { ...fixture().boundaryAssessment, reasons: [reason] } }, reason);
    });
  }
  it("missing test mapping never infers affected tests from source paths or verifier IDs", () => {
    expand({ ...fixture(), testMappings: [] }, "MISSING_TEST_MAPPING");
    expand({ ...fixture(), obligations: [fixture().obligations[0]], evidence: [fixture().evidence[0]], testMappings: [fixture().testMappings[0]] }, "MISSING_TEST_MAPPING");
  });
  it("cross-obligation lane mapping and removal of an affected obligation cannot omit another verifier", () => {
    expand(change(fixture(), "testMappings", 0, { verifierLaneIds: ["verifier:a", "verifier:b"] }), "MISSING_TEST_MAPPING");
    expand(change(fixture(), "testMappings", 0, { verifierLaneIds: ["verifier:b"] }), "MISSING_TEST_MAPPING");
    expand(change(fixture(), "testMappings", 0, { sourceRefs: [] }), "MISSING_TEST_MAPPING");
  });
  for (const updates of [{ sourcePaths: [] }, { sourcePaths: undefined }, { sourcePaths: ["src/*"] }]) {
    it(`missing/unsupported source dependency ${JSON.stringify(updates)} expands`, () => {
      // Omitted optional fields are represented as actual absence, not an undefined payload.
      const deps = { ...fixture().evidence[0].dependencies, ...updates };
      if (deps.sourcePaths === undefined) delete deps.sourcePaths;
      expand(change(fixture(), "evidence", 0, { dependencies: deps }), "MISSING_SOURCE_DEPENDENCY");
    });
  }
  it("incomplete declared dependency coverage cannot propose reuse", () => {
    expand(change(fixture(), "evidence", 0, { sourceDependencyCoverage: "NOT_PROVEN" }), "MISSING_SOURCE_DEPENDENCY");
  });
  for (const updates of [
    { verificationClaimId: "wrong-claim" }, { verificationEvidenceItemIds: ["wrong-evidence"] }, { verificationObligationIds: ["wrong-obligation"] },
    { latestForClaim: false }, { evidenceClass: "OTHER" }, { evidenceDigest: "not-a-digest" }, { verificationId: "" },
    { verificationQuality: { epistemicState: "CONTRADICTED", fresh: true, independent: true, complete: true } },
    ...["fresh", "complete", "independent"].map(key => ({ verificationQuality: { ...fixture().evidence[0].verificationQuality, [key]: false } })),
  ]) {
    it(`rejects incomplete or unsupported exact verification ${JSON.stringify(updates)}`, () => {
      expand(change(fixture(), "evidence", 0, updates), "NOT_PROVEN_APPLICABILITY");
    });
  }
  it("unresolved/conflicted obligation coverage or wrong coverage version/time cannot attest omission", () => {
    for (const updates of [{ unresolvedObligationIds: ["a"] }, { unresolvedRequiredClaimIds: ["persisted-a"] }, { conflictedCriticalClaimIds: ["persisted-a"] }, { goalVersionId: "wrong-version" }, { observedAt: "2026-10-03T00:00:00.000Z" }]) {
      expand({ ...fixture(), obligationCoverage: { ...fixture().obligationCoverage, ...updates } }, "NOT_PROVEN_APPLICABILITY");
    }
  });
  for (const key of ["unresolvedObligationIds", "unresolvedRequiredClaimIds", "conflictedRequiredClaimIds", "conflictedCriticalClaimIds"] as const) {
    it(`unrepresented ${key} cannot be hidden by a partial projection`, () => {
      expand({ ...fixture(), obligationCoverage: { ...fixture().obligationCoverage, [key]: ["omitted-identity"] } }, "NOT_PROVEN_APPLICABILITY");
    });
  }
  for (const observedAt of ["2026-10-03T23:59:00.000Z", "2026-10-04T00:01:00.000Z"]) {
    it(`boundary observation at ${observedAt} does not attest the current post-Normal snapshot`, () => {
      expand({ ...fixture(), boundaryAssessment: { ...fixture().boundaryAssessment, observedAt } }, "UNKNOWN_DEPENDENCY");
    });
  }
  it("explicit freshness is required even when the legacy evaluator could reuse missing freshness", () => {
    const deps = { ...fixture().evidence[0].dependencies };
    delete deps.observedAt; delete deps.expiresAt;
    expand(change(fixture(), "evidence", 0, { dependencies: deps }), "NOT_PROVEN_APPLICABILITY");
  });
  it("expired evidence remains required; rolled-back asOf cannot make it reusable", () => {
    const expired = change(fixture(), "evidence", 0, { dependencies: { ...fixture().evidence[0].dependencies, expiresAt: at } });
    expect(evaluate(expired).obligations[0].applicability?.reasons).toContain("EVIDENCE_EXPIRED");
    expect(evaluate(expired).proposedOmissions).toEqual([]);
    expand({ ...expired, current: { ...expired.current, asOf: "2026-10-03T23:59:30.000Z" } }, "NOT_PROVEN_APPLICABILITY");
  });
  it("unknown current dependencies/HEAD/inventory and stale boundary assessment expand", () => {
    const input = fixture();
    const headless = { ...input.current }; delete headless.head;
    const pathless = { ...input.current }; delete pathless.changedPaths;
    expand({ ...input, current: headless }, "NOT_PROVEN_APPLICABILITY");
    expand({ ...input, current: pathless }, "UNKNOWN_DEPENDENCY");
    expand({ ...input, boundaryAssessment: { ...input.boundaryAssessment, coverage: "NOT_PROVEN" } }, "UNKNOWN_DEPENDENCY");
    expand({ ...input, boundaryAssessment: { ...input.boundaryAssessment, assessedChangedPaths: [] } }, "UNKNOWN_DEPENDENCY");
  });
  it("path matching stays exact: rename/deletion old path is affected, src/a.tsx is not src/a.ts", () => {
    for (const changedPaths of [["src/a.ts"], ["src/a.ts", "src/renamed.ts"], ["src/a.tsx"]]) {
      const input = fixture();
      const result = evaluate({ ...input, current: { ...input.current, changedPaths }, boundaryAssessment: { ...input.boundaryAssessment, assessedChangedPaths: changedPaths } });
      expect(result.obligations[0].disposition).toBe(changedPaths.includes("src/a.ts") ? "REQUIRED" : "REUSABLE");
    }
  });
  it("directory-prefix and case-fold ambiguities expand instead of inferring dependency edges", () => {
    for (const sourcePaths of [["src"], ["SRC"], ["SRC/B.TS/nested"], ["src/b.ts/nested"], ["src/B.ts"]]) {
      expand(change(fixture(), "evidence", 0, { dependencies: { ...fixture().evidence[0].dependencies, sourcePaths } }), "UNKNOWN_DEPENDENCY");
    }
  });
  for (const badPath of ["../src/a.ts", "/src/a.ts", "src\\a.ts", "src//a.ts", "src/./a.ts", " src/a.ts", "src/a.ts ", "src/e\u0301.ts", "src/\u0000a.ts"]) {
    it(`invalid inventory path ${JSON.stringify(badPath)} is unknown dependency`, () => {
      expand({ ...fixture(), current: { ...fixture().current, changedPaths: [badPath] } }, "UNKNOWN_DEPENDENCY");
    });
  }
  for (const [field, value] of Object.entries({ goalId: "wrong-goal", repositoryId: "wrong-repo", executionRunId: "wrong-run", authorityRevision: 4, observedAt: "2026-10-03T00:00:00.000Z" })) {
    it(`wrong ${field} cannot reuse a projection`, () => {
      expand({ ...fixture(), context: { ...fixture().context, [field]: value } }, "CONTEXT_MISMATCH");
    });
  }
  it("rejects accessors without executing them, cycles, sparse arrays and overflow", () => {
    let reads = 0;
    const accessor = Object.defineProperty(fixture(), "evidence", { get: () => { reads += 1; throw new Error("untrusted"); } });
    expect(evaluate(accessor).disposition).toBe("EXPAND_SCOPE");
    expect(reads).toBe(0);
    const cycle = fixture() as unknown as Record<string, unknown>; cycle.cycle = cycle;
    for (const input of [cycle, { ...fixture(), evidence: new Array(2) }, { ...fixture(), obligations: Array(2049).fill(fixture().obligations[0]) }]) {
      expect(evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", input, fixture().context).proposedOmissions).toEqual([]);
    }
  });
  it("public expansion detaches safe inputs and treats malformed accessors as unknown", () => {
    const input = fixture();
    const result = expandImpactScopedVerificationShadowV1(input.context, ["UNKNOWN_DEPENDENCY"]);
    (input.context.normalVerifierLaneIds as string[]).push("late-lane");
    expect(result.normalVerifierLaneIds).toEqual(["verifier:a", "verifier:b"]);
    const bad = Object.defineProperty({}, "normalVerifierLaneIds", { get: () => { throw new Error("getter"); } });
    expect(expandImpactScopedVerificationShadowV1(bad as unknown as typeof input.context, []).reasonCodes).toEqual(["INPUT_INVALID"]);
  });
  for (const mode of ["DISABLED", "ACTIVE", "ENFORCE"]) {
    it(`${mode} has no execution or reduction authority`, () => {
      const result = evaluateImpactScopedDeltaVerificationShadowV1(mode, fixture(), fixture().context);
      expect(result.mode).toBe("DISABLED"); expect(result.disposition).toBe("DISABLED");
      expect(result.verificationReductionActive).toBe(false); expect(result.executionControl).toBe("NONE");
    });
  }
});
