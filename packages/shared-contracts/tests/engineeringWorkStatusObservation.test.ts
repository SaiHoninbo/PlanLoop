import { describe, expect, it } from "vitest";
import { canonicalEngineeringWorkStatusObservationBytes } from "../src/engineeringWorkStatusObservation.js";

const base = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  intentId: "intent-1",
  currentBranch: "main",
  currentHead: "a".repeat(40),
  currentStatusDigest: "b".repeat(64),
  requestId: "request-1",
  nonce: "nonce-1234",
  issuedAt: "2026-09-11T01:00:00.000Z",
};

describe("Engineering Work Status observation proof contract", () => {
  it("keeps legacy proof bytes stable when no repository-reality fields are supplied", () => {
    const legacy = canonicalEngineeringWorkStatusObservationBytes(base);
    const repeatedLegacy = canonicalEngineeringWorkStatusObservationBytes(base);
    expect(Buffer.from(repeatedLegacy)).toEqual(Buffer.from(legacy));
  });

  it("does not silently drop explicit repository-reality fields", () => {
    const legacy = canonicalEngineeringWorkStatusObservationBytes(base);
    const explicitNulls = canonicalEngineeringWorkStatusObservationBytes({
      ...base,
      observationId: null,
      observationObservedAt: null,
      observationCoherence: null,
      worktreeIdentityDigest: null,
    });
    expect(Buffer.from(explicitNulls)).not.toEqual(Buffer.from(legacy));
  });

  it("binds extended repository-reality fields into the signed statement", () => {
    const first = canonicalEngineeringWorkStatusObservationBytes({
      ...base,
      observationId: "c".repeat(64),
      observationObservedAt: "2026-09-11T01:00:00.000Z",
      observationCoherence: "COHERENT",
      worktreeIdentityDigest: "d".repeat(64),
    });
    const changed = canonicalEngineeringWorkStatusObservationBytes({
      ...base,
      observationId: "e".repeat(64),
      observationObservedAt: "2026-09-11T01:00:00.000Z",
      observationCoherence: "COHERENT",
      worktreeIdentityDigest: "d".repeat(64),
    });
    expect(Buffer.from(changed)).not.toEqual(Buffer.from(first));
  });

  it("binds the physical filesystem pair into the V1 extended layout", () => {
    const first = canonicalEngineeringWorkStatusObservationBytes({
      ...base,
      filesystemDeviceId: "disk-1",
      filesystemInode: "inode-1",
    });
    const changedDevice = canonicalEngineeringWorkStatusObservationBytes({
      ...base,
      filesystemDeviceId: "disk-2",
      filesystemInode: "inode-1",
    });
    const changedInode = canonicalEngineeringWorkStatusObservationBytes({
      ...base,
      filesystemDeviceId: "disk-1",
      filesystemInode: "inode-2",
    });
    expect(Buffer.from(changedDevice)).not.toEqual(Buffer.from(first));
    expect(Buffer.from(changedInode)).not.toEqual(Buffer.from(first));
  });

  it("rejects a partial physical filesystem pair", () => {
    expect(() => canonicalEngineeringWorkStatusObservationBytes({ ...base, filesystemDeviceId: "disk-1" })).toThrow(/supplied together/);
    expect(() => canonicalEngineeringWorkStatusObservationBytes({ ...base, filesystemInode: "inode-1" })).toThrow(/supplied together/);
  });
});
