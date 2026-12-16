import { describe, expect, it } from "vitest";
import {
  deploymentTargetForCapabilityRuntimeV1,
  evaluateCapabilityPublicationReadinessV1,
  hasMappedCapabilityRuntimeV1,
  isCapabilitySelectableV1,
  parseCapabilityRuntimeEvidenceReadbackV1,
  parseCapabilityLifecycleGraphV1,
  parseCapabilityLifecycleRecordV1,
  type CapabilityLifecycleRecordV1,
  type CapabilityRuntimeEvidenceReadbackV1,
} from "../src/capabilityLifecycleV1.js";

const NOW = Date.parse("2026-10-21T00:00:00.000Z");
const SOURCE_COMMIT = "a".repeat(40);
const INTEGRATION_DIGEST = "b".repeat(64);
const DEPLOYMENT_IDENTITY_DIGEST = "c".repeat(64);
const APPROVED_IDENTITY_DIGEST = "d".repeat(64);
const ARTIFACT_DIGEST = "e".repeat(64);
const POLICY_DIGEST = "f".repeat(64);
const REPORT_DIGEST = "9".repeat(64);

function integrationRecord(overrides: Partial<CapabilityLifecycleRecordV1> = {}): CapabilityLifecycleRecordV1 {
  return {
    contractVersion: 1,
    capabilityId: "LOCAL_REPO_READONLY",
    parentCapabilityId: null,
    categoryId: "engineering",
    displayName: "Repository read access",
    summary: "Read repository files and metadata.",
    status: "INTEGRATION_IN_PROGRESS",
    revision: 7,
    supportedRuntimeIds: ["planloop-mcp"],
    integrations: [{ runtimeId: "planloop-mcp", sourceCommit: SOURCE_COMMIT, integrationDigest: INTEGRATION_DIGEST }],
    publication: null,
    ...overrides,
  };
}

function runtimeIdTarget(runtimeId: string): "CLOUD" | "NATIVE_MCP" {
  return deploymentTargetForCapabilityRuntimeV1(runtimeId) ?? "CLOUD";
}

function readback(overrides: Partial<CapabilityRuntimeEvidenceReadbackV1> = {}): CapabilityRuntimeEvidenceReadbackV1 {
  return {
    contractVersion: 1,
    source: "CLOUD_AUTHORITATIVE",
    executionAuthority: false,
    capabilityId: "LOCAL_REPO_READONLY",
    runtimeId: "planloop-mcp",
    readAt: "2026-10-20T23:00:00.000Z",
    validUntil: "2026-10-22T00:00:00.000Z",
    integration: { sourceCommit: SOURCE_COMMIT, integrationDigest: INTEGRATION_DIGEST },
    deployment: {
      status: "PROVEN",
      target: runtimeIdTarget(overrides.runtimeId ?? "planloop-mcp"),
      deploymentId: "planloop-mcp-production-2026-10-20",
      sourceCommit: SOURCE_COMMIT,
      sourceTree: "1".repeat(40),
      identityDigest: DEPLOYMENT_IDENTITY_DIGEST,
      approvedIdentityDigest: APPROVED_IDENTITY_DIGEST,
      artifactDigest: ARTIFACT_DIGEST,
    },
    verification: {
      status: "PASS",
      sourceCommit: SOURCE_COMMIT,
      integrationDigest: INTEGRATION_DIGEST,
      deploymentIdentityDigest: APPROVED_IDENTITY_DIGEST,
      artifactDigest: ARTIFACT_DIGEST,
      verifierId: "planloop-mcp-contract-verifier",
      verifierVersion: "1.0.0",
      policyDigest: POLICY_DIGEST,
      reportDigest: REPORT_DIGEST,
      verifiedAt: "2026-10-20T23:00:00.000Z",
    },
    ...overrides,
  };
}

function publishedRecord(evidence: CapabilityRuntimeEvidenceReadbackV1): CapabilityLifecycleRecordV1 {
  const candidate = integrationRecord();
  const readiness = evaluateCapabilityPublicationReadinessV1({ capability: candidate, runtimeReadbacks: [evidence], now: NOW });
  if (!readiness.canPublish || !readiness.evidenceDigest) throw new Error("test fixture is not publishable");
  return {
    ...candidate,
    status: "PUBLISHED",
    revision: candidate.revision + 1,
    publication: {
      publicationRevision: 1,
      sourceRevision: candidate.revision,
      publishedAt: "2026-10-21T00:00:00.000Z",
      publishedByPlatformOwnerId: "platform-owner-1",
      evidenceDigest: readiness.evidenceDigest,
    },
  };
}

describe("capability lifecycle V1 publication evidence", () => {
  it("requires concrete runtime operation mapping and verified evidence for every supported runtime", () => {
    const unmapped = integrationRecord({
      capabilityId: "UNMAPPED_CAPABILITY",
      supportedRuntimeIds: ["codex-mcp"],
      integrations: [{ runtimeId: "codex-mcp", sourceCommit: SOURCE_COMMIT, integrationDigest: INTEGRATION_DIGEST }],
    });
    const missingEvidence = evaluateCapabilityPublicationReadinessV1({ capability: integrationRecord(), runtimeReadbacks: [], now: NOW });
    const unmappedReadiness = evaluateCapabilityPublicationReadinessV1({
      capability: unmapped,
      runtimeReadbacks: [readback({ capabilityId: "UNMAPPED_CAPABILITY" })],
      now: NOW,
    });

    expect(deploymentTargetForCapabilityRuntimeV1("planloop-cloud")).toBe("CLOUD");
    expect(deploymentTargetForCapabilityRuntimeV1("planloop-mcp")).toBe("NATIVE_MCP");
    expect(deploymentTargetForCapabilityRuntimeV1("codex-companion")).toBeNull();
    expect(missingEvidence.canPublish).toBe(false);
    expect(missingEvidence.blockers).toContain("RUNTIME_READBACK_MISSING");
    expect(unmappedReadiness.canPublish).toBe(false);
    expect(unmappedReadiness.blockers).toContain("RUNTIME_OPERATION_NOT_MAPPED");
  });

  it("accepts a UUID Railway deployment identifier in runtime evidence", () => {
    const deploymentId = "55555555-5555-4555-8555-555555555555";
    const value = readback({ deployment: { ...readback().deployment, deploymentId } });
    expect(parseCapabilityRuntimeEvidenceReadbackV1(value).deployment.deploymentId).toBe(deploymentId);
  });

  it("requires the declared runtime to implement an operation mapped to the capability", () => {
    const cloudRuntime = "planloop-cloud";
    const mismatchedRuntime = integrationRecord({
      supportedRuntimeIds: [cloudRuntime],
      integrations: [{ runtimeId: cloudRuntime, sourceCommit: SOURCE_COMMIT, integrationDigest: INTEGRATION_DIGEST }],
    });
    const readiness = evaluateCapabilityPublicationReadinessV1({
      capability: mismatchedRuntime,
      runtimeReadbacks: [readback({ runtimeId: cloudRuntime })],
      now: NOW,
    });

    expect(hasMappedCapabilityRuntimeV1("LOCAL_REPO_READONLY", "planloop-mcp")).toBe(true);
    expect(hasMappedCapabilityRuntimeV1("LOCAL_REPO_READONLY", cloudRuntime)).toBe(false);
    expect(hasMappedCapabilityRuntimeV1("CLOUD_SYNC", "planloop-cloud-native-mcp")).toBe(true);
    expect(readiness.canPublish).toBe(false);
    expect(readiness.blockers).toContain("RUNTIME_OPERATION_NOT_MAPPED");
  });

  it("requires fresh passing evidence bound to the declared source and deployment", () => {
    const expired = readback({ validUntil: "2026-10-20T23:59:59.000Z" });
    const wrongApprovedIdentity = readback({
      verification: {
        ...readback().verification,
        deploymentIdentityDigest: "8".repeat(64),
      },
    });
    const expiredReadiness = evaluateCapabilityPublicationReadinessV1({
      capability: integrationRecord(), runtimeReadbacks: [expired], now: NOW,
    });
    const mismatchedReadiness = evaluateCapabilityPublicationReadinessV1({
      capability: integrationRecord(), runtimeReadbacks: [wrongApprovedIdentity], now: NOW,
    });

    expect(expiredReadiness.blockers).toContain("EVIDENCE_EXPIRED");
    expect(mismatchedReadiness.blockers).toContain("VERIFICATION_EVIDENCE_MISMATCH");
  });

  it("keeps a published capability selectable across routine evidence refreshes but rejects changed verifier evidence", () => {
    const original = readback();
    const published = publishedRecord(original);
    const refreshed = readback({
      readAt: "2026-10-21T00:10:00.000Z",
      validUntil: "2026-10-23T00:10:00.000Z",
      verification: { ...original.verification, verifiedAt: "2026-10-21T00:10:00.000Z" },
    });
    const changedVerification = readback({
      verification: { ...original.verification, reportDigest: "8".repeat(64) },
    });

    expect(isCapabilitySelectableV1({ capability: published, runtimeReadbacks: [original], now: NOW })).toBe(true);
    expect(isCapabilitySelectableV1({ capability: published, runtimeReadbacks: [refreshed], now: NOW })).toBe(true);
    expect(isCapabilitySelectableV1({ capability: published, runtimeReadbacks: [changedVerification], now: NOW })).toBe(false);
    expect(isCapabilitySelectableV1({ capability: published, runtimeReadbacks: [original], now: Date.parse("2026-10-23T00:00:00.000Z") })).toBe(false);
  });

  it("rejects invalid publication revisions and malformed capability graphs", () => {
    const published = publishedRecord(readback());
    expect(() => parseCapabilityLifecycleRecordV1({
      ...published,
      publication: { ...published.publication, sourceRevision: published.revision },
    })).toThrow(/immediately preceding/);

    const root = integrationRecord({ capabilityId: "CAPABILITY_ROOT" });
    const child = integrationRecord({ capabilityId: "CAPABILITY_CHILD", parentCapabilityId: "CAPABILITY_ROOT" });
    const graph = parseCapabilityLifecycleGraphV1({ contractVersion: 1, revision: 8, capabilities: [root, child] });
    expect(graph.capabilities).toHaveLength(2);
    expect(() => parseCapabilityLifecycleGraphV1({
      contractVersion: 1,
      revision: 8,
      capabilities: [root, { ...child, parentCapabilityId: "MISSING_PARENT" }],
    })).toThrow(/parent is missing/);
  });
});
