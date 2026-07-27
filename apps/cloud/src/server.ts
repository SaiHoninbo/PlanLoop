import { buildCloudApp } from "./app.js";
import { JwksResolver } from "./jwksResolver.js";
import { createPrismaClient, assertDatabaseReady } from "./prismaClient.js";
import { PrismaDeviceStore } from "./stores/prismaDeviceStore.js";
import { PrismaMembershipStore } from "./stores/prismaMembershipStore.js";
import { PrismaProviderCandidateStore } from "./stores/prismaProviderCandidateStore.js";
import { PrismaControlPlaneStore } from "./stores/prismaControlPlaneStore.js";
import { PrismaAuthoritySnapshotStore } from "./stores/prismaAuthoritySnapshotStore.js";
import { loadRuntimeConfig } from "./runtimeConfig.js";

export async function createProductionServer(env: NodeJS.ProcessEnv = process.env) {
  const config = loadRuntimeConfig(env);
  const prisma = createPrismaClient();
  const jwks = new JwksResolver({
    cacheTtlMs: config.jwksCacheTtlSeconds * 1_000,
    timeoutMs: config.jwksTimeoutMs,
    maxResponseBytes: config.jwksMaxResponseBytes,
  });
  const providerStore = new PrismaProviderCandidateStore(prisma, jwks);
  const membershipStore = new PrismaMembershipStore(prisma, config.subjectHashSecret!);
  const app = buildCloudApp({
    providerStore,
    deviceStore: new PrismaDeviceStore(prisma),
    controlPlaneStore: new PrismaControlPlaneStore(prisma),
    authoritySnapshotStore: new PrismaAuthoritySnapshotStore(prisma),
    ownerSubjectRebind: config.ownerSubjectRebind ? { config: config.ownerSubjectRebind, persistence: membershipStore } : undefined,
    ownerSubjectReadback: config.ownerSubjectReadback ? { config: config.ownerSubjectReadback, persistence: membershipStore } : undefined,
    resolveMembership: (identity, workspaceId) => membershipStore.resolveMembership(identity, workspaceId),
    readiness: () => assertDatabaseReady(prisma),
  });
  app.addHook("onClose", async () => {
    await prisma.$disconnect();
  });
  return { app, prisma };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { app } = await createProductionServer();
  const port = Number(process.env.PORT ?? 8787);
  await app.listen({ host: "0.0.0.0", port });
}
