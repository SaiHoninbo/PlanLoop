import { describe, expect, it } from "vitest";
import {
  createProvenDonorProfileV1,
  parseProvenDonorProfileV1,
} from "../src/provenDonorProfileV1.js";
import {
  CODEX_USAGE_STATUS_DONOR_CORE_V1,
  CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1,
} from "./fixtures/codexUsageStatusProvenDonorProfileV1.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("ProvenDonorProfileV1", () => {
  it("pins donor capability provenance to the reviewed CodexUsageStatus revision", () => {
    const parsed = parseProvenDonorProfileV1(CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1);

    expect(parsed.profileDigest).toBe("18ee8e5942e9a350eea0cf25c7d840a72c2ab46e2536fc7cd5c8e36bf166dd72");
    expect(parsed.donorSourceIdentity).toEqual({
      repositoryId: "CodexUsageStatus",
      displayName: "CodexUsageStatus",
      revision: "74ec461e69769da1d235b5d4e94cede7d74f8050",
      tree: "aabdf25ad08c3cbdafc5060400c05afdbac30373",
    });
    expect(parsed.capabilities.map(item => [item.capabilityId, item.disposition])).toEqual([
      ["HUD_GEOMETRY_RETENTION", "ADAPT"],
      ["HUD_PANEL_MECHANICS", "ADAPT"],
      ["MENU_BAR_DETAILED_EXECUTION_OWNERSHIP", "REJECT"],
    ]);
    expect(parsed.capabilities.every(item => item.evidenceRefs.length > 0)).toBe(true);
  });

  it("rejects missing or mismatched source provenance rather than marking a capability proven", () => {
    const missingRefs = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    missingRefs.capabilities[0].evidenceRefs = [];
    expect(() => createProvenDonorProfileV1(missingRefs as never)).toThrow(/provenance references/);

    const wrongRevision = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    wrongRevision.capabilities[0].evidenceRefs[0].revision = "0000000000000000000000000000000000000000";
    expect(() => createProvenDonorProfileV1(wrongRevision as never)).toThrow(/pinned donor revision/);

    const missingRevision = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    missingRevision.donorSourceIdentity.revision = "";
    expect(() => createProvenDonorProfileV1(missingRevision as never)).toThrow(/revision must be a non-empty/);

    const invalidRevision = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    invalidRevision.donorSourceIdentity.revision = "not-a-commit";
    expect(() => createProvenDonorProfileV1(invalidRevision as never)).toThrow(/revision has an invalid format/);
  });

  it("rejects dangling capability references, missing adaptation deltas, and invalid profile digests", () => {
    const dangling = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    dangling.semanticProvenance[0].capabilityId = "MISSING_CAPABILITY";
    expect(() => createProvenDonorProfileV1(dangling as never)).toThrow(/unknown capability/);

    const noDelta = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    noDelta.adaptationDeltas = noDelta.adaptationDeltas.filter((delta: { capabilityId: string }) => delta.capabilityId !== "HUD_PANEL_MECHANICS");
    expect(() => createProvenDonorProfileV1(noDelta as never)).toThrow(/requires an adaptation delta/);

    const unlinkedEvidence = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    unlinkedEvidence.semanticProvenance[0].evidenceRefs[0].path = "Sources/CodexUsageStatus/AppDelegate.swift";
    unlinkedEvidence.semanticProvenance[0].evidenceRefs[0].symbol = "AppDelegate.updateStatusItem";
    expect(() => createProvenDonorProfileV1(unlinkedEvidence as never)).toThrow(/must be included in its capability provenance/);

    const wrongDigest = { ...CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1, profileDigest: "0".repeat(64) };
    expect(() => parseProvenDonorProfileV1(wrongDigest)).toThrow(/does not match/);
  });

  it("canonicalizes input ordering and changes the digest when provenance semantics change", () => {
    const reordered = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    reordered.capabilities.reverse();
    reordered.semanticProvenance.reverse();
    reordered.ownershipMappings.reverse();
    reordered.adaptationDeltas.reverse();
    for (const capability of reordered.capabilities) capability.evidenceRefs.reverse();
    for (const semantic of reordered.semanticProvenance) semantic.evidenceRefs.reverse();
    expect(createProvenDonorProfileV1(reordered as never).profileDigest).toBe(CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1.profileDigest);

    const changed = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    changed.adaptationDeltas[0].targetConstraints.push("Review target semantic admission in EngineeringIntent V2.");
    expect(createProvenDonorProfileV1(changed as never).profileDigest).not.toBe(CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1.profileDigest);

    const changedOwnership = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    changedOwnership.ownershipMappings[0].targetOwnerId = "planloop.desktop.hud.alternate-owner";
    expect(createProvenDonorProfileV1(changedOwnership as never).profileDigest).not.toBe(CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1.profileDigest);

    const changedCapability = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    changedCapability.capabilities[0].statement = "A changed donor capability statement changes provenance identity.";
    expect(createProvenDonorProfileV1(changedCapability as never).profileDigest).not.toBe(CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1.profileDigest);

    const changedRevision = clone(CODEX_USAGE_STATUS_DONOR_CORE_V1) as unknown as Record<string, any>;
    const nextRevision = "84ec461e69769da1d235b5d4e94cede7d74f8050";
    changedRevision.donorSourceIdentity.revision = nextRevision;
    for (const collection of [changedRevision.capabilities, changedRevision.semanticProvenance]) {
      for (const item of collection) {
        for (const reference of item.evidenceRefs) reference.revision = nextRevision;
      }
    }
    expect(createProvenDonorProfileV1(changedRevision as never).profileDigest).not.toBe(CODEX_USAGE_STATUS_PROVEN_DONOR_PROFILE_V1.profileDigest);
  });
});
