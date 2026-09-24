import { createHash } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import {
  completeFirstPartyHumanClaimPreflight,
  completeFirstPartyHumanToken,
  startFirstPartyHumanAuthorization,
  validatePlanLoopHumanBearer,
  type FirstPartyHumanAuthRuntime,
} from "../src/firstPartyHumanAuthService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const upstreamSecret = new TextEncoder().encode("upstream-test-secret-with-at-least-256-bits-1234");
const signingSecret = "planloop-first-party-signing-secret-with-at-least-256-bits";
const upstream = {
  id: "00000000-0000-4000-8000-000000000001",
  normalizedIssuer: "https://idp.example.test",
  canonicalAudience: "planloop-upstream",
  jwksUri: "https://idp.example.test/.well-known/jwks.json",
  authorizationEndpoint: "https://idp.example.test/authorize",
  tokenEndpoint: "https://idp.example.test/token",
  oauthClientId: "upstream-client",
  oauthScopes: ["openid", "profile"],
} as const;

function runtime(fetchImpl: typeof fetch): FirstPartyHumanAuthRuntime {
  return {
    config: {
      enabled: true,
      issuer: "https://planloop.foodiebro.tech",
      audience: "planloop-desktop",
      organizationId: "00000000-0000-4000-8000-000000000010",
      organizationSlug: "foodiebro",
      signingSecret,
      ttlSeconds: 300,
      upstream,
    },
    upstreamStore: new InMemoryProviderCandidateStore([{
      ...upstream,
      organizationId: "00000000-0000-4000-8000-000000000010",
      resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
      tenantClaimName: null,
      canonicalTenantClaimValue: null,
      allowedAlgorithms: ["HS256"],
      enabled: true,
      verificationKey: upstreamSecret,
    }]),
    upstreamValidation: { fetchImpl },
    now: () => 1_700_000_000_000,
  };
}

describe("first-party human auth boundary", () => {
  it("hides upstream metadata and exchanges an upstream identity for a PlanLoop bearer", async () => {
    const externalToken = await new SignJWT({ typ: "user" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(upstream.normalizedIssuer)
      .setAudience(upstream.canonicalAudience)
      .setSubject("external-subject")
      .setIssuedAt(1_699_999_900)
      .setExpirationTime(1_700_000_600)
      .sign(upstreamSecret);
    const fetchImpl: typeof fetch = async (input) => {
      expect(String(input)).toBe(upstream.tokenEndpoint);
      return new Response(JSON.stringify({ access_token: externalToken, token_type: "Bearer" }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const service = runtime(fetchImpl);
    const ensureCanonicalIdentity = vi.fn().mockResolvedValue(null);
    service.firstUserBootstrap = { ensureCanonicalIdentity };
    const verifier = "verifier-0123456789abcdefghijklmnopqrstuvwxyz";
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const started = await startFirstPartyHumanAuthorization(service, {
      responseType: "code",
      clientId: "planloop-desktop",
      redirectUri: "com.planloop.desktop://oauth/callback",
      scope: "openid",
      state: "desktop-state",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    });
    const upstreamUrl = new URL(started.authorizationUrl);
    expect(upstreamUrl.origin).toBe("https://idp.example.test");
    expect(upstreamUrl.searchParams.get("client_id")).toBe("upstream-client");
    expect(upstreamUrl.searchParams.get("state")).toBe(started.state);
    expect(started.authorizationUrl).not.toContain("planloop-desktop");
    // The broker state is returned through the browser, but upstream provider
    // metadata must remain server-side rather than being readable in it.
    expect(started.state).not.toContain(upstream.normalizedIssuer);
    expect(started.state).not.toContain(upstream.oauthClientId);
    expect(started.state).not.toContain(upstream.tokenEndpoint);

    const response = await completeFirstPartyHumanToken(service, {
      grantType: "authorization_code",
      clientId: "planloop-desktop",
      code: "one-time-upstream-code",
      redirectUri: "com.planloop.desktop://oauth/callback",
      codeVerifier: verifier,
      state: started.state,
    });
    expect(response.token_type).toBe("Bearer");
    expect(response.expires_in).toBe(300);
    const identity = await validatePlanLoopHumanBearer(response.access_token, service);
    expect(identity.normalizedIssuer).toBe("https://planloop.foodiebro.tech");
    expect(identity.organizationId).toBe(service.config.organizationId);
    expect(identity.subject).toBe("external-subject");
    expect(identity.subjectHashIssuer).toBe(upstream.normalizedIssuer);
    expect(identity.providerBindingId).toBe(upstream.id);
    expect(ensureCanonicalIdentity).toHaveBeenCalledTimes(1);
    expect(ensureCanonicalIdentity).toHaveBeenCalledWith(expect.objectContaining({
      subject: "external-subject",
      normalizedIssuer: upstream.normalizedIssuer,
      organizationId: service.config.organizationId,
      providerBindingId: upstream.id,
    }));
  });

  it("supports a read-only claim preflight before a PlanLoop User exists", async () => {
    const externalToken = await new SignJWT({ typ: "user" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(upstream.normalizedIssuer)
      .setAudience(upstream.canonicalAudience)
      .setSubject("fresh-provider-subject")
      .setIssuedAt(1_699_999_900)
      .setExpirationTime(1_700_000_600)
      .sign(upstreamSecret);
    const service = runtime(async () => new Response(JSON.stringify({ access_token: externalToken }), { status: 200 }));
    const preflight = vi.fn().mockResolvedValue({
      schemaVersion: 1,
      scope: "FIRST_USER_MEMBERSHIP_CLAIM_PREFLIGHT",
      target: { organizationId: service.config.organizationId, workspaceId: "workspace", membershipId: "membership", legacyUserId: "legacy", repositoryId: "repository" },
      targetGraphPreconditions: "PASS",
      providerBinding: "PASS",
      membershipPrecondition: "PASS",
      repositoryPrecondition: "PASS",
      legacyUserPrecondition: "PASS",
      currentIdentityConflict: "NO",
      claimAlreadyCompleted: "NO",
      claimPreflightResult: "ELIGIBLE",
      reasonCodes: [],
      writesPerformed: 0,
    });
    service.claimPreflight = { config: { enabled: true, operationId: "00000000-0000-4000-8000-000000000099", organizationId: service.config.organizationId, workspaceId: "00000000-0000-4000-8000-000000000098", membershipId: "00000000-0000-4000-8000-000000000097", legacyUserId: "00000000-0000-4000-8000-000000000096", repositoryId: "00000000-0000-4000-8000-000000000095" }, read: preflight };
    const verifier = "verifier-0123456789abcdefghijklmnopqrstuvwxyz";
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const started = await startFirstPartyHumanAuthorization(service, {
      responseType: "code",
      clientId: "planloop-desktop",
      redirectUri: "com.planloop.desktop://oauth/callback",
      scope: "openid",
      state: "desktop-preflight-state",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    });

    const result = await completeFirstPartyHumanClaimPreflight(service, {
      grantType: "authorization_code",
      clientId: "planloop-desktop",
      code: "one-time-upstream-code",
      redirectUri: "com.planloop.desktop://oauth/callback",
      codeVerifier: verifier,
      state: started.state,
    });

    expect(result.claimPreflightResult).toBe("ELIGIBLE");
    expect(preflight).toHaveBeenCalledOnce();
    expect(preflight).toHaveBeenCalledWith(expect.objectContaining({ subject: "fresh-provider-subject", organizationId: service.config.organizationId }));
  });

  it("fails closed when the PKCE transaction is altered", async () => {
    const service = runtime(async () => new Response(JSON.stringify({}), { status: 200 }));
    const verifier = "verifier-0123456789abcdefghijklmnopqrstuvwxyz";
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const started = await startFirstPartyHumanAuthorization(service, {
      responseType: "code",
      clientId: "planloop-desktop",
      redirectUri: "com.planloop.desktop://oauth/callback",
      scope: "openid",
      state: "desktop-state",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    });
    await expect(completeFirstPartyHumanToken(service, {
      grantType: "authorization_code",
      clientId: "planloop-desktop",
      code: "code",
      redirectUri: "com.planloop.desktop://oauth/callback",
      codeVerifier: "wrong-verifier-0123456789abcdefghijklmnopqrstuvwxyz",
      state: started.state,
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_PKCE_INVALID" });
  });

  it("rejects an audience mismatch and never treats an upstream bearer as first-party", async () => {
    const service = runtime(async () => new Response(JSON.stringify({}), { status: 200 }));
    const verifier = "verifier-0123456789abcdefghijklmnopqrstuvwxyz";
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    await expect(startFirstPartyHumanAuthorization(service, {
      responseType: "code",
      clientId: "planloop-desktop",
      redirectUri: "com.planloop.desktop://oauth/callback",
      scope: "openid",
      audience: "unexpected-audience",
      state: "desktop-state",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_REQUEST_INVALID" });

    const externalToken = await new SignJWT({ typ: "user" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(upstream.normalizedIssuer)
      .setAudience(upstream.canonicalAudience)
      .setSubject("external-subject")
      .setIssuedAt(1_699_999_900)
      .setExpirationTime(1_700_000_600)
      .sign(upstreamSecret);
    await expect(validatePlanLoopHumanBearer(externalToken, service)).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
  });
});
