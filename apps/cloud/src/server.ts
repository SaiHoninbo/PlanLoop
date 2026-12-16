import { buildCloudApp, type DeviceRevokedTransportInput, type MembershipResolutionDiagnostic } from "./app.js";
import { CloudDomainError } from "./errors.js";
import type { CandidateIntegrityApprovedRuntimeV1 } from "@planloop/shared-contracts";
import { JwksResolver } from "./jwksResolver.js";
import { createPrismaClient, assertDatabaseReady } from "./prismaClient.js";
import type { PrismaClient } from "@prisma/client";
import { PrismaDeviceStore } from "./stores/prismaDeviceStore.js";
import { PrismaMembershipStore } from "./stores/prismaMembershipStore.js";
import { PrismaProviderCandidateStore } from "./stores/prismaProviderCandidateStore.js";
import { PrismaControlPlaneStore } from "./stores/prismaControlPlaneStore.js";
import { PrismaAuthoritySnapshotStore } from "./stores/prismaAuthoritySnapshotStore.js";
import { PrismaDesktopConcurrencyStore } from "./stores/prismaDesktopConcurrencyStore.js";
import { loadRuntimeConfig, type CloudRuntimeConfig } from "./runtimeConfig.js";
import { createEd25519OrphanDispositionSupervisorVerifier, type OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";
import { type PlatformBootstrapRuntime, validatePlatformBootstrapOperatorToken } from "./platformBootstrapService.js";
import { ConfiguredProviderReconciliationOperatorStore, PrismaProviderBindingReconciliationStore, type ProviderBindingReconciliationRuntime } from "./providerBindingReconciliationService.js";
import { validateCloudAccessToken } from "./providerBinding.js";
import { type BootstrapOauthRuntime } from "./bootstrapOauthService.js";
import {
  createManagedTransportBootstrapRuntime,
  PrismaManagedTransportBootstrapReplayStore,
  type ManagedTransportBootstrapProvider,
  type ManagedTransportBootstrapReplayStore,
  type ManagedTransportBootstrapRuntime,
} from "./managedTransportBootstrapService.js";
import {
  CloudflareManagedTransportBootstrapProvider,
  PrismaCloudflareManagedTransportBindingStore,
  type CloudflareTunnelApi,
} from "./cloudflareManagedTransportProvider.js";
import type { ManagedTransportBootstrapConfig } from "./runtimeConfig.js";
import { createSubjectHashProductionWiring, type SubjectHashProductionWiring } from "./subjectHashProductionWiring.js";
import { PrismaSubjectHashRehashActorAuthority, PrismaSubjectHashRehashClaimAuthorizer, PrismaSubjectHashSecretRotationControl } from "./subjectHashProductionAuthority.js";
import { PrismaWriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import type { NativeHumanAuthRuntime } from "./nativeHumanAuthService.js";
import { PrismaNativeHumanAuthIdentityStore, PrismaNativeHumanAuthStore } from "./stores/prismaNativeHumanAuthStore.js";
import { PrismaPasswordCredentialStore } from "./stores/prismaPasswordCredentialStore.js";
import { CloudflareEmailVerificationDelivery } from "./cloudflareEmailVerificationDelivery.js";
import { createFreshSessionDiscoveryResolvers } from "./freshSessionWorkContextDiscoveryService.js";
import { PrismaDeploymentCustodyStore } from "./deploymentCustodyService.js";
import { GitHubActionsDeploymentCustodyProducer, githubActionsDeploymentCustodyTrustFromEnvironment } from "./githubActionsDeploymentCustodyProducer.js";
import { GitHubApiCommitTreeResolver } from "./githubCommitTreeResolver.js";
import { GitHubApiDeploymentStatusResolver } from "./githubDeploymentStatusResolver.js";
import { RailwayApiDeploymentIdentityResolver } from "./railwayDeploymentIdentityResolver.js";
import { PrismaApprovedDeploymentIdentityStore } from "./approvedDeploymentIdentityService.js";
import { PlatformCapabilityLifecycleService } from "./platformCapabilityLifecycleService.js";
import { PlatformCapabilityUsageAnalyticsService, capabilityAnalyticsRetentionPolicyFromEnvironment } from "./platformCapabilityUsageAnalyticsService.js";
import { deploymentTargetBindingsFromEnvironment, readCloudRuntimeDeploymentIdentity } from "./runtimeDeploymentIdentity.js";
import { PrismaNativeIdentityStateReader, type NativeIdentityStateReader } from "./nativeIdentityStateService.js";
import { createFirstUserEligibilityReader, type FirstUserEligibilityReader } from "./firstUserEligibilityService.js";
import { readRuntimeBuildIdentityArtifact } from "./runtimeBuildIdentity.js";

/**
 * Resolve the port supplied by the deployment runtime.
 *
 * Cloud is a remote deployment surface, so it must never silently claim one
 * of PlanLoop's fixed local ports when the platform forgets to provide PORT.
 * Failing before listening keeps a misconfigured deployment observable and
 * prevents an accidental local-port contract from becoming production
 * behavior.
 */
export function resolveCloudListenPort(env: { PORT?: string } = process.env): number {
  const rawPort = env.PORT?.trim();
  if (!rawPort) {
    throw new Error("PlanLoop Cloud requires an explicit PORT from the deployment environment.");
  }
  if (!/^[0-9]+$/.test(rawPort)) {
    throw new Error("PlanLoop Cloud PORT must be a decimal integer between 1 and 65535.");
  }
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PlanLoop Cloud PORT must be a decimal integer between 1 and 65535.");
  }
  return port;
}

export interface ProductionServerOptions {
  candidateIntegrityApprovedRuntime?: CandidateIntegrityApprovedRuntimeV1;
  /** Optional independently provisioned Supervisor verifier; absent configuration remains fail-closed (503). */
  orphanDispositionSupervisorVerifier?: OrphanDispositionSupervisorVerifier | null;
  /** Provider-specific secret/API implementation; never constructed from UI input. */
  managedTransportProvider?: ManagedTransportBootstrapProvider;
  /** Durable replay implementation supplied by the deployment/runtime owner. */
  managedTransportReplayStore?: ManagedTransportBootstrapReplayStore;
  /** Required when a custom provider is injected while managed transport is enabled. */
  onDeviceRevokedTransport?: (input: DeviceRevokedTransportInput) => Promise<void>;
  /** Optional native human-auth runtime supplied by an authorized deployment owner. */
  nativeHumanAuth?: NativeHumanAuthRuntime;
  /** Optional fixed-scope native identity readback for controlled runtimes. */
  nativeIdentityState?: NativeIdentityStateReader;
}

/**
 * Resolve only an explicitly injected verifier or the public-only deployment
 * trust-root configuration. No key is compiled into the executable, and an
 * absent trust root remains undefined so the existing operation rejects 503.
 */
export function resolveOrphanDispositionSupervisorVerifier(
  config: Pick<CloudRuntimeConfig, "orphanDispositionSupervisorTrustedKeys">,
  injected: OrphanDispositionSupervisorVerifier | null | undefined,
): OrphanDispositionSupervisorVerifier | undefined {
  if (injected !== undefined) return injected ?? undefined;
  const trustedKeys = config.orphanDispositionSupervisorTrustedKeys;
  return trustedKeys ? createEd25519OrphanDispositionSupervisorVerifier(trustedKeys) : undefined;
}

export interface ManagedTransportProductionWiring {
  provider: ManagedTransportBootstrapProvider;
  replayStore: ManagedTransportBootstrapReplayStore;
  bindingStore: PrismaCloudflareManagedTransportBindingStore;
  onDeviceRevokedTransport: (input: DeviceRevokedTransportInput) => Promise<void>;
}

export function createNativeHumanAuthProductionWiring(
  config: NonNullable<ReturnType<typeof loadRuntimeConfig>["nativeHumanAuth"]>,
  deliveryConfig: ReturnType<typeof loadRuntimeConfig>["nativeHumanAuthDelivery"],
  env: NodeJS.ProcessEnv,
  prisma: PrismaClient,
  passwordConfig: ReturnType<typeof loadRuntimeConfig>["passwordAuth"] = null,
): NativeHumanAuthRuntime {
  const apiToken = env.PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN?.trim();
  if (apiToken && !deliveryConfig) throw new Error("Cloudflare Email Service configuration is required when its API token is set");
  return {
    config,
    store: new PrismaNativeHumanAuthStore(prisma),
    identityStore: new PrismaNativeHumanAuthIdentityStore(prisma),
    ...(config.pmOAuthResource || config.workspaceMcpOAuthResource ? {
      pmTokenRevocations: {
        async isRevoked(tokenId: string): Promise<boolean> {
          return (await prisma.auditEvent.findUnique({ where: { id: tokenId }, select: { id: true } })) !== null;
        },
        async revoke({ tokenId, organizationId, userId, kind }) {
          await prisma.auditEvent.upsert({
            where: { id: tokenId },
            create: {
              id: tokenId, organizationId, actorUserId: userId,
              action: "NATIVE_PM_OAUTH_REVOKED",
              resourceType: kind === "grant" ? "OAUTH_REFRESH_GRANT" : "OAUTH_ACCESS_TOKEN",
              resourceId: tokenId, metadata: {},
            },
            update: {},
          });
        },
        async consumeRefresh({ tokenId, grantId, organizationId, userId }) {
          const result = await prisma.auditEvent.createMany({
            data: {
              id: tokenId, organizationId, actorUserId: userId,
              action: "NATIVE_PM_OAUTH_REFRESH_CONSUMED", resourceType: "OAUTH_REFRESH_GRANT",
              resourceId: grantId, metadata: {},
            },
            skipDuplicates: true,
          });
          return result.count === 1;
        },
      },
    } : {}),
    ...(passwordConfig ? (() => {
      const passwordStore = new PrismaPasswordCredentialStore(prisma);
      const passwordRuntime = { config: passwordConfig, store: passwordStore };
      return { passwordAuth: passwordRuntime, passwordCredentialLifecycle: passwordRuntime };
    })() : {}),
    // A missing deployment-owned token intentionally leaves the native auth
    // runtime without delivery; the service then fails closed without ever
    // falling back to an upstream identity provider.
    delivery: apiToken && deliveryConfig
      ? new CloudflareEmailVerificationDelivery({ ...deliveryConfig, apiToken })
      : undefined,
  };
}

/**
 * Construct the production managed-transport dependencies from deployment
 * configuration. The API token is consumed only while constructing the
 * provider and is never returned in the wiring or runtime configuration.
 * Tests may provide a fake Cloudflare API; production uses the provider's
 * native fetch client by default.
 */
export function createManagedTransportProductionWiring(
  config: ManagedTransportBootstrapConfig,
  env: NodeJS.ProcessEnv,
  prisma: PrismaClient,
  api?: CloudflareTunnelApi,
): ManagedTransportProductionWiring {
  const apiToken = env.PLANLOOP_CLOUDFLARE_API_TOKEN?.trim();
  if (!apiToken) throw new Error("PLANLOOP_CLOUDFLARE_API_TOKEN is required when PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED=true");
  const bindingStore = new PrismaCloudflareManagedTransportBindingStore(prisma);
  const replayStore = new PrismaManagedTransportBootstrapReplayStore(prisma);
  const provider = new CloudflareManagedTransportBootstrapProvider({
    accountId: config.cloudflare.accountId,
    zoneId: config.cloudflare.zoneId,
    apiToken,
    managedBaseDomain: config.cloudflare.managedBaseDomain,
    api,
    bindingStore,
  });
  return {
    provider,
    replayStore,
    bindingStore,
    onDeviceRevokedTransport: (input) => provider.onDeviceRevoked(input),
  };
}

export async function createProductionServer(
  env: NodeJS.ProcessEnv = process.env,
  options: ProductionServerOptions = {},
) {
  const config = loadRuntimeConfig(env);
  const orphanDispositionSupervisorVerifier = resolveOrphanDispositionSupervisorVerifier(
    config,
    options.orphanDispositionSupervisorVerifier,
  );
  const prisma = createPrismaClient();
  // The deployment execution owner writes custody through this existing
  // append-only AuditEvent adapter; the HTTP app receives it only for redacted
  // readback and never exposes a custody write route.
  const deploymentCustody = new PrismaDeploymentCustodyStore(prisma);
  const deploymentTargetBindings = deploymentTargetBindingsFromEnvironment(env);
  const deploymentCustodyOrganizationId = env.PLANLOOP_DEPLOYMENT_CUSTODY_ORGANIZATION_ID?.trim()
    || env.PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID?.trim();
  const railwayProjectReadToken = env.PLANLOOP_RAILWAY_PROJECT_READ_TOKEN?.trim();
  const railwayDeploymentIdentityResolver = new RailwayApiDeploymentIdentityResolver();
  const resolveCurrentDeploymentIdentity = railwayProjectReadToken
    ? async (input: { binding: import("@planloop/shared-contracts").DeploymentTargetBindingV1; commitSha: string; branch: string; sourceTree: string }) => {
      const result = await railwayDeploymentIdentityResolver.resolve({ ...input, railwayApiToken: railwayProjectReadToken });
      return result?.identity ?? null;
    }
    : undefined;
  const runtimeBuildIdentity = await readRuntimeBuildIdentityArtifact(new URL("./runtime-build-identity.json", import.meta.url));
  const runtimeDeploymentIdentity = readCloudRuntimeDeploymentIdentity(env, runtimeBuildIdentity);
  const approvedDeploymentIdentity = new PrismaApprovedDeploymentIdentityStore(prisma);
  const platformCapabilityLifecycle = new PlatformCapabilityLifecycleService(prisma, {
    runtimeDeploymentIdentity,
    deploymentTargetBindings: deploymentTargetBindings ?? undefined,
    deploymentCustodyOrganizationId,
    resolveCurrentDeploymentIdentity,
    approvedDeploymentIdentity,
    deploymentCustody,
  });
  const platformCapabilityUsageAnalytics = new PlatformCapabilityUsageAnalyticsService(
    prisma,
    (capabilityId, now) => platformCapabilityLifecycle.isSelectable(capabilityId, now),
    capabilityAnalyticsRetentionPolicyFromEnvironment(env),
  );
  const deploymentCustodyProducerFactory = ({ target, githubApiToken, railwayApiToken }: {
    target: "CLOUD" | "NATIVE_MCP";
    githubApiToken: string;
    railwayApiToken: string;
  }) => {
    const trust = githubActionsDeploymentCustodyTrustFromEnvironment(env, target);
    if (!trust) throw new CloudDomainError("DEPLOYMENT_CUSTODY_TRUST_NOT_CONFIGURED", "target-specific deployment custody trust is not configured", 503);
    return new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: jwks,
      sourceTreeResolver: new GitHubApiCommitTreeResolver(githubApiToken),
      deploymentStatusResolver: new GitHubApiDeploymentStatusResolver(githubApiToken, trust.deploymentCreatorId),
      railwayDeploymentResolver: new RailwayApiDeploymentIdentityResolver(),
      railwayApiToken,
      custodyStore: deploymentCustody,
    });
  };
  let capabilityRetentionTimer: NodeJS.Timeout | undefined;
  let capabilityRetentionStopping = false;
  if (env.PLANLOOP_CAPABILITY_ANALYTICS_RETENTION_PURGE_ENABLED === "true") {
    const runRetentionPurge = async (): Promise<void> => {
      let nextDelayMs = 5 * 60 * 1_000;
      try {
        const result = await platformCapabilityUsageAnalytics.purgeExpiredAnalytics();
        console.info(["event=capabilityAnalytics.retentionPurge", ...Object.entries(result).map(([key, value]) => `${key}=${value}`)].join(" "));
        nextDelayMs = result.hasMoreExpired ? 5 * 1_000 : 60 * 60 * 1_000;
      } catch (error) {
        console.error("event=capabilityAnalytics.retentionPurgeFailed", error instanceof Error ? error.message : "unknown");
        nextDelayMs = 5 * 60 * 1_000;
      } finally {
        if (!capabilityRetentionStopping) {
          capabilityRetentionTimer = setTimeout(() => { void runRetentionPurge(); }, nextDelayMs);
          capabilityRetentionTimer.unref();
        }
      }
    };
    capabilityRetentionTimer = setTimeout(() => { void runRetentionPurge(); }, 0);
    capabilityRetentionTimer.unref();
  }
  const jwks = new JwksResolver({
    cacheTtlMs: config.jwksCacheTtlSeconds * 1_000,
    timeoutMs: config.jwksTimeoutMs,
    maxResponseBytes: config.jwksMaxResponseBytes,
  });
  const providerStore = new PrismaProviderCandidateStore(prisma, jwks);
  // Previous-secret compatibility remains read-only unless an explicit runtime
  // gate is enabled. The production wiring only rehydrates authority from the
  // append-only AuditEvent ledger; external authority remains responsible for
  // creating actor/admission/cutover/retirement evidence.
  const rehashAuthorizer = config.subjectHashRuntimeEnabled ? new PrismaSubjectHashRehashClaimAuthorizer(prisma) : null;
  const membershipStore = new PrismaMembershipStore(prisma, config.subjectHashSecret!, config.subjectHashPreviousSecret, rehashAuthorizer);
  const freshSessionDiscovery = config.subjectHashSecret
    ? createFreshSessionDiscoveryResolvers({ prisma, subjectHashSecret: config.subjectHashSecret, previousSubjectHashSecret: config.subjectHashPreviousSecret })
    : undefined;
  const subjectHashProduction: SubjectHashProductionWiring | undefined = config.subjectHashRuntimeEnabled
    ? createSubjectHashProductionWiring({
      prisma,
      membershipStore,
      actorAuthority: new PrismaSubjectHashRehashActorAuthority(prisma),
      rotationControl: new PrismaSubjectHashSecretRotationControl(prisma),
    })
    : undefined;
  const platformBootstrap: PlatformBootstrapRuntime | undefined = config.platformBootstrap ? { config: config.platformBootstrap, prisma, jwks, subjectHashSecret: config.subjectHashSecret! } : undefined;
  const providerBindingReconciliation: ProviderBindingReconciliationRuntime | undefined = config.providerBindingReconciliation
    ? { config: config.providerBindingReconciliation, persistence: new PrismaProviderBindingReconciliationStore(prisma) }
    : undefined;
  const configuredProviderReconciliationOperatorStore = providerBindingReconciliation
    ? new ConfiguredProviderReconciliationOperatorStore(providerBindingReconciliation.config, jwks)
    : undefined;
  const providerBindingReconciliationOperator = providerBindingReconciliation
    ? async (request: { headers: { authorization?: unknown } }) => {
      const raw = request.headers.authorization;
      if (typeof raw !== "string" || !raw.startsWith("Bearer ") || raw.slice("Bearer ".length).length === 0) {
        throw new Error("operator bearer token is required");
      }
      if (platformBootstrap?.config.trustRoot && platformBootstrap.config.operatorKeySha256) {
        const identity = await validatePlatformBootstrapOperatorToken(platformBootstrap, raw.slice("Bearer ".length));
        return {
          subject: identity.subject,
          normalizedIssuer: identity.normalizedIssuer,
          organizationId: providerBindingReconciliation.config.organizationId,
          providerBindingId: null,
          authoritySource: "PLATFORM_BOOTSTRAP" as const,
        };
      }
      const identity = await validateCloudAccessToken(raw.slice("Bearer ".length), configuredProviderReconciliationOperatorStore!);
      return {
        subject: identity.subject,
        normalizedIssuer: identity.normalizedIssuer,
        organizationId: identity.organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT" as const,
      };
    }
    : undefined;
  const firstUserEligibility: FirstUserEligibilityReader | undefined = platformBootstrap?.config.firstUser
    ? createFirstUserEligibilityReader({
      prisma,
      target: platformBootstrap.config.firstUser,
      operationId: platformBootstrap.config.operationId,
      expectedProvider: providerBindingReconciliation?.config.production,
    })
    : undefined;
  const nativeHumanAuth: NativeHumanAuthRuntime | undefined = options.nativeHumanAuth
    ?? (config.nativeHumanAuth
      ? createNativeHumanAuthProductionWiring(config.nativeHumanAuth, config.nativeHumanAuthDelivery, env, prisma, config.passwordAuth)
      : undefined);
  const nativeIdentityState: NativeIdentityStateReader | undefined = options.nativeIdentityState
    ?? (config.providerBindingReconciliation
      ? new PrismaNativeIdentityStateReader(prisma, config.providerBindingReconciliation)
      : undefined);
  const bootstrapOauth: BootstrapOauthRuntime | undefined = config.bootstrapOauth && platformBootstrap ? { config: config.bootstrapOauth, prisma, platformBootstrap } : undefined;
  // Runtime configuration describes the public transport contract while the
  // executable entrypoint owns construction of the provider and durable
  // stores. Explicit options remain a narrow injection seam for tests and
  // controlled runtimes; production startup otherwise wires the native
  // Cloudflare adapter and existing AuditEvent-backed stores automatically.
  const managedTransportEnabled = Boolean(config.managedTransportBootstrap);
  const customProvider = options.managedTransportProvider !== undefined;
  const customReplayStore = options.managedTransportReplayStore !== undefined;
  if (managedTransportEnabled && customProvider !== customReplayStore) {
    throw new Error("managed transport provider and replay store must be supplied together");
  }
  if (managedTransportEnabled && customProvider && !options.onDeviceRevokedTransport) {
    throw new Error("onDeviceRevokedTransport is required when a custom managed transport provider is supplied");
  }
  const productionWiring = config.managedTransportBootstrap && !customProvider
    ? createManagedTransportProductionWiring(config.managedTransportBootstrap, env, prisma)
    : undefined;
  const managedTransportProvider = options.managedTransportProvider ?? productionWiring?.provider;
  const managedTransportReplayStore = options.managedTransportReplayStore ?? productionWiring?.replayStore;
  const onDeviceRevokedTransport = options.onDeviceRevokedTransport ?? productionWiring?.onDeviceRevokedTransport;
  const managedTransportBootstrap: ManagedTransportBootstrapRuntime | undefined = config.managedTransportBootstrap && managedTransportProvider && (config.nodeEnv !== "production" || managedTransportReplayStore)
    ? createManagedTransportBootstrapRuntime(config.managedTransportBootstrap, managedTransportProvider, managedTransportReplayStore)
    : undefined;
  const repositoryRelayClientId = env.PLANLOOP_MANAGED_REPOSITORY_ACCESS_CLIENT_ID?.trim();
  const repositoryRelayClientSecret = env.PLANLOOP_MANAGED_REPOSITORY_ACCESS_CLIENT_SECRET?.trim();
  const managedRepositoryTransport = productionWiring && config.nativeHumanAuth?.workspaceMcpOAuthResource
      && config.managedTransportBootstrap && repositoryRelayClientId && repositoryRelayClientSecret
    ? {
      bindings: productionWiring.bindingStore,
      managedBaseDomain: config.managedTransportBootstrap.cloudflare.managedBaseDomain,
      access: { clientId: repositoryRelayClientId, clientSecret: repositoryRelayClientSecret },
    }
    : undefined;
  const logMembershipResolutionRejected = (diagnostic: MembershipResolutionDiagnostic): void => {
    console.info(
      [
        "event=enrollmentChallenge.membershipResolutionRejected",
        `identityOrganizationMatchesRequest=${diagnostic.identityOrganizationMatchesRequest}`,
        `userResolved=${diagnostic.userResolved}`,
        `membershipActive=${diagnostic.membershipActive}`,
        `membershipIdPresent=${diagnostic.membershipIdPresent}`,
        `requestedMembershipMatches=${diagnostic.requestedMembershipMatches}`,
      ].join(" "),
    );
  };
  const app = buildCloudApp({
    candidateIntegrityApprovedRuntime: options.candidateIntegrityApprovedRuntime ?? config.candidateIntegrityApprovedRuntime,
    orphanDispositionSupervisorVerifier,
    providerStore,
    deviceStore: new PrismaDeviceStore(prisma),
    controlPlaneStore: new PrismaControlPlaneStore(prisma),
    goalBindingPrisma: prisma,
    engineeringIntentPrisma: prisma,
    materialAuthorizationPrisma: prisma,
    projectsPrisma: prisma,
    cloudAdministrationPrisma: prisma,
    deploymentCustody,
    deploymentCustodyProducerFactory,
    platformCapabilityLifecycle,
    platformCapabilityUsageAnalytics,
    approvedDeploymentIdentity,
    runtimeDeploymentIdentity,
    deploymentTargetBindings: deploymentTargetBindings ?? undefined,
    resolveCurrentDeploymentIdentity,
    runtimeBuildIdentity,
    nativeIdentityState,
    firstUserEligibility,
    repoLocalAuthorityPrisma: prisma,
    authoritySnapshotStore: new PrismaAuthoritySnapshotStore(prisma),
    desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
    writerLeaseCustody: new PrismaWriterLeaseCustodyStore(prisma),
    secondStageWriterRecoveryTargetDigest: config.secondStageWriterRecoveryTargetDigest,
    originalMcpCloudflareAudience: config.originalMcpCloudflareAudience,
    ownerSubjectRebind: config.ownerSubjectRebind ? { config: config.ownerSubjectRebind, persistence: membershipStore } : undefined,
    ownerSubjectReadback: config.ownerSubjectReadback ? { config: config.ownerSubjectReadback, persistence: membershipStore } : undefined,
    platformBootstrap,
    providerBindingReconciliation,
    providerBindingReconciliationOperator,
    nativeHumanAuth,
    bootstrapOauth,
    managedTransportBootstrap,
    managedRepositoryTransport,
    onDeviceRevokedTransport,
    resolveMembership: (identity, workspaceId) => membershipStore.resolveMembership(identity, workspaceId),
    resolveFreshSessionWorkspaces: freshSessionDiscovery?.resolveFreshSessionWorkspaces,
    resolveFreshSessionRepositories: freshSessionDiscovery?.resolveFreshSessionRepositories,
    onMembershipResolutionRejected: logMembershipResolutionRejected,
    readiness: () => assertDatabaseReady(prisma),
  });
  app.addHook("onClose", async () => {
    capabilityRetentionStopping = true;
    if (capabilityRetentionTimer) clearTimeout(capabilityRetentionTimer);
    await prisma.$disconnect();
  });
  return {
    app,
    prisma,
    subjectHashProduction,
    managedTransportBootstrap,
    nativeIdentityState,
    firstUserEligibility,
    providerBindingReconciliation,
    providerBindingReconciliationOperator,
    deploymentCustody,
    platformCapabilityLifecycle,
    platformCapabilityUsageAnalytics,
    runtimeDeploymentIdentity,
    approvedDeploymentIdentity,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { app } = await createProductionServer();
  const port = resolveCloudListenPort(process.env);
  await app.listen({ host: "0.0.0.0", port });
}
