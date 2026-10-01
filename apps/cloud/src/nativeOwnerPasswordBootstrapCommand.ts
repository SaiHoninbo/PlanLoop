import { pathToFileURL } from "node:url";
import { CloudDomainError } from "./errors.js";
import { assertDatabaseReady, createPrismaClient } from "./prismaClient.js";
import { assertHumanPasswordTerminal, readFinalOwnerPassword } from "./nativeOwnerPasswordBootstrapInput.js";
import { bootstrapNativeOwnerPassword, loadNativeOwnerPasswordBootstrapConfig } from "./nativeOwnerPasswordBootstrapService.js";
import { PrismaNativeOwnerPasswordBootstrapStore } from "./stores/prismaNativeOwnerPasswordBootstrapStore.js";

async function main(): Promise<void> {
  if (process.argv.length !== 3 || process.argv[2] !== "bootstrap") throw new Error("usage: nativeOwnerPasswordBootstrapCommand.js bootstrap");
  const terminal = { input: process.stdin, output: process.stderr };
  assertHumanPasswordTerminal(terminal);
  const config = loadNativeOwnerPasswordBootstrapConfig();
  if (!config) throw new Error("native owner password bootstrap is disabled");
  // Only the operator factor may come from ephemeral env. Password input is TTY-only.
  let operatorKey = process.env.PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATOR_KEY ?? "";
  delete process.env.PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATOR_KEY;
  const prisma = createPrismaClient();
  try {
    await assertDatabaseReady(prisma);
    const result = await bootstrapNativeOwnerPassword({ config, persistence: new PrismaNativeOwnerPasswordBootstrapStore(prisma) }, operatorKey, async (target) => {
      operatorKey = "";
      process.stderr.write(`Canonical owner verified: organization=${target.organizationId} workspace=${target.workspaceId} user=${target.userId} membership=${target.membershipId}\n`);
      return readFinalOwnerPassword(terminal);
    });
    // Explicit allowlist: do not serialize credentials, errors, runtime, or input objects.
    process.stdout.write(`${JSON.stringify({
      status: result.status, organizationId: result.organizationId, workspaceId: result.workspaceId, userId: result.userId,
      membershipId: result.membershipId, repositoryId: result.repositoryId, credentialExists: result.credentialExists,
      active: result.active, failedAttempts: result.failedAttempts, lockedUntil: result.lockedUntil,
      passwordChangedAt: result.passwordChangedAt, auditEventId: result.auditEventId,
    })}\n`);
  } finally {
    operatorKey = "";
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    // Even database exceptions may contain arguments; expose only a known domain code.
    const code = error instanceof CloudDomainError ? error.code : "NATIVE_OWNER_PASSWORD_BOOTSTRAP_FAILED";
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  });
}
