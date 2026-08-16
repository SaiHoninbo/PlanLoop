import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { CloudDomainError } from "../src/errors.js";
import {
  assertProviderBindingSet,
  InMemoryProviderCandidateStore,
  validateCloudAccessToken,
  validateCloudflareAccessAssertion,
  type ProviderCandidate,
  type ProviderCandidateStore,
} from "../src/providerBinding.js";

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
  it("accepts a signed token when the verified issuer has a trailing slash", async () => {
    const signed = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example/")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(validateCloudAccessToken(signed, store({ ...base, verificationKey: secret }))).resolves.toMatchObject({
      normalizedIssuer: "https://idp.example",
      organizationId: "org-1",
    });
  });

  it("accepts a verified issuer that normalizes to the canonical provider issuer", async () => {
    const signed = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://IDP.EXAMPLE:443/")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);

    await expect(validateCloudAccessToken(
      signed,
      store({ ...base, verificationKey: secret }),
    )).resolves.toMatchObject({
      organizationId: "org-1",
      normalizedIssuer: "https://idp.example",
      subject: "user-1",
    });
  });

  it.each([
    ["malformed", "not-an-absolute-issuer"],
    ["non-HTTPS", "http://idp.example/"],
    ["different host", "https://other.example/"],
    ["different path", "https://idp.example/other"],
  ])("rejects a verified %s issuer even when candidate lookup returns a binding", async (_description, issuer) => {
    const signed = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(issuer)
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    const permissiveStore: ProviderCandidateStore = {
      async findCandidates() {
        return [{ ...base, verificationKey: secret }];
      },
    };

    await expect(validateCloudAccessToken(signed, permissiveStore)).rejects.toMatchObject({
      code: "ACCESS_TOKEN_NOT_AUTHORIZED",
    });
  });

  it("preserves signature, algorithm, expiration, and not-before validation", async () => {
    const otherSecret = new TextEncoder().encode("different-test-secret-32-bytes!");
    const wrongSignature = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example/")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(otherSecret);
    const disallowedAlgorithm = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS512" })
      .setIssuer("https://idp.example/")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    const expired = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example/")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("0s")
      .sign(secret);
    const notYetValid = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example/")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setNotBefore("10m")
      .setExpirationTime("20m")
      .sign(secret);
    const missingExpiration = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example/")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .sign(secret);
    const providerStore = store({ ...base, verificationKey: secret });

    for (const rejected of [wrongSignature, disallowedAlgorithm, expired, notYetValid, missingExpiration]) {
      await expect(validateCloudAccessToken(rejected, providerStore)).rejects.toMatchObject({
        code: "ACCESS_TOKEN_NOT_AUTHORIZED",
      });
    }
  });

  it("accepts only a validated Cloudflare Access issuer for the assertion boundary", async () => {
    const cloudflareCandidate: ProviderCandidate = {
      ...base,
      id: "cloudflare-binding",
      normalizedIssuer: "https://team.cloudflareaccess.com",
      verificationKey: secret,
    };
    const assertion = await new SignJWT({ sub: "user-1", type: "app" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(cloudflareCandidate.normalizedIssuer)
      .setAudience(cloudflareCandidate.canonicalAudience)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(validateCloudflareAccessAssertion(assertion, store(cloudflareCandidate))).resolves.toMatchObject({ organizationId: "org-1", subject: "user-1" });
    await expect(validateCloudflareAccessAssertion(await token({ type: "app" }), store({ ...base, verificationKey: secret }))).rejects.toMatchObject({ code: "ACCESS_ASSERTION_ISSUER_INVALID" });
    await expect(validateCloudflareAccessAssertion(await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(cloudflareCandidate.normalizedIssuer)
      .setAudience(cloudflareCandidate.canonicalAudience)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret), store(cloudflareCandidate))).rejects.toMatchObject({ code: "ACCESS_ASSERTION_TOKEN_TYPE_INVALID" });
    await expect(validateCloudflareAccessAssertion(await new SignJWT({ sub: "user-1", type: "org" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(cloudflareCandidate.normalizedIssuer)
      .setAudience(cloudflareCandidate.canonicalAudience)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret), store(cloudflareCandidate))).rejects.toMatchObject({ code: "ACCESS_ASSERTION_TOKEN_TYPE_INVALID" });

    const spoofedCloudflareCandidate: ProviderCandidate = {
      ...cloudflareCandidate,
      id: "spoofed-cloudflare-binding",
      normalizedIssuer: "https://team.cloudflareaccess.com.attacker.example",
    };
    const spoofedAssertion = await new SignJWT({ sub: "user-1", type: "app" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(spoofedCloudflareCandidate.normalizedIssuer)
      .setAudience(spoofedCloudflareCandidate.canonicalAudience)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(validateCloudflareAccessAssertion(
      spoofedAssertion,
      store(spoofedCloudflareCandidate),
    )).rejects.toMatchObject({ code: "ACCESS_ASSERTION_ISSUER_INVALID" });
  });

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
