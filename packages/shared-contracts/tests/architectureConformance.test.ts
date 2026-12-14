import { describe, expect, it } from "vitest";
import {
  evaluateArchitectureConformance,
  type ArchitectureInvariant,
  type PrimitiveOwnerObservation,
} from "../src/architectureConformance.js";

const invariant: ArchitectureInvariant = {
  invariantId: "git.writer",
  requiredCapability: "git.write",
  requiredOwner: "goal-lifecycle",
  forbiddenOwners: ["legacy-sync"],
  requiredRole: "source-owner",
  forbiddenRoles: ["observer-only"],
};

const allowed: PrimitiveOwnerObservation = {
  capability: "git.write",
  owner: "goal-lifecycle",
  role: "source-owner",
  provenance: "architecture-readback",
};

describe("architecture conformance owner evidence", () => {
  it("passes when the required owner is the only complete observation", () => {
    const result = evaluateArchitectureConformance({ invariants: [invariant], observations: [allowed] });
    expect(result.architectureConformance).toBe("CONFORMANT");
    expect(result.primitiveOwnerFit[0]?.ownerFit).toBe("PASS");
  });

  it("fails when allowed and forbidden owners are both observed, regardless of order", () => {
    const forbidden: PrimitiveOwnerObservation = {
      capability: "git.write",
      owner: "legacy-sync",
      role: "source-owner",
      provenance: "architecture-readback",
    };

    for (const observations of [[allowed, forbidden], [forbidden, allowed]]) {
      const result = evaluateArchitectureConformance({ invariants: [invariant], observations });
      expect(result.architectureConformance).toBe("ARCHITECTURE_DRIFT");
      expect(result.primitiveOwnerFit[0]?.ownerFit).toBe("FAIL");
    }
  });

  it("remains not proven when a valid owner and an unknown owner are both observed", () => {
    const unknown: PrimitiveOwnerObservation = {
      capability: "git.write",
      owner: null,
      role: null,
      provenance: "partial-readback",
    };

    for (const observations of [[allowed, unknown], [unknown, allowed]]) {
      const result = evaluateArchitectureConformance({ invariants: [invariant], observations });
      expect(result.architectureConformance).toBe("NOT_PROVEN");
      expect(result.primitiveOwnerFit[0]?.ownerFit).toBe("NOT_PROVEN");
    }
  });

  it("fails when a forbidden role is observed alongside the required owner", () => {
    const forbiddenRole: PrimitiveOwnerObservation = {
      capability: "git.write",
      owner: "legacy-sync",
      role: "observer-only",
      provenance: "architecture-readback",
    };
    const result = evaluateArchitectureConformance({ invariants: [invariant], observations: [allowed, forbiddenRole] });

    expect(result.architectureConformance).toBe("ARCHITECTURE_DRIFT");
    expect(result.primitiveOwnerFit[0]?.ownerFit).toBe("FAIL");
  });
});
