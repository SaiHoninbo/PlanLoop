import {
  evaluateCapabilityPolicyV2,
  type CapabilityPolicyRequestV2,
  type ControlAuthoritySnapshotV2,
} from "./capabilityPolicy.js";
import type { EvidenceItem } from "./claimEvidence.js";

export const SOURCES_CONTRACT_VERSION_V1 = 1 as const;
export const SOURCE_PROVIDERS_V1 = ["GITHUB", "RAILWAY", "OPENAPI"] as const;
export const INFORMATION_CLASSES_V1 = ["PUBLIC", "WORKSPACE", "RESTRICTED"] as const;

export type SourceProviderV1 = typeof SOURCE_PROVIDERS_V1[number];
export type InformationClassV1 = typeof INFORMATION_CLASSES_V1[number];
export type SourceFactValueV1 = string | number | boolean | null;

/**
 * Seven provider-neutral source seams. They carry no actor, role, credential,
 * database, or provider-specific policy authority.
 */
export interface ConnectionV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly connectionId: string;
  readonly workspaceId: string;
  readonly provider: SourceProviderV1;
  /** Stable, non-secret provider identity. Credentials are held elsewhere. */
  readonly externalIdentity: string;
}

export interface ResourceV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly resourceId: string;
  readonly connectionId: string;
  readonly externalResourceId: string;
  readonly resourceKind: string;
  readonly displayName: string;
  readonly informationClass: InformationClassV1;
}

export interface RealitySourceV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly realitySourceId: string;
  readonly connectionId: string;
  readonly resourceId: string;
  /** Opaque reference to an existing authority record; this module does not own it. */
  readonly authorityReference: string;
}

export interface SourceFactCapabilityV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly sourceFactCapabilityId: string;
  readonly realitySourceId: string;
  readonly factType: string;
  readonly informationClass: InformationClassV1;
  readonly allowedPurposes: readonly string[];
  readonly evidenceClass: string;
  readonly derivationAllowed: boolean;
}

export interface BindingV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly bindingId: string;
  readonly workspaceId: string;
  readonly membershipId: string;
  readonly realitySourceId: string;
  readonly authorityReference: string;
  readonly authorityRevision: number;
}

export interface ObservationFactV1 {
  readonly sourceFactCapabilityId: string;
  readonly factType: string;
  readonly value: SourceFactValueV1;
}

export interface ObservationV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly observationId: string;
  readonly bindingId: string;
  readonly realitySourceId: string;
  readonly observedAt: string;
  /** A reference to the existing EvidenceItem contract, not a new evidence system. */
  readonly evidence: Pick<EvidenceItem, "id" | "payloadDigest" | "observedAt" | "sourceRef">;
  readonly facts: readonly ObservationFactV1[];
}

export interface PolicyV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly policyId: string;
  readonly workspaceId: string;
  readonly allowedProviders: readonly SourceProviderV1[];
  readonly allowedPurposes: readonly string[];
  readonly maxObservationAgeMs: number;
  readonly expiresAt: string;
}

export interface InformationPolicyV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly informationPolicyId: string;
  readonly workspaceId: string;
  readonly allowedClasses: readonly InformationClassV1[];
  readonly allowedPurposes: readonly string[];
  readonly derivationAllowed: boolean;
  readonly expiresAt: string;
}

export interface ExistingSourceAuthorizationV1 {
  /** Produced by the existing Cloud membership check. */
  readonly membershipId: string;
  readonly membershipAuthorized: boolean;
  /** Passed to the existing capability-policy evaluator at access time. */
  readonly capabilityRequest: CapabilityPolicyRequestV2;
  /** Snapshot scope/revision from the existing authority primitive. */
  readonly authoritySnapshot: ControlAuthoritySnapshotV2;
}

export interface SourceRecordV1 {
  readonly connection: ConnectionV1;
  readonly resource: ResourceV1;
  readonly realitySource: RealitySourceV1;
  readonly factCapabilities: readonly SourceFactCapabilityV1[];
  readonly binding: BindingV1;
  readonly observation: ObservationV1;
  readonly policy: PolicyV1;
  readonly informationPolicy: InformationPolicyV1;
}

export interface AuthorizedSourceFactV1 {
  readonly sourceFactCapabilityId: string;
  readonly factType: string;
  readonly value: SourceFactValueV1;
  readonly informationClass: InformationClassV1;
  readonly evidenceId: string;
  readonly evidenceDigest: string;
  readonly observedAt: string;
  readonly derivationAllowed: boolean;
  readonly allowedPurposes: readonly string[];
}

export interface EffectiveInformationLimitsV1 {
  readonly maximumInformationClass: InformationClassV1;
  readonly allowedPurposes: readonly string[];
  readonly derivationAllowed: boolean;
}

export interface InformationAccessEvaluationV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly allowed: boolean;
  /** Internal join keys used only to prevent cross-scope derivation. */
  readonly authorizationScope: null | {
    readonly workspaceId: string;
    readonly membershipId: string;
    readonly authorityRevision: number;
  };
  readonly purpose: string | null;
  /** Empty on denial; denied source identity and counts are intentionally absent. */
  readonly source: null | {
    readonly provider: SourceProviderV1;
    readonly realitySourceId: string;
    readonly resourceId: string;
    readonly displayName: string;
  };
  readonly facts: readonly AuthorizedSourceFactV1[];
  readonly visibleCapabilityCount: number;
  readonly effectiveInformationLimits: EffectiveInformationLimitsV1 | null;
  readonly lineage: readonly {
    readonly realitySourceId: string;
    readonly resourceId: string;
    readonly observationId: string;
    readonly evidenceId: string;
    readonly evidenceDigest: string;
    readonly sourceFactCapabilityId: string;
    readonly factType: string;
  }[];
}

const CLASS_RANK: Record<InformationClassV1, number> = {
  PUBLIC: 0,
  WORKSPACE: 1,
  RESTRICTED: 2,
};

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.trim() === value;
}

function hasClass(value: unknown): value is InformationClassV1 {
  return typeof value === "string" && (INFORMATION_CLASSES_V1 as readonly string[]).includes(value);
}

function deniedEvaluation(): InformationAccessEvaluationV1 {
  return {
    version: SOURCES_CONTRACT_VERSION_V1,
    allowed: false,
    authorizationScope: null,
    purpose: null,
    source: null,
    facts: [],
    visibleCapabilityCount: 0,
    effectiveInformationLimits: null,
    lineage: [],
  };
}

function isExistingAuthorizationAllowed(
  authorization: ExistingSourceAuthorizationV1,
  now: number,
): boolean {
  if (
    !authorization
    || !isText(authorization.membershipId)
    || authorization.membershipAuthorized !== true
    || !isText(authorization.capabilityRequest?.capabilityId)
    || !isText(authorization.authoritySnapshot?.workspaceId)
    || !Number.isInteger(authorization.authoritySnapshot?.authorityRevision)
    || authorization.authoritySnapshot.authorityRevision < 1
  ) return false;
  const decision = evaluateCapabilityPolicyV2(
    authorization.authoritySnapshot,
    authorization.capabilityRequest,
    now,
  );
  return decision.allowed && decision.capabilityId === authorization.capabilityRequest.capabilityId;
}

function intersect(values: readonly (readonly string[])[]): string[] {
  if (values.length === 0) return [];
  return [...new Set(values[0])].filter(value => values.every(list => list.includes(value))).sort();
}

function maxClass(values: readonly InformationClassV1[]): InformationClassV1 {
  return values.reduce((highest, value) => CLASS_RANK[value] > CLASS_RANK[highest] ? value : highest, "PUBLIC");
}

function isFresh(observedAt: string, maxAgeMs: number, now: number): boolean {
  const observedAtMs = Date.parse(observedAt);
  return Number.isFinite(observedAtMs)
    && observedAtMs <= now
    && now - observedAtMs <= maxAgeMs;
}

/**
 * Rejects mismatched joins before a consumer can project donor data. This
 * validates references only; it does not create or replace authority.
 */
export function assertSourceRecordV1(record: SourceRecordV1): void {
  if (!record || record.connection.version !== SOURCES_CONTRACT_VERSION_V1) throw new Error("SOURCE_RECORD_INVALID");
  if (
    !ID_PATTERN.test(record.connection.connectionId)
    || !ID_PATTERN.test(record.connection.workspaceId)
    || !isText(record.connection.externalIdentity)
    || !SOURCE_PROVIDERS_V1.includes(record.connection.provider)
  ) throw new Error("SOURCE_CONNECTION_INVALID");
  if (record.connection.externalIdentity.includes("://")) {
    try {
      const identity = new URL(record.connection.externalIdentity);
      if (
        !["https:", "railway:"].includes(identity.protocol)
        || identity.username
        || identity.password
        || identity.search
        || identity.hash
      ) throw new Error("SOURCE_CONNECTION_IDENTITY_INVALID");
    } catch {
      throw new Error("SOURCE_CONNECTION_IDENTITY_INVALID");
    }
  } else if (!ID_PATTERN.test(record.connection.externalIdentity)) {
    throw new Error("SOURCE_CONNECTION_IDENTITY_INVALID");
  }
  if (
    record.resource.version !== SOURCES_CONTRACT_VERSION_V1
    || !ID_PATTERN.test(record.resource.resourceId)
    || record.resource.connectionId !== record.connection.connectionId
    || !ID_PATTERN.test(record.resource.externalResourceId)
    || !isText(record.resource.resourceKind)
    || !isText(record.resource.displayName)
    || !hasClass(record.resource.informationClass)
  ) throw new Error("SOURCE_RESOURCE_INVALID");
  if (
    record.realitySource.version !== SOURCES_CONTRACT_VERSION_V1
    || !ID_PATTERN.test(record.realitySource.realitySourceId)
    || record.realitySource.connectionId !== record.connection.connectionId
    || record.realitySource.resourceId !== record.resource.resourceId
    || !ID_PATTERN.test(record.realitySource.authorityReference)
  ) throw new Error("REALITY_SOURCE_INVALID");
  if (
    record.binding.version !== SOURCES_CONTRACT_VERSION_V1
    || !ID_PATTERN.test(record.binding.bindingId)
    || record.binding.workspaceId !== record.connection.workspaceId
    || !ID_PATTERN.test(record.binding.membershipId)
    || record.binding.realitySourceId !== record.realitySource.realitySourceId
    || record.binding.authorityReference !== record.realitySource.authorityReference
    || !Number.isInteger(record.binding.authorityRevision)
    || record.binding.authorityRevision < 1
  ) throw new Error("SOURCE_BINDING_INVALID");
  if (
    record.observation.version !== SOURCES_CONTRACT_VERSION_V1
    || !ID_PATTERN.test(record.observation.observationId)
    || record.observation.bindingId !== record.binding.bindingId
    || record.observation.realitySourceId !== record.realitySource.realitySourceId
    || !Number.isFinite(Date.parse(record.observation.observedAt))
    || !ID_PATTERN.test(record.observation.evidence.id)
    || !SHA256_PATTERN.test(record.observation.evidence.payloadDigest)
    || record.observation.evidence.sourceRef !== record.realitySource.realitySourceId
    || record.observation.evidence.observedAt !== record.observation.observedAt
    || !Array.isArray(record.observation.facts)
  ) throw new Error("SOURCE_OBSERVATION_INVALID");
  if (
    record.policy.version !== SOURCES_CONTRACT_VERSION_V1
    || !ID_PATTERN.test(record.policy.policyId)
    || record.policy.workspaceId !== record.connection.workspaceId
    || !Number.isSafeInteger(record.policy.maxObservationAgeMs)
    || record.policy.maxObservationAgeMs < 0
    || !Number.isFinite(Date.parse(record.policy.expiresAt))
    || !Array.isArray(record.policy.allowedProviders)
    || !Array.isArray(record.policy.allowedPurposes)
  ) throw new Error("SOURCE_POLICY_INVALID");
  if (
    record.informationPolicy.version !== SOURCES_CONTRACT_VERSION_V1
    || !ID_PATTERN.test(record.informationPolicy.informationPolicyId)
    || record.informationPolicy.workspaceId !== record.connection.workspaceId
    || !Number.isFinite(Date.parse(record.informationPolicy.expiresAt))
    || !Array.isArray(record.informationPolicy.allowedClasses)
    || record.informationPolicy.allowedClasses.some(value => !hasClass(value))
    || !Array.isArray(record.informationPolicy.allowedPurposes)
  ) throw new Error("INFORMATION_POLICY_INVALID");
  const capabilityIds = new Set<string>();
  for (const capability of record.factCapabilities) {
    if (
      capability.version !== SOURCES_CONTRACT_VERSION_V1
      || !ID_PATTERN.test(capability.sourceFactCapabilityId)
      || capability.realitySourceId !== record.realitySource.realitySourceId
      || !isText(capability.factType)
      || !hasClass(capability.informationClass)
      || !isText(capability.evidenceClass)
      || !Array.isArray(capability.allowedPurposes)
      || capability.allowedPurposes.some(value => !isText(value))
      || typeof capability.derivationAllowed !== "boolean"
      || capabilityIds.has(capability.sourceFactCapabilityId)
    ) throw new Error("SOURCE_FACT_CAPABILITY_INVALID");
    capabilityIds.add(capability.sourceFactCapabilityId);
  }
  for (const fact of record.observation.facts) {
    const capability = record.factCapabilities.find(item => item.sourceFactCapabilityId === fact.sourceFactCapabilityId);
    if (!capability || capability.factType !== fact.factType) throw new Error("SOURCE_FACT_CAPABILITY_BINDING_INVALID");
    if (
      fact.value !== null
      && typeof fact.value !== "string"
      && typeof fact.value !== "number"
      && typeof fact.value !== "boolean"
    ) throw new Error("SOURCE_FACT_VALUE_INVALID");
    if (typeof fact.value === "number" && !Number.isFinite(fact.value)) throw new Error("SOURCE_FACT_VALUE_INVALID");
  }
}

/**
 * Stateless information filtering. Membership, capability, and authority
 * decisions are supplied by existing Cloud primitives; no actor or role is
 * stored here and this evaluator grants no authorization.
 */
export function evaluateInformationAccessV1(input: {
  readonly authorization: ExistingSourceAuthorizationV1;
  readonly record: SourceRecordV1;
  readonly purpose: string;
  readonly now?: number;
}): InformationAccessEvaluationV1 {
  const { authorization, record, purpose } = input;
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now) || !isExistingAuthorizationAllowed(authorization, now)) return deniedEvaluation();
  try {
    assertSourceRecordV1(record);
  } catch {
    return deniedEvaluation();
  }
  if (
    !isText(purpose)
    || authorization.authoritySnapshot.workspaceId !== record.binding.workspaceId
    || authorization.authoritySnapshot.authorityRevision !== record.binding.authorityRevision
    || authorization.membershipId !== record.binding.membershipId
    || record.policy.workspaceId !== authorization.authoritySnapshot.workspaceId
    || record.informationPolicy.workspaceId !== authorization.authoritySnapshot.workspaceId
    || Date.parse(record.policy.expiresAt) <= now
    || Date.parse(record.informationPolicy.expiresAt) <= now
    || !record.policy.allowedProviders.includes(record.connection.provider)
    || !record.policy.allowedPurposes.includes(purpose)
    || !record.informationPolicy.allowedPurposes.includes(purpose)
    || !record.informationPolicy.allowedClasses.includes(record.resource.informationClass)
    || !isFresh(record.observation.observedAt, record.policy.maxObservationAgeMs, now)
  ) return deniedEvaluation();

  const visibleCapabilities = record.factCapabilities.filter(capability =>
    record.informationPolicy.allowedClasses.includes(capability.informationClass)
    && record.policy.allowedPurposes.includes(purpose)
    && record.informationPolicy.allowedPurposes.includes(purpose)
    && capability.allowedPurposes.includes(purpose),
  );
  const visibleCapabilityIds = new Set(visibleCapabilities.map(capability => capability.sourceFactCapabilityId));
  const facts = record.observation.facts.flatMap(fact => {
    if (!visibleCapabilityIds.has(fact.sourceFactCapabilityId)) return [];
    const capability = visibleCapabilities.find(item => item.sourceFactCapabilityId === fact.sourceFactCapabilityId);
    if (!capability) return [];
    return [{
      sourceFactCapabilityId: capability.sourceFactCapabilityId,
      factType: capability.factType,
      value: fact.value,
      informationClass: capability.informationClass,
      evidenceId: record.observation.evidence.id,
      evidenceDigest: record.observation.evidence.payloadDigest.toLowerCase(),
      observedAt: record.observation.observedAt,
      derivationAllowed: capability.derivationAllowed,
      allowedPurposes: capability.allowedPurposes,
    }];
  });
  if (facts.length === 0) return deniedEvaluation();

  const effectiveInformationLimits: EffectiveInformationLimitsV1 = {
    maximumInformationClass: maxClass([
      record.resource.informationClass,
      ...facts.map(fact => fact.informationClass),
    ]),
    allowedPurposes: intersect([
      record.policy.allowedPurposes,
      record.informationPolicy.allowedPurposes,
      ...facts.map(fact => fact.allowedPurposes),
    ]),
    derivationAllowed: record.informationPolicy.derivationAllowed && facts.every(fact => fact.derivationAllowed),
  };
  return {
    version: SOURCES_CONTRACT_VERSION_V1,
    allowed: true,
    authorizationScope: {
      workspaceId: record.binding.workspaceId,
      membershipId: record.binding.membershipId,
      authorityRevision: record.binding.authorityRevision,
    },
    purpose,
    source: {
      provider: record.connection.provider,
      realitySourceId: record.realitySource.realitySourceId,
      resourceId: record.resource.resourceId,
      displayName: record.resource.displayName,
    },
    facts,
    visibleCapabilityCount: visibleCapabilities.length,
    effectiveInformationLimits,
    lineage: facts.map(fact => ({
      realitySourceId: record.realitySource.realitySourceId,
      resourceId: record.resource.resourceId,
      observationId: record.observation.observationId,
      evidenceId: fact.evidenceId,
      evidenceDigest: fact.evidenceDigest,
      sourceFactCapabilityId: fact.sourceFactCapabilityId,
      factType: fact.factType,
    })),
  };
}

export type SourceProjectionSurfaceV1 = "CLOUD_ADMIN" | "WEB_PM";

export interface AuthorizedSourceProjectionV1 {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly surface: SourceProjectionSurfaceV1;
  readonly sources: readonly {
    readonly provider: SourceProviderV1;
    readonly realitySourceId: string;
    readonly resourceId: string;
    readonly displayName: string;
    readonly facts: readonly AuthorizedSourceFactV1[];
    readonly relevance: number;
  }[];
  readonly summary: {
    readonly visibleSourceCount: number;
    readonly visibleFactCount: number;
    readonly visibleCapabilityCount: number;
    readonly coverage: number | null;
  };
}

function relevanceScore(query: string, displayName: string, facts: readonly AuthorizedSourceFactV1[]): number {
  const terms = [...new Set(query.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
  if (terms.length === 0) return 0;
  const visibleText = [
    displayName,
    ...facts.flatMap(fact => [fact.factType, String(fact.value)]),
  ].join(" ").normalize("NFKC").toLowerCase();
  return terms.filter(term => visibleText.includes(term)).length / terms.length;
}

/** Both product surfaces use this same post-authorization projection. */
export function projectAuthorizedSourcesV1(input: {
  readonly surface: SourceProjectionSurfaceV1;
  readonly authorization: ExistingSourceAuthorizationV1;
  readonly records: readonly SourceRecordV1[];
  readonly purpose: string;
  readonly query?: string;
  readonly now?: number;
}): AuthorizedSourceProjectionV1 {
  const sources: AuthorizedSourceProjectionV1["sources"][number][] = [];
  let visibleCapabilityCount = 0;
  for (const record of input.records) {
    const evaluation = evaluateInformationAccessV1({
      authorization: input.authorization,
      record,
      purpose: input.purpose,
      now: input.now,
    });
    if (!evaluation.allowed || !evaluation.source) continue;
    visibleCapabilityCount += evaluation.visibleCapabilityCount;
    sources.push({
      ...evaluation.source,
      facts: evaluation.facts,
      relevance: relevanceScore(input.query ?? "", evaluation.source.displayName, evaluation.facts),
    });
  }
  const visibleFactCount = sources.reduce((count, source) => count + source.facts.length, 0);
  return {
    version: SOURCES_CONTRACT_VERSION_V1,
    surface: input.surface,
    sources,
    summary: {
      visibleSourceCount: sources.length,
      visibleFactCount,
      visibleCapabilityCount,
      coverage: visibleCapabilityCount === 0 ? null : visibleFactCount / visibleCapabilityCount,
    },
  };
}

export function projectCloudAdminSourcesV1(input: Omit<Parameters<typeof projectAuthorizedSourcesV1>[0], "surface">): AuthorizedSourceProjectionV1 {
  return projectAuthorizedSourcesV1({ ...input, surface: "CLOUD_ADMIN" });
}

export function projectWebPmSourcesV1(input: Omit<Parameters<typeof projectAuthorizedSourcesV1>[0], "surface">): AuthorizedSourceProjectionV1 {
  return projectAuthorizedSourcesV1({ ...input, surface: "WEB_PM" });
}

export interface DerivedSourceResultV1<T> {
  readonly version: typeof SOURCES_CONTRACT_VERSION_V1;
  readonly resultId: string;
  readonly value: T;
  readonly lineage: InformationAccessEvaluationV1["lineage"];
  readonly effectiveInformationLimits: EffectiveInformationLimitsV1;
}

export function deriveSourceResultV1<T>(input: {
  readonly resultId: string;
  readonly value: T;
  readonly evaluations: readonly InformationAccessEvaluationV1[];
}): DerivedSourceResultV1<T> | null {
  if (!ID_PATTERN.test(input.resultId) || input.evaluations.length === 0) return null;
  if (input.evaluations.some(evaluation =>
    !evaluation.allowed
    || !evaluation.authorizationScope
    || !evaluation.effectiveInformationLimits
    || !evaluation.effectiveInformationLimits.derivationAllowed
    || evaluation.lineage.length === 0,
  )) return null;
  const first = input.evaluations[0]!;
  if (input.evaluations.some(evaluation =>
    evaluation.purpose !== first.purpose
    || evaluation.authorizationScope?.workspaceId !== first.authorizationScope?.workspaceId
    || evaluation.authorizationScope?.membershipId !== first.authorizationScope?.membershipId
    || evaluation.authorizationScope?.authorityRevision !== first.authorizationScope?.authorityRevision,
  )) return null;
  const limits = input.evaluations.map(evaluation => evaluation.effectiveInformationLimits!);
  const allowedPurposes = intersect(limits.map(limit => limit.allowedPurposes));
  if (!first.purpose || !allowedPurposes.includes(first.purpose)) return null;
  const lineage = input.evaluations.flatMap(evaluation => evaluation.lineage);
  const uniqueLineage = [...new Map(lineage.map(item => [
    [item.realitySourceId, item.observationId, item.sourceFactCapabilityId].join("|"),
    item,
  ])).values()];
  return {
    version: SOURCES_CONTRACT_VERSION_V1,
    resultId: input.resultId,
    value: input.value,
    lineage: uniqueLineage,
    effectiveInformationLimits: {
      maximumInformationClass: maxClass(limits.map(limit => limit.maximumInformationClass)),
      allowedPurposes,
      derivationAllowed: limits.every(limit => limit.derivationAllowed),
    },
  };
}

export type SourceComputeDispatchResultV1<T> =
  | { readonly dispatched: true; readonly value: T; readonly evaluation: InformationAccessEvaluationV1 }
  | { readonly dispatched: false; readonly value: null; readonly evaluation: null };

/**
 * Enforces the order: existing authorization -> scoped source load -> info
 * evaluation -> compute. It is a stateless sequencing seam, not an auth system.
 */
export async function dispatchAuthorizedSourceComputeV1<T>(input: {
  readonly authorize: () => ExistingSourceAuthorizationV1 | Promise<ExistingSourceAuthorizationV1>;
  readonly load: (authorization: ExistingSourceAuthorizationV1) => SourceRecordV1 | Promise<SourceRecordV1>;
  readonly purpose: string;
  readonly now?: number;
  readonly compute: (evaluation: InformationAccessEvaluationV1) => T | Promise<T>;
}): Promise<SourceComputeDispatchResultV1<T>> {
  const authorization = await input.authorize();
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now) || !isExistingAuthorizationAllowed(authorization, now)) {
    return { dispatched: false, value: null, evaluation: null };
  }
  const record = await input.load(authorization);
  const evaluation = evaluateInformationAccessV1({
    authorization,
    record,
    purpose: input.purpose,
    now: input.now,
  });
  if (!evaluation.allowed) return { dispatched: false, value: null, evaluation: null };
  const value = await input.compute(evaluation);
  return { dispatched: true, value, evaluation };
}
