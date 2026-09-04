import { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { JwksResolver } from "../src/jwksResolver.js";
import { PrismaProviderCandidateStore } from "../src/stores/prismaProviderCandidateStore.js";

describe("Prisma provider predicate diagnostics", () => {
  it("returns only enabled human binding metadata for exact issuer strategy selection", async () => {
    const findMany = vi.fn().mockResolvedValue([{
      id: "binding-1",
      organizationId: "org-1",
      normalizedIssuer: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client-1",
      canonicalAudience: "audience",
      resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
      tenantClaimName: null,
      canonicalTenantClaimValue: null,
      jwksUri: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client-1/jwks",
      allowedAlgorithms: ["RS256"],
      enabled: true,
      oauthClientId: "client-1",
    }]);
    const prisma = { organizationIdentityProvider: { findMany } } as unknown as PrismaClient;
    const store = new PrismaProviderCandidateStore(prisma, {} as JwksResolver);

    await expect(store.findEnabledHumanProviderBindings({
      normalizedIssuer: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client-1",
    })).resolves.toMatchObject([{ id: "binding-1", organizationId: "org-1", oauthClientId: "client-1" }]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { enabled: true, normalizedIssuer: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client-1" },
      orderBy: { id: "asc" },
    }));
  });

  it("queries only enabled predicate aggregates and returns a sanitized split", async () => {
    const count = vi.fn()
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1);
    const prisma = {
      organizationIdentityProvider: { count },
    } as unknown as PrismaClient;
    const store = new PrismaProviderCandidateStore(prisma, {} as JwksResolver);

    await expect(store.findEnabledPredicateMatches({
      normalizedIssuer: "https://idp.example",
      unverifiedAudiences: ["planloop-cloud"],
    })).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: true,
      audienceMatchesAnyEnabledBinding: true,
      issuerAudienceCandidateMatch: true,
      candidateCount: 1,
    });
    expect(count).toHaveBeenCalledTimes(3);
    expect(count).toHaveBeenNthCalledWith(1, {
      where: { enabled: true, normalizedIssuer: "https://idp.example" },
    });
    expect(count).toHaveBeenNthCalledWith(2, {
      where: { enabled: true, canonicalAudience: { in: ["planloop-cloud"] } },
    });
    expect(count).toHaveBeenNthCalledWith(3, {
      where: { enabled: true, normalizedIssuer: "https://idp.example", canonicalAudience: { in: ["planloop-cloud"] } },
    });
  });

  it("fails closed without a database query for malformed issuer or empty audience", async () => {
    const count = vi.fn();
    const prisma = { organizationIdentityProvider: { count } } as unknown as PrismaClient;
    const store = new PrismaProviderCandidateStore(prisma, {} as JwksResolver);

    await expect(store.findEnabledPredicateMatches({
      normalizedIssuer: "not-an-https-issuer",
      unverifiedAudiences: ["planloop-cloud"],
    })).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: false,
      audienceMatchesAnyEnabledBinding: false,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    });
    await expect(store.findEnabledPredicateMatches({
      normalizedIssuer: "https://idp.example",
      unverifiedAudiences: [],
    })).resolves.toEqual({
      issuerMatchesAnyEnabledBinding: false,
      audienceMatchesAnyEnabledBinding: false,
      issuerAudienceCandidateMatch: false,
      candidateCount: 0,
    });
    expect(count).not.toHaveBeenCalled();
  });
});
