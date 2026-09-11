import { describe, expect, it } from "vitest";
import {
  existingDesignGuardDigest,
  parseExistingDesignGuardReadback,
  resolveExistingDesignGuard,
  resolveProductReality,
} from "../src/index.js";
import type { DesignEvidence, DesignInvariant, DesignSurface } from "../src/existingDesignGuard.js";

const HEAD = "a".repeat(40);
const REPOSITORY_ID = "11111111-1111-4111-8111-111111111111";
const OBSERVED_AT = "2026-09-11T00:00:00.000Z";

function productReality(result: "EXISTING_PRODUCT" | "GREENFIELD_PROVEN" | "PRODUCT_REALITY_NOT_PROVEN") {
  const evidence = result === "EXISTING_PRODUCT"
    ? [{ kind: "SOURCE_STRUCTURE" as const, status: "PROVEN" as const, sourceReference: "test.source", sourceRevision: HEAD, observedAt: OBSERVED_AT, payloadDigest: null, detail: "source" }]
    : result === "GREENFIELD_PROVEN"
      ? [{ kind: "EXPLICIT_GREENFIELD_DECLARATION" as const, status: "PROVEN" as const, sourceReference: "test.greenfield", sourceRevision: null, observedAt: OBSERVED_AT, payloadDigest: null, detail: "explicit" }]
      : [];
  return resolveProductReality({
    source: "LOCAL_READONLY_GIT",
    observedAt: OBSERVED_AT,
    repositoryIdentity: {
      status: "PROVEN",
      repositoryId: REPOSITORY_ID,
      remoteIdentity: "local:test",
      branch: "main",
      head: HEAD,
      cleanliness: "CLEAN",
      provenance: { sourceReference: "test.git", sourceRevision: HEAD, observedAt: OBSERVED_AT, payloadDigest: null },
    },
    planloopContinuity: "NOT_PROVEN",
    evidence,
  });
}

function evidence(status: "PROVEN" | "PARTIAL" | "NOT_PROVEN", domain: DesignEvidence["domain"], ref: string, observedAt = OBSERVED_AT): DesignEvidence {
  return { domain, status, source_reference: ref, source_revision: HEAD, observed_at: observedAt, payload_digest: null, detail: `${domain} evidence` };
}

function invariant(status: DesignInvariant["status"], refs: string[], runtime = false): DesignInvariant {
  return {
    id: "design.test.claim",
    status,
    claim: "A bounded design claim",
    evidence_domains: ["SOURCE_IMPLEMENTATION"],
    evidence_refs: refs,
    known_constraints: [],
    runtime_verification_required: runtime,
  };
}

function surface(status: DesignSurface["evidence_status"], refs: string[], runtime = false): DesignSurface {
  return {
    surface_identity: "TestSurface",
    evidence_status: status,
    evidence_sources: refs,
    known_constraints: [],
    runtime_verification_required: runtime,
  };
}

describe("Existing Design Guard resolution", () => {
it("preserves source/runtime boundaries and authority denial", () => {
  const readback = resolveExistingDesignGuard({
    product_reality: productReality("EXISTING_PRODUCT"),
    observed_at: OBSERVED_AT,
    evidence: [
      evidence("PARTIAL", "SOURCE_IMPLEMENTATION", "test.source-impl"),
      evidence("NOT_PROVEN", "RUNTIME_SURFACE", "test.runtime"),
      evidence("NOT_PROVEN", "RESPONSIVE_BEHAVIOR", "test.responsive"),
    ],
    invariants: [
      invariant("PROVEN", ["test.source-impl"]),
      invariant("PROVEN", ["test.runtime"], true),
      invariant("NOT_PROVEN", ["test.responsive"]),
    ],
    surfaces: [surface("PROVEN", ["test.source-impl"])],
  });

  expect(readback.evidence.completeness).toBe("PARTIAL");
  expect(readback.evidence.freshness).toBe("NOT_PROVEN");
  expect(readback.invariants.proven.length).toBe(0);
  expect(readback.invariants.partial.length).toBe(2);
  expect(readback.invariants.not_proven.length).toBe(1);
  expect(readback.surfaces[0]?.evidence_status).toBe("PARTIAL");
  expect(readback.downstream_guard).toEqual({
    preserve_proven_design: true,
    partial_design_requires_reverification: true,
    unknown_design_must_not_be_invented: true,
  });
  expect(readback.authority_summary).toEqual({
    goal_created: false,
    intent_created: false,
    execution_authorized: false,
    writer_custody_changed: false,
  });
  expect(existingDesignGuardDigest(readback)).toBe(readback.content_digest);
});

it("allows runtime-attested fresh evidence to prove a bounded design claim", () => {
  const readback = resolveExistingDesignGuard({
    product_reality: productReality("EXISTING_PRODUCT"),
    observed_at: OBSERVED_AT,
    evidence: [
      evidence("PROVEN", "RUNTIME_SURFACE", "test.runtime"),
      evidence("PROVEN", "SOURCE_IMPLEMENTATION", "test.source-impl"),
    ],
    invariants: [invariant("PROVEN", ["test.runtime"], true)],
    surfaces: [surface("PROVEN", ["test.runtime"], true)],
  });
  expect(readback.evidence.freshness).toBe("FRESH");
  expect(readback.evidence.completeness).toBe("COMPLETE");
  expect(readback.invariants.proven.length).toBe(1);
  expect(readback.surfaces[0]?.evidence_status).toBe("PROVEN");
});

it("lowers freshness for stale design evidence and cannot remain PROVEN", () => {
  const readback = resolveExistingDesignGuard({
    product_reality: productReality("EXISTING_PRODUCT"),
    observed_at: OBSERVED_AT,
    evidence: [evidence("PROVEN", "RUNTIME_SURFACE", "test.runtime", "2026-01-01T00:00:00.000Z")],
    invariants: [invariant("PROVEN", ["test.runtime"], true)],
    surfaces: [surface("PROVEN", ["test.runtime"], true)],
  });
  expect(readback.evidence.freshness).toBe("STALE");
  expect(readback.invariants.proven.length).toBe(0);
  expect(readback.invariants.partial.length).toBe(1);
});

it("does not upgrade non-existing product reality from design evidence", () => {
  const readback = resolveExistingDesignGuard({
    product_reality: productReality("GREENFIELD_PROVEN"),
    observed_at: OBSERVED_AT,
    evidence: [evidence("PROVEN", "RUNTIME_SURFACE", "test.runtime")],
    invariants: [invariant("PROVEN", ["test.runtime"], true)],
    surfaces: [surface("PROVEN", ["test.runtime"], true)],
  });
  expect(readback.invariants.proven.length).toBe(0);
  expect(readback.invariants.not_proven.length).toBe(1);
  expect(readback.surfaces[0]?.evidence_status).toBe("NOT_PROVEN");
  expect(readback.evidence.completeness).toBe("PARTIAL");
});

it("rejects weakened authority, bucket mismatch, and digest tampering", () => {
  const readback = resolveExistingDesignGuard({
    product_reality: productReality("EXISTING_PRODUCT"),
    observed_at: OBSERVED_AT,
    evidence: [evidence("PARTIAL", "SOURCE_IMPLEMENTATION", "test.source-impl")],
    invariants: [invariant("PARTIAL", ["test.source-impl"])],
    surfaces: [],
  });

  expect(parseExistingDesignGuardReadback(readback)).toEqual(readback);
  const weakened = structuredClone(readback) as unknown as Record<string, unknown>;
  weakened.content_digest = "b".repeat(64);
  expect(() => parseExistingDesignGuardReadback(weakened)).toThrow(/digest mismatch/);

  const bucketMismatch = structuredClone(readback) as Record<string, any>;
  bucketMismatch.invariants.proven = [readback.invariants.partial[0]];
  bucketMismatch.invariants.partial = [];
  bucketMismatch.content_digest = existingDesignGuardDigest(bucketMismatch as any);
  expect(() => parseExistingDesignGuardReadback(bucketMismatch)).toThrow(/status bucket mismatch/);

  const authority = structuredClone(readback) as Record<string, any>;
  authority.authority_summary.execution_authorized = true;
  authority.content_digest = existingDesignGuardDigest(authority as any);
  expect(() => parseExistingDesignGuardReadback(authority)).toThrow(/cannot grant authority/);
});
});
