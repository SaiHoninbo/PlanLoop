import { describe, expect, it } from "vitest";
import { acceptsPerformanceSnapshot, isValidPerformanceSnapshotPayload } from "../../src/shared/performanceSnapshot.js";
import type { PerformanceSnapshotPayload } from "../../src/shared/panelProtocol.js";

const base: PerformanceSnapshotPayload = {
  conversationKey: "/c/demo",
  profile: "balanced",
  messageCount: 20,
  collapsedCount: 4,
  observerCallbackCount: 3,
  observerWorkTotalMs: 8.5,
  lastReconcileMs: 2.1,
  streaming: false,
  updatedAt: 1_700_000_000_000,
  contentRuntimeId: "runtime-a",
  snapshotRevision: 1,
};

describe("performance snapshot protocol", () => {
  it("accepts bounded payloads and rejects invalid counters", () => {
    expect(isValidPerformanceSnapshotPayload(base)).toBe(true);
    expect(isValidPerformanceSnapshotPayload({ ...base, collapsedCount: 21 })).toBe(false);
    expect(isValidPerformanceSnapshotPayload({ ...base, observerWorkTotalMs: Number.NaN })).toBe(false);
    expect(isValidPerformanceSnapshotPayload({ ...base, snapshotRevision: -1 })).toBe(false);
  });

  it("rejects stale same-runtime revisions while accepting a new runtime", () => {
    expect(acceptsPerformanceSnapshot(base, { ...base, snapshotRevision: 1 })).toBe(false);
    expect(acceptsPerformanceSnapshot(base, { ...base, snapshotRevision: 2 })).toBe(true);
    expect(acceptsPerformanceSnapshot(base, { ...base, contentRuntimeId: "runtime-b", snapshotRevision: 1 })).toBe(true);
  });
});
