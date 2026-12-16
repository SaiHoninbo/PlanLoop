import { describe, expect, it } from "vitest";
import {
  assertCapabilityLifecycleTransitionV1,
  isCapabilitySelectableV1,
  parseCapabilityLifecycleRecordV1,
  type CapabilityLifecycleRecordV1,
  type CapabilityLifecycleStatusV1,
} from "../src/capabilityLifecycleV1.js";

function record(
  status: CapabilityLifecycleStatusV1,
  revision: number,
  publication: CapabilityLifecycleRecordV1["publication"] = null,
): CapabilityLifecycleRecordV1 {
  return {
    contractVersion: 1,
    capabilityId: "LOCAL_REPO_READONLY",
    parentCapabilityId: null,
    categoryId: "engineering",
    displayName: "Repository read access",
    summary: "Read repository files and metadata.",
    status,
    revision,
    supportedRuntimeIds: ["planloop-mcp"],
    integrations: [],
    publication,
  };
}

const publication = {
  publicationRevision: 1,
  sourceRevision: 2,
  publishedAt: "2026-12-16T00:00:00.000Z",
  publishedByPlatformOwnerId: "platform-owner-1",
  evidenceDigest: "a".repeat(64),
};

describe("capability lifecycle retirement", () => {
  it("accepts a retirement record and makes it non-selectable", () => {
    const retired = parseCapabilityLifecycleRecordV1(record("RETIRED", 3));
    expect(retired.status).toBe("RETIRED");
    expect(isCapabilitySelectableV1({ capability: retired, runtimeReadbacks: [], now: Date.parse("2026-12-16T00:00:00.000Z") })).toBe(false);
  });

  it("allows a published capability to be retired while clearing its publication", () => {
    const published = record("PUBLISHED", 3, publication);
    const retired = record("RETIRED", 4);
    expect(() => assertCapabilityLifecycleTransitionV1(published, retired)).not.toThrow();
  });

  it("rejects any transition out of retired state", () => {
    const retired = record("RETIRED", 4);
    expect(() => assertCapabilityLifecycleTransitionV1(retired, record("CANDIDATE", 5))).toThrow("retired capabilities are terminal");
    expect(() => assertCapabilityLifecycleTransitionV1(retired, record("RETIRED", 5))).toThrow("retired capabilities are terminal");
  });

  it("requires one revision increment and rejects direct publication from a candidate", () => {
    expect(() => assertCapabilityLifecycleTransitionV1(record("CANDIDATE", 1), record("INTEGRATION_IN_PROGRESS", 3))).toThrow("revision must advance by exactly one");
    expect(() => assertCapabilityLifecycleTransitionV1(record("CANDIDATE", 2), record("PUBLISHED", 3, publication))).toThrow("CANDIDATE -> PUBLISHED");
  });
});
