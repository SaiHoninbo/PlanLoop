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
import { createSubjectHashProductionWiring, type SubjectHashProductionWiring } from "./subjectHashProductionWiring.js";
import { PrismaSubjectHashRehashActorAuthority, PrismaSubjectHashRehashClaimAuthorizer, PrismaSubjectHashSecretRotationControl } from "./subjectHashProductionAuthority.js";
import { PrismaWriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import { PrismaProviderBindingCutoverStore } from "./providerBindingCutoverService.js";
import { GenericOidcCredentialProvider, PlanLoopAccountAuthService, PrismaPlanLoopAccountAuthStore, resolvePlanLoopAccountAuthConfig } from "./accountAuthService.js";
import { computeDeploymentIdentityDigest, createRuntimeProvenanceReader, resolvePlatformSourceRevision, type RuntimeDatabaseIdentity } from "./runtimeProvenance.js";

export async function createProductionServer(env: NodeJS.ProcessEnv = process.env) {
  const config = loadRuntimeConfig(env);
  const prisma = createPrismaClient();
  const jwks = new JwksResolver({
    cacheTtlMs: config.jwksCacheTtlSeconds * 1_000,
    timeoutMs: config.jwksTimeoutMs,
    maxResponseBytes: config.jwksMaxResponseBytes,
  });
  const providerStore = new PrismaProviderCandidateStore(prisma, jwks);
  const accountAuth = config.accountAuth
    ? (() => {
      const providerStoreForAuth = providerStore;
      return resolvePlanLoopAccountAuthConfig(config.accountAuth!, providerStoreForAuth)
        .then((accountAuthConfig) => new PlanLoopAccountAuthService(accountAuthConfig, new PrismaPlanLoopAccountAuthStore(prisma), new GenericOidcCredentialProvider(accountAuthConfig, jwks)));
    })()
    : Promise.resolve(undefined);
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
  const accountAuthService = await accountAuth;
  const sourceRevision = resolvePlatformSourceRevision(env);
  const runtimeEnvironment = config.nodeEnv;
  const runtimeProvenance = createRuntimeProvenanceReader({
    sourceRevision,
    runtimeEnvironment,
    deploymentIdentityDigest: computeDeploymentIdentityDigest(sourceRevision, runtimeEnvironment),
    databaseUrl: config.databaseUrl,
    readDatabaseIdentity: async (): Promise<RuntimeDatabaseIdentity> => {
      const rows = await prisma.$queryRaw<Array<{ databaseName: string; schemaName: string }>>`
        SELECT current_database() AS "databaseName", current_schema() AS "schemaName"
      `;
      const row = rows[0];
      if (!row) throw new Error("database identity unavailable");
      return { databaseName: row.databaseName, schemaName: row.schemaName };
    },
    readDatabaseSystemIdentifier: async (): Promise<unknown> => {
      const rows = await prisma.$queryRaw<Array<{ systemIdentifier: unknown }>>`
        SELECT system_identifier AS "systemIdentifier" FROM pg_control_system()
      `;
      const row = rows[0];
      if (!row) throw new Error("database system identifier unavailable");
      return row.systemIdentifier;
    },
    providerDiscoveryMode: accountAuthService ? "ACCOUNT_AUTH" : "PRISMA_PROVIDER_STORE",
    accountAuthComposed: Boolean(accountAuthService),
  });
  const app = buildCloudApp({
    providerStore,
    deviceStore: new PrismaDeviceStore(prisma),
    controlPlaneStore: new PrismaControlPlaneStore(prisma),
    goalBindingPrisma: prisma,
    engineeringIntentPrisma: prisma,
    projectsPrisma: prisma,
    repoLocalAuthorityPrisma: prisma,
    membershipRepositoryAssignmentPrisma: prisma,
    authoritySnapshotStore: new PrismaAuthoritySnapshotStore(prisma),
    desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
    writerLeaseCustody: new PrismaWriterLeaseCustodyStore(prisma),
    ownerSubjectRebind: config.ownerSubjectRebind ? { config: config.ownerSubjectRebind, persistence: membershipStore } : undefined,
    ownerSubjectReadback: config.ownerSubjectReadback ? { config: config.ownerSubjectReadback, persistence: membershipStore } : undefined,
    providerBindingCutover: config.providerBindingCutover ? { config: config.providerBindingCutover, persistence: new PrismaProviderBindingCutoverStore(prisma) } : undefined,
    prospectiveProviderIdentityPreflight: config.prospectiveProviderIdentityPreflight ? {
      config: config.prospectiveProviderIdentityPreflight,
      ownerSubjectReadback: membershipStore,
    } : undefined,
    platformBootstrap,
    bootstrapOauth,
    accountAuth: accountAuthService,
    resolveMembership: (identity, workspaceId) => membershipStore.resolveMembership(identity, workspaceId),
    resolveFreshSessionWorkspaces: (identity) => membershipStore.resolveFreshSessionWorkspaces(identity),
    resolveFreshSessionRepositories: (identity, workspaceId) => membershipStore.resolveFreshSessionRepositories(identity, workspaceId),
    resolveFreshSessionIdentity: (identity) => membershipStore.resolveSubjectIdentity(identity),
    recoverMembership,
    onMembershipResolutionRejected: logMembershipResolutionRejected,
    readiness: () => assertDatabaseReady(prisma),
    runtimeProvenance,
  });
  app.addHook("onClose", async () => {
    await prisma.$disconnect();
  });
  return { app, prisma, subjectHashProduction };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { app } = await createProductionServer();
  const port = Number(process.env.PORT ?? 8787);
  await app.listen({ host: "0.0.0.0", port });
}
