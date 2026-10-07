import { randomUUID } from "node:crypto";
import { parseEvidenceItem, type EvidenceItem, type InformationAccessEvaluationV1, type SourceRecordV1 } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

/**
 * Build the existing goal-scoped EvidenceItem projection for one already
 * authorized source fact. This does not persist evidence; callers pass the
 * result to the existing goal evidence service only when a Goal adopts it.
 */
export function projectAuthorizedSourceFactToGoalEvidenceItemV1(input: {
  readonly goalId: string;
  readonly record: SourceRecordV1;
  readonly evaluation: InformationAccessEvaluationV1;
  readonly sourceFactCapabilityId: string;
}): EvidenceItem {
  const { goalId, record, evaluation, sourceFactCapabilityId } = input;
  if (!goalId || !evaluation.allowed || !evaluation.authorizationScope) {
    throw new CloudDomainError("SOURCE_EVIDENCE_ADOPTION_NOT_AUTHORIZED", "an authorized source fact and Goal scope are required", 403);
  }
  const fact = evaluation.facts.find(item => item.sourceFactCapabilityId === sourceFactCapabilityId);
  const lineage = evaluation.lineage.find(item => item.sourceFactCapabilityId === sourceFactCapabilityId);
  const capability = record.factCapabilities.find(item => item.sourceFactCapabilityId === sourceFactCapabilityId);
  if (
    !fact
    || !lineage
    || !capability
    || evaluation.authorizationScope.workspaceId !== record.binding.workspaceId
    || evaluation.authorizationScope.membershipId !== record.binding.membershipId
    || lineage.realitySourceId !== record.realitySource.realitySourceId
    || lineage.resourceId !== record.resource.resourceId
    || lineage.observationId !== record.observation.observationId
    || lineage.evidenceId !== record.observation.evidence.id
    || lineage.evidenceDigest !== record.observation.evidence.payloadDigest.toLowerCase()
    || fact.factType !== capability.factType
    || fact.informationClass !== capability.informationClass
    || fact.derivationAllowed !== capability.derivationAllowed
  ) {
    throw new CloudDomainError("SOURCE_EVIDENCE_ADOPTION_STALE", "authorized source lineage no longer matches the accepted observation", 409);
  }

  const observedAtMs = Date.parse(fact.observedAt);
  if (!Number.isFinite(observedAtMs) || record.policy.maxObservationAgeMs < 1) {
    throw new CloudDomainError("SOURCE_EVIDENCE_ADOPTION_INVALID", "source freshness contract is invalid", 409);
  }
  return parseEvidenceItem({
    id: randomUUID(),
    goalId,
    evidenceClass: capability.evidenceClass,
    payloadDigest: fact.evidenceDigest,
    observedAt: fact.observedAt,
    freshnessExpiresAt: new Date(observedAtMs + record.policy.maxObservationAgeMs).toISOString(),
    provenance: {
      kind: "ACCEPTED_SOURCE_OBSERVATION_V1",
      provider: record.connection.provider,
      connectionId: record.connection.connectionId,
      realitySourceId: lineage.realitySourceId,
      resourceId: lineage.resourceId,
      observationId: lineage.observationId,
      sourceFactCapabilityId: lineage.sourceFactCapabilityId,
      factType: lineage.factType,
      informationPolicyId: record.informationPolicy.informationPolicyId,
      sourcePolicyId: record.policy.policyId,
    },
    scope: {
      workspaceId: record.binding.workspaceId,
      realitySourceId: lineage.realitySourceId,
      resourceId: lineage.resourceId,
      sourceFactCapabilityId: lineage.sourceFactCapabilityId,
      informationClass: fact.informationClass,
      allowedPurposes: fact.allowedPurposes,
      derivationAllowed: fact.derivationAllowed,
    },
    sourceRef: record.observation.evidence.sourceRef,
    artifactRefs: [],
  });
}
