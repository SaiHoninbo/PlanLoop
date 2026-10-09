import { createHash } from "node:crypto";
import type {
  BindingV1,
  ConnectionV1,
  InformationPolicyV1,
  ObservationV1,
  PolicyV1,
  RealitySourceV1,
  ResourceV1,
  SourceFactCapabilityV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

export interface SourceObservationAcceptanceContextV1 {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly membershipActive: boolean;
  readonly workspaceActive: boolean;
  readonly organizationActive: boolean;
  readonly producerIdentity: string;
  readonly connection: ConnectionV1;
  readonly resource: ResourceV1;
  readonly realitySource: RealitySourceV1;
  readonly factCapabilities: readonly SourceFactCapabilityV1[];
  readonly binding: BindingV1;
  readonly policy: PolicyV1;
  readonly informationPolicy: InformationPolicyV1;
  readonly policyRevision: number;
  readonly informationPolicyRevision: number;
  /** Stable digest used to re-check authority inside the persistence transaction. */
  readonly authorityFingerprint: string;
}

export interface AcceptedSourceObservationWriteV1 {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly bindingId: string;
  readonly producerIdentity: string;
  readonly policyRevision: number;
  readonly sourceRevision: string;
  readonly contentDigest: string;
  readonly informationPolicyRevision: number;
  readonly authorityFingerprint: string;
  readonly observation: AcceptedObservationV1;
}

export type AcceptedObservationV1 = Omit<ObservationV1, "evidence"> & {
  readonly evidence: Omit<ObservationV1["evidence"], "sourceRef"> & { readonly sourceRef: string };
};

export interface SourceObservationAcceptanceStoreV1 {
  loadContext(input: { workspaceId: string; bindingId: string }): Promise<SourceObservationAcceptanceContextV1 | null>;
  appendObservation(input: AcceptedSourceObservationWriteV1): Promise<{ acceptedAt: string; duplicate: boolean }>;
}

export interface SourceObservationAcceptanceRuntimeV1 {
  readonly store: SourceObservationAcceptanceStoreV1;
  readonly now?: () => number;
}

export interface SourceObservationAcceptanceRequestV1 {
  readonly workspaceId: string;
  readonly bindingId: string;
  /** Server producer identity; never copied from untrusted provider payload. */
  readonly producerIdentity: string;
  readonly policyRevision: number;
  readonly sourceRevision: string;
  readonly contentDigest: string;
  readonly informationPolicyRevision: number;
  readonly observation: ObservationV1;
}

export interface SourceObservationAcceptanceResultV1 {
  readonly accepted: true;
  readonly duplicate: boolean;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly realitySourceId: string;
  readonly observationId: string;
  readonly acceptedAt: string;
}

const SHA256 = /^[a-f0-9]{64}$/i;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const MAX_FACTS = 128;
const MAX_FACT_VALUE_BYTES = 4_096;
const MAX_SOURCE_REF_BYTES = 2_048;
const ALLOWED_FUTURE_SKEW_MS = 60_000;

function reject(code: string, message: string, status: number): never {
  throw new CloudDomainError(code, message, status);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) reject("SOURCE_OBSERVATION_INVALID", "observation contains a non-finite number", 400);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return reject("SOURCE_OBSERVATION_INVALID", "observation contains a non-JSON value", 400);
}

export function sourceObservationFactsDigestV1(facts: ObservationV1["facts"]): string {
  return createHash("sha256").update(canonicalJson(facts), "utf8").digest("hex");
}

export function sourceAcceptanceAuthorityFingerprintV1(
  context: Omit<SourceObservationAcceptanceContextV1, "authorityFingerprint">,
): string {
  return createHash("sha256").update(canonicalJson(context), "utf8").digest("hex");
}

function assertSafeSourceRef(sourceRef: string | null, realitySourceId: string): asserts sourceRef is string {
  if (
    typeof sourceRef !== "string"
    || sourceRef !== realitySourceId
    || Buffer.byteLength(sourceRef, "utf8") > MAX_SOURCE_REF_BYTES
  ) {
    reject("SOURCE_OBSERVATION_INVALID", "observation provenance reference is invalid", 400);
  }
}

function validateFacts(
  observation: ObservationV1,
  context: SourceObservationAcceptanceContextV1,
): void {
  if (!Array.isArray(observation.facts) || observation.facts.length === 0 || observation.facts.length > MAX_FACTS) {
    reject("SOURCE_OBSERVATION_INVALID", "observation fact count is outside the accepted bound", 400);
  }
  const capabilities = new Map(context.factCapabilities.map(item => [item.sourceFactCapabilityId, item]));
  const seen = new Set<string>();
  for (const fact of observation.facts) {
    if (!fact || typeof fact !== "object" || Array.isArray(fact)) {
      reject("SOURCE_OBSERVATION_INVALID", "observation fact shape is invalid", 400);
    }
    const factKeys = Object.keys(fact).sort();
    if (
      factKeys.length !== 3
      || factKeys[0] !== "factType"
      || factKeys[1] !== "sourceFactCapabilityId"
      || factKeys[2] !== "value"
      || !ID.test(fact.sourceFactCapabilityId)
      || !ID.test(fact.factType)
      || seen.has(fact.sourceFactCapabilityId)
    ) {
      reject("SOURCE_OBSERVATION_INVALID", "observation fact identity is invalid or duplicated", 400);
    }
    seen.add(fact.sourceFactCapabilityId);
    const capability = capabilities.get(fact.sourceFactCapabilityId);
    if (
      !capability
      || capability.realitySourceId !== context.realitySource.realitySourceId
      || capability.factType !== fact.factType
      || !context.informationPolicy.allowedClasses.includes(capability.informationClass)
      || !capability.allowedPurposes.some(purpose => context.informationPolicy.allowedPurposes.includes(purpose))
      || !capability.allowedPurposes.some(purpose => context.policy.allowedPurposes.includes(purpose))
    ) {
      reject("SOURCE_FACT_CAPABILITY_INVALID", "observation fact is outside the current source information policy", 403);
    }
    const value = fact.value;
    if (
      value !== null
      && typeof value !== "string"
      && typeof value !== "boolean"
      && (typeof value !== "number" || !Number.isFinite(value))
    ) {
      reject("SOURCE_OBSERVATION_INVALID", "observation fact value is not a bounded scalar", 400);
    }
    if (typeof value === "string" && Buffer.byteLength(value, "utf8") > MAX_FACT_VALUE_BYTES) {
      reject("SOURCE_OBSERVATION_INVALID", "observation fact value exceeds the accepted bound", 400);
    }
  }
}

/**
 * Accepts provider observations into project-level history. This path has no
 * Goal dependency and never writes EvidenceItem; a later Goal may reference an
 * accepted observation through the existing evidence projection.
 */
export async function acceptSourceObservationV1(
  runtime: SourceObservationAcceptanceRuntimeV1,
  input: SourceObservationAcceptanceRequestV1,
): Promise<SourceObservationAcceptanceResultV1> {
  const now = runtime.now?.() ?? Date.now();
  if (!Number.isFinite(now) || !ID.test(input.workspaceId) || !ID.test(input.bindingId)) {
    reject("SOURCE_OBSERVATION_INVALID", "observation scope is invalid", 400);
  }
  if (
    !ID.test(input.producerIdentity)
    || !Number.isInteger(input.policyRevision)
    || input.policyRevision < 1
    || !ID.test(input.sourceRevision)
    || !SHA256.test(input.contentDigest)
    || !Number.isInteger(input.informationPolicyRevision)
    || input.informationPolicyRevision < 1
  ) {
    reject("SOURCE_OBSERVATION_INVALID", "observation producer, revision, or digest is invalid", 400);
  }

  const observation = input.observation;
  const context = await runtime.store.loadContext({ workspaceId: input.workspaceId, bindingId: input.bindingId });
  if (!context) reject("SOURCE_BINDING_NOT_FOUND", "active source binding was not found", 404);
  if (
    !context.membershipActive
    || !context.workspaceActive
    || !context.organizationActive
    || context.workspaceId !== input.workspaceId
    || context.binding.workspaceId !== input.workspaceId
    || context.binding.membershipId.length === 0
    || context.binding.bindingId !== input.bindingId
    || context.binding.realitySourceId !== context.realitySource.realitySourceId
    || context.binding.authorityReference !== context.realitySource.authorityReference
    || context.binding.authorityRevision < 1
    || context.connection.workspaceId !== input.workspaceId
    || context.connection.connectionId !== context.realitySource.connectionId
    || context.resource.resourceId !== context.realitySource.resourceId
    || context.resource.connectionId !== context.connection.connectionId
  ) {
    reject("SOURCE_BINDING_SCOPE_INVALID", "current source binding or workspace authority does not match", 403);
  }
  if (
    observation.version !== 1
    || observation.bindingId !== input.bindingId
    || observation.realitySourceId !== context.realitySource.realitySourceId
    || !ID.test(observation.observationId)
    || !ID.test(observation.evidence.id)
  ) {
    reject("SOURCE_OBSERVATION_SCOPE_INVALID", "observation identity does not match its current source binding", 403);
  }
  if (input.producerIdentity !== context.producerIdentity || !context.policy.allowedProviders.includes(context.connection.provider)) {
    reject("SOURCE_PRODUCER_NOT_AUTHORIZED", "producer is not authorized for the bound source", 403);
  }
  if (
    context.policy.workspaceId !== input.workspaceId
    || context.informationPolicy.workspaceId !== input.workspaceId
    || context.policy.expiresAt <= new Date(now).toISOString()
    || context.informationPolicy.expiresAt <= new Date(now).toISOString()
    || input.policyRevision !== context.policyRevision
    || input.informationPolicyRevision !== context.informationPolicyRevision
  ) {
    reject("SOURCE_POLICY_STALE", "current source policy revision is expired or mismatched", 409);
  }

  const observedAt = Date.parse(observation.observedAt);
  const evidenceObservedAt = Date.parse(observation.evidence.observedAt);
  if (
    !Number.isFinite(observedAt)
    || !Number.isFinite(evidenceObservedAt)
    || evidenceObservedAt !== observedAt
    || observedAt > now + ALLOWED_FUTURE_SKEW_MS
    || now - observedAt > context.policy.maxObservationAgeMs
  ) {
    reject("SOURCE_OBSERVATION_STALE", "observation timestamp is stale or invalid", 409);
  }
  const sourceRef = observation.evidence.sourceRef;
  assertSafeSourceRef(sourceRef, context.realitySource.realitySourceId);
  validateFacts(observation, context);
  const computedDigest = sourceObservationFactsDigestV1(observation.facts);
  if (
    computedDigest !== input.contentDigest.toLowerCase()
    || computedDigest !== observation.evidence.payloadDigest.toLowerCase()
  ) {
    reject("SOURCE_OBSERVATION_DIGEST_MISMATCH", "observation facts do not match their content identity", 409);
  }

  const stored = await runtime.store.appendObservation({
    organizationId: context.organizationId,
    workspaceId: context.workspaceId,
    bindingId: context.binding.bindingId,
    producerIdentity: context.producerIdentity,
    policyRevision: context.policyRevision,
    sourceRevision: input.sourceRevision,
    contentDigest: computedDigest,
    informationPolicyRevision: context.informationPolicyRevision,
    authorityFingerprint: context.authorityFingerprint,
    observation: {
      ...observation,
      evidence: { ...observation.evidence, payloadDigest: computedDigest, sourceRef },
    },
  });
  return {
    accepted: true,
    duplicate: stored.duplicate,
    organizationId: context.organizationId,
    workspaceId: context.workspaceId,
    realitySourceId: context.realitySource.realitySourceId,
    observationId: observation.observationId,
    acceptedAt: stored.acceptedAt,
  };
}
