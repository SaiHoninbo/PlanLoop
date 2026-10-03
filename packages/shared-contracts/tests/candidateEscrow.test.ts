import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  candidateContentIdentityV1Bytes,
  candidateContentIdentityV1Digest,
  candidateContentIdentityV1DigestFromManifest,
  createAcceptedCandidateEscrowBundle,
  createAcceptedCandidateEscrowManifestV2,
  parseAcceptedCandidateEscrowManifest,
  sha256Hex,
  verifyAcceptedCandidateEscrowManifestV2,
  verifyAcceptedCandidateEscrowBundle,
} from "../src/candidateEscrow.js";
import { computePayloadDigest } from "../src/executionCompanionBridge.js";

const bytes = (value: string) => new TextEncoder().encode(value);

interface CandidateContentIdentityV1Fixture {
  input: {
    baselineCommit: string;
    patchBase64: string;
    files: { path: string; bytesBase64: string }[];
  };
  expected: {
    canonicalBytesBase64: string;
    digest: string;
  };
}

const candidateContentIdentityFixture = JSON.parse(
  readFileSync(new URL("../fixtures/candidateContentIdentityV1.json", import.meta.url), "utf8"),
) as CandidateContentIdentityV1Fixture;

function candidateContentIdentityInput() {
  return {
    baselineCommit: candidateContentIdentityFixture.input.baselineCommit,
    binaryPatch: Uint8Array.from(Buffer.from(candidateContentIdentityFixture.input.patchBase64, "base64")),
    files: candidateContentIdentityFixture.input.files.map(file => ({
      path: file.path,
      bytes: Uint8Array.from(Buffer.from(file.bytesBase64, "base64")),
    })),
  };
}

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

describe("candidate content identity V1", () => {
  it("matches the shared canonical bytes and digest golden vector", () => {
    const input = candidateContentIdentityInput();
    const canonicalBytes = candidateContentIdentityV1Bytes(input);

    expect(Buffer.from(canonicalBytes).toString("base64")).toBe(
      candidateContentIdentityFixture.expected.canonicalBytesBase64,
    );
    expect(candidateContentIdentityV1Digest(input)).toBe(candidateContentIdentityFixture.expected.digest);
  });

  it("is invariant to input file order and baseline hex case", () => {
    const input = candidateContentIdentityInput();
    const expectedBytes = candidateContentIdentityFixture.expected.canonicalBytesBase64;
    const expectedDigest = candidateContentIdentityFixture.expected.digest;

    const reversedInput = { ...input, files: [...input.files].reverse() };
    expect(Buffer.from(candidateContentIdentityV1Bytes(reversedInput)).toString("base64")).toBe(expectedBytes);
    expect(candidateContentIdentityV1Digest(reversedInput)).toBe(expectedDigest);

    const lowercaseBaselineInput = { ...input, baselineCommit: input.baselineCommit.toLowerCase() };
    expect(Buffer.from(candidateContentIdentityV1Bytes(lowercaseBaselineInput)).toString("base64")).toBe(expectedBytes);
    expect(candidateContentIdentityV1Digest(lowercaseBaselineInput)).toBe(expectedDigest);
  });

  it("counts UTF-8 bytes for canonical path and content lengths and includes a zero-byte file", () => {
    const input = candidateContentIdentityInput();
    const canonicalText = Buffer.from(candidateContentIdentityV1Bytes(input)).toString("utf8");
    const unicodePath = input.files.find(file => file.path.startsWith("資料/"))?.path;
    const emptyFileLengthField = "file_000002_byte_length";

    expect(unicodePath).toBeDefined();
    expect(unicodePath?.normalize("NFC")).toBe(unicodePath);
    expect(canonicalText).toContain(`${new TextEncoder().encode(unicodePath!).byteLength}:${unicodePath}`);
    expect(canonicalText).toContain(`${new TextEncoder().encode(emptyFileLengthField).byteLength}:${emptyFileLengthField}1:0`);
    expect(canonicalText).toContain("file_000003_byte_length2:23");
  });

  it("rejects decomposed Unicode paths and edge whitespace", () => {
    const input = candidateContentIdentityInput();
    const nfcPath = "café/é.txt";
    const replacePath = (from: string, to: string) => ({
      ...input,
      files: input.files.map(file => file.path === from ? { ...file, path: to } : file),
    });

    expect(() => candidateContentIdentityV1Bytes(replacePath(nfcPath, nfcPath.normalize("NFD")))).toThrow();

    for (const path of [" README.md", "README.md ", "\uFEFFREADME.md"]) {
      expect(() => candidateContentIdentityV1Bytes(replacePath("README.md", path))).toThrow();
    }
  });
});

describe("accepted candidate escrow V2 metadata composition", () => {
  it("binds PM, review evidence, verifier, terminal and candidate identity while keeping durability false", () => {
    const candidate = candidateContentIdentityInput();
    const changedPaths = candidate.files.map(file => file.path).sort();
    const patchDigest = sha256Hex(candidate.binaryPatch);
    const files = candidate.files.map(file => ({
      path: file.path,
      byteLength: file.bytes.byteLength,
      sha256: sha256Hex(file.bytes),
    }));
    const candidateContentDigest = candidateContentIdentityV1DigestFromManifest({
      baselineCommit: candidate.baselineCommit,
      binaryPatchSha256: patchDigest,
      files,
    });
    const manifest = createAcceptedCandidateEscrowManifestV2({
      organizationId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      goalId: "33333333-3333-4333-8333-333333333333",
      goalVersionId: "44444444-4444-4444-8444-444444444444",
      repositoryBindingId: "55555555-5555-4555-8555-555555555555",
      repositoryId: "66666666-6666-4666-8666-666666666666",
      deviceId: "77777777-7777-4777-8777-777777777777",
      jobId: "88888888-8888-4888-8888-888888888888",
      executionRunId: "99999999-9999-4999-8999-999999999999",
      terminalProofDigest: "d".repeat(64),
      candidateContentDigest,
      custodyRevision: 2,
      baselineCommit: candidate.baselineCommit,
      acceptedDiffSha256: patchDigest,
      changedPathsDigest: computePayloadDigest({ changedPaths }),
      changedPaths,
      files,
      evidence: {
        reviewEvidenceSet: bytes("Cloud EvidenceItem review set"),
        verifier: bytes("independent verifier evidence"),
        pmAcceptance: bytes("canonical PM V2 decision bytes"),
      },
    });

    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.candidateContentDigest).toBe(candidateContentDigest);
    expect(manifest.escrowDigest).not.toBe(candidateContentDigest);
    expect(manifest.durableEscrowProven).toBe(false);
    expect(verifyAcceptedCandidateEscrowManifestV2(manifest)).toEqual(manifest);
  });

  it("rejects V2 identity, evidence digest, or durability tampering", () => {
    const candidate = candidateContentIdentityInput();
    const changedPaths = candidate.files.map(file => file.path).sort();
    const patchDigest = sha256Hex(candidate.binaryPatch);
    const files = candidate.files.map(file => ({ path: file.path, byteLength: file.bytes.byteLength, sha256: sha256Hex(file.bytes) }));
    const manifest = createAcceptedCandidateEscrowManifestV2({
      organizationId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      goalId: "33333333-3333-4333-8333-333333333333",
      goalVersionId: "44444444-4444-4444-8444-444444444444",
      repositoryBindingId: "55555555-5555-4555-8555-555555555555",
      repositoryId: "66666666-6666-4666-8666-666666666666",
      deviceId: "77777777-7777-4777-8777-777777777777",
      jobId: "88888888-8888-4888-8888-888888888888",
      executionRunId: "99999999-9999-4999-8999-999999999999",
      terminalProofDigest: "d".repeat(64),
      candidateContentDigest: candidateContentIdentityV1DigestFromManifest({ baselineCommit: candidate.baselineCommit, binaryPatchSha256: patchDigest, files }),
      custodyRevision: 2,
      baselineCommit: candidate.baselineCommit,
      acceptedDiffSha256: patchDigest,
      changedPathsDigest: computePayloadDigest({ changedPaths }),
      changedPaths,
      files,
      evidence: { reviewEvidenceSet: bytes("review set"), verifier: bytes("verification"), pmAcceptance: bytes("PM decision") },
    });

    expect(() => verifyAcceptedCandidateEscrowManifestV2({ ...manifest, candidateContentDigest: "0".repeat(64) }))
      .toThrow(/V2_MANIFEST_IDENTITY_MISMATCH/);
    expect(() => verifyAcceptedCandidateEscrowManifestV2({ ...manifest, reviewEvidenceSetDigest: "0".repeat(64) }))
      .toThrow(/V2_MANIFEST_DIGEST_MISMATCH/);
    expect(() => verifyAcceptedCandidateEscrowManifestV2({ ...manifest, durableEscrowProven: true }))
      .toThrow(/V2_MANIFEST_INVALID/);
  });
});
