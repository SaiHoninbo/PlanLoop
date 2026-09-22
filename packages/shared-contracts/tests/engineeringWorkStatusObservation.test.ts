import { describe, expect, it } from "vitest";
import {
  canonicalEngineeringWorkStatusObservationBytes,
  canonicalEngineeringWorkStatusObservationV2Bytes,
  ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROOF_VERSION,
  type EngineeringWorkStatusObservationProofPayload,
  type EngineeringWorkStatusObservationV2ProofPayload,
} from "../src/engineeringWorkStatusObservation.js";

const v1: EngineeringWorkStatusObservationProofPayload = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "signing-device-1",
  intentId: "intent-1",
  currentBranch: "main",
  currentHead: "a".repeat(40),
  currentStatusDigest: "b".repeat(64),
  requestId: "request-1",
  nonce: "nonce-12345678",
  issuedAt: "2026-09-16T00:00:00.000Z",
};

const v2: EngineeringWorkStatusObservationV2ProofPayload = {
  proofVersion: ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROOF_VERSION,
  ...v1,
  repositoryId: "repository-1",
  goalId: "goal-1",
  goalVersionId: "goal-version-1",
  goalRepoBindingId: "goal-binding-1",
  worktreeIdentity: {
    pathDigest: "c".repeat(64),
    // This is a filesystem identity, not the enrolled signer deviceId.
    device: "42",
    inode: "9001",
    locationRevision: 7,
  },
};

function bytes(payload: Uint8Array): string {
  return new TextDecoder().decode(payload);
}

describe("engineering work-status observation canonical contracts", () => {
  it("keeps the V1 canonical bytes byte-for-byte stable", () => {
    const actual = bytes(canonicalEngineeringWorkStatusObservationBytes(v1));
    const expected =
      "PLANLOOP_ENGINEERING_WORK_STATUS_OBSERVATION_V1.1\n" +
      "15:request_version1:1" +
      "15:organization_id5:org-1" +
      "12:workspace_id11:workspace-1" +
      "10:session_id9:session-1" +
      "9:device_id16:signing-device-1" +
      "9:intent_id8:intent-1" +
      "14:current_branch4:main" +
      "12:current_head40:" + "a".repeat(40) +
      "21:current_status_digest64:" + "b".repeat(64) +
      "10:request_id9:request-1" +
      "5:nonce14:nonce-12345678" +
      "9:issued_at24:2026-09-16T00:00:00.000Z" +
      "11:http_method3:GET" +
      "12:request_path27:/v1/engineering-work-status";
    expect(actual).toBe(expected);
  });

  it("uses an explicit V2 discriminator and a distinct canonical domain", () => {
    const actual = bytes(canonicalEngineeringWorkStatusObservationV2Bytes(v2));
    expect(actual.startsWith("PLANLOOP_ENGINEERING_WORK_STATUS_OBSERVATION_V2_V1.1\n")).toBe(true);
    expect(actual).toContain("13:proof_version2:V2");
    expect(actual).toContain("20:worktree_path_digest64:" + "c".repeat(64));
    expect(actual).toContain("15:worktree_device2:42");
    expect(actual).toContain("14:worktree_inode4:9001");
    expect(actual).toContain("26:worktree_location_revision1:7");
    expect(actual).not.toEqual(bytes(canonicalEngineeringWorkStatusObservationBytes(v1)));
  });

  it("binds every V2 identity/freshness field into the signature preimage", () => {
    const fields: Array<[string, (payload: EngineeringWorkStatusObservationV2ProofPayload) => void]> = [
      ["organization", payload => { payload.organizationId = "org-2"; }],
      ["workspace", payload => { payload.workspaceId = "workspace-2"; }],
      ["session", payload => { payload.sessionId = "session-2"; }],
      ["signing device", payload => { payload.deviceId = "signing-device-2"; }],
      ["intent", payload => { payload.intentId = "intent-2"; }],
      ["repository", payload => { payload.repositoryId = "repository-2"; }],
      ["goal", payload => { payload.goalId = "goal-2"; }],
      ["goal version", payload => { payload.goalVersionId = "goal-version-2"; }],
      ["goal binding", payload => { payload.goalRepoBindingId = "goal-binding-2"; }],
      ["branch", payload => { payload.currentBranch = "feature/tampered"; }],
      ["head", payload => { payload.currentHead = "d".repeat(40); }],
      ["status digest", payload => { payload.currentStatusDigest = "e".repeat(64); }],
      ["path digest", payload => { payload.worktreeIdentity.pathDigest = "f".repeat(64); }],
      ["filesystem device", payload => { payload.worktreeIdentity.device = "43"; }],
      ["filesystem inode", payload => { payload.worktreeIdentity.inode = "9002"; }],
      ["location revision", payload => { payload.worktreeIdentity.locationRevision = 8; }],
      ["request id", payload => { payload.requestId = "request-2"; }],
      ["nonce", payload => { payload.nonce = "nonce-22345678"; }],
      ["issued at", payload => { payload.issuedAt = "2026-09-16T00:00:01.000Z"; }],
    ];
    const original = bytes(canonicalEngineeringWorkStatusObservationV2Bytes(v2));
    for (const [name, mutate] of fields) {
      const copy: EngineeringWorkStatusObservationV2ProofPayload = structuredClone(v2);
      mutate(copy);
      expect(bytes(canonicalEngineeringWorkStatusObservationV2Bytes(copy)), name).not.toBe(original);
    }
  });

  it("rejects an implicit or unknown V2 discriminator", () => {
    expect(() => canonicalEngineeringWorkStatusObservationV2Bytes({ ...v2, proofVersion: "V1" as "V2" })).toThrow(/DISCRIMINATOR_REQUIRED/);
    expect(() => canonicalEngineeringWorkStatusObservationV2Bytes({ ...v2, proofVersion: "V3" as "V2" })).toThrow(/DISCRIMINATOR_REQUIRED/);
    expect(() => canonicalEngineeringWorkStatusObservationV2Bytes({ ...v2, worktreeIdentity: undefined as never })).toThrow(/WORKTREE_PROJECTION_REQUIRED/);
  });

  it("encodes incomplete worktree projections explicitly instead of upgrading them", () => {
    const incomplete = {
      ...v2,
      worktreeIdentity: { pathDigest: null, device: null, inode: null, locationRevision: null },
    } satisfies EngineeringWorkStatusObservationV2ProofPayload;
    const actual = bytes(canonicalEngineeringWorkStatusObservationV2Bytes(incomplete));
    expect(actual).toContain("20:worktree_path_digest4:null");
    expect(actual).toContain("15:worktree_device4:null");
    expect(actual).toContain("14:worktree_inode4:null");
    expect(actual).toContain("26:worktree_location_revision4:null");
  });
});
