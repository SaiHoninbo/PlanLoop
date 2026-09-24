import type { PrismaClient } from "@prisma/client";
import type { ValidatedCloudIdentity } from "./providerBinding.js";
import {
  admitFirstUserPlatformBootstrap,
  type PlatformBootstrapReadback,
  type PlatformBootstrapRuntime,
  type PlatformBootstrapTrustRoot,
} from "./platformBootstrapService.js";
import { DESKTOP_PROVIDER_PKCE_METHOD, DESKTOP_PROVIDER_REDIRECT_URI, type ProviderBindingReconciliationProviderMetadata } from "./providerBindingReconciliationService.js";
import { deriveSubjectHash } from "./subjectIdentity.js";
import { CloudDomainError } from "./errors.js";
import type { FirstUserMembershipClaimRequest, MembershipResolution } from "./stores/prismaMembershipStore.js";

export interface FirstUserBootstrapCoordinator {
  ensureCanonicalIdentity(identity: ValidatedCloudIdentity): Promise<PlatformBootstrapReadback | null>;
}

type PrismaDb = PrismaClient & Record<string, any>;

function firstUserProvider(metadata: ProviderBindingReconciliationProviderMetadata): PlatformBootstrapTrustRoot {
  return {
    normalizedIssuer: metadata.normalizedIssuer,
    canonicalAudience: metadata.canonicalAudience,
    resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
    tenantClaimName: null,
    canonicalTenantClaimValue: null,
    jwksUri: metadata.jwksUri,
    allowedAlgorithms: ["RS256"],
    authorizationEndpoint: metadata.authorizationEndpoint,
    tokenEndpoint: metadata.tokenEndpoint,
    oauthClientId: metadata.oauthClientId,
    oauthScopes: [...metadata.oauthScopes],
    pkceMethod: DESKTOP_PROVIDER_PKCE_METHOD,
    redirectUri: DESKTOP_PROVIDER_REDIRECT_URI,
  };
}

/**
 * Normal-user first-run orchestration over the existing platform bootstrap
 * writer.  This coordinator is deliberately read-first and fail-closed: a
 * validated identity may create the canonical graph only when the complete
 * platform is empty.  It never creates a second graph or binds an unknown user
 * into an already initialized organization.
 */
export function createFirstUserBootstrapCoordinator(options: {
  runtime: PlatformBootstrapRuntime;
  prisma: PrismaClient;
  provider: ProviderBindingReconciliationProviderMetadata;
  /** Existing transactional store capability; never a generic signup writer. */
  claimExistingMembership?: (
    identity: ValidatedCloudIdentity,
    request: FirstUserMembershipClaimRequest,
  ) => Promise<MembershipResolution | null>;
}): FirstUserBootstrapCoordinator {
  const db = options.prisma as PrismaDb;
  const { runtime } = options;
  const provider = firstUserProvider(options.provider);

  return {
    async ensureCanonicalIdentity(identity): Promise<PlatformBootstrapReadback | null> {
      if (!runtime.config.firstUser?.enabled) return null;
      const subjectHash = deriveSubjectHash(
        identity.subjectHashIssuer ?? identity.normalizedIssuer,
        identity.subjectHashSubject ?? identity.subject,
        runtime.subjectHashSecret,
      );
      const target = runtime.config.firstUser;
      const existing = await db.user.findUnique({
        where: { subjectHash },
        select: {
          id: true,
          active: true,
          memberships: {
            where: {
              status: "ACTIVE",
              workspace: {
                active: true,
                organizationId: target.organizationId,
                slug: target.workspaceSlug,
                organization: { active: true },
              },
            },
            select: { id: true },
            take: 2,
          },
        },
      });
      if (existing?.active && existing.memberships.length === 1) return null;
      if (existing) {
        throw new CloudDomainError("FIRST_USER_IDENTITY_INCONSISTENT", "validated identity is not bound to one active canonical membership", 409);
      }

      try {
        return await admitFirstUserPlatformBootstrap(runtime, identity, provider);
      } catch (error) {
        if (error instanceof CloudDomainError && [
          "PLATFORM_ALREADY_INITIALIZED",
          "PLATFORM_PARTIAL_STATE",
          "FIRST_USER_BOOTSTRAP_DISABLED",
          "PLATFORM_BOOTSTRAP_IDEMPOTENCY_CONFLICT",
          "PLATFORM_BOOTSTRAP_CONCURRENT_CONFLICT",
        ].includes(error.code)) {
          const claim = target.claim;
          if (claim && options.claimExistingMembership) {
            const claimed = await options.claimExistingMembership(identity, {
              operationId: claim.operationId,
              organizationId: claim.organizationId,
              workspaceId: claim.workspaceId,
              membershipId: claim.membershipId,
              legacyUserId: claim.legacyUserId,
              repositoryId: claim.repositoryId,
            });
            if (claimed) return null;
          }
          // Do not turn the first-user path into an account-enumeration API.
          // An unknown identity in an initialized/partial platform remains
          // fail-closed without revealing which durable rows exist.
          throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_PROVISIONED", "the validated identity is not provisioned for this PlanLoop organization", 403);
        }
        throw error;
      }
    },
  };
}
