import { describe, expect, it } from "vitest";
import {
  createDeploymentCustodyRecord,
  parseDeploymentCustodyRecord,
} from "../src/deploymentCustody.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const sourceCommit = "a".repeat(40);
const sourceTree = "b".repeat(40);
const digest = "c".repeat(64);

function input(overrides: Record<string, unknown> = {}) {
  return {
    deploymentId: "6ab2e0931402ed954d3fe55c",
    environment: "production",
    service: "planloop-cloud",
    sourceCommit,
    sourceTree,
    sourceDiffDigest: null,
    buildContextDigest: null,
    imageDigest: null,
    runtimeManifestDigest: null,
    ...overrides,
  } as any;
}

describe("deployment custody contract", () => {
  it("projects a source-bound but incomplete deployment as PARTIAL", () => {
    const record = createDeploymentCustodyRecord(organizationId, input(), "2026-09-23T00:00:00.000Z");
    expect(record.classification).toBe("PARTIAL");
    expect(record.missingEdges).toEqual(["SOURCE_DIFF", "BUILD_CONTEXT", "IMAGE_DIGEST", "RUNTIME_MANIFEST"]);
    expect(record.recordDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(parseDeploymentCustodyRecord(record)).toEqual(record);
  });

  it("does not infer missing source or runtime identity", () => {
    const record = createDeploymentCustodyRecord(organizationId, input({ sourceCommit: null, sourceTree: null }), "2026-09-23T00:00:00.000Z");
    expect(record.classification).toBe("NOT_PROVEN");
    expect(record.missingEdges.slice(0, 2)).toEqual(["SOURCE_COMMIT", "SOURCE_TREE"]);
  });

  it("projects COMPLETE only when every custody edge is explicit", () => {
    const record = createDeploymentCustodyRecord(organizationId, input({ sourceDiffDigest: digest, buildContextDigest: digest, imageDigest: `sha256:${digest}`, runtimeManifestDigest: digest }), "2026-09-23T00:00:00.000Z");
    expect(record.classification).toBe("COMPLETE");
    expect(record.missingEdges).toEqual([]);
  });

  it("fails closed when derived metadata is altered", () => {
    const record = createDeploymentCustodyRecord(organizationId, input(), "2026-09-23T00:00:00.000Z");
    expect(() => parseDeploymentCustodyRecord({ ...record, classification: "COMPLETE" })).toThrow("DERIVED_VALUE_MISMATCH");
    expect(() => parseDeploymentCustodyRecord({ ...record, recordDigest: digest })).toThrow("DIGEST_MISMATCH");
  });
});
