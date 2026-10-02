import { describe, expect, it } from "vitest";
import {
  deriveGoalGitCustodyEscrowProofs,
  goalGitCustodyPmAcceptanceProof,
} from "../src/goalGitCustodyObservationService.js";

const candidateBytes = "a".repeat(64);
const otherBytes = "b".repeat(64);
const acceptedManifest = "c".repeat(64);
const otherManifest = "d".repeat(64);

function escrow(overrides: Record<string, unknown> = {}) {
  return deriveGoalGitCustodyEscrowProofs({
    currentCandidateBytesDigest: candidateBytes,
    escrowBytesDigest: candidateBytes,
    escrowManifestDigest: acceptedManifest,
    escrowStorageClass: "EXTERNAL_DURABLE",
    acceptedEscrowDigest: acceptedManifest,
    ...overrides,
  } as Parameters<typeof deriveGoalGitCustodyEscrowProofs>[0]);
}

describe("Goal Git custody observation composition", () => {
  it("binds candidate bytes to escrow bytes and the accepted identity to its manifest", () => {
    expect(escrow()).toEqual({ currentCandidateBytesMatchEscrow: true, durableEscrowVerified: true });
  });

  it("fails durable escrow proof when the manifest differs from the accepted identity", () => {
    expect(escrow({ escrowManifestDigest: otherManifest })).toEqual({
      currentCandidateBytesMatchEscrow: true,
      durableEscrowVerified: false,
    });
  });

  it("fails byte preservation when candidate bytes differ from escrow bytes", () => {
    expect(escrow({ currentCandidateBytesDigest: otherBytes })).toEqual({
      currentCandidateBytesMatchEscrow: false,
      durableEscrowVerified: false,
    });
  });

  it("does not confuse equal bytes and manifest digests when the signed manifest binding differs", () => {
    expect(escrow({
      escrowBytesDigest: acceptedManifest,
      currentCandidateBytesDigest: acceptedManifest,
      escrowManifestDigest: otherManifest,
    })).toEqual({ currentCandidateBytesMatchEscrow: true, durableEscrowVerified: false });
  });

  it("projects only positive PM decisions as valid custody acceptance", () => {
    expect(goalGitCustodyPmAcceptanceProof("ACCEPTED")).toBe("VALID");
    expect(goalGitCustodyPmAcceptanceProof("ACCEPTED_WITH_DECLARED_LIMITS")).toBe("VALID");
    expect(goalGitCustodyPmAcceptanceProof("NOT_ACCEPTED")).toBe("INVALID");
    expect(goalGitCustodyPmAcceptanceProof("NOT_PROVEN")).toBe("INVALID");
    expect(goalGitCustodyPmAcceptanceProof(null)).toBe("INVALID");
  });
});
