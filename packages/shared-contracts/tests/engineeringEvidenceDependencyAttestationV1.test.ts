import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/goalBinding.js";
import { evaluateEngineeringEvidenceApplicability } from "../src/engineeringContextReconciliation.js";
import { createEngineeringEvidenceDependencyAttestationV1, parseEngineeringEvidenceDependencyAttestationV1 } from "../src/engineeringEvidenceDependencyAttestationV1.js";

const input = {
  organizationId: "org", workspaceId: "workspace", goalId: "goal", evidenceId: "evidence",
  payloadDigest: "a".repeat(64), producerId: "cloud.graph.verifier", observedAt: "2026-10-04T00:00:00.000Z",
  sourceRevision: "graph-1", sourceDigest: "b".repeat(64),
  dependencies: { goalVersionId: "version", repositoryBindingId: "binding" },
  dependencySources: { goalVersionId: { kind: "CLOUD_GOAL_AUTHORITY" as const, sourceRef: "GoalVersion:version" }, repositoryBindingId: { kind: "CLOUD_REPOSITORY_BINDING" as const, sourceRef: "GoalRepoBinding:binding" } },
};

function reseal(value: any): any {
  const { contentDigest: _, ...core } = value;
  return { ...core, contentDigest: createHash("sha256").update(canonicalJson(core)).digest("hex") };
}

describe("Engineering evidence dependency attestation V1", () => {
  it("requires only core correlation and roundtrips deterministically through JSON", () => {
    const envelope = createEngineeringEvidenceDependencyAttestationV1(input);
    expect(parseEngineeringEvidenceDependencyAttestationV1(JSON.parse(JSON.stringify(envelope)))).toEqual(envelope);
    expect(createEngineeringEvidenceDependencyAttestationV1(input).contentDigest).toBe(envelope.contentDigest);
    expect(Object.keys(envelope.dependencies)).toEqual(["goalVersionId", "repositoryBindingId"]);
    expect(Object.isFrozen(envelope.dependencies)).toBe(true);
    expect(evaluateEngineeringEvidenceApplicability({ evidence: envelope.dependencies, current: input.dependencies }).applicability).toBe("REUSABLE");
  });

  it("allows only genuinely declared optional dimensions with matching source references", () => {
    const envelope = createEngineeringEvidenceDependencyAttestationV1({ ...input,
      dependencies: { ...input.dependencies, head: "c".repeat(40), sourcePaths: ["src/證據.ts"], runtime: "node-24" },
      dependencySources: { ...input.dependencySources, head: { kind: "DESKTOP_ATTESTED_OBSERVATION", sourceRef: "signed-local-observation:1" }, sourcePaths: { kind: "EVIDENCE_PRODUCER", sourceRef: "verifier-report:1" }, runtime: { kind: "MANAGED_RUNTIME_OWNER", sourceRef: "runtime:1" } },
    });
    expect(envelope.dependencies.sourcePaths).toEqual(["src/證據.ts"]);
    expect(Object.isFrozen(envelope.dependencies.sourcePaths)).toBe(true);
    expect(evaluateEngineeringEvidenceApplicability({ evidence: envelope.dependencies, current: input.dependencies }).applicability).toBe("NOT_PROVEN");
  });

  it.each(["goalVersionId", "repositoryBindingId"])("rejects absent core %s even with a recomputed digest", key => {
    const envelope = structuredClone(createEngineeringEvidenceDependencyAttestationV1(input)) as any;
    delete envelope.dependencies[key]; delete envelope.dependencySources[key];
    expect(() => parseEngineeringEvidenceDependencyAttestationV1(reseal(envelope))).toThrow();
  });

  it.each(["missing", "extra", "unknown-kind"])("rejects %s dependency provenance", change => {
    const envelope: any = structuredClone(createEngineeringEvidenceDependencyAttestationV1(input));
    if (change === "missing") delete envelope.dependencySources.goalVersionId;
    if (change === "extra") envelope.dependencySources.head = { kind: "DESKTOP_ATTESTED_OBSERVATION", sourceRef: "x" };
    if (change === "unknown-kind") envelope.dependencySources.goalVersionId.kind = "CALLER_SAYS_SO";
    expect(() => parseEngineeringEvidenceDependencyAttestationV1(reseal(envelope))).toThrow();
  });

  it.each(["../escape", "/absolute", "a\\b", "a//b", "cafe\u0301.ts", "x".repeat(513)])("rejects unsafe or noncanonical source path %s", path => {
    const envelope: any = structuredClone(createEngineeringEvidenceDependencyAttestationV1(input));
    envelope.dependencies.sourcePaths = [path]; envelope.dependencySources.sourcePaths = { kind: "EVIDENCE_PRODUCER", sourceRef: "producer:1" };
    expect(() => parseEngineeringEvidenceDependencyAttestationV1(reseal(envelope))).toThrow();
  });

  it("rejects unknown fields and payload tampering instead of trusting a JSON shape", () => {
    const envelope = createEngineeringEvidenceDependencyAttestationV1(input);
    expect(() => parseEngineeringEvidenceDependencyAttestationV1({ ...envelope, sourceDigest: "c".repeat(64) })).toThrow(/digest mismatch/);
    expect(() => parseEngineeringEvidenceDependencyAttestationV1(reseal({ ...envelope, executionAuthority: true }))).toThrow(/unknown fields/);
    expect(() => parseEngineeringEvidenceDependencyAttestationV1(reseal({ ...envelope, observedAt: "2026-10-04" }))).toThrow(/timestamp/);
  });
});
