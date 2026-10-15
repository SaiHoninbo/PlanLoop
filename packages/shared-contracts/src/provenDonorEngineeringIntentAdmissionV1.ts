import { canonicalJson } from "./goalBinding.js";
import {
  ENGINEERING_INTENT_SEMANTIC_CLASSES_V2,
  engineeringIntentDigest,
  parseEngineeringIntentByVersion,
  parseEngineeringIntentV2,
  validateEngineeringIntentRevision,
  type EngineeringIntentPayload,
  type EngineeringIntentProvenDonorAdmissionV1,
  type EngineeringIntentSemanticClassV2,
  type EngineeringIntentSemanticRequirementV2,
  type EngineeringIntentV2,
} from "./engineeringIntent.js";
import { parseProvenDonorProfileV1, type ProvenDonorProfileV1 } from "./provenDonorProfileV1.js";

const ACCEPT_KEYS = ["candidateId", "profileDigest", "decision", "targetSemanticId", "finalStatement", "semanticClass", "closureBlocking"] as const;
const REJECT_KEYS = ["candidateId", "profileDigest", "decision"] as const;
const SHA256 = /^[a-f0-9]{64}$/u;
const CANDIDATE_ID = /^donor:[A-Za-z][A-Za-z0-9_.:-]{0,127}@[a-f0-9]{40}:[A-Za-z][A-Za-z0-9_.:-]{0,127}$/u;
type RecordValue = Record<string, unknown>;

export interface ProvenDonorEngineeringIntentAdmissionRequestV1 {
  readonly profile: unknown;
  readonly decisions: readonly unknown[];
}

export interface ProvenDonorTargetSemanticCandidateIdentitySetV1 {
  readonly profileDigest: string;
  readonly candidateIds: readonly string[];
}

function record(value: unknown, name: string): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as RecordValue;
}

function exactKeys(value: RecordValue, expected: readonly string[], name: string): void {
  const actual = Object.keys(value).sort();
  const allowed = [...expected].sort();
  if (actual.length !== allowed.length || actual.some((key, index) => key !== allowed[index])) {
    throw new Error(`${name} has an unexpected shape`);
  }
}

function requiredText(value: unknown, name: string, maxLength = 8_192): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()
    || value.length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${name} is invalid`);
  }
  return value;
}

function parseAdmissionDecision(value: unknown, index: number): EngineeringIntentProvenDonorAdmissionV1 {
  const name = `decisions[${index}]`;
  const root = record(value, name);
  if (root.decision !== "ACCEPT" && root.decision !== "REJECT") throw new Error(`${name}.decision must be ACCEPT or REJECT`);
  exactKeys(root, root.decision === "ACCEPT" ? ACCEPT_KEYS : REJECT_KEYS, name);
  const candidateId = requiredText(root.candidateId, `${name}.candidateId`, 512);
  if (!CANDIDATE_ID.test(candidateId)) throw new Error(`${name}.candidateId is invalid`);
  const profileDigest = requiredText(root.profileDigest, `${name}.profileDigest`, 64);
  if (!SHA256.test(profileDigest)) throw new Error(`${name}.profileDigest is invalid`);
  if (root.decision === "REJECT") return { candidateId, profileDigest, decision: "REJECT" };
  if (typeof root.semanticClass !== "string"
    || !(ENGINEERING_INTENT_SEMANTIC_CLASSES_V2 as readonly string[]).includes(root.semanticClass)) {
    throw new Error(`${name}.semanticClass is invalid`);
  }
  if (typeof root.closureBlocking !== "boolean") throw new Error(`${name}.closureBlocking must be boolean`);
  const targetSemanticId = requiredText(root.targetSemanticId, `${name}.targetSemanticId`, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(targetSemanticId)) throw new Error(`${name}.targetSemanticId is invalid`);
  return {
    candidateId,
    profileDigest,
    decision: "ACCEPT",
    targetSemanticId,
    finalStatement: requiredText(root.finalStatement, `${name}.finalStatement`),
    semanticClass: root.semanticClass as EngineeringIntentSemanticClassV2,
    closureBlocking: root.closureBlocking,
  };
}

function boundedList(value: unknown, name: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${name} must be a bounded array`);
  return value;
}

function donorCandidateId(profile: ProvenDonorProfileV1, semanticId: string): string {
  return `donor:${profile.donorSourceIdentity.repositoryId}@${profile.donorSourceIdentity.revision}:${semanticId}`;
}

/** Derives the complete candidate identity set from one parsed, digest-pinned profile. */
export function projectProvenDonorTargetSemanticCandidateIdentitiesV1(input: unknown): ProvenDonorTargetSemanticCandidateIdentitySetV1 {
  const profile = parseProvenDonorProfileV1(input);
  const ownershipByCapability = new Map(profile.ownershipMappings.map(mapping => [mapping.capabilityId, mapping]));
  const capabilityById = new Map(profile.capabilities.map(capability => [capability.capabilityId, capability]));
  const candidateIds = profile.semanticProvenance.flatMap(semantic => {
    const capability = capabilityById.get(semantic.capabilityId);
    const ownership = ownershipByCapability.get(semantic.capabilityId);
    if (!capability || !ownership || capability.disposition === "REJECT" || !capability.targetCapabilityId || !ownership.targetOwnerId) return [];
    return [donorCandidateId(profile, semantic.semanticId)];
  }).sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  return { profileDigest: profile.profileDigest, candidateIds };
}

function admissionsFor(intent: EngineeringIntentPayload): readonly EngineeringIntentProvenDonorAdmissionV1[] {
  return intent.version === 2 ? intent.provenDonorAdmissions ?? [] : [];
}

/**
 * Validates a complete target-side decision set and returns an additive V2
 * revision. Cloud calls this inside its existing revision transaction so a
 * client cannot persist forged or incomplete admission provenance directly.
 */
export function buildProvenDonorEngineeringIntentV2AdmissionRevisionV1(input: {
  previousIntent: unknown;
  revisionDraft: unknown;
  provenDonorAdmission: ProvenDonorEngineeringIntentAdmissionRequestV1;
}): EngineeringIntentV2 {
  const previous = parseEngineeringIntentByVersion(input.previousIntent);
  const draft = parseEngineeringIntentV2(input.revisionDraft);
  const profile = parseProvenDonorProfileV1(input.provenDonorAdmission.profile);
  const candidateIdentitySet = projectProvenDonorTargetSemanticCandidateIdentitiesV1(profile);
  const candidateIds = new Set(candidateIdentitySet.candidateIds);
  if (candidateIds.size === 0) throw new Error("donor profile has no target semantic candidates to admit");

  const previousAdmissions = admissionsFor(previous);
  const draftAdmissions = draft.provenDonorAdmissions ?? [];
  if (canonicalJson([...draftAdmissions]) !== canonicalJson([...previousAdmissions])) {
    throw new Error("revision draft must preserve the prior donor admission history unchanged");
  }
  const priorByCandidateId = new Map(previousAdmissions.map(admission => [admission.candidateId, admission]));
  for (const admission of previousAdmissions) {
    if (candidateIds.has(admission.candidateId) && admission.profileDigest !== profile.profileDigest) {
      throw new Error(`candidate ${admission.candidateId} was already decided under a different donor profile digest`);
    }
  }
  const pendingCandidateIds = [...candidateIds].filter(candidateId => !priorByCandidateId.has(candidateId));
  if (pendingCandidateIds.length === 0) throw new Error("donor profile candidates were already explicitly decided for this EngineeringIntent");

  const decisions = boundedList(input.provenDonorAdmission.decisions, "decisions", 256).map(parseAdmissionDecision);
  const decisionByCandidateId = new Map<string, EngineeringIntentProvenDonorAdmissionV1>();
  for (const decision of decisions) {
    if (decision.profileDigest !== profile.profileDigest) throw new Error(`admission decision ${decision.candidateId} is bound to a stale or different donor profile`);
    if (!pendingCandidateIds.includes(decision.candidateId)) throw new Error(`admission decision references an unknown target semantic candidate or a candidate already decided ${decision.candidateId}`);
    if (decisionByCandidateId.has(decision.candidateId)) throw new Error(`admission decisions contain duplicate candidate ${decision.candidateId}`);
    decisionByCandidateId.set(decision.candidateId, decision);
  }
  if (decisionByCandidateId.size !== pendingCandidateIds.length) {
    const missing = pendingCandidateIds.filter(candidateId => !decisionByCandidateId.has(candidateId));
    throw new Error(`every pending target semantic candidate requires an explicit ACCEPT or REJECT decision; missing ${missing.join(", ")}`);
  }

  const existingSemanticIds = new Set(draft.semanticRequirements.map(requirement => requirement.semanticId));
  const acceptedSemanticIds = new Set<string>();
  const newRequirements: EngineeringIntentSemanticRequirementV2[] = [];
  for (const decision of decisionByCandidateId.values()) {
    if (decision.decision !== "ACCEPT") continue;
    if (existingSemanticIds.has(decision.targetSemanticId) || acceptedSemanticIds.has(decision.targetSemanticId)) {
      throw new Error(`accepted target semanticId ${decision.targetSemanticId} is already used`);
    }
    acceptedSemanticIds.add(decision.targetSemanticId);
    newRequirements.push({
      semanticId: decision.targetSemanticId,
      statement: decision.finalStatement,
      semanticClass: decision.semanticClass,
      closureBlocking: decision.closureBlocking,
    });
  }

  const revision = parseEngineeringIntentV2({
    ...draft,
    semanticRequirements: [...draft.semanticRequirements, ...newRequirements],
    provenDonorAdmissions: [...previousAdmissions, ...decisionByCandidateId.values()],
  });
  validateEngineeringIntentRevision(previous, revision);
  // Make the final canonical digest computation part of this boundary: Cloud
  // persists this value, while the request digest is only for the draft.
  engineeringIntentDigest(revision);
  return revision;
}
