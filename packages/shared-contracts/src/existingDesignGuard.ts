import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import {
  parseProductRealityReadback,
  productRealityDigest,
  type ProductRealityProvenance,
  type ProductRealityReadback,
  type ProductRealityResult,
} from "./productReality.js";

/**
 * Existing Design Guard is an evidence projection, not a design system.  It
 * keeps source, artifact, and runtime claims distinct so downstream work can
 * preserve what is known and explicitly rediscover what is not.
 */
export const EXISTING_DESIGN_GUARD_KIND = "planloop.existing-design-guard" as const;
export const EXISTING_DESIGN_GUARD_VERSION = 1 as const;

export const DESIGN_EVIDENCE_DOMAINS = [
  "DESIGN_ARTIFACT",
  "SOURCE_IMPLEMENTATION",
  "RUNTIME_SURFACE",
  "PRODUCT_CONFIGURATION",
  "RESPONSIVE_BEHAVIOR",
  "INTERACTION_PATTERN",
  "NAVIGATION_INFORMATION_ARCHITECTURE",
  "DESIGN_SYSTEM_OR_COMPONENT_PATTERN",
] as const;
export type DesignEvidenceDomain = typeof DESIGN_EVIDENCE_DOMAINS[number];

export const DESIGN_EVIDENCE_STATUSES = ["PROVEN", "PARTIAL", "NOT_PROVEN"] as const;
export type DesignEvidenceStatus = typeof DESIGN_EVIDENCE_STATUSES[number];

export const DESIGN_COMPLETENESS = ["COMPLETE", "PARTIAL"] as const;
export type DesignCompleteness = typeof DESIGN_COMPLETENESS[number];

export const DESIGN_FRESHNESS = ["FRESH", "STALE", "NOT_PROVEN"] as const;
export type DesignFreshness = typeof DESIGN_FRESHNESS[number];

export interface DesignEvidence {
  readonly domain: DesignEvidenceDomain;
  readonly status: DesignEvidenceStatus;
  readonly source_reference: string;
  readonly source_revision: string | null;
  readonly observed_at: string;
  readonly payload_digest: string | null;
  /** Bounded context only; never a source copy, path dump, or credential. */
  readonly detail: string | null;
}

export interface DesignInvariant {
  readonly id: string;
  readonly status: DesignEvidenceStatus;
  readonly claim: string;
  readonly evidence_domains: readonly DesignEvidenceDomain[];
  readonly evidence_refs: readonly string[];
  readonly known_constraints: readonly string[];
  readonly runtime_verification_required: boolean;
}

export interface DesignSurface {
  readonly surface_identity: string;
  readonly evidence_status: DesignEvidenceStatus;
  readonly evidence_sources: readonly string[];
  readonly known_constraints: readonly string[];
  readonly runtime_verification_required: boolean;
}

export interface ExistingDesignGuardInput {
  readonly product_reality: ProductRealityReadback;
  readonly observed_at?: string;
  readonly evidence: readonly DesignEvidence[];
  readonly invariants: readonly DesignInvariant[];
  readonly surfaces: readonly DesignSurface[];
}

export interface ExistingDesignGuardReadback {
  readonly kind: typeof EXISTING_DESIGN_GUARD_KIND;
  readonly version: typeof EXISTING_DESIGN_GUARD_VERSION;
  readonly authority: "READONLY_PROJECTION";
  readonly product_reality: ProductRealityResult;
  readonly product_reality_digest: string;
  readonly observed_at: string;
  readonly evidence: {
    readonly domains: readonly DesignEvidence[];
    readonly provenance: readonly ProductRealityProvenance[];
    readonly completeness: DesignCompleteness;
    readonly freshness: DesignFreshness;
  };
  readonly invariants: {
    readonly proven: readonly DesignInvariant[];
    readonly partial: readonly DesignInvariant[];
    readonly not_proven: readonly DesignInvariant[];
  };
  readonly surfaces: readonly DesignSurface[];
  readonly downstream_guard: {
    readonly preserve_proven_design: true;
    readonly partial_design_requires_reverification: true;
    readonly unknown_design_must_not_be_invented: true;
  };
  readonly authority_summary: {
    readonly goal_created: false;
    readonly intent_created: false;
    readonly execution_authorized: false;
    readonly writer_custody_changed: false;
  };
  readonly content_digest: string;
}

const SHA256 = /^[a-f0-9]{64}$/iu;
const SAFE_TEXT = /^[^\u0000-\u001f\u007f]{1,1024}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const ISO_DATE = /^[^\u0000-\u001f\u007f]{1,128}$/u;
// Design evidence is intentionally short-lived.  A stale observation remains
// visible as evidence, but cannot support a fresh design claim.
const DESIGN_FRESHNESS_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) if (!expected.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function text(value: unknown, name: string, pattern: RegExp = SAFE_TEXT): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function nullableText(value: unknown, name: string, pattern: RegExp = SAFE_TEXT): string | null {
  return value === null ? null : text(value, name, pattern);
}

function timestamp(value: unknown, name: string): string {
  const candidate = text(value, name, ISO_DATE);
  if (!Number.isFinite(Date.parse(candidate))) throw new Error(`${name} is invalid`);
  return candidate;
}

function oneOf<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (!values.includes(value as T)) throw new Error(`${name} is invalid`);
  return value as T;
}

function stringList(value: unknown, name: string, max: number, pattern: RegExp = SAFE_TEXT): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${name} is invalid`);
  return value.map((item, index) => text(item, `${name}[${index}]`, pattern));
}

function provenance(value: DesignEvidence): ProductRealityProvenance {
  return {
    sourceReference: value.source_reference,
    sourceRevision: value.source_revision,
    observedAt: value.observed_at,
    payloadDigest: value.payload_digest,
  };
}

function normalizeEvidence(value: unknown, index: number): DesignEvidence {
  const input = object(value, `evidence.domains[${index}]`);
  exact(input, ["domain", "status", "source_reference", "source_revision", "observed_at", "payload_digest", "detail"], `evidence.domains[${index}]`);
  return {
    domain: oneOf(input.domain, DESIGN_EVIDENCE_DOMAINS, `evidence.domains[${index}].domain`),
    status: oneOf(input.status, DESIGN_EVIDENCE_STATUSES, `evidence.domains[${index}].status`),
    source_reference: text(input.source_reference, `evidence.domains[${index}].source_reference`),
    source_revision: nullableText(input.source_revision, `evidence.domains[${index}].source_revision`),
    observed_at: timestamp(input.observed_at, `evidence.domains[${index}].observed_at`),
    payload_digest: nullableText(input.payload_digest, `evidence.domains[${index}].payload_digest`, SHA256)?.toLowerCase() ?? null,
    detail: nullableText(input.detail, `evidence.domains[${index}].detail`),
  };
}

function normalizeInvariant(value: unknown, index: number): DesignInvariant {
  const input = object(value, `invariants[${index}]`);
  exact(input, ["id", "status", "claim", "evidence_domains", "evidence_refs", "known_constraints", "runtime_verification_required"], `invariants[${index}]`);
  return {
    id: text(input.id, `invariants[${index}].id`, SAFE_ID),
    status: oneOf(input.status, DESIGN_EVIDENCE_STATUSES, `invariants[${index}].status`),
    claim: text(input.claim, `invariants[${index}].claim`),
    evidence_domains: stringList(input.evidence_domains, `invariants[${index}].evidence_domains`, DESIGN_EVIDENCE_DOMAINS.length).map(value => oneOf(value, DESIGN_EVIDENCE_DOMAINS, `invariants[${index}].evidence_domains`)),
    evidence_refs: stringList(input.evidence_refs, `invariants[${index}].evidence_refs`, 16),
    known_constraints: stringList(input.known_constraints, `invariants[${index}].known_constraints`, 16),
    runtime_verification_required: input.runtime_verification_required === true,
  };
}

function normalizeSurface(value: unknown, index: number): DesignSurface {
  const input = object(value, `surfaces[${index}]`);
  exact(input, ["surface_identity", "evidence_status", "evidence_sources", "known_constraints", "runtime_verification_required"], `surfaces[${index}]`);
  if (typeof input.runtime_verification_required !== "boolean") throw new Error(`surfaces[${index}].runtime_verification_required is invalid`);
  return {
    surface_identity: text(input.surface_identity, `surfaces[${index}].surface_identity`, SAFE_ID),
    evidence_status: oneOf(input.evidence_status, DESIGN_EVIDENCE_STATUSES, `surfaces[${index}].evidence_status`),
    evidence_sources: stringList(input.evidence_sources, `surfaces[${index}].evidence_sources`, 16),
    known_constraints: stringList(input.known_constraints, `surfaces[${index}].known_constraints`, 16),
    runtime_verification_required: input.runtime_verification_required,
  };
}

function normalizeInputEvidence(value: readonly DesignEvidence[]): DesignEvidence[] {
  if (value.length > 64) throw new Error("design evidence exceeds bounded limit");
  return value.map((item, index) => normalizeEvidence(item, index));
}

function normalizeInputInvariants(value: readonly DesignInvariant[]): DesignInvariant[] {
  if (value.length > 64) throw new Error("design invariants exceed bounded limit");
  return value.map((item, index) => normalizeInvariant(item, index));
}

function normalizeInputSurfaces(value: readonly DesignSurface[]): DesignSurface[] {
  if (value.length > 32) throw new Error("design surfaces exceed bounded limit");
  return value.map((item, index) => normalizeSurface(item, index));
}

function referencedEvidence(item: DesignInvariant | DesignSurface, evidence: readonly DesignEvidence[]): DesignEvidence[] {
  const refs = "evidence_refs" in item ? item.evidence_refs : item.evidence_sources;
  return evidence.filter(candidate => refs.includes(candidate.source_reference));
}

function safeInvariantStatus(item: DesignInvariant, evidence: readonly DesignEvidence[], productIsExisting: boolean, freshness: DesignFreshness): DesignEvidenceStatus {
  if (!productIsExisting) return "NOT_PROVEN";
  const refs = referencedEvidence(item, evidence);
  if (refs.length === 0) return "NOT_PROVEN";
  const allProven = refs.every(candidate => candidate.status === "PROVEN");
  const runtimeProven = refs.some(candidate => candidate.domain === "RUNTIME_SURFACE" && candidate.status === "PROVEN");
  if (item.status === "PROVEN" && allProven && freshness === "FRESH" && (!item.runtime_verification_required || runtimeProven)) return "PROVEN";
  if (item.status === "NOT_PROVEN") return "NOT_PROVEN";
  return "PARTIAL";
}

function safeSurfaceStatus(item: DesignSurface, evidence: readonly DesignEvidence[], productIsExisting: boolean, freshness: DesignFreshness): DesignEvidenceStatus {
  if (!productIsExisting) return "NOT_PROVEN";
  const refs = referencedEvidence(item, evidence);
  if (refs.length === 0) return "NOT_PROVEN";
  const allProven = refs.every(candidate => candidate.status === "PROVEN");
  const runtimeProven = refs.some(candidate => candidate.domain === "RUNTIME_SURFACE" && candidate.status === "PROVEN");
  if (item.evidence_status === "PROVEN" && allProven && freshness === "FRESH" && (!item.runtime_verification_required || runtimeProven)) return "PROVEN";
  if (item.evidence_status === "NOT_PROVEN") return "NOT_PROVEN";
  return "PARTIAL";
}

function invariantWithStatus(item: DesignInvariant, status: DesignEvidenceStatus, productIsExisting: boolean): DesignInvariant {
  return {
    ...item,
    status,
    ...(productIsExisting ? {} : {
      evidence_domains: [],
      evidence_refs: [],
      known_constraints: [...item.known_constraints, "Product Reality is not EXISTING_PRODUCT; existing design claims remain unproven."].slice(0, 16),
    }),
  };
}

function surfaceWithStatus(item: DesignSurface, status: DesignEvidenceStatus, productIsExisting: boolean): DesignSurface {
  return {
    ...item,
    evidence_status: status,
    ...(productIsExisting ? {} : {
      evidence_sources: [],
      known_constraints: [...item.known_constraints, "Product Reality is not EXISTING_PRODUCT; this surface requires discovery."].slice(0, 16),
    }),
  };
}

function freshnessFor(productReality: ProductRealityReadback, evidence: readonly DesignEvidence[], observedAt: string): DesignFreshness {
  if (evidence.some(item => item.status === "NOT_PROVEN")) return "NOT_PROVEN";
  if (evidence.some(item => item.status === "PARTIAL")) return "NOT_PROVEN";
  if (productReality.result !== "EXISTING_PRODUCT" || productReality.repositoryIdentity.status !== "PROVEN" || evidence.length === 0) return "NOT_PROVEN";
  const observedMillis = Date.parse(observedAt);
  if (!Number.isFinite(observedMillis)) return "NOT_PROVEN";
  if (evidence.some(item => {
    const evidenceMillis = Date.parse(item.observed_at);
    return !Number.isFinite(evidenceMillis) || evidenceMillis > observedMillis || observedMillis - evidenceMillis > DESIGN_FRESHNESS_WINDOW_MS;
  })) return "STALE";
  return "FRESH";
}

function provenanceFor(productReality: ProductRealityReadback, evidence: readonly DesignEvidence[]): ProductRealityProvenance[] {
  const values = [
    ...(productReality.repositoryIdentity.provenance ? [productReality.repositoryIdentity.provenance] : []),
    ...evidence.map(provenance),
  ];
  const seen = new Set<string>();
  return values.filter(item => {
    const key = `${item.sourceReference}\u0000${item.sourceRevision ?? ""}\u0000${item.observedAt}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 16);
}

function coreFor(input: Omit<ExistingDesignGuardReadback, "content_digest">): Omit<ExistingDesignGuardReadback, "content_digest"> {
  return { ...input, evidence: { ...input.evidence, domains: [...input.evidence.domains], provenance: [...input.evidence.provenance] }, invariants: { proven: [...input.invariants.proven], partial: [...input.invariants.partial], not_proven: [...input.invariants.not_proven] }, surfaces: [...input.surfaces] };
}

export function createExistingDesignGuardReadback(input: Omit<ExistingDesignGuardReadback, "content_digest">): ExistingDesignGuardReadback {
  const core = coreFor(input);
  return { ...core, content_digest: digest(core) };
}

export function resolveExistingDesignGuard(input: ExistingDesignGuardInput): ExistingDesignGuardReadback {
  const productReality = parseProductRealityReadback(input.product_reality);
  const observedAt = input.observed_at === undefined ? new Date().toISOString() : timestamp(input.observed_at, "observed_at");
  const evidence = normalizeInputEvidence(input.evidence);
  const invariants = normalizeInputInvariants(input.invariants);
  const surfaces = normalizeInputSurfaces(input.surfaces);
  const productIsExisting = productReality.result === "EXISTING_PRODUCT";
  const freshness = freshnessFor(productReality, evidence, observedAt);
  const resolvedInvariants = invariants.map(item => invariantWithStatus(item, safeInvariantStatus(item, evidence, productIsExisting, freshness), productIsExisting));
  const resolvedSurfaces = surfaces.map(item => surfaceWithStatus(item, safeSurfaceStatus(item, evidence, productIsExisting, freshness), productIsExisting));
  const allEvidenceProven = productIsExisting && evidence.length > 0 && evidence.every(item => item.status === "PROVEN");
  const allClaimsProven = resolvedInvariants.every(item => item.status === "PROVEN") && resolvedSurfaces.every(item => item.evidence_status === "PROVEN");
  const completeness: DesignCompleteness = allEvidenceProven && allClaimsProven ? "COMPLETE" : "PARTIAL";
  return createExistingDesignGuardReadback({
    kind: EXISTING_DESIGN_GUARD_KIND,
    version: EXISTING_DESIGN_GUARD_VERSION,
    authority: "READONLY_PROJECTION",
    product_reality: input.product_reality.result,
      product_reality_digest: productRealityDigest(productReality),
    observed_at: observedAt,
    evidence: {
      domains: evidence,
      provenance: provenanceFor(productReality, evidence),
      completeness,
      freshness,
    },
    invariants: {
      proven: resolvedInvariants.filter(item => item.status === "PROVEN"),
      partial: resolvedInvariants.filter(item => item.status === "PARTIAL"),
      not_proven: resolvedInvariants.filter(item => item.status === "NOT_PROVEN"),
    },
    surfaces: resolvedSurfaces,
    downstream_guard: {
      preserve_proven_design: true,
      partial_design_requires_reverification: true,
      unknown_design_must_not_be_invented: true,
    },
    authority_summary: {
      goal_created: false,
      intent_created: false,
      execution_authorized: false,
      writer_custody_changed: false,
    },
  });
}

export function existingDesignGuardDigest(value: ExistingDesignGuardReadback): string {
  const { content_digest: _ignored, ...core } = value;
  return digest(core);
}

export function parseExistingDesignGuardReadback(value: unknown): ExistingDesignGuardReadback {
  const input = object(value, "ExistingDesignGuardReadback");
  exact(input, ["kind", "version", "authority", "product_reality", "product_reality_digest", "observed_at", "evidence", "invariants", "surfaces", "downstream_guard", "authority_summary", "content_digest"], "ExistingDesignGuardReadback");
  if (input.kind !== EXISTING_DESIGN_GUARD_KIND || input.version !== EXISTING_DESIGN_GUARD_VERSION || input.authority !== "READONLY_PROJECTION") throw new Error("invalid Existing Design Guard authority");
  const evidenceInput = object(input.evidence, "evidence");
  exact(evidenceInput, ["domains", "provenance", "completeness", "freshness"], "evidence");
  if (!Array.isArray(evidenceInput.domains) || evidenceInput.domains.length > 64) throw new Error("invalid design evidence domains");
  if (!Array.isArray(evidenceInput.provenance) || evidenceInput.provenance.length > 16) throw new Error("invalid design provenance");
  const domains = evidenceInput.domains.map((item, index) => normalizeEvidence(item, index));
  const provenanceValues = evidenceInput.provenance.map((item, index) => {
    const candidate = object(item, `evidence.provenance[${index}]`);
    exact(candidate, ["sourceReference", "sourceRevision", "observedAt", "payloadDigest"], `evidence.provenance[${index}]`);
    return {
      sourceReference: text(candidate.sourceReference, `evidence.provenance[${index}].sourceReference`),
      sourceRevision: nullableText(candidate.sourceRevision, `evidence.provenance[${index}].sourceRevision`),
      observedAt: timestamp(candidate.observedAt, `evidence.provenance[${index}].observedAt`),
      payloadDigest: nullableText(candidate.payloadDigest, `evidence.provenance[${index}].payloadDigest`, SHA256)?.toLowerCase() ?? null,
    } satisfies ProductRealityProvenance;
  });
  const invariantInput = object(input.invariants, "invariants");
  exact(invariantInput, ["proven", "partial", "not_proven"], "invariants");
  if (!Array.isArray(invariantInput.proven) || !Array.isArray(invariantInput.partial) || !Array.isArray(invariantInput.not_proven)) throw new Error("invalid design invariants");
  const parseInvariantBucket = (value: unknown[], expected: DesignEvidenceStatus, bucket: string): DesignInvariant[] => value.map((item, index) => {
    const parsed = normalizeInvariant(item, index);
    if (parsed.status !== expected) throw new Error(`${bucket}[${index}] status bucket mismatch`);
    return parsed;
  });
  const proven = parseInvariantBucket(invariantInput.proven, "PROVEN", "invariants.proven");
  const partial = parseInvariantBucket(invariantInput.partial, "PARTIAL", "invariants.partial");
  const notProven = parseInvariantBucket(invariantInput.not_proven, "NOT_PROVEN", "invariants.not_proven");
  const invariants = [...proven, ...partial, ...notProven];
  if (invariants.length > 64) throw new Error("invalid design invariants");
  const surfacesInput = input.surfaces;
  if (!Array.isArray(surfacesInput) || surfacesInput.length > 32) throw new Error("invalid design surfaces");
  const surfaces = surfacesInput.map((item, index) => normalizeSurface(item, index));
  if (!(DESIGN_COMPLETENESS as readonly string[]).includes(String(evidenceInput.completeness))) throw new Error("invalid design completeness");
  if (!(DESIGN_FRESHNESS as readonly string[]).includes(String(evidenceInput.freshness))) throw new Error("invalid design freshness");
  if (!(SHA256.test(String(input.product_reality_digest)))) throw new Error("invalid product reality digest");
  const downstream = object(input.downstream_guard, "downstream_guard");
  exact(downstream, ["preserve_proven_design", "partial_design_requires_reverification", "unknown_design_must_not_be_invented"], "downstream_guard");
  if (downstream.preserve_proven_design !== true || downstream.partial_design_requires_reverification !== true || downstream.unknown_design_must_not_be_invented !== true) throw new Error("downstream guard cannot be weakened");
  const authority = object(input.authority_summary, "authority_summary");
  exact(authority, ["goal_created", "intent_created", "execution_authorized", "writer_custody_changed"], "authority_summary");
  if (authority.goal_created !== false || authority.intent_created !== false || authority.execution_authorized !== false || authority.writer_custody_changed !== false) throw new Error("Existing Design Guard cannot grant authority");
  const result = oneOf(input.product_reality, ["EXISTING_PRODUCT", "GREENFIELD_PROVEN", "PRODUCT_REALITY_NOT_PROVEN"] as const, "product_reality");
  const parsed: ExistingDesignGuardReadback = {
    kind: EXISTING_DESIGN_GUARD_KIND,
    version: EXISTING_DESIGN_GUARD_VERSION,
    authority: "READONLY_PROJECTION",
    product_reality: result,
    product_reality_digest: text(input.product_reality_digest, "product_reality_digest", SHA256).toLowerCase(),
    observed_at: timestamp(input.observed_at, "observed_at"),
    evidence: {
      domains,
      provenance: provenanceValues,
      completeness: evidenceInput.completeness as DesignCompleteness,
      freshness: evidenceInput.freshness as DesignFreshness,
    },
    invariants: {
      proven,
      partial,
      not_proven: notProven,
    },
    surfaces,
    downstream_guard: {
      preserve_proven_design: true,
      partial_design_requires_reverification: true,
      unknown_design_must_not_be_invented: true,
    },
    authority_summary: {
      goal_created: false,
      intent_created: false,
      execution_authorized: false,
      writer_custody_changed: false,
    },
    content_digest: text(input.content_digest, "content_digest", SHA256).toLowerCase(),
  };
  const evidenceReferences = new Set(domains.map(item => item.source_reference));
  for (const item of [...proven, ...partial, ...notProven]) {
    if (item.evidence_refs.some(reference => !evidenceReferences.has(reference))) {
      throw new Error(`invariant ${item.id} references unavailable evidence`);
    }
    const expected = safeInvariantStatus(item, domains, result === "EXISTING_PRODUCT", parsed.evidence.freshness);
    if (item.status !== expected) throw new Error(`invariant ${item.id} status is inconsistent with evidence`);
  }
  for (const item of surfaces) {
    if (item.evidence_sources.some(reference => !evidenceReferences.has(reference))) {
      throw new Error(`surface ${item.surface_identity} references unavailable evidence`);
    }
    const expected = safeSurfaceStatus(item, domains, result === "EXISTING_PRODUCT", parsed.evidence.freshness);
    if (item.evidence_status !== expected) throw new Error(`surface ${item.surface_identity} status is inconsistent with evidence`);
  }
  if (result !== "EXISTING_PRODUCT") {
    if (parsed.evidence.completeness !== "PARTIAL" || proven.length > 0 || partial.length > 0 || surfaces.some(item => item.evidence_status !== "NOT_PROVEN")) {
      throw new Error("non-existing product reality cannot carry proven design claims");
    }
  }
  if (parsed.evidence.completeness === "COMPLETE" && (
    result !== "EXISTING_PRODUCT"
    || parsed.evidence.freshness !== "FRESH"
    || domains.some(item => item.status !== "PROVEN")
    || partial.length > 0
    || notProven.length > 0
    || surfaces.some(item => item.evidence_status !== "PROVEN")
  )) throw new Error("complete design evidence is inconsistent with claims");
  if (parsed.evidence.freshness === "FRESH" && (result !== "EXISTING_PRODUCT" || domains.some(item => item.status !== "PROVEN"))) {
    throw new Error("fresh design evidence is inconsistent with evidence");
  }
  if (existingDesignGuardDigest(parsed) !== parsed.content_digest) throw new Error("Existing Design Guard digest mismatch");
  return parsed;
}
