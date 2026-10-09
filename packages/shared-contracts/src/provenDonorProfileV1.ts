import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

export const PROVEN_DONOR_PROFILE_V1_KIND = "planloop.proven-donor-profile" as const;
export const PROVEN_DONOR_PROFILE_V1_VERSION = 1 as const;

export const PROVEN_DONOR_DISPOSITIONS_V1 = ["REUSE", "ADAPT", "REJECT"] as const;
export type ProvenDonorDispositionV1 = typeof PROVEN_DONOR_DISPOSITIONS_V1[number];

export const DONOR_SEMANTIC_KINDS_V1 = [
  "PRESENTATION_POLICY",
  "GEOMETRY_POLICY",
  "EXECUTION_OWNERSHIP",
  "EXECUTION_ESTIMATION",
  "OTHER",
] as const;
export type DonorSemanticKindV1 = typeof DONOR_SEMANTIC_KINDS_V1[number];

export interface ProvenDonorSourceIdentityV1 {
  readonly repositoryId: string;
  readonly displayName: string;
  readonly revision: string;
  readonly tree: string;
}

export interface ProvenDonorEvidenceRefV1 {
  readonly repositoryId: string;
  readonly revision: string;
  readonly path: string;
  readonly symbol: string;
}

export interface ProvenDonorCapabilityV1 {
  readonly capabilityId: string;
  readonly statement: string;
  readonly disposition: ProvenDonorDispositionV1;
  /** Null for REJECT; a proposed target capability identity for REUSE/ADAPT. */
  readonly targetCapabilityId: string | null;
  readonly evidenceRefs: readonly ProvenDonorEvidenceRefV1[];
}

/** Donor semantics are provenance only and never target canonical semantics. */
export interface DonorSemanticProvenanceV1 {
  readonly semanticId: string;
  readonly statement: string;
  readonly semanticKind: DonorSemanticKindV1;
  readonly capabilityId: string;
  readonly evidenceRefs: readonly ProvenDonorEvidenceRefV1[];
}

export interface ProvenDonorOwnershipMappingV1 {
  readonly capabilityId: string;
  readonly donorOwnerId: string;
  readonly targetOwnerId: string | null;
  readonly disposition: ProvenDonorDispositionV1;
}

export interface ProvenDonorAdaptationDeltaV1 {
  readonly capabilityId: string;
  readonly summary: string;
  readonly preservedPrinciples: readonly string[];
  readonly targetConstraints: readonly string[];
}

export interface ProvenDonorProfileV1 {
  readonly kind: typeof PROVEN_DONOR_PROFILE_V1_KIND;
  readonly version: typeof PROVEN_DONOR_PROFILE_V1_VERSION;
  readonly donorSourceIdentity: ProvenDonorSourceIdentityV1;
  readonly capabilities: readonly ProvenDonorCapabilityV1[];
  readonly semanticProvenance: readonly DonorSemanticProvenanceV1[];
  readonly ownershipMappings: readonly ProvenDonorOwnershipMappingV1[];
  readonly adaptationDeltas: readonly ProvenDonorAdaptationDeltaV1[];
  readonly profileDigest: string;
}

export type CreateProvenDonorProfileV1Input = Omit<ProvenDonorProfileV1, "profileDigest">;

type RecordValue = Record<string, unknown>;
const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;
const SYMBOL = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

function fail(message: string): never {
  throw new Error(`Invalid ProvenDonorProfileV1: ${message}`);
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: RecordValue, expected: readonly string[], name: string): void {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  if (actual.length !== sortedExpected.length || actual.some((key, index) => key !== sortedExpected[index])) {
    fail(`${name} has an unexpected shape`);
  }
}

function nonEmptyString(value: unknown, name: string, pattern?: RegExp): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    fail(`${name} must be a non-empty trimmed string`);
  }
  if (pattern && !pattern.test(value)) fail(`${name} has an invalid format`);
  return value;
}

function readDisposition(value: unknown, name: string): ProvenDonorDispositionV1 {
  if (typeof value !== "string" || !PROVEN_DONOR_DISPOSITIONS_V1.includes(value as ProvenDonorDispositionV1)) {
    fail(`${name} is invalid`);
  }
  return value as ProvenDonorDispositionV1;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeIdentity(value: unknown): ProvenDonorSourceIdentityV1 {
  if (!isRecord(value)) fail("donorSourceIdentity is invalid");
  exactKeys(value, ["repositoryId", "displayName", "revision", "tree"], "donorSourceIdentity");
  return {
    repositoryId: nonEmptyString(value.repositoryId, "repositoryId", ID),
    displayName: nonEmptyString(value.displayName, "displayName"),
    revision: nonEmptyString(value.revision, "revision", SHA1),
    tree: nonEmptyString(value.tree, "tree", SHA1),
  };
}

function normalizeEvidenceRefs(value: unknown, identity: ProvenDonorSourceIdentityV1, name: string): readonly ProvenDonorEvidenceRefV1[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${name} must include provenance references`);
  const refs = value.map((item, index): ProvenDonorEvidenceRefV1 => {
    if (!isRecord(item)) fail(`${name}[${index}] is invalid`);
    exactKeys(item, ["repositoryId", "revision", "path", "symbol"], `${name}[${index}]`);
    const repositoryId = nonEmptyString(item.repositoryId, `${name}[${index}].repositoryId`, ID);
    const revision = nonEmptyString(item.revision, `${name}[${index}].revision`, SHA1);
    const filePath = nonEmptyString(item.path, `${name}[${index}].path`);
    const symbol = nonEmptyString(item.symbol, `${name}[${index}].symbol`, SYMBOL);
    const components = filePath.split("/");
    if (filePath.startsWith("/") || filePath.includes("\\") || components.some(part => part === "" || part === "." || part === "..")) {
      fail(`${name}[${index}].path must be a normalized repository-relative path`);
    }
    if (repositoryId !== identity.repositoryId || revision !== identity.revision) {
      fail(`${name}[${index}] does not match the pinned donor revision`);
    }
    return { repositoryId, revision, path: filePath, symbol };
  });
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${ref.path}#${ref.symbol}`;
    if (seen.has(key)) fail(`${name} contains duplicate evidence references`);
    seen.add(key);
  }
  return refs.sort((left, right) => compareText(left.path, right.path) || compareText(left.symbol, right.symbol));
}

function normalizeCore(input: unknown): CreateProvenDonorProfileV1Input {
  if (!isRecord(input)) fail("root must be an object");
  exactKeys(input, [
    "kind", "version", "donorSourceIdentity", "capabilities", "semanticProvenance", "ownershipMappings", "adaptationDeltas",
  ], "root");
  if (input.kind !== PROVEN_DONOR_PROFILE_V1_KIND || input.version !== PROVEN_DONOR_PROFILE_V1_VERSION) {
    fail("kind or version is unsupported");
  }

  const donorSourceIdentity = normalizeIdentity(input.donorSourceIdentity);
  if (!Array.isArray(input.capabilities) || input.capabilities.length === 0) fail("capabilities must be non-empty");
  const capabilities = input.capabilities.map((item, index): ProvenDonorCapabilityV1 => {
    if (!isRecord(item)) fail(`capabilities[${index}] is invalid`);
    exactKeys(item, ["capabilityId", "statement", "disposition", "targetCapabilityId", "evidenceRefs"], `capabilities[${index}]`);
    const capabilityId = nonEmptyString(item.capabilityId, `capabilities[${index}].capabilityId`, ID);
    const disposition = readDisposition(item.disposition, `capabilities[${index}].disposition`);
    const targetCapabilityId = item.targetCapabilityId === null
      ? null
      : nonEmptyString(item.targetCapabilityId, `capabilities[${index}].targetCapabilityId`, ID);
    if ((disposition === "REJECT") !== (targetCapabilityId === null)) {
      fail(`capabilities[${index}] targetCapabilityId must be null only for REJECT`);
    }
    return {
      capabilityId,
      statement: nonEmptyString(item.statement, `capabilities[${index}].statement`),
      disposition,
      targetCapabilityId,
      evidenceRefs: normalizeEvidenceRefs(item.evidenceRefs, donorSourceIdentity, `capabilities[${index}].evidenceRefs`),
    };
  }).sort((left, right) => compareText(left.capabilityId, right.capabilityId));
  const capabilityIds = new Set<string>();
  for (const capability of capabilities) {
    if (capabilityIds.has(capability.capabilityId)) fail("capabilityId values must be unique");
    capabilityIds.add(capability.capabilityId);
  }

  if (!Array.isArray(input.semanticProvenance)) fail("semanticProvenance must be an array");
  const semanticProvenance = input.semanticProvenance.map((item, index): DonorSemanticProvenanceV1 => {
    if (!isRecord(item)) fail(`semanticProvenance[${index}] is invalid`);
    exactKeys(item, ["semanticId", "statement", "semanticKind", "capabilityId", "evidenceRefs"], `semanticProvenance[${index}]`);
    const semanticId = nonEmptyString(item.semanticId, `semanticProvenance[${index}].semanticId`, ID);
    const capabilityId = nonEmptyString(item.capabilityId, `semanticProvenance[${index}].capabilityId`, ID);
    if (!capabilityIds.has(capabilityId)) fail(`semanticProvenance[${index}] references an unknown capability`);
    const capabilityEvidenceKeys = new Set(capabilities
      .find(capability => capability.capabilityId === capabilityId)!
      .evidenceRefs
      .map(reference => `${reference.path}#${reference.symbol}`));
    if (typeof item.semanticKind !== "string" || !DONOR_SEMANTIC_KINDS_V1.includes(item.semanticKind as DonorSemanticKindV1)) {
      fail(`semanticProvenance[${index}].semanticKind is invalid`);
    }
    const evidenceRefs = normalizeEvidenceRefs(item.evidenceRefs, donorSourceIdentity, `semanticProvenance[${index}].evidenceRefs`);
    if (evidenceRefs.some(reference => !capabilityEvidenceKeys.has(`${reference.path}#${reference.symbol}`))) {
      fail(`semanticProvenance[${index}] evidence must be included in its capability provenance`);
    }
    return {
      semanticId,
      statement: nonEmptyString(item.statement, `semanticProvenance[${index}].statement`),
      semanticKind: item.semanticKind as DonorSemanticKindV1,
      capabilityId,
      evidenceRefs,
    };
  }).sort((left, right) => compareText(left.semanticId, right.semanticId));
  const semanticIds = new Set<string>();
  for (const semantic of semanticProvenance) {
    if (semanticIds.has(semantic.semanticId)) fail("semanticId values must be unique");
    semanticIds.add(semantic.semanticId);
  }

  if (!Array.isArray(input.ownershipMappings)) fail("ownershipMappings must be an array");
  const ownershipMappings = input.ownershipMappings.map((item, index): ProvenDonorOwnershipMappingV1 => {
    if (!isRecord(item)) fail(`ownershipMappings[${index}] is invalid`);
    exactKeys(item, ["capabilityId", "donorOwnerId", "targetOwnerId", "disposition"], `ownershipMappings[${index}]`);
    const capabilityId = nonEmptyString(item.capabilityId, `ownershipMappings[${index}].capabilityId`, ID);
    if (!capabilityIds.has(capabilityId)) fail(`ownershipMappings[${index}] references an unknown capability`);
    const disposition = readDisposition(item.disposition, `ownershipMappings[${index}].disposition`);
    const targetOwnerId = item.targetOwnerId === null
      ? null
      : nonEmptyString(item.targetOwnerId, `ownershipMappings[${index}].targetOwnerId`, ID);
    if ((disposition === "REJECT") !== (targetOwnerId === null)) fail(`ownershipMappings[${index}] targetOwnerId must be null only for REJECT`);
    return {
      capabilityId,
      donorOwnerId: nonEmptyString(item.donorOwnerId, `ownershipMappings[${index}].donorOwnerId`, ID),
      targetOwnerId,
      disposition,
    };
  }).sort((left, right) => compareText(left.capabilityId, right.capabilityId));
  if (ownershipMappings.length !== capabilities.length) fail("every capability must have exactly one ownership mapping");
  const ownershipByCapability = new Map<string, ProvenDonorOwnershipMappingV1>();
  for (const mapping of ownershipMappings) {
    if (ownershipByCapability.has(mapping.capabilityId)) fail("ownership mapping capabilityId values must be unique");
    ownershipByCapability.set(mapping.capabilityId, mapping);
  }
  for (const capability of capabilities) {
    const mapping = ownershipByCapability.get(capability.capabilityId);
    if (!mapping || mapping.disposition !== capability.disposition) fail(`ownership mapping does not match ${capability.capabilityId} disposition`);
  }

  if (!Array.isArray(input.adaptationDeltas)) fail("adaptationDeltas must be an array");
  const adaptationDeltas = input.adaptationDeltas.map((item, index): ProvenDonorAdaptationDeltaV1 => {
    if (!isRecord(item)) fail(`adaptationDeltas[${index}] is invalid`);
    exactKeys(item, ["capabilityId", "summary", "preservedPrinciples", "targetConstraints"], `adaptationDeltas[${index}]`);
    const capabilityId = nonEmptyString(item.capabilityId, `adaptationDeltas[${index}].capabilityId`, ID);
    if (!capabilityIds.has(capabilityId)) fail(`adaptationDeltas[${index}] references an unknown capability`);
    const readUniqueStrings = (value: unknown, field: string): readonly string[] => {
      if (!Array.isArray(value) || value.length === 0) fail(`adaptationDeltas[${index}].${field} must be non-empty`);
      const values = value.map((entry, entryIndex) => nonEmptyString(entry, `adaptationDeltas[${index}].${field}[${entryIndex}]`));
      if (new Set(values).size !== values.length) fail(`adaptationDeltas[${index}].${field} values must be unique`);
      return values.sort(compareText);
    };
    return {
      capabilityId,
      summary: nonEmptyString(item.summary, `adaptationDeltas[${index}].summary`),
      preservedPrinciples: readUniqueStrings(item.preservedPrinciples, "preservedPrinciples"),
      targetConstraints: readUniqueStrings(item.targetConstraints, "targetConstraints"),
    };
  }).sort((left, right) => compareText(left.capabilityId, right.capabilityId));
  const deltaByCapability = new Map<string, ProvenDonorAdaptationDeltaV1>();
  for (const delta of adaptationDeltas) {
    if (deltaByCapability.has(delta.capabilityId)) fail("adaptation delta capabilityId values must be unique");
    deltaByCapability.set(delta.capabilityId, delta);
  }
  for (const capability of capabilities) {
    const hasDelta = deltaByCapability.has(capability.capabilityId);
    if ((capability.disposition === "ADAPT") !== hasDelta) {
      fail(`${capability.capabilityId} requires an adaptation delta exactly when disposition is ADAPT`);
    }
  }

  return {
    kind: PROVEN_DONOR_PROFILE_V1_KIND,
    version: PROVEN_DONOR_PROFILE_V1_VERSION,
    donorSourceIdentity,
    capabilities,
    semanticProvenance,
    ownershipMappings,
    adaptationDeltas,
  };
}

function profileDigestFor(core: CreateProvenDonorProfileV1Input): string {
  const bytes = canonicalContractBytes("PROVEN_DONOR_PROFILE", [["profile", JSON.stringify(core)]]);
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

export function createProvenDonorProfileV1(input: CreateProvenDonorProfileV1Input): ProvenDonorProfileV1 {
  const core = normalizeCore(input);
  return { ...core, profileDigest: profileDigestFor(core) };
}

export function parseProvenDonorProfileV1(input: unknown): ProvenDonorProfileV1 {
  if (!isRecord(input)) fail("root must be an object");
  exactKeys(input, [
    "kind", "version", "donorSourceIdentity", "capabilities", "semanticProvenance", "ownershipMappings", "adaptationDeltas", "profileDigest",
  ], "root");
  const core = normalizeCore({
    kind: input.kind,
    version: input.version,
    donorSourceIdentity: input.donorSourceIdentity,
    capabilities: input.capabilities,
    semanticProvenance: input.semanticProvenance,
    ownershipMappings: input.ownershipMappings,
    adaptationDeltas: input.adaptationDeltas,
  });
  if (typeof input.profileDigest !== "string" || !SHA256.test(input.profileDigest)) fail("profileDigest is invalid");
  const expectedDigest = profileDigestFor(core);
  if (input.profileDigest !== expectedDigest) fail("profileDigest does not match the canonical profile");
  return { ...core, profileDigest: expectedDigest };
}
