import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";

/**
 * Product reality is deliberately separate from PlanLoop continuity.  A
 * session with no recoverable Intent/Goal history says nothing by itself
 * about the age or maturity of the product in the repository.
 */
export const PRODUCT_REALITY_KIND = "planloop.product-reality-resolution" as const;
export const PRODUCT_REALITY_VERSION = 1 as const;

export const PRODUCT_REALITY_RESULTS = [
  "EXISTING_PRODUCT",
  "GREENFIELD_PROVEN",
  "PRODUCT_REALITY_NOT_PROVEN",
] as const;
export type ProductRealityResult = typeof PRODUCT_REALITY_RESULTS[number];

export const PRODUCT_REALITY_NEXT_CAPABILITIES = [
  "EXISTING_DESIGN_GUARD",
  "FIRST_INTENT_SHAPING",
  "BOUNDED_PRODUCT_REALITY_DISCOVERY",
] as const;
export type ProductRealityNextCapability = typeof PRODUCT_REALITY_NEXT_CAPABILITIES[number];

export const PRODUCT_REALITY_SOURCES = [
  "LOCAL_READONLY_GIT",
  "CLOUD_CONTROL_PLANE",
  "COMPOSED_READONLY",
] as const;
export type ProductRealitySource = typeof PRODUCT_REALITY_SOURCES[number];

export const PRODUCT_REALITY_CONTINUITY_STATES = ["ZERO", "PRESENT", "NOT_PROVEN"] as const;
export type ProductRealityContinuity = typeof PRODUCT_REALITY_CONTINUITY_STATES[number];

export const PRODUCT_REALITY_EVIDENCE_KINDS = [
  "REPOSITORY_IDENTITY",
  "SOURCE_STRUCTURE",
  "DESIGN_ARTIFACT",
  "PROJECT_DECLARATION",
  "EXPLICIT_GREENFIELD_DECLARATION",
  "PLANLOOP_CONTINUITY",
] as const;
export type ProductRealityEvidenceKind = typeof PRODUCT_REALITY_EVIDENCE_KINDS[number];

export const PRODUCT_REALITY_EVIDENCE_STATUSES = [
  "PROVEN",
  "PARTIAL",
  "STALE",
  "NOT_PROVEN",
  "CONTRADICTORY",
] as const;
export type ProductRealityEvidenceStatus = typeof PRODUCT_REALITY_EVIDENCE_STATUSES[number];

export const PRODUCT_REALITY_COMPLETENESS = ["COMPLETE", "PARTIAL"] as const;
export type ProductRealityCompleteness = typeof PRODUCT_REALITY_COMPLETENESS[number];

export const PRODUCT_REALITY_CONFIDENCE = ["HIGH", "MEDIUM", "LOW", "NOT_PROVEN"] as const;
export type ProductRealityConfidence = typeof PRODUCT_REALITY_CONFIDENCE[number];

export interface ProductRealityProvenance {
  readonly sourceReference: string;
  readonly sourceRevision: string | null;
  readonly observedAt: string;
  readonly payloadDigest: string | null;
}

export interface ProductRealityEvidence {
  readonly kind: ProductRealityEvidenceKind;
  readonly status: ProductRealityEvidenceStatus;
  readonly sourceReference: string;
  readonly sourceRevision: string | null;
  readonly observedAt: string;
  readonly payloadDigest: string | null;
  /** Bounded, human-readable context; never a source copy or credential. */
  readonly detail: string | null;
}

export interface ProductRealityRepositoryIdentity {
  readonly status: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
  readonly repositoryId: string | null;
  readonly remoteIdentity: string | null;
  readonly branch: string | null;
  readonly head: string | null;
  readonly cleanliness: "CLEAN" | "DIRTY" | "UNKNOWN" | null;
  readonly provenance: ProductRealityProvenance | null;
}

export interface ProductRealityAuthority {
  readonly goalCreated: false;
  readonly intentCreated: false;
  readonly executionAuthorized: false;
  readonly writerCustodyChanged: false;
}

export interface ProductRealityReadback {
  readonly kind: typeof PRODUCT_REALITY_KIND;
  readonly version: typeof PRODUCT_REALITY_VERSION;
  readonly authority: "READONLY_PROJECTION";
  readonly source: ProductRealitySource;
  readonly observedAt: string;
  readonly repositoryIdentity: ProductRealityRepositoryIdentity;
  readonly planloopContinuity: ProductRealityContinuity;
  readonly continuityProvenance: ProductRealityProvenance | null;
  readonly evidence: readonly ProductRealityEvidence[];
  readonly completeness: ProductRealityCompleteness;
  readonly confidence: ProductRealityConfidence;
  readonly result: ProductRealityResult;
  readonly nextCapability: ProductRealityNextCapability;
  readonly authoritySummary: ProductRealityAuthority;
  readonly contentDigest: string;
}

export interface ProductRealityResolutionInput {
  readonly source: ProductRealitySource;
  readonly observedAt?: string;
  readonly repositoryIdentity: ProductRealityRepositoryIdentity;
  readonly planloopContinuity: ProductRealityContinuity;
  readonly continuityProvenance?: ProductRealityProvenance | null;
  readonly evidence: readonly ProductRealityEvidence[];
}

const SHA256 = /^[a-f0-9]{64}$/iu;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_REFERENCE = /^[^\u0000-\u001f\u007f]{1,512}$/u;
const SAFE_DETAIL = /^[^\u0000-\u001f\u007f]{1,1024}$/u;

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

function requiredText(value: unknown, name: string, pattern: RegExp = SAFE_REFERENCE): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function nullableText(value: unknown, name: string, pattern: RegExp = SAFE_REFERENCE): string | null {
  return value === null ? null : requiredText(value, name, pattern);
}

function timestamp(value: unknown, name: string): string {
  const parsed = requiredText(value, name);
  if (!Number.isFinite(Date.parse(parsed))) throw new Error(`${name} is invalid`);
  return parsed;
}

function provenance(value: unknown, name: string): ProductRealityProvenance | null {
  if (value === null) return null;
  const input = object(value, name);
  exact(input, ["sourceReference", "sourceRevision", "observedAt", "payloadDigest"], name);
  const payloadDigest = nullableText(input.payloadDigest, `${name}.payloadDigest`, SHA256);
  return {
    sourceReference: requiredText(input.sourceReference, `${name}.sourceReference`),
    sourceRevision: nullableText(input.sourceRevision, `${name}.sourceRevision`),
    observedAt: timestamp(input.observedAt, `${name}.observedAt`),
    payloadDigest: payloadDigest?.toLowerCase() ?? null,
  };
}

function evidence(value: unknown, index: number): ProductRealityEvidence {
  const input = object(value, `evidence[${index}]`);
  exact(input, ["kind", "status", "sourceReference", "sourceRevision", "observedAt", "payloadDigest", "detail"], `evidence[${index}]`);
  if (!(PRODUCT_REALITY_EVIDENCE_KINDS as readonly string[]).includes(String(input.kind))) throw new Error(`evidence[${index}].kind is invalid`);
  if (!(PRODUCT_REALITY_EVIDENCE_STATUSES as readonly string[]).includes(String(input.status))) throw new Error(`evidence[${index}].status is invalid`);
  return {
    kind: input.kind as ProductRealityEvidenceKind,
    status: input.status as ProductRealityEvidenceStatus,
    sourceReference: requiredText(input.sourceReference, `evidence[${index}].sourceReference`),
    sourceRevision: nullableText(input.sourceRevision, `evidence[${index}].sourceRevision`),
    observedAt: timestamp(input.observedAt, `evidence[${index}].observedAt`),
    payloadDigest: nullableText(input.payloadDigest, `evidence[${index}].payloadDigest`, SHA256)?.toLowerCase() ?? null,
    detail: nullableText(input.detail, `evidence[${index}].detail`, SAFE_DETAIL),
  };
}

function repositoryIdentity(value: unknown): ProductRealityRepositoryIdentity {
  const input = object(value, "repositoryIdentity");
  exact(input, ["status", "repositoryId", "remoteIdentity", "branch", "head", "cleanliness", "provenance"], "repositoryIdentity");
  if (!["PROVEN", "PARTIAL", "NOT_PROVEN"].includes(String(input.status))) throw new Error("repositoryIdentity.status is invalid");
  if (input.repositoryId !== null && (typeof input.repositoryId !== "string" || !UUID.test(input.repositoryId))) throw new Error("repositoryIdentity.repositoryId is invalid");
  if (input.head !== null && (typeof input.head !== "string" || !HEAD.test(input.head))) throw new Error("repositoryIdentity.head is invalid");
  if (input.cleanliness !== null && !["CLEAN", "DIRTY", "UNKNOWN"].includes(String(input.cleanliness))) throw new Error("repositoryIdentity.cleanliness is invalid");
  return {
    status: input.status as ProductRealityRepositoryIdentity["status"],
    repositoryId: input.repositoryId as string | null,
    remoteIdentity: nullableText(input.remoteIdentity, "repositoryIdentity.remoteIdentity"),
    branch: nullableText(input.branch, "repositoryIdentity.branch"),
    head: input.head as string | null,
    cleanliness: input.cleanliness as ProductRealityRepositoryIdentity["cleanliness"],
    provenance: provenance(input.provenance, "repositoryIdentity.provenance"),
  };
}

function normalizeEvidence(input: readonly ProductRealityEvidence[]): ProductRealityEvidence[] {
  if (input.length > 64) throw new Error("Product Reality evidence exceeds bounded limit");
  return input.map((item, index) => evidence(item, index));
}

function resultFor(result: ProductRealityResult): ProductRealityNextCapability {
  if (result === "EXISTING_PRODUCT") return "EXISTING_DESIGN_GUARD";
  if (result === "GREENFIELD_PROVEN") return "FIRST_INTENT_SHAPING";
  return "BOUNDED_PRODUCT_REALITY_DISCOVERY";
}

function evaluateResult(evidenceItems: readonly ProductRealityEvidence[]): ProductRealityResult {
  const existingKinds = new Set<ProductRealityEvidenceKind>(["SOURCE_STRUCTURE", "DESIGN_ARTIFACT", "PROJECT_DECLARATION"]);
  const provenExisting = evidenceItems.some(item => existingKinds.has(item.kind) && item.status === "PROVEN");
  const provenGreenfield = evidenceItems.some(item => item.kind === "EXPLICIT_GREENFIELD_DECLARATION" && item.status === "PROVEN");
  const contradictory = evidenceItems.some(item => item.status === "CONTRADICTORY") || (provenExisting && provenGreenfield);
  if (contradictory) return "PRODUCT_REALITY_NOT_PROVEN";

  // A partial/stale signal for the same claim cannot be promoted.  PlanLoop
  // continuity is intentionally excluded: ZERO continuity is not product
  // history, and a stale continuity record does not erase source evidence.
  const incompleteExisting = evidenceItems.some(item => existingKinds.has(item.kind) && ["PARTIAL", "STALE"].includes(item.status));
  const incompleteGreenfield = evidenceItems.some(item => item.kind === "EXPLICIT_GREENFIELD_DECLARATION" && ["PARTIAL", "STALE"].includes(item.status));
  if (incompleteExisting || incompleteGreenfield) return "PRODUCT_REALITY_NOT_PROVEN";
  if (provenGreenfield) return "GREENFIELD_PROVEN";
  if (provenExisting) return "EXISTING_PRODUCT";
  return "PRODUCT_REALITY_NOT_PROVEN";
}

export function createProductRealityReadback(input: Omit<ProductRealityReadback, "contentDigest">): ProductRealityReadback {
  const core = { ...input, evidence: [...input.evidence] };
  return { ...core, contentDigest: digest(core) };
}

export function resolveProductReality(input: ProductRealityResolutionInput): ProductRealityReadback {
  const observedAt = input.observedAt === undefined
    ? new Date().toISOString()
    : timestamp(input.observedAt, "observedAt");
  if (!(PRODUCT_REALITY_SOURCES as readonly string[]).includes(String(input.source))) {
    throw new Error("invalid Product Reality source");
  }
  if (!(PRODUCT_REALITY_CONTINUITY_STATES as readonly string[]).includes(String(input.planloopContinuity))) {
    throw new Error("invalid PlanLoop continuity state");
  }
  const normalizedRepositoryIdentity = repositoryIdentity(input.repositoryIdentity);
  const normalizedContinuityProvenance = provenance(input.continuityProvenance ?? null, "continuityProvenance");
  const evidenceItems = normalizeEvidence(input.evidence);
  const result = evaluateResult(evidenceItems);
  const completeness: ProductRealityCompleteness = result === "PRODUCT_REALITY_NOT_PROVEN"
    ? "PARTIAL"
    : evidenceItems.every(item => item.status === "PROVEN" || item.kind === "PLANLOOP_CONTINUITY")
      ? "COMPLETE"
      : "PARTIAL";
  const confidence: ProductRealityConfidence = result === "PRODUCT_REALITY_NOT_PROVEN"
    ? "NOT_PROVEN"
    : completeness === "COMPLETE" ? "HIGH" : "MEDIUM";
  return createProductRealityReadback({
    kind: PRODUCT_REALITY_KIND,
    version: PRODUCT_REALITY_VERSION,
    authority: "READONLY_PROJECTION",
    source: input.source,
    observedAt,
    repositoryIdentity: normalizedRepositoryIdentity,
    planloopContinuity: input.planloopContinuity,
    continuityProvenance: normalizedContinuityProvenance,
    evidence: evidenceItems,
    completeness,
    confidence,
    result,
    nextCapability: resultFor(result),
    authoritySummary: { goalCreated: false, intentCreated: false, executionAuthorized: false, writerCustodyChanged: false },
  });
}

export function productRealityDigest(value: ProductRealityReadback): string {
  const { contentDigest: _ignored, ...core } = value;
  return digest(core);
}

export function parseProductRealityReadback(value: unknown): ProductRealityReadback {
  const input = object(value, "ProductRealityReadback");
  exact(input, ["kind", "version", "authority", "source", "observedAt", "repositoryIdentity", "planloopContinuity", "continuityProvenance", "evidence", "completeness", "confidence", "result", "nextCapability", "authoritySummary", "contentDigest"], "ProductRealityReadback");
  if (input.kind !== PRODUCT_REALITY_KIND || input.version !== PRODUCT_REALITY_VERSION || input.authority !== "READONLY_PROJECTION") throw new Error("invalid Product Reality authority");
  if (!(PRODUCT_REALITY_SOURCES as readonly string[]).includes(String(input.source))) throw new Error("invalid Product Reality source");
  const observedAt = timestamp(input.observedAt, "observedAt");
  if (!(PRODUCT_REALITY_CONTINUITY_STATES as readonly string[]).includes(String(input.planloopContinuity))) throw new Error("invalid PlanLoop continuity state");
  if (!Array.isArray(input.evidence) || input.evidence.length > 64) throw new Error("invalid Product Reality evidence");
  const evidenceItems = input.evidence.map((item, index) => evidence(item, index));
  const parsed: ProductRealityReadback = {
    kind: PRODUCT_REALITY_KIND,
    version: PRODUCT_REALITY_VERSION,
    authority: "READONLY_PROJECTION",
    source: input.source as ProductRealitySource,
    observedAt,
    repositoryIdentity: repositoryIdentity(input.repositoryIdentity),
    planloopContinuity: input.planloopContinuity as ProductRealityContinuity,
    continuityProvenance: provenance(input.continuityProvenance, "continuityProvenance"),
    evidence: evidenceItems,
    completeness: input.completeness as ProductRealityCompleteness,
    confidence: input.confidence as ProductRealityConfidence,
    result: input.result as ProductRealityResult,
    nextCapability: input.nextCapability as ProductRealityNextCapability,
    authoritySummary: { goalCreated: false, intentCreated: false, executionAuthorized: false, writerCustodyChanged: false },
    contentDigest: requiredText(input.contentDigest, "contentDigest", SHA256).toLowerCase(),
  };
  if (!(PRODUCT_REALITY_COMPLETENESS as readonly string[]).includes(parsed.completeness)) throw new Error("invalid Product Reality completeness");
  if (!(PRODUCT_REALITY_CONFIDENCE as readonly string[]).includes(parsed.confidence)) throw new Error("invalid Product Reality confidence");
  if (!(PRODUCT_REALITY_RESULTS as readonly string[]).includes(parsed.result)) throw new Error("invalid Product Reality result");
  if (!(PRODUCT_REALITY_NEXT_CAPABILITIES as readonly string[]).includes(parsed.nextCapability)) throw new Error("invalid Product Reality next capability");
  const evaluatedResult = evaluateResult(parsed.evidence);
  if (evaluatedResult !== parsed.result) throw new Error("Product Reality result does not match evidence");
  if (parsed.nextCapability !== resultFor(parsed.result)) throw new Error("Product Reality next capability does not match result");
  const evaluatedCompleteness: ProductRealityCompleteness = evaluatedResult === "PRODUCT_REALITY_NOT_PROVEN"
    ? "PARTIAL"
    : parsed.evidence.every(item => item.status === "PROVEN" || item.kind === "PLANLOOP_CONTINUITY")
      ? "COMPLETE"
      : "PARTIAL";
  const evaluatedConfidence: ProductRealityConfidence = evaluatedResult === "PRODUCT_REALITY_NOT_PROVEN"
    ? "NOT_PROVEN"
    : evaluatedCompleteness === "COMPLETE" ? "HIGH" : "MEDIUM";
  if (parsed.completeness !== evaluatedCompleteness) throw new Error("Product Reality completeness does not match evidence");
  if (parsed.confidence !== evaluatedConfidence) throw new Error("Product Reality confidence does not match evidence");
  if (input.authoritySummary !== undefined) {
    const authority = object(input.authoritySummary, "authoritySummary");
    exact(authority, ["goalCreated", "intentCreated", "executionAuthorized", "writerCustodyChanged"], "authoritySummary");
    if (authority.goalCreated !== false || authority.intentCreated !== false || authority.executionAuthorized !== false || authority.writerCustodyChanged !== false) throw new Error("Product Reality cannot grant authority");
  }
  if (productRealityDigest(parsed) !== parsed.contentDigest) throw new Error("Product Reality digest mismatch");
  return parsed;
}
