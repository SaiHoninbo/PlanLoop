import { importJWK, type JWK } from "jose";
import { PrismaClient, type ProviderResolutionMode } from "@prisma/client";
import { normalizeIssuer } from "@planloop/shared-contracts";
import { JwksResolver } from "../jwksResolver.js";
import type {
  PublicProviderDiscovery,
  ProviderCandidate,
  ProviderCandidateStore,
} from "../providerBinding.js";

function resolutionMode(value: ProviderResolutionMode): ProviderCandidate["resolutionMode"] {
  return value === "ISSUER_AUDIENCE_TENANT_CLAIM" ? value : "ISSUER_AUDIENCE_UNIQUE";
}

export class PrismaProviderCandidateStore implements ProviderCandidateStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly jwks: JwksResolver,
  ) {}

  async findCandidates(input: {
    unverifiedIssuer: string;
    unverifiedAudiences: readonly string[];
    unverifiedKeyId?: string;
  }): Promise<readonly ProviderCandidate[]> {
    let normalizedIssuer: string;
    try {
      normalizedIssuer = normalizeIssuer(input.unverifiedIssuer);
    } catch {
      return [];
    }
    const rows = await this.prisma.organizationIdentityProvider.findMany({
      where: {
        normalizedIssuer,
        canonicalAudience: { in: [...input.unverifiedAudiences] },
        enabled: true,
      },
    });
    const candidates: ProviderCandidate[] = [];
    for (const row of rows) {
      let keys: readonly JWK[];
      try {
        keys = await this.jwks.resolve(row.jwksUri, input.unverifiedKeyId);
      } catch {
        continue;
      }
      for (const key of keys) {
        try {
          const verificationKey = await importJWK(key, typeof key.alg === "string" ? key.alg : row.allowedAlgorithms[0]);
          candidates.push({
            id: row.id,
            organizationId: row.organizationId,
            normalizedIssuer: row.normalizedIssuer,
            canonicalAudience: row.canonicalAudience,
            resolutionMode: resolutionMode(row.resolutionMode),
            tenantClaimName: row.tenantClaimName,
            canonicalTenantClaimValue: row.canonicalTenantClaimValue,
            jwksUri: row.jwksUri,
            allowedAlgorithms: row.allowedAlgorithms,
            enabled: row.enabled,
            verificationKey,
          });
        } catch {
          // An unusable JWK is not an authorization candidate.
        }
      }
    }
    return candidates;
  }

  async findPublicProviders(organizationSlug: string): Promise<PublicProviderDiscovery | null> {
    const organization = await this.prisma.organization.findFirst({
      where: { slug: organizationSlug, active: true },
      include: { providerBindings: { where: { enabled: true }, orderBy: { id: "asc" } } },
    });
    if (!organization) return null;
    return {
      organizationId: organization.id,
      organizationSlug: organization.slug,
      providers: organization.providerBindings.map((provider) => ({
        providerBindingId: provider.id,
        authorizationIssuer: provider.normalizedIssuer,
        canonicalAudience: provider.canonicalAudience,
        authorizationEndpoint: provider.authorizationEndpoint,
        tokenEndpoint: provider.tokenEndpoint,
        clientId: provider.oauthClientId,
        scopes: provider.oauthScopes,
        pkceMethod: "S256" as const,
        redirectUri: provider.redirectUri,
      })),
    };
  }
}
