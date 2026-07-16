import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { CloudDomainError } from "../src/errors.js";
import { assertProviderBindingSet, InMemoryProviderCandidateStore, validateCloudAccessToken, type ProviderCandidate } from "../src/providerBinding.js";

const secret = new TextEncoder().encode("planloop-test-secret-32-bytes-long");
const base: Omit<ProviderCandidate, "verificationKey"> = {
  id: "binding-1",
  organizationId: "org-1",
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
};

async function token(overrides: Record<string, unknown> = {}) {
  return new SignJWT({ sub: "user-1", ...overrides })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("https://idp.example")
    .setAudience("planloop-cloud")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function store(...candidates: ProviderCandidate[]) {
  return new InMemoryProviderCandidateStore(candidates);
}

describe("provider authority resolution", () => {
  it("does not allow an unverified issuer to establish organization", async () => {
    const signed = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://attacker.example")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(validateCloudAccessToken(signed, store({ ...base, verificationKey: secret }))).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
  });

  it("rejects valid signatures with the wrong audience", async () => {
    const signed = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example")
      .setAudience("wrong-audience")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(validateCloudAccessToken(signed, store({ ...base, verificationKey: secret }))).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
  });

  it("rejects a valid signature with the wrong tenant claim", async () => {
    const signed = await token({ tid: "tenant-a" });
    const tenantBinding: ProviderCandidate = {
      ...base,
      resolutionMode: "ISSUER_AUDIENCE_TENANT_CLAIM",
      tenantClaimName: "tid",
      canonicalTenantClaimValue: "tenant-b",
      verificationKey: secret,
    };
    await expect(validateCloudAccessToken(signed, store(tenantBinding))).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
  });

  it("rejects ambiguous provider authority after full validation", async () => {
    const signed = await token();
    const second: ProviderCandidate = { ...base, id: "binding-2", organizationId: "org-2", verificationKey: secret };
    await expect(validateCloudAccessToken(signed, store({ ...base, verificationKey: secret }, second))).rejects.toMatchObject({ code: "AMBIGUOUS_PROVIDER_BINDING" });
  });

  it("requires expiration and allows a validated tenant mode", async () => {
    const signed = await token({ tid: "tenant-a" });
    const identity = await validateCloudAccessToken(signed, store({
      ...base,
      resolutionMode: "ISSUER_AUDIENCE_TENANT_CLAIM",
      tenantClaimName: "tid",
      canonicalTenantClaimValue: "tenant-a",
      verificationKey: secret,
    }));
    expect(identity.organizationId).toBe("org-1");
    expect(identity.tenantClaimValue).toBe("tenant-a");
  });

  it("enforces uniqueness per provider resolution mode", () => {
    expect(() => assertProviderBindingSet([{ ...base }, { ...base, id: "duplicate" }])).toThrowError("unique provider binding already exists");
    expect(() => assertProviderBindingSet([
      { ...base, resolutionMode: "ISSUER_AUDIENCE_TENANT_CLAIM", tenantClaimName: "tid", canonicalTenantClaimValue: "a" },
      { ...base, id: "tenant-b", resolutionMode: "ISSUER_AUDIENCE_TENANT_CLAIM", tenantClaimName: "tid", canonicalTenantClaimValue: "b" },
    ])).not.toThrow();
    expect(() => assertProviderBindingSet([
      { ...base, resolutionMode: "ISSUER_AUDIENCE_TENANT_CLAIM", tenantClaimName: "tid", canonicalTenantClaimValue: "a" },
      { ...base, id: "tenant-a-duplicate", resolutionMode: "ISSUER_AUDIENCE_TENANT_CLAIM", tenantClaimName: "tid", canonicalTenantClaimValue: "a" },
    ])).toThrowError("tenant provider binding already exists");
    expect(() => assertProviderBindingSet([{ ...base, tenantClaimName: "tid", canonicalTenantClaimValue: "a" }])).toThrow();
  });
});
