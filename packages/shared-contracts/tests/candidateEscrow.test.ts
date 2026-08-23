import { describe, expect, it } from "vitest";
import {
  createAcceptedCandidateEscrowBundle,
  parseAcceptedCandidateEscrowManifest,
  sha256Hex,
  verifyAcceptedCandidateEscrowBundle,
} from "../src/candidateEscrow.js";

const bytes = (value: string) => new TextEncoder().encode(value);

function bundle() {
  const binaryPatch = bytes("literal git binary patch bytes\n");
  return createAcceptedCandidateEscrowBundle({
    acceptedDiffSha256: sha256Hex(binaryPatch),
    baselineCommit: "c473de2950a046317fca29d05cfa7ecb67486c34",
    changedPaths: ["packages/shared-contracts/src/goalLifecycle.ts", "packages/shared-contracts/src/candidateEscrow.ts"],
    binaryPatch,
    files: [
      { path: "packages/shared-contracts/src/goalLifecycle.ts", bytes: bytes("goal bytes") },
      { path: "packages/shared-contracts/src/candidateEscrow.ts", bytes: bytes("escrow bytes") },
    ],
    evidence: {
      reviewer: bytes("reviewer evidence"),
      verifier: bytes("independent verifier evidence"),
      pmAcceptance: bytes("PM read-only acceptance with declared limits"),
    },
  });
}

describe("accepted candidate escrow contract", () => {
  it("binds exact patch, source bytes, and all acceptance evidence", () => {
    const candidate = bundle();
    const result = verifyAcceptedCandidateEscrowBundle(candidate);
    expect(result.valid).toBe(true);
    expect(result.durableEscrowProven).toBe(false);
    expect(candidate.manifest.changedPaths).toEqual([
      "packages/shared-contracts/src/candidateEscrow.ts",
      "packages/shared-contracts/src/goalLifecycle.ts",
    ]);
    expect(candidate.manifest.reviewerEvidenceDigest).toBe(sha256Hex(bytes("reviewer evidence")));
    expect(candidate.manifest.verifierEvidenceDigest).toBe(sha256Hex(bytes("independent verifier evidence")));
  });

  it("keeps durable custody false until the persistence store proves it", () => {
    const candidate = bundle();
    expect(candidate.manifest.durableEscrowProven).toBe(false);
    expect(verifyAcceptedCandidateEscrowBundle(candidate).durableEscrowProven).toBe(false);
  });

  it("rejects patch, source, evidence, path, and manifest mutations", () => {
    const candidate = bundle();
    candidate.binaryPatch[0] ^= 1;
    expect(() => verifyAcceptedCandidateEscrowBundle(candidate)).toThrow(/binaryPatch_DIGEST_MISMATCH/);

    const secretPatch = bytes("patch");
    expect(() => createAcceptedCandidateEscrowBundle({
      acceptedDiffSha256: sha256Hex(secretPatch),
      baselineCommit: "c473de2950a046317fca29d05cfa7ecb67486c34",
      changedPaths: [".env"],
      binaryPatch: secretPatch,
      files: [{ path: ".env", bytes: bytes("not allowed") }],
      evidence: { reviewer: bytes("r"), verifier: bytes("v"), pmAcceptance: bytes("p") },
    })).toThrow(/SECRET_BEARING_OR_GIT_PATH_FORBIDDEN/);

    expect(() => createAcceptedCandidateEscrowBundle({
      acceptedDiffSha256: sha256Hex(secretPatch),
      baselineCommit: "c473de2950a046317fca29d05cfa7ecb67486c34",
      changedPaths: ["src/a.ts"],
      binaryPatch: secretPatch,
      files: [{ path: "src/b.ts", bytes: bytes("source") }],
      evidence: { reviewer: bytes("r"), verifier: bytes("v"), pmAcceptance: bytes("p") },
    })).toThrow(/changedPaths_MUST_MATCH_EXACT_FILE_SET/);

    expect(() => createAcceptedCandidateEscrowBundle({
      acceptedDiffSha256: sha256Hex(secretPatch),
      baselineCommit: "c473de2950a046317fca29d05cfa7ecb67486c34",
      changedPaths: ["src/config.ts"],
      binaryPatch: secretPatch,
      files: [{ path: "src/config.ts", bytes: bytes('const token = "a-raw-secret-value-that-must-not-be-stored";') }],
      evidence: { reviewer: bytes("r"), verifier: bytes("v"), pmAcceptance: bytes("p") },
    })).toThrow(/raw_secret_material_forbidden/);

    const valid = bundle();
    expect(() => parseAcceptedCandidateEscrowManifest({ ...valid.manifest, replacementWriter: true })).toThrow(/UNKNOWN_FIELD/);

    const patchWithSecret = bytes('const token = "012345678901234567890123";\n');
    expect(() => createAcceptedCandidateEscrowBundle({
      acceptedDiffSha256: sha256Hex(patchWithSecret),
      baselineCommit: "c473de2950a046317fca29d05cfa7ecb67486c34",
      changedPaths: ["src/safe.ts"],
      binaryPatch: patchWithSecret,
      files: [{ path: "src/safe.ts", bytes: bytes("export const safe = true;\n") }],
      evidence: { reviewer: bytes("r"), verifier: bytes("v"), pmAcceptance: bytes("p") },
    })).toThrow(/raw_secret_material_forbidden/);
  });
});
