import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { CloudDomainError } from "../src/errors.js";
import {
  assertProviderBindingSet,
  InMemoryProviderCandidateStore,
  inspectCloudAccessTokenPredicates,
  validateCloudAccessToken,
  validateCloudHumanAccessToken,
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

async function flushDiagnosticDispatch(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("provider authority resolution", () => {
  it("splits issuer, audience, and same-binding predicates without exposing values", async () => {
    const signed = await token({ aud: ["planloop-cloud"] });
    const diagnostic = await inspectCloudAccessTokenPredicates(signed, store(
      { ...base, verificationKey: secret },
      { ...base, id: "audience-only", normalizedIssuer: "https://other.example", verificationKey: secret },
      { ...base, id: "disabled", enabled: false, verificationKey: secret },
    ));

    expect(diagnostic).toEqual({
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: true,
      issuerAudienceCandidateMatch: true,
      candidateCount: 1,
    });
    expect(Object.keys(diagnostic ?? {}).sort()).toEqual([
      "audienceMatchesAnyEnabledBinding",
      "candidateCount",
      "issuerAudienceCandidateMatch",
      "issuerMatchesAnyEnabledBinding",
    ]);
  });

  it("distinguishes issuer-only and audience-only matches", async () => {
    const issuerOnly = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example")
      .setAudience("unbound-audience")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(inspectCloudAccessTokenPredicates(issuerOnly, store({ ...base, verificationKey: secret }))).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: false,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    });

    const audienceOnly = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://other.example")
      .setAudience("planloop-cloud")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(inspectCloudAccessTokenPredicates(audienceOnly, store({ ...base, verificationKey: secret }))).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: false,
      audienceMatchesAnyEnabledBinding: true,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    });
  });

  it("reports both independent hints while rejecting a cross-binding pair", async () => {
    const crossBindingToken = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example")
      .setAudience("desktop-audience")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(inspectCloudAccessTokenPredicates(crossBindingToken, store(
      { ...base, canonicalAudience: "operator-audience", verificationKey: secret },
      { ...base, id: "desktop-binding", normalizedIssuer: "https://desktop.example", canonicalAudience: "desktop-audience", verificationKey: secret },
    ))).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: true,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    });
    await expect(validateCloudAccessToken(crossBindingToken, store(
      { ...base, canonicalAudience: "operator-audience", verificationKey: secret },
      { ...base, id: "desktop-binding", normalizedIssuer: "https://desktop.example", canonicalAudience: "desktop-audience", verificationKey: secret },
    ))).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
  });

  it("keeps an unknown audience and disabled matches out of enabled predicates", async () => {
    const unknownAudience = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example")
      .setAudience("unknown-audience")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(inspectCloudAccessTokenPredicates(unknownAudience, store(
      { ...base, canonicalAudience: "operator-audience", verificationKey: secret },
      { ...base, id: "desktop", canonicalAudience: "desktop-audience", verificationKey: secret },
    ))).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: false,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    });

    await expect(inspectCloudAccessTokenPredicates(await token(), store({
      ...base,
      enabled: false,
      verificationKey: secret,
    }))).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: false,
      audienceMatchesAnyEnabledBinding: false,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    });
  });

  it("reports one binding for duplicate key material while authorization remains fail-closed", async () => {
    const duplicate = { ...base, verificationKey: secret };
    await expect(inspectCloudAccessTokenPredicates(await token(), store(duplicate, duplicate))).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: true,
      issuerAudienceCandidateMatch: true,
      candidateCount: 1,
    });
    await expect(validateCloudAccessToken(await token(), store(duplicate, duplicate))).rejects.toMatchObject({
      code: "AMBIGUOUS_PROVIDER_BINDING",
      httpStatus: 401,
    });
  });

  it("invokes a sanitized predicate sink only for ACCESS_TOKEN_NOT_AUTHORIZED", async () => {
    const rejected = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example")
      .setAudience("wrong-audience")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    const diagnostics: unknown[] = [];
    await expect(validateCloudAccessToken(rejected, store({ ...base, verificationKey: secret }), Date.now(), {
      onPredicateDiagnostic: (value) => { diagnostics.push(value); },
    })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
    await flushDiagnosticDispatch();
    expect(diagnostics).toEqual([{
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: false,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    }]);

    const malformedDiagnostics: unknown[] = [];
    await expect(validateCloudAccessToken("not-a-jwt", store({ ...base, verificationKey: secret }), Date.now(), {
      onPredicateDiagnostic: (value) => { malformedDiagnostics.push(value); },
    })).rejects.toMatchObject({ code: "INVALID_ACCESS_TOKEN", httpStatus: 401 });
    expect(malformedDiagnostics).toEqual([]);
  });

  it("drops unexpected diagnostic fields and rejects invalid candidate counts", async () => {
    const signed = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example")
      .setAudience("wrong-audience")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    const diagnostics: unknown[] = [];
    const leakingStore: ProviderCandidateStore = {
      async findCandidates() { return []; },
      async findEnabledPredicateMatches() {
        return {
          issuerMatchesAnyEnabledBinding: true,
          audienceMatchesAnyEnabledBinding: true,
          issuerAudienceCandidateMatch: true,
          candidateCount: 1,
          token: signed,
        } as never;
      },
    };
    const inspected = await inspectCloudAccessTokenPredicates(signed, leakingStore);
    expect(inspected).toEqual({
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: true,
      issuerAudienceCandidateMatch: true,
      candidateCount: 1,
    });
    await expect(validateCloudAccessToken(signed, leakingStore, Date.now(), {
      onPredicateDiagnostic: (value) => { diagnostics.push(value); },
    })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    await flushDiagnosticDispatch();
    expect(diagnostics).toEqual([inspected]);

    const invalidCountStore: ProviderCandidateStore = {
      async findCandidates() { return []; },
      async findEnabledPredicateMatches() {
        return {
          issuerMatchesAnyEnabledBinding: true,
          audienceMatchesAnyEnabledBinding: false,
          issuerAudienceCandidateMatch: false,
          candidateCount: Number.POSITIVE_INFINITY,
        };
      },
    };
    await expect(inspectCloudAccessTokenPredicates(signed, invalidCountStore)).resolves.toBeNull();
  });

  it("does not invoke the sink for successful or ambiguous validation", async () => {
    const signed = await token();
    const diagnostics: unknown[] = [];
    await expect(validateCloudAccessToken(signed, store({ ...base, verificationKey: secret }), Date.now(), {
      onPredicateDiagnostic: (value) => { diagnostics.push(value); },
    })).resolves.toMatchObject({ organizationId: "org-1" });
    await expect(validateCloudAccessToken(signed, store(
      { ...base, verificationKey: secret },
      { ...base, id: "binding-2", organizationId: "org-2", verificationKey: secret },
    ), Date.now(), {
      onPredicateDiagnostic: (value) => { diagnostics.push(value); },
    })).rejects.toMatchObject({ code: "AMBIGUOUS_PROVIDER_BINDING", httpStatus: 401 });
    expect(diagnostics).toEqual([]);
  });

  it("contains synchronous diagnostic sink failures without changing denial", async () => {
    const rejected = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://idp.example")
      .setAudience("wrong-audience")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    await expect(validateCloudAccessToken(rejected, store({ ...base, verificationKey: secret }), Date.now(), {
      onPredicateDiagnostic: () => { throw new Error("sink failure"); },
    })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
    await flushDiagnosticDispatch();
  });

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

    for (const invalidSubject of ["", "   ", "x".repeat(513)]) {
      const serviceAssertion = await new SignJWT({ sub: invalidSubject, type: "app" })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer(cloudflareCandidate.normalizedIssuer)
        .setAudience(cloudflareCandidate.canonicalAudience)
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(secret);
      await expect(validateCloudflareAccessAssertion(serviceAssertion, store(cloudflareCandidate))).rejects.toMatchObject({
        code: "ACCESS_TOKEN_NOT_AUTHORIZED",
        httpStatus: 401,
      });
    }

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

describe("human Cloudflare Generic OIDC trust strategy", () => {
  const clientId = "client-oidc-123";
  const issuer = `https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/${clientId}`;
  const generic: ProviderCandidate = {
    ...base,
    id: "generic-binding",
    normalizedIssuer: issuer,
    canonicalAudience: "cloudflare-audience-not-used-by-userinfo",
    jwksUri: `${issuer}/jwks`,
    oauthClientId: clientId,
    verificationKey: secret,
  };

  async function humanToken() {
    return new SignJWT({ aud: "cloudflare-issued-audience" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
  }

  function fetchFixture(userInfo: Record<string, unknown>, discoveryOverrides: Record<string, unknown> = {}) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return new Response(JSON.stringify({ issuer, userinfo_endpoint: `${issuer}/userinfo`, ...discoveryOverrides }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      expect(url).toBe(`${issuer}/userinfo`);
      expect(init?.headers).toMatchObject({ authorization: expect.stringMatching(/^Bearer /) });
      return new Response(JSON.stringify(userInfo), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
  }

  it("accepts a Generic OIDC human bearer with trusted UserInfo subject", async () => {
    const fetchImpl = fetchFixture({ sub: "cloudflare-user", email: "ignored@example.test" });
    await expect(validateCloudHumanAccessToken(await humanToken(), store(generic), Date.now(), { fetchImpl })).resolves.toMatchObject({
      subject: "cloudflare-user",
      normalizedIssuer: issuer,
      organizationId: "org-1",
      providerBindingId: "generic-binding",
      claims: { iss: issuer, sub: "cloudflare-user" },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["401", () => new Response("unauthorized", { status: 401, headers: { "content-type": "application/json" } })],
    ["403", () => new Response("forbidden", { status: 403, headers: { "content-type": "application/json" } })],
    ["malformed", () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } })],
  ])("fails closed when UserInfo is %s", async (_label, responseFactory) => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("openid-configuration")) {
        return new Response(JSON.stringify({ issuer, userinfo_endpoint: `${issuer}/userinfo` }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return responseFactory();
    });
    await expect(validateCloudHumanAccessToken(await humanToken(), store(generic), Date.now(), { fetchImpl })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
  });

  it.each([
    ["missing", {}],
    ["blank", { sub: "   " }],
    ["overlong", { sub: "x".repeat(513) }],
  ])("rejects UserInfo subject %s", async (_label, body) => {
    const fetchImpl = fetchFixture(body);
    await expect(validateCloudHumanAccessToken(await humanToken(), store(generic), Date.now(), { fetchImpl })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
  });

  it("rejects discovery or UserInfo endpoints outside the exact application path", async () => {
    const wrongPath = fetchFixture({ sub: "user" }, { userinfo_endpoint: "https://team.cloudflareaccess.com/userinfo" });
    await expect(validateCloudHumanAccessToken(await humanToken(), store(generic), Date.now(), { fetchImpl: wrongPath })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    const wrongIssuer = fetchFixture({ sub: "user" }, { issuer: "https://team.cloudflareaccess.com" });
    await expect(validateCloudHumanAccessToken(await humanToken(), store(generic), Date.now(), { fetchImpl: wrongIssuer })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
  });

  it("keeps ordinary JWT providers on the existing validator without UserInfo", async () => {
    const fetchImpl = vi.fn();
    const ordinary = { ...base, verificationKey: secret };
    await expect(validateCloudHumanAccessToken(await token(), store(ordinary), Date.now(), { fetchImpl })).resolves.toMatchObject({ subject: "user-1" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects duplicate Generic OIDC issuer bindings before any network call", async () => {
    const fetchImpl = vi.fn();
    await expect(validateCloudHumanAccessToken(await humanToken(), store(generic, { ...generic, id: "generic-binding-2", organizationId: "org-2" }), Date.now(), { fetchImpl })).rejects.toMatchObject({ code: "AMBIGUOUS_PROVIDER_BINDING" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
