import {
  parseProvenDonorProfileV1,
  projectProvenDonorTargetSemanticCandidateIdentitiesV1,
  type ProvenDonorProfileV1,
  type ProvenDonorEvidenceRefV1,
  type ProvenDonorDispositionV1,
  type DonorSemanticKindV1,
} from "@planloop/shared-contracts";

export interface ProvenDonorCapabilityProvenanceProjectionV1 {
  capabilityId: string;
  statement: string;
  disposition: ProvenDonorDispositionV1;
  targetCapabilityId: string | null;
  donorOwnerId: string;
  targetOwnerId: string | null;
  adaptationSummary: string | null;
  evidenceRefs: readonly ProvenDonorEvidenceRefV1[];
}

export interface ProvenDonorTargetSemanticCandidateV1 {
  candidateId: string;
  donorSemanticId: string;
  statement: string;
  semanticKind: DonorSemanticKindV1;
  capabilityId: string;
  targetCapabilityId: string;
  targetOwnerId: string;
  admission: "ENGINEERING_INTENT_V2_REVIEW_REQUIRED";
  provenanceRole: "CAPABILITY_PROVENANCE_ONLY";
  targetClosureEvidence: false;
  evidenceRefs: readonly ProvenDonorEvidenceRefV1[];
}

export interface ProvenDonorAccelerationProjectionV1 {
  profileDigest: string;
  donorSourceIdentity: ProvenDonorProfileV1["donorSourceIdentity"];
  capabilities: readonly ProvenDonorCapabilityProvenanceProjectionV1[];
  targetSemanticCandidates: readonly ProvenDonorTargetSemanticCandidateV1[];
}

/** Projects donor provenance into candidates only; it grants no target authority. */
export function projectProvenDonorAccelerationV1(input: unknown): ProvenDonorAccelerationProjectionV1 {
  const profile = parseProvenDonorProfileV1(input);
  const candidateIdentitySet = projectProvenDonorTargetSemanticCandidateIdentitiesV1(profile);
  const candidateIds = new Set(candidateIdentitySet.candidateIds);
  const ownershipByCapability = new Map(profile.ownershipMappings.map(mapping => [mapping.capabilityId, mapping]));
  const deltaByCapability = new Map(profile.adaptationDeltas.map(delta => [delta.capabilityId, delta]));
  const capabilityById = new Map(profile.capabilities.map(capability => [capability.capabilityId, capability]));

  const capabilities = profile.capabilities.map(capability => {
    const ownership = ownershipByCapability.get(capability.capabilityId)!;
    return {
      capabilityId: capability.capabilityId,
      statement: capability.statement,
      disposition: capability.disposition,
      targetCapabilityId: capability.targetCapabilityId,
      donorOwnerId: ownership.donorOwnerId,
      targetOwnerId: ownership.targetOwnerId,
      adaptationSummary: deltaByCapability.get(capability.capabilityId)?.summary ?? null,
      evidenceRefs: capability.evidenceRefs,
    };
  });

  const targetSemanticCandidates = profile.semanticProvenance.flatMap(semantic => {
    const capability = capabilityById.get(semantic.capabilityId)!;
    const ownership = ownershipByCapability.get(semantic.capabilityId)!;
    const candidateId = `donor:${profile.donorSourceIdentity.repositoryId}@${profile.donorSourceIdentity.revision}:${semantic.semanticId}`;
    if (!candidateIds.has(candidateId) || capability.disposition === "REJECT" || !capability.targetCapabilityId || !ownership.targetOwnerId) return [];
    return [{
      candidateId,
      donorSemanticId: semantic.semanticId,
      statement: semantic.statement,
      semanticKind: semantic.semanticKind,
      capabilityId: capability.capabilityId,
      targetCapabilityId: capability.targetCapabilityId,
      targetOwnerId: ownership.targetOwnerId,
      admission: "ENGINEERING_INTENT_V2_REVIEW_REQUIRED" as const,
      provenanceRole: "CAPABILITY_PROVENANCE_ONLY" as const,
      targetClosureEvidence: false as const,
      evidenceRefs: semantic.evidenceRefs,
    }];
  }).sort((left, right) => left.candidateId < right.candidateId ? -1 : left.candidateId > right.candidateId ? 1 : 0);

  return {
    profileDigest: profile.profileDigest,
    donorSourceIdentity: profile.donorSourceIdentity,
    capabilities,
    targetSemanticCandidates,
  };
}
