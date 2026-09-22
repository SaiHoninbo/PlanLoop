import { describe, expect, it } from "vitest";
import {
  classifyFormalRuntime,
  projectFormalRuntimeSelection,
  selectFormalRuntimeCandidate,
} from "../src/formalRuntimeClassification.js";

const FORMAL_PROVEN = {
  port: 8888,
  present: true,
  health: "PASS" as const,
  managedRuntime: true,
  pluginAuthMode: "human_bearer",
  oauthIssuer: "https://auth.planloop.example.com",
  managedAuthority: "PROVEN" as const,
  bindingCoherent: true,
};

describe("formal MCP runtime path classification", () => {
  it("classifies a healthy 8787 Access lane as legacy and never formal", () => {
    const result = classifyFormalRuntime({
      port: 8787,
      present: true,
      health: "PASS",
      managedRuntime: false,
      pluginAuthMode: "cloudflare_access",
      oauthIssuer: "https://team.cloudflareaccess.com",
    });
    expect(result.classification).toBe("LEGACY_DIAGNOSTIC");
    expect(result.formalEligible).toBe(false);
    expect(result.fallbackAllowed).toBe(false);
  });

  it("classifies a complete 8888 PlanLoop human-bearer runtime as formal", () => {
    const result = classifyFormalRuntime(FORMAL_PROVEN);
    expect(result.classification).toBe("FORMAL_DESKTOP_PLUGIN");
    expect(result.formalEligible).toBe(true);
    expect(result.reasons).toContain("FORMAL_MANAGED_RUNTIME_PROVEN");
  });

  it("rejects Cloudflare Access as the 8888 Plugin issuer", () => {
    const result = classifyFormalRuntime({
      ...FORMAL_PROVEN,
      oauthIssuer: "https://team.cloudflareaccess.com/cdn-cgi/access/",
    });
    expect(result.classification).toBe("NONCANONICAL");
    expect(result.formalEligible).toBe(false);
    expect(result.reasons).toContain("CLOUDFLARE_ACCESS_ISSUER_FORBIDDEN");
  });

  it("rejects malformed issuer metadata instead of treating it as PlanLoop authority", () => {
    const result = classifyFormalRuntime({ ...FORMAL_PROVEN, oauthIssuer: "not-an-issuer" });
    expect(result.classification).toBe("NONCANONICAL");
    expect(result.reasons).toContain("NONCANONICAL_OAUTH_ISSUER");
  });

  it("rejects contradictory managed-runtime facts", () => {
    const result = classifyFormalRuntime({ ...FORMAL_PROVEN, managedRuntime: true, managedContext: false });
    expect(result.classification).toBe("NONCANONICAL");
    expect(result.reasons).toContain("MANAGED_RUNTIME_FACTS_CONFLICT");
  });

  it("rejects port substitution rather than selecting an arbitrary listener", () => {
    const result = classifyFormalRuntime({ ...FORMAL_PROVEN, port: 18787 });
    expect(result.classification).toBe("NONCANONICAL");
    expect(result.formalEligible).toBe(false);
    expect(result.fallbackAllowed).toBe(false);
  });

  it("keeps incomplete 8888 authority fail-closed", () => {
    const result = classifyFormalRuntime({
      ...FORMAL_PROVEN,
      managedAuthority: undefined,
      bindingCoherent: undefined,
    });
    expect(result.classification).toBe("NOT_PROVEN");
    expect(result.formalEligible).toBe(false);
  });

  it("does not let 8787 substitute for an unavailable 8888 runtime", () => {
    const result = projectFormalRuntimeSelection(
      { present: false, health: "NOT_PROVEN" },
      { present: true, health: "PASS", pluginAuthMode: "cloudflare_access" },
    );
    expect(result.formal.classification).toBe("NOT_PROVEN");
    expect(result.legacyDiagnostic.classification).toBe("LEGACY_DIAGNOSTIC");
    expect(result.fallbackAllowed).toBe(false);
  });

  it("keeps zero-config and hostile metadata fail-closed", () => {
    expect(classifyFormalRuntime().classification).toBe("NOT_PROVEN");
    expect(classifyFormalRuntime({ port: 8888, pluginAuthMode: "human_bearer", oauthIssuer: "https://auth.planloop.example.com" }).classification).toBe("NOT_PROVEN");
    expect(classifyFormalRuntime({ ...FORMAL_PROVEN, pluginAuthMode: "cloudflare_access" }).classification).toBe("NONCANONICAL");
  });

  it("never selects a healthy legacy candidate as a formal fallback", () => {
    const result = selectFormalRuntimeCandidate([
      { id: "legacy", observation: { port: 8787, present: true, health: "PASS" } },
    ]);
    expect(result.selectedCandidateId).toBeNull();
    expect(result.classification).toBe("NOT_PROVEN");
    expect(result.formalEligible).toBe(false);
    expect(result.fallbackAllowed).toBe(false);
    expect(result.reasons).toContain("LEGACY_FALLBACK_FORBIDDEN");
  });

  it("preserves an explicitly wrong formal candidate port as noncanonical", () => {
    const result = projectFormalRuntimeSelection(
      { ...FORMAL_PROVEN, port: 8787 },
      { port: 8787, present: true, health: "PASS" },
    );
    expect(result.formal.classification).toBe("LEGACY_DIAGNOSTIC");
    expect(result.legacyDiagnostic.classification).toBe("LEGACY_DIAGNOSTIC");
    expect(result.fallbackAllowed).toBe(false);
  });

  it("selects exactly one complete formal candidate", () => {
    const result = selectFormalRuntimeCandidate([{ id: "managed", observation: FORMAL_PROVEN }]);
    expect(result.selectedCandidateId).toBe("managed");
    expect(result.classification).toBe("FORMAL_DESKTOP_PLUGIN");
    expect(result.formalEligible).toBe(true);
  });
});
