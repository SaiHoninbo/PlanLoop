import { importJWK, type JWK } from "jose";
import { PrismaClient, type ProviderResolutionMode } from "@prisma/client";
import { normalizeIssuer } from "@planloop/shared-contracts";
import { JwksResolver } from "../jwksResolver.js";
import type {
  PublicProviderDiscovery,
  ProviderCandidate,
  ProviderCandidateStore,
  HumanProviderBinding,
  ProviderTokenPredicateDiagnostic,
  AccountAuthProviderMetadata,
} from "../providerBinding.js";

function resolutionMode(value: ProviderResolutionMode): ProviderCandidate["resolutionMode"] {
  return value === "ISSUER_AUDIENCE_TENANT_CLAIM" ? value : "ISSUER_AUDIENCE_UNIQUE";
}

const MAX_PREDICATE_AUDIENCES = 64;
const MAX_PREDICATE_COUNT = 1_000;

export class PrismaProviderCandidateStore implements ProviderCandidateStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly jwks: JwksResolver,
  ) {}

  async findEnabledHumanProviderBindings(input: { normalizedIssuer: string }): Promise<readonly HumanProviderBinding[]> {
    let normalizedIssuer: string;
    try {
      normalizedIssuer = normalizeIssuer(input.normalizedIssuer);
    } catch {
      return [];
    }
    const rows = await this.prisma.organizationIdentityProvider.findMany({
      where: { enabled: true, normalizedIssuer },
      select: {
        id: true,
        organizationId: true,
        normalizedIssuer: true,
        canonicalAudience: true,
        resolutionMode: true,
        tenantClaimName: true,
        canonicalTenantClaimValue: true,
        jwksUri: true,
        allowedAlgorithms: true,
        enabled: true,
        oauthClientId: true,
      },
      orderBy: { id: "asc" },
    });
    return rows.map((row) => ({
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
      oauthClientId: row.oauthClientId,
    }));
  }

  async findEnabledPredicateMatches(input: {
    normalizedIssuer: string;
    unverifiedAudiences: readonly string[];
  }): Promise<ProviderTokenPredicateDiagnostic> {
    if (
      typeof input.normalizedIssuer !== "string" ||
      input.normalizedIssuer.length > 2_048 ||
      !Array.isArray(input.unverifiedAudiences) ||
      input.unverifiedAudiences.length > MAX_PREDICATE_AUDIENCES
    ) {
      return {
        issuerMatchesAnyEnabledBinding: false,
        audienceMatchesAnyEnabledBinding: false,
        issuerAudienceCandidateMatch: false,
        candidateCount: 0,
      };
    }
    let normalizedIssuer: string;
    try {
      normalizedIssuer = normalizeIssuer(input.normalizedIssuer);
    } catch {
      return {
        issuerMatchesAnyEnabledBinding: false,
        audienceMatchesAnyEnabledBinding: false,
        issuerAudienceCandidateMatch: false,
        candidateCount: 0,
      };
    }

    const audiences = [...new Set(input.unverifiedAudiences)]
      .filter((audience): audience is string => typeof audience === "string")
      .slice(0, MAX_PREDICATE_AUDIENCES);
    if (
      audiences.length === 0 ||
      input.unverifiedAudiences.some((audience) => typeof audience !== "string" || !audience.trim() || audience.length > 512)
    ) {
      return {
        issuerMatchesAnyEnabledBinding: false,
        audienceMatchesAnyEnabledBinding: false,
        issuerAudienceCandidateMatch: false,
        candidateCount: 0,
      };
    }

    // These aggregate queries intentionally read only predicate existence and
    // cardinality.  They neither resolve JWKS nor expose provider identities,
    // tenant values, or other persisted configuration to the diagnostic
    // caller, and avoid returning an attacker-sized row set.
    const [issuerCount, audienceCount, matchingCount] = await Promise.all([
      this.prisma.organizationIdentityProvider.count({
        where: { enabled: true, normalizedIssuer },
      }),
      this.prisma.organizationIdentityProvider.count({
        where: { enabled: true, canonicalAudience: { in: audiences } },
      }),
      this.prisma.organizationIdentityProvider.count({
        where: { enabled: true, normalizedIssuer, canonicalAudience: { in: audiences } },
      }),
    ]);
    return {
      issuerMatchesAnyEnabledBinding: issuerCount > 0,
      audienceMatchesAnyEnabledBinding: audienceCount > 0,
      issuerAudienceCandidateMatch: matchingCount > 0,
      candidateCount: Math.min(matchingCount, MAX_PREDICATE_COUNT),
    };
  }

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

  async findAccountAuthProvider(input: {
    organizationSlug: string;
    providerBindingId?: string;
  }): Promise<AccountAuthProviderMetadata | null> {
    const organization = await this.prisma.organization.findFirst({
      where: { slug: input.organizationSlug, active: true },
      include: { providerBindings: { where: { enabled: true }, orderBy: { id: "asc" } } },
    });
    if (!organization) return null;
    const candidates = input.providerBindingId
      ? organization.providerBindings.filter((provider) => provider.id === input.providerBindingId)
      : organization.providerBindings;
    if (candidates.length !== 1) return null;
    const provider = candidates[0];
    if (provider.pkceMethod !== "S256" || !provider.oauthScopes.includes("openid")) return null;
    return {
      providerBindingId: provider.id,
      organizationId: organization.id,
      organizationSlug: organization.slug,
      normalizedIssuer: provider.normalizedIssuer,
      canonicalAudience: provider.canonicalAudience,
      jwksUri: provider.jwksUri,
      authorizationEndpoint: provider.authorizationEndpoint,
      tokenEndpoint: provider.tokenEndpoint,
      clientId: provider.oauthClientId,
      scopes: provider.oauthScopes,
      pkceMethod: "S256",
      redirectUri: provider.redirectUri,
    };
  }
}
