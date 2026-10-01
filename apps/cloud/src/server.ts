import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { buildCloudApp, type DeviceRevokedTransportInput, type MembershipResolutionDiagnostic } from "./app.js";
import { JwksResolver } from "./jwksResolver.js";
import { createPrismaClient, assertDatabaseReady } from "./prismaClient.js";
import type { PrismaClient } from "@prisma/client";
import { PrismaDeviceStore } from "./stores/prismaDeviceStore.js";
import { PrismaMembershipStore } from "./stores/prismaMembershipStore.js";
import { PrismaProviderCandidateStore } from "./stores/prismaProviderCandidateStore.js";
import { PrismaControlPlaneStore } from "./stores/prismaControlPlaneStore.js";
import { PrismaAuthoritySnapshotStore } from "./stores/prismaAuthoritySnapshotStore.js";
import { PrismaDesktopConcurrencyStore } from "./stores/prismaDesktopConcurrencyStore.js";
import { loadRuntimeConfig } from "./runtimeConfig.js";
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
import type { FirstPartyHumanAuthRuntime } from "./firstPartyHumanAuthService.js";
import { createFirstUserBootstrapCoordinator } from "./firstUserBootstrapService.js";
import { createFirstUserClaimPreflightRuntime, type FirstUserClaimPreflightRuntime } from "./firstUserClaimPreflightService.js";
import type { NativeHumanAuthRuntime } from "./nativeHumanAuthService.js";
import { PrismaNativeHumanAuthIdentityStore, PrismaNativeHumanAuthStore } from "./stores/prismaNativeHumanAuthStore.js";
import { PrismaNativeAccountActivationStore } from "./stores/prismaNativeAccountActivationStore.js";
import type { NativeAccountActivationRuntime } from "./nativeAccountActivationService.js";
import { PrismaPasswordCredentialStore } from "./stores/prismaPasswordCredentialStore.js";
import { CloudflareEmailVerificationDelivery } from "./cloudflareEmailVerificationDelivery.js";
import { createFreshSessionDiscoveryResolvers } from "./freshSessionWorkContextDiscoveryService.js";
import { PrismaDeploymentCustodyStore } from "./deploymentCustodyService.js";
import { PrismaNativeIdentityStateReader, type NativeIdentityStateReader } from "./nativeIdentityStateService.js";
import { createFirstUserEligibilityReader, type FirstUserEligibilityReader } from "./firstUserEligibilityService.js";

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
  /** Provider-specific secret/API implementation; never constructed from UI input. */
  managedTransportProvider?: ManagedTransportBootstrapProvider;
  /** Durable replay implementation supplied by the deployment/runtime owner. */
  managedTransportReplayStore?: ManagedTransportBootstrapReplayStore;
  /** Required when a custom provider is injected while managed transport is enabled. */
  onDeviceRevokedTransport?: (input: DeviceRevokedTransportInput) => Promise<void>;
  /** Optional native human-auth runtime supplied by an authorized deployment owner. */
  nativeHumanAuth?: NativeHumanAuthRuntime;
  /** Optional bounded Gate-1 activation runtime supplied by a controlled test/runtime owner. */
  nativeAccountActivation?: NativeAccountActivationRuntime;
  /** Optional fixed-scope native identity readback for controlled runtimes. */
  nativeIdentityState?: NativeIdentityStateReader;
}

export interface ManagedTransportProductionWiring {
  provider: ManagedTransportBootstrapProvider;
  replayStore: ManagedTransportBootstrapReplayStore;
  onDeviceRevokedTransport: (input: DeviceRevokedTransportInput) => Promise<void>;
}

export function createNativeHumanAuthProductionWiring(
  config: NonNullable<ReturnType<typeof loadRuntimeConfig>["nativeHumanAuth"]>,
  deliveryConfig: NonNullable<ReturnType<typeof loadRuntimeConfig>["nativeHumanAuthDelivery"]>,
  env: NodeJS.ProcessEnv,
  prisma: PrismaClient,
  passwordConfig: ReturnType<typeof loadRuntimeConfig>["passwordAuth"] = null,
): NativeHumanAuthRuntime {
  const apiToken = env.PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN?.trim();
  return {
    config,
    store: new PrismaNativeHumanAuthStore(prisma),
    identityStore: new PrismaNativeHumanAuthIdentityStore(prisma),
    ...(passwordConfig ? (() => {
      const passwordStore = new PrismaPasswordCredentialStore(prisma);
      const passwordRuntime = { config: passwordConfig, store: passwordStore };
      return { passwordAuth: passwordRuntime, passwordCredentialLifecycle: passwordRuntime };
    })() : {}),
    // A missing deployment-owned token intentionally leaves the native auth
    // runtime without delivery; the service then fails closed without ever
    // falling back to an upstream identity provider.
    delivery: apiToken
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
    onDeviceRevokedTransport: (input) => provider.onDeviceRevoked(input),
  };
}

export async function createProductionServer(
  env: NodeJS.ProcessEnv = process.env,
  options: ProductionServerOptions = {},
) {
  const config = loadRuntimeConfig(env);
  const prisma = createPrismaClient();
  // The deployment execution owner writes custody through this existing
  // append-only AuditEvent adapter; the HTTP app receives it only for redacted
  // readback and never exposes a custody write route.
  const deploymentCustody = new PrismaDeploymentCustodyStore(prisma);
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
  const firstUserBootstrap = config.firstPartyHumanAuth && platformBootstrap?.config.firstUser && providerBindingReconciliation
    ? createFirstUserBootstrapCoordinator({
      runtime: platformBootstrap,
      prisma,
      provider: config.firstPartyHumanAuth.upstream,
      claimExistingMembership: membershipStore.claimExistingMembershipForFirstUser.bind(membershipStore),
    })
    : undefined;
  const firstUserClaimPreflight: FirstUserClaimPreflightRuntime | undefined = platformBootstrap?.config.firstUser?.claim
    ? createFirstUserClaimPreflightRuntime({
      config: platformBootstrap.config.firstUser.claim,
      read: membershipStore.readFirstUserMembershipClaimPreflight.bind(membershipStore),
    })
    : undefined;
  const firstUserEligibility: FirstUserEligibilityReader | undefined = platformBootstrap?.config.firstUser
    ? createFirstUserEligibilityReader({
      prisma,
      target: platformBootstrap.config.firstUser,
      operationId: platformBootstrap.config.operationId,
      expectedProvider: providerBindingReconciliation?.config.production,
    })
    : undefined;
  const firstPartyHumanAuth: FirstPartyHumanAuthRuntime | undefined = config.firstPartyHumanAuth
    ? {
      config: config.firstPartyHumanAuth,
      upstreamStore: configuredProviderReconciliationOperatorStore!,
      upstreamValidation: { fetchImpl: fetch },
      ...(firstUserBootstrap ? { firstUserBootstrap } : {}),
      ...(firstUserClaimPreflight ? { claimPreflight: firstUserClaimPreflight } : {}),
    }
    : undefined;
  const nativeHumanAuth: NativeHumanAuthRuntime | undefined = options.nativeHumanAuth
    ?? (config.nativeHumanAuth && config.nativeHumanAuthDelivery
      ? createNativeHumanAuthProductionWiring(config.nativeHumanAuth, config.nativeHumanAuthDelivery, env, prisma, config.passwordAuth)
      : undefined);
  const nativeAccountActivation: NativeAccountActivationRuntime | undefined = options.nativeAccountActivation
    ?? (config.providerBindingReconciliation
      ? { config: config.providerBindingReconciliation, persistence: new PrismaNativeAccountActivationStore(prisma) }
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
  let recoveryState: "available" | "in-flight" | "consumed" = config.internalBetaRecoveryHeaderFile ? "available" : "consumed";
  const recoveryHeaderMatches = async (provided: string): Promise<boolean> => {
    if (!config.internalBetaRecoveryHeaderFile || recoveryState !== "available") return false;
    let expected: string;
    try {
      expected = (await readFile(config.internalBetaRecoveryHeaderFile, "utf8")).trim();
    } catch {
      return false;
    }
    const expectedBytes = Buffer.from(expected, "utf8");
    const providedBytes = Buffer.from(provided, "utf8");
    return expectedBytes.length > 0 && expectedBytes.length === providedBytes.length && timingSafeEqual(expectedBytes, providedBytes);
  };
  const recoverMembership = async (
    identity: Parameters<NonNullable<Parameters<typeof buildCloudApp>[0]["recoverMembership"]>>[0],
    request: Parameters<NonNullable<Parameters<typeof buildCloudApp>[0]["recoverMembership"]>>[1],
    providedHeader: string,
  ) => {
    if (recoveryState !== "available" || !(await recoveryHeaderMatches(providedHeader))) return null;
    recoveryState = "in-flight";
    try {
      const result = await membershipStore.claimExistingMembershipForPrincipal(identity, request);
      recoveryState = result ? "consumed" : "available";
      return result;
    } catch (error) {
      recoveryState = "available";
      throw error;
    }
  };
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
    providerStore,
    deviceStore: new PrismaDeviceStore(prisma),
    controlPlaneStore: new PrismaControlPlaneStore(prisma),
    goalBindingPrisma: prisma,
    engineeringIntentPrisma: prisma,
    materialAuthorizationPrisma: prisma,
    projectsPrisma: prisma,
    cloudAdministrationPrisma: prisma,
    deploymentCustody,
    nativeIdentityState,
    firstUserEligibility,
    firstUserClaimPreflight,
    repoLocalAuthorityPrisma: prisma,
    authoritySnapshotStore: new PrismaAuthoritySnapshotStore(prisma),
    desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
    writerLeaseCustody: new PrismaWriterLeaseCustodyStore(prisma),
    ownerSubjectRebind: config.ownerSubjectRebind ? { config: config.ownerSubjectRebind, persistence: membershipStore } : undefined,
    ownerSubjectReadback: config.ownerSubjectReadback ? { config: config.ownerSubjectReadback, persistence: membershipStore } : undefined,
    platformBootstrap,
    providerBindingReconciliation,
    providerBindingReconciliationOperator,
    firstPartyHumanAuth,
    nativeHumanAuth,
    humanAuthMode: config.humanAuthMode,
    bootstrapOauth,
    managedTransportBootstrap,
    onDeviceRevokedTransport,
    resolveMembership: (identity, workspaceId) => membershipStore.resolveMembership(identity, workspaceId),
    resolveFreshSessionWorkspaces: freshSessionDiscovery?.resolveFreshSessionWorkspaces,
    resolveFreshSessionRepositories: freshSessionDiscovery?.resolveFreshSessionRepositories,
    recoverMembership,
    onMembershipResolutionRejected: logMembershipResolutionRejected,
    readiness: () => assertDatabaseReady(prisma),
  });
  app.addHook("onClose", async () => {
    await prisma.$disconnect();
  });
  return {
    app,
    prisma,
    subjectHashProduction,
    managedTransportBootstrap,
    nativeAccountActivation,
    nativeIdentityState,
    firstUserEligibility,
    providerBindingReconciliation,
    providerBindingReconciliationOperator,
    deploymentCustody,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { app } = await createProductionServer();
  const port = resolveCloudListenPort(process.env);
  await app.listen({ host: "0.0.0.0", port });
}
