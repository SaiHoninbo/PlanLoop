import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { buildCloudApp, type MembershipResolutionDiagnostic } from "./app.js";
import { JwksResolver } from "./jwksResolver.js";
import { createPrismaClient, assertDatabaseReady } from "./prismaClient.js";
import { PrismaDeviceStore } from "./stores/prismaDeviceStore.js";
import { PrismaMembershipStore } from "./stores/prismaMembershipStore.js";
import { PrismaProviderCandidateStore } from "./stores/prismaProviderCandidateStore.js";
import { PrismaControlPlaneStore } from "./stores/prismaControlPlaneStore.js";
import { PrismaAuthoritySnapshotStore } from "./stores/prismaAuthoritySnapshotStore.js";
import { PrismaDesktopConcurrencyStore } from "./stores/prismaDesktopConcurrencyStore.js";
import { loadRuntimeConfig } from "./runtimeConfig.js";
import { type PlatformBootstrapRuntime } from "./platformBootstrapService.js";
import { type BootstrapOauthRuntime } from "./bootstrapOauthService.js";
import {
  createManagedTransportBootstrapRuntime,
  type ManagedTransportBootstrapProvider,
  type ManagedTransportBootstrapReplayStore,
  type ManagedTransportBootstrapRuntime,
} from "./managedTransportBootstrapService.js";
import { createSubjectHashProductionWiring, type SubjectHashProductionWiring } from "./subjectHashProductionWiring.js";
import { PrismaSubjectHashRehashActorAuthority, PrismaSubjectHashRehashClaimAuthorizer, PrismaSubjectHashSecretRotationControl } from "./subjectHashProductionAuthority.js";
import { PrismaWriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";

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
}

export async function createProductionServer(
  env: NodeJS.ProcessEnv = process.env,
  options: ProductionServerOptions = {},
) {
  const config = loadRuntimeConfig(env);
  const prisma = createPrismaClient();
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
  const subjectHashProduction: SubjectHashProductionWiring | undefined = config.subjectHashRuntimeEnabled
    ? createSubjectHashProductionWiring({
      prisma,
      membershipStore,
      actorAuthority: new PrismaSubjectHashRehashActorAuthority(prisma),
      rotationControl: new PrismaSubjectHashSecretRotationControl(prisma),
    })
    : undefined;
  const platformBootstrap: PlatformBootstrapRuntime | undefined = config.platformBootstrap ? { config: config.platformBootstrap, prisma, jwks, subjectHashSecret: config.subjectHashSecret! } : undefined;
  const bootstrapOauth: BootstrapOauthRuntime | undefined = config.bootstrapOauth && platformBootstrap ? { config: config.bootstrapOauth, prisma, platformBootstrap } : undefined;
  // Runtime configuration only describes the public transport contract. The
  // provider (and any secret/API client it owns) is injected by the deployment
  // surface, so a missing provider fails closed at the existing 503 route.
  const managedTransportBootstrap: ManagedTransportBootstrapRuntime | undefined = config.managedTransportBootstrap && options.managedTransportProvider && (config.nodeEnv !== "production" || options.managedTransportReplayStore)
    ? createManagedTransportBootstrapRuntime(config.managedTransportBootstrap, options.managedTransportProvider, options.managedTransportReplayStore)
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
    projectsPrisma: prisma,
    repoLocalAuthorityPrisma: prisma,
    authoritySnapshotStore: new PrismaAuthoritySnapshotStore(prisma),
    desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
    writerLeaseCustody: new PrismaWriterLeaseCustodyStore(prisma),
    ownerSubjectRebind: config.ownerSubjectRebind ? { config: config.ownerSubjectRebind, persistence: membershipStore } : undefined,
    ownerSubjectReadback: config.ownerSubjectReadback ? { config: config.ownerSubjectReadback, persistence: membershipStore } : undefined,
    platformBootstrap,
    bootstrapOauth,
    managedTransportBootstrap,
    resolveMembership: (identity, workspaceId) => membershipStore.resolveMembership(identity, workspaceId),
    recoverMembership,
    onMembershipResolutionRejected: logMembershipResolutionRejected,
    readiness: () => assertDatabaseReady(prisma),
  });
  app.addHook("onClose", async () => {
    await prisma.$disconnect();
  });
  return { app, prisma, subjectHashProduction, managedTransportBootstrap };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { app } = await createProductionServer();
  const port = resolveCloudListenPort(process.env);
  await app.listen({ host: "0.0.0.0", port });
}
