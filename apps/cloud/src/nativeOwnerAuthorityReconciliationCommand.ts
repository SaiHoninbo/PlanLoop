import { pathToFileURL } from "node:url";
import { assertDatabaseReady, createPrismaClient } from "./prismaClient.js";
import { loadNativeOwnerAuthorityReconciliationConfig, reconcileNativeOwnerAuthority } from "./nativeOwnerAuthorityReconciliationService.js";
import { PrismaNativeOwnerAuthorityReconciliationStore } from "./stores/prismaNativeOwnerAuthorityReconciliationStore.js";

function requiredOperatorKey(): string {
  const value = process.env.PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY;
  if (!value || value.length < 32 || Buffer.byteLength(value, "utf8") > 4096) {
    throw new Error("PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY is required for the trusted command");
  }
  return value;
}

async function main(): Promise<void> {
  if (process.argv.length !== 3 || process.argv[2] !== "reconcile") {
    throw new Error("usage: nativeOwnerAuthorityReconciliationCommand.js reconcile");
  }
  const config = loadNativeOwnerAuthorityReconciliationConfig();
  if (!config) throw new Error("native owner authority reconciliation is not enabled on this trusted command surface");
  const prisma = createPrismaClient();
  let operatorKey = requiredOperatorKey();
  try {
    await assertDatabaseReady(prisma);
    const result = await reconcileNativeOwnerAuthority({
      config,
      persistence: new PrismaNativeOwnerAuthorityReconciliationStore(prisma),
    }, operatorKey);
    process.stdout.write(`${JSON.stringify({
      status: result.status,
      idempotentReplay: result.idempotentReplay,
      organizationId: result.organizationId,
      workspaceId: result.workspaceId,
      userId: result.userId,
      membershipId: result.membershipId,
      repositoryId: result.repositoryId,
      canonicalEmailBound: result.canonicalEmailBound,
      canonicalAlias: result.canonicalAlias,
      repositoryAssignedToExistingOwner: result.repositoryAssignedToExistingOwner,
      auditEventId: result.auditEventId,
      createdUser: result.createdUser,
      createdMembership: result.createdMembership,
      createdRepository: result.createdRepository,
      createdCanonicalAlias: result.createdCanonicalAlias,
      createdMembershipRepositoryAssignment: result.createdMembershipRepositoryAssignment,
      createdPasswordCredential: result.createdPasswordCredential,
      createdDevice: result.createdDevice,
      createdSession: result.createdSession,
    })}\n`);
  } finally {
    operatorKey = "";
    delete process.env.PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY;
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const message = error instanceof Error && error.message.startsWith("usage:") ? error.message : "native owner authority reconciliation failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
