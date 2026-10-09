import { createHash } from "node:crypto";

export const UI_SOURCE_SEMANTIC_BINDING_V1_VERSION = 1 as const;

// The current shared source graph contract exposes canonical paths and symbol IDs.
// Component/module selectors are intentionally deferred until a stable ID
// contract exists for them.
export const UI_SOURCE_SELECTOR_KINDS_V1 = ["path", "symbol"] as const;
export type UiSourceSelectorKindV1 = typeof UI_SOURCE_SELECTOR_KINDS_V1[number];

/** Exact source identities only; this contract does not define glob matching. */
export interface UiSourceSelectorV1 {
  readonly kind: UiSourceSelectorKindV1;
  readonly value: string;
}

export interface UiSourceSemanticBindingEntryV1 {
  readonly uiSurfaceId: string;
  readonly semanticId: string;
  readonly sourceSelectors: readonly UiSourceSelectorV1[];
}

/** Immutable, revisioned mapping from source identities to existing UI semantics. */
export interface UiSourceSemanticBindingV1 {
  readonly bindingRevision: number;
  readonly bindingDigest: string;
  readonly bindings: readonly UiSourceSemanticBindingEntryV1[];
}

export interface UiSourceSemanticIdentityReferenceV1 {
  readonly uiSurfaceId: string;
  readonly semanticId: string;
}

export type UiSourceChangeSetStateV1 = "CURRENT_COMPLETE" | "STALE" | "INCOMPLETE" | "UNKNOWN";

export type UiSourceSemanticImpactV1 =
  | {
      readonly disposition: "IMPACT_SCOPED_VERIFICATION";
      readonly bindingRevision: number;
      readonly bindingDigest: string;
      readonly affected: readonly UiSourceSemanticIdentityReferenceV1[];
    }
  | {
      readonly disposition: "EXPAND_SCOPE";
      readonly reason:
        | "BINDING_MISSING_OR_INVALID"
        | "BINDING_REVISION_STALE"
        | "CHANGE_SET_NOT_CURRENT_AND_COMPLETE"
        | "CHANGE_SET_MISSING_OR_INVALID"
        | "UI_SEMANTIC_IDENTITIES_MISSING_OR_INVALID"
        | "UI_SEMANTIC_MAPPING_INCOMPLETE"
        | "SOURCE_NOT_MAPPED";
    };

const BINDING_KEYS = ["bindingRevision", "bindingDigest", "bindings"] as const;
const BINDING_ENTRY_KEYS = ["uiSurfaceId", "semanticId", "sourceSelectors"] as const;
const SOURCE_SELECTOR_KEYS = ["kind", "value"] as const;
const STABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function compareUtf8Bytes(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return a.length - b.length;
}

function identity(value: unknown, name: string): string {
  if (typeof value !== "string" || value !== value.trim() || value !== value.normalize("NFC")
    || !STABLE_ID_PATTERN.test(value) || Buffer.byteLength(value, "utf8") > 256) {
    throw new Error(`${name} is invalid`);
  }
  return value;
}

function canonicalRepositoryPath(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()
    || value !== value.normalize("NFC") || value.includes("\\") || value.startsWith("/")
    || /[\u0000-\u001f\u007f]/u.test(value) || /[*?]/u.test(value)
    || Buffer.byteLength(value, "utf8") > 4_096) {
    throw new Error(`${name} must be an exact canonical repository-relative path`);
  }
  const segments = value.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new Error(`${name} must be an exact canonical repository-relative path`);
  }
  return value;
}

export function parseUiSourceSelectorV1(value: unknown, name = "sourceSelector"): UiSourceSelectorV1 {
  const root = record(value, name);
  exact(root, SOURCE_SELECTOR_KEYS, name);
  if (typeof root.kind !== "string" || !(UI_SOURCE_SELECTOR_KINDS_V1 as readonly string[]).includes(root.kind)) {
    throw new Error(`${name}.kind is invalid`);
  }
  const kind = root.kind as UiSourceSelectorKindV1;
  const selectorValue = kind === "path"
    ? canonicalRepositoryPath(root.value, `${name}.value`)
    : identity(root.value, `${name}.value`);
  return { kind, value: selectorValue };
}

function selectorKey(selector: UiSourceSelectorV1): string {
  return `${selector.kind}\u0000${selector.value}`;
}

function parseBindingEntries(value: unknown): UiSourceSemanticBindingEntryV1[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 256) {
    throw new Error("bindings must be a non-empty bounded array");
  }
  const bindingKeys = new Set<string>();
  const parsed = value.map((raw, index) => {
    const name = `bindings[${index}]`;
    const item = record(raw, name);
    exact(item, BINDING_ENTRY_KEYS, name);
    const uiSurfaceId = identity(item.uiSurfaceId, `${name}.uiSurfaceId`);
    const semanticId = identity(item.semanticId, `${name}.semanticId`);
    const pairKey = `${uiSurfaceId}\u0000${semanticId}`;
    if (bindingKeys.has(pairKey)) throw new Error(`duplicate UI source semantic binding ${uiSurfaceId}/${semanticId}`);
    bindingKeys.add(pairKey);

    if (!Array.isArray(item.sourceSelectors) || item.sourceSelectors.length === 0 || item.sourceSelectors.length > 64) {
      throw new Error(`${name}.sourceSelectors must be a non-empty bounded array`);
    }
    const sourceSelectors = item.sourceSelectors.map((selector, selectorIndex) =>
      parseUiSourceSelectorV1(selector, `${name}.sourceSelectors[${selectorIndex}]`));
    const selectorKeys = sourceSelectors.map(selectorKey);
    if (new Set(selectorKeys).size !== selectorKeys.length) throw new Error(`${name}.sourceSelectors contains duplicates`);
    sourceSelectors.sort((left, right) => compareUtf8Bytes(left.kind, right.kind) || compareUtf8Bytes(left.value, right.value));
    return { uiSurfaceId, semanticId, sourceSelectors };
  });
  return parsed.sort((left, right) =>
    compareUtf8Bytes(left.uiSurfaceId, right.uiSurfaceId) || compareUtf8Bytes(left.semanticId, right.semanticId));
}

function canonicalBindingPayload(bindingRevision: number, bindings: readonly UiSourceSemanticBindingEntryV1[]): string {
  // All fields have already been parsed into this exact shape and both arrays
  // are ordered, so a fixed-key JSON projection is a stable digest input.
  return JSON.stringify({
    bindingRevision,
    bindings: bindings.map((binding) => ({
      uiSurfaceId: binding.uiSurfaceId,
      semanticId: binding.semanticId,
      sourceSelectors: binding.sourceSelectors.map((selector) => ({ kind: selector.kind, value: selector.value })),
    })),
  });
}

function bindingDigest(bindingRevision: number, bindings: readonly UiSourceSemanticBindingEntryV1[]): string {
  return createHash("sha256").update(canonicalBindingPayload(bindingRevision, bindings), "utf8").digest("hex");
}

/** Build a canonical binding and its digest from source-reviewed mapping rows. */
export function createUiSourceSemanticBindingV1(input: {
  readonly bindingRevision: number;
  readonly bindings: readonly UiSourceSemanticBindingEntryV1[];
}): UiSourceSemanticBindingV1 {
  if (!Number.isSafeInteger(input.bindingRevision) || input.bindingRevision < 1) {
    throw new Error("bindingRevision must be a positive safe integer");
  }
  const bindings = parseBindingEntries(input.bindings);
  return {
    bindingRevision: input.bindingRevision,
    bindingDigest: bindingDigest(input.bindingRevision, bindings),
    bindings,
  };
}

/** Parse, canonicalize and verify an immutable UI source binding. */
export function parseUiSourceSemanticBindingV1(value: unknown): UiSourceSemanticBindingV1 {
  const root = record(value, "uiSourceSemanticBinding");
  exact(root, BINDING_KEYS, "uiSourceSemanticBinding");
  if (typeof root.bindingRevision !== "number" || !Number.isSafeInteger(root.bindingRevision) || root.bindingRevision < 1) {
    throw new Error("uiSourceSemanticBinding.bindingRevision must be a positive safe integer");
  }
  if (typeof root.bindingDigest !== "string" || !DIGEST_PATTERN.test(root.bindingDigest)) {
    throw new Error("uiSourceSemanticBinding.bindingDigest is invalid");
  }
  const bindings = parseBindingEntries(root.bindings);
  const expectedDigest = bindingDigest(root.bindingRevision as number, bindings);
  if (root.bindingDigest !== expectedDigest) throw new Error("uiSourceSemanticBinding.bindingDigest does not match its canonical payload");
  return { bindingRevision: root.bindingRevision as number, bindingDigest: expectedDigest, bindings };
}

/** Ensure every source mapping names an existing UI surface/semantic pair. */
export function assertUiSourceSemanticBindingReferences(
  binding: UiSourceSemanticBindingV1 | undefined,
  identities: readonly UiSourceSemanticIdentityReferenceV1[] | undefined,
): void {
  if (!binding) return;
  if (!identities?.length) throw new Error("uiSourceSemanticBinding requires uiSemanticIdentities");
  const identityKeys = new Set(identities.map((item, index) =>
    `${identity(item.uiSurfaceId, `uiSemanticIdentities[${index}].uiSurfaceId`)}\u0000${identity(item.semanticId, `uiSemanticIdentities[${index}].semanticId`)}`));
  for (const row of binding.bindings) {
    if (!identityKeys.has(`${row.uiSurfaceId}\u0000${row.semanticId}`)) {
      throw new Error(`uiSourceSemanticBinding references unknown UI semantic identity ${row.uiSurfaceId}/${row.semanticId}`);
    }
  }
}

/**
 * Map a complete, current set of exact source identities to UI semantics.
 * Any missing, stale, incomplete or unmatched input expands the verification
 * scope; an empty match is never interpreted as proof of non-applicability.
 */
export function resolveUiSourceSemanticImpactV1(input: {
  readonly binding?: unknown;
  readonly currentBindingRevision?: unknown;
  readonly currentBindingDigest?: unknown;
  readonly changeSetState?: unknown;
  readonly changedSourceSelectors?: unknown;
  readonly uiSemanticIdentities?: readonly UiSourceSemanticIdentityReferenceV1[];
}): UiSourceSemanticImpactV1 {
  let binding: UiSourceSemanticBindingV1;
  try {
    if (input.binding === undefined || input.binding === null) throw new Error("missing binding");
    binding = parseUiSourceSemanticBindingV1(input.binding);
  } catch {
    return { disposition: "EXPAND_SCOPE", reason: "BINDING_MISSING_OR_INVALID" };
  }
  if (typeof input.currentBindingRevision !== "number" || !Number.isSafeInteger(input.currentBindingRevision)
    || input.currentBindingRevision !== binding.bindingRevision || input.currentBindingDigest !== binding.bindingDigest) {
    return { disposition: "EXPAND_SCOPE", reason: "BINDING_REVISION_STALE" };
  }
  if (input.changeSetState !== "CURRENT_COMPLETE") {
    return { disposition: "EXPAND_SCOPE", reason: "CHANGE_SET_NOT_CURRENT_AND_COMPLETE" };
  }
  if (!Array.isArray(input.changedSourceSelectors) || input.changedSourceSelectors.length === 0 || input.changedSourceSelectors.length > 2_048) {
    return { disposition: "EXPAND_SCOPE", reason: "CHANGE_SET_MISSING_OR_INVALID" };
  }
  const identities = input.uiSemanticIdentities;
  if (!identities?.length) return { disposition: "EXPAND_SCOPE", reason: "UI_SEMANTIC_IDENTITIES_MISSING_OR_INVALID" };
  try {
    assertUiSourceSemanticBindingReferences(binding, identities);
  } catch {
    return { disposition: "EXPAND_SCOPE", reason: "UI_SEMANTIC_IDENTITIES_MISSING_OR_INVALID" };
  }
  const boundIdentityKeys = new Set(binding.bindings.map((row) => `${row.uiSurfaceId}\u0000${row.semanticId}`));
  const allIdentityKeys = new Set(identities.map((item) => `${item.uiSurfaceId}\u0000${item.semanticId}`));
  if ([...allIdentityKeys].some((key) => !boundIdentityKeys.has(key))) {
    return { disposition: "EXPAND_SCOPE", reason: "UI_SEMANTIC_MAPPING_INCOMPLETE" };
  }

  let changed: UiSourceSelectorV1[];
  try {
    changed = input.changedSourceSelectors.map((selector, index) => parseUiSourceSelectorV1(selector, `changedSourceSelectors[${index}]`));
  } catch {
    return { disposition: "EXPAND_SCOPE", reason: "CHANGE_SET_MISSING_OR_INVALID" };
  }

  const affected = new Map<string, UiSourceSemanticIdentityReferenceV1>();
  for (const selector of changed) {
    const key = selectorKey(selector);
    const matches = binding.bindings.filter((row) => row.sourceSelectors.some((candidate) => selectorKey(candidate) === key));
    if (matches.length === 0) return { disposition: "EXPAND_SCOPE", reason: "SOURCE_NOT_MAPPED" };
    for (const row of matches) affected.set(`${row.uiSurfaceId}\u0000${row.semanticId}`, { uiSurfaceId: row.uiSurfaceId, semanticId: row.semanticId });
  }

  return {
    disposition: "IMPACT_SCOPED_VERIFICATION",
    bindingRevision: binding.bindingRevision,
    bindingDigest: binding.bindingDigest,
    affected: [...affected.values()].sort((left, right) =>
      compareUtf8Bytes(left.uiSurfaceId, right.uiSurfaceId) || compareUtf8Bytes(left.semanticId, right.semanticId)),
  };
}
