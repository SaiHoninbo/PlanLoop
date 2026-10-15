import test from "node:test";
import assert from "node:assert/strict";
import {
  createProvenDonorProfileV1,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  parseEngineeringIntent,
  parseEngineeringIntentV2,
  type EngineeringIntentProvenDonorAdmissionV1,
} from "@planloop/shared-contracts";
import { CODEX_USAGE_STATUS_DONOR_CORE_V1 } from "../../../packages/shared-contracts/tests/fixtures/codexUsageStatusProvenDonorProfileV1.js";
import { projectProvenDonorAccelerationV1 } from "../src/orchestrator/provenDonorAccelerationProjectionV1.js";
import { buildProvenDonorEngineeringIntentV2AdmissionRevisionV1 } from "../src/orchestrator/provenDonorEngineeringIntentAdmissionV1.js";

const profile = createProvenDonorProfileV1(CODEX_USAGE_STATUS_DONOR_CORE_V1);
const candidates = projectProvenDonorAccelerationV1(profile).targetSemanticCandidates;
const previousIntent = parseEngineeringIntent({
  kind: "planloop.engineering-intent",
  version: 1,
  intentId: "intent-donor-admission-1",
  state: "INTENT_DRAFT",
  originalHumanIntentReference: "human-donor-admission-1",
  problem: "The PM needs to review donor-derived semantic candidates.",
  desiredOutcome: "Only explicitly accepted target semantics enter the Intent.",
  currentReality: "Donor projections are provenance-only.",
  targetCapability: "An explicit target-side admission revision.",
  engineeringDelta: "Apply typed ACCEPT/REJECT decisions through the existing Intent revision path.",
  nonGoals: ["execution", "donor evidence reuse"],
  acceptance: [{ criterionId: "criterion-1", description: "Admission stays explicit.", required: true, verification: { verifierId: "planloop.verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
  assumptions: [],
  unresolvedMaterialDecisions: [],
  engineeringQuestions: [],
  revisionIdentity: { revisionId: "revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
});
const revisionDraft = parseEngineeringIntentV2({
  ...previousIntent,
  version: 2,
  state: "INTENT_READY",
  revisionIdentity: { revisionId: "revision-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
  semanticRequirements: [{ semanticId: "existing.target.note", statement: "Existing target-side content remains unchanged.", semanticClass: "ASSUMPTION", closureBlocking: false }],
});

function makeDecisions(): EngineeringIntentProvenDonorAdmissionV1[] {
  assert.equal(candidates.length, 2, "fixture is expected to project two target semantic candidates");
  const [accepted, rejected] = candidates;
  assert.ok(accepted && rejected);
  return [
    {
      candidateId: accepted.candidateId,
      profileDigest: profile.profileDigest,
      decision: "ACCEPT",
      targetSemanticId: "target.hud.focus-visibility",
      finalStatement: "PlanLoop explicitly requires its own accepted focus visibility rule.",
      semanticClass: "INVARIANT",
      closureBlocking: true,
    },
    {
      candidateId: rejected.candidateId,
      profileDigest: profile.profileDigest,
      decision: "REJECT",
    },
  ];
}

test("explicit target-side admission materializes only accepted semantics and preserves donor provenance", () => {
  const decisions = makeDecisions();
  const acceptedDecision = decisions.find((decision) => decision.decision === "ACCEPT");
  assert.ok(acceptedDecision && acceptedDecision.decision === "ACCEPT");
  const result = buildProvenDonorEngineeringIntentV2AdmissionRevisionV1({
    previousIntent,
    revisionDraft,
    provenDonorAdmission: { profile, decisions },
  });
  assert.deepEqual(result.semanticRequirements.map(item => item.semanticId), ["existing.target.note", "target.hud.focus-visibility"]);
  const acceptedRequirement = result.semanticRequirements.find(item => item.semanticId === "target.hud.focus-visibility");
  assert.equal(acceptedRequirement?.statement, "PlanLoop explicitly requires its own accepted focus visibility rule.");
  assert.equal(acceptedRequirement?.semanticClass, acceptedDecision.semanticClass);
  assert.equal(acceptedRequirement?.closureBlocking, acceptedDecision.closureBlocking);
  assert.notEqual(String(acceptedRequirement?.semanticClass), String(candidates[0]?.semanticKind));
  assert.equal(result.semanticRequirements.some(item => candidates.some(candidate => item.statement === candidate.statement)), false);
  assert.deepEqual(result.provenDonorAdmissions?.map(item => item.decision), ["ACCEPT", "REJECT"]);
  assert.equal(result.provenDonorAdmissions?.every(item => item.profileDigest === profile.profileDigest), true);
  assert.equal(JSON.stringify(result).includes("evidenceRefs"), false);
  assert.equal(JSON.stringify(result).includes(candidates[1]?.statement ?? "missing"), false);

  const reordered = buildProvenDonorEngineeringIntentV2AdmissionRevisionV1({
    previousIntent,
    revisionDraft,
    provenDonorAdmission: { profile, decisions: [...decisions].reverse() },
  });
  assert.equal(engineeringIntentDigest(result), engineeringIntentDigest(reordered));

  const goalContract = engineeringIntentToGoalContractPayloadV2(result);
  assert.ok(goalContract.invariants.includes("PlanLoop explicitly requires its own accepted focus visibility rule."));
  assert.equal(goalContract.invariants.some(statement => candidates.some(candidate => candidate.statement === statement)), false);
  assert.equal(JSON.stringify(goalContract).includes(profile.profileDigest), false);
  assert.equal(JSON.stringify(goalContract).includes("provenDonorAdmissions"), false);
});

test("admission fails closed for missing, duplicate, unknown, stale, or semantically incomplete decisions", () => {
  const [accepted, rejected] = makeDecisions();
  assert.ok(accepted && rejected);
  const apply = (decisions: unknown, profileValue: unknown = profile) => buildProvenDonorEngineeringIntentV2AdmissionRevisionV1({
    previousIntent, revisionDraft, provenDonorAdmission: { profile: profileValue, decisions: decisions as readonly unknown[] },
  });
  assert.throws(() => apply([accepted]), /requires an explicit ACCEPT or REJECT/i);
  assert.throws(() => apply([accepted, accepted]), /duplicate candidate/i);
  assert.throws(() => apply([{ ...accepted, candidateId: "donor:OtherRepo@74ec461e69769da1d235b5d4e94cede7d74f8050:OTHER" }, rejected]), /unknown target semantic candidate/i);
  assert.throws(() => apply([{ ...accepted, profileDigest: "0".repeat(64) }, rejected]), /stale or different donor profile/i);
  assert.throws(() => apply([{ ...accepted, finalStatement: undefined }, rejected]), /finalStatement is invalid/i);
  assert.throws(() => apply([{ ...rejected, targetSemanticId: "must-not-be-present" }, accepted]), /unexpected shape/i);
  assert.throws(() => apply([{ ...accepted, targetSemanticId: "existing.target.note" }, rejected]), /already used/i);
  assert.throws(() => apply([{ ...accepted, targetSemanticId: "bad target id" }, rejected]), /targetSemanticId is invalid/i);
  assert.throws(() => buildProvenDonorEngineeringIntentV2AdmissionRevisionV1({
    previousIntent,
    revisionDraft: parseEngineeringIntentV2({ ...revisionDraft, revisionIdentity: { revisionId: "revision-4", revisionNumber: 4, reason: "PM_INTENT_RESOLUTION_ERROR" } }),
    provenDonorAdmission: { profile, decisions: [accepted, rejected] },
  }), /revisionNumber must increment/i);
});

test("profile changes are pinned by their own candidate IDs and digest", () => {
  const otherProfile = createProvenDonorProfileV1({
    ...CODEX_USAGE_STATUS_DONOR_CORE_V1,
    donorSourceIdentity: { ...CODEX_USAGE_STATUS_DONOR_CORE_V1.donorSourceIdentity, displayName: "CodexUsageStatus pinned alternate" },
  });
  assert.notEqual(otherProfile.profileDigest, profile.profileDigest);
  const decisions = makeDecisions();
  assert.throws(() => buildProvenDonorEngineeringIntentV2AdmissionRevisionV1({
    previousIntent, revisionDraft, provenDonorAdmission: { profile: otherProfile, decisions },
  }), /unknown target semantic candidate|stale or different donor profile/i);
});
