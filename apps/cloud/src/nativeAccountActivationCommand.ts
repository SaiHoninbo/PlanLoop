import { pathToFileURL } from "node:url";
import { activateCanonicalNativeAccount } from "./nativeAccountActivationService.js";
import { createProductionServer } from "./server.js";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for the trusted native activation command`);
  return value;
}

function assertStagingOnly(): void {
  const environment = process.env.PLANLOOP_ENVIRONMENT?.trim().toLowerCase();
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production" || environment !== "staging" || process.env.PLANLOOP_NATIVE_ACTIVATION_STAGING_ONLY !== "true") {
    throw new Error("native activation is restricted to an explicitly marked staging environment");
  }
}

async function main(): Promise<void> {
  if (process.argv.length !== 3 || process.argv[2] !== "bind") {
    throw new Error("usage: nativeAccountActivationCommand.js bind");
  }
  assertStagingOnly();
  const server = await createProductionServer();
  try {
    const runtime = server.nativeAccountActivation;
    const operator = server.providerBindingReconciliationOperator;
    if (!runtime || !operator) throw new Error("native activation is not configured on this trusted execution surface");
    const bearer = required("PLANLOOP_NATIVE_ACTIVATION_OPERATOR_BEARER");
    const rawOperatorKey = required("PLANLOOP_NATIVE_ACTIVATION_OPERATOR_KEY");
    const identity = await operator({ headers: { authorization: `Bearer ${bearer}` } });
    const result = await activateCanonicalNativeAccount(runtime, { identity, rawOperatorKey });
    process.stdout.write(`${JSON.stringify({
      status: result.status,
      idempotentReplay: result.idempotentReplay,
      continuity: {
        organizationId: result.organizationId,
        workspaceId: result.workspaceId,
        userId: result.userId,
        membershipId: result.membershipId,
      },
      emailNormalizedBound: result.emailNormalized === "it@foodiebro.tech",
      activeUser: result.userActive,
      activeMembership: result.membershipActive,
      auditEventId: result.auditEventId,
      providerBindingUnchanged: result.providerBindingCountBefore === result.providerBindingCountAfter,
      providerIdentityBindingCount: result.providerIdentityBindingCount,
      passwordCredentialCount: result.passwordCredentialCount,
      humanAuthChallengeCount: result.humanAuthChallengeCount,
    })}\n`);
  } finally {
    await server.app.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const message = error instanceof Error && error.message.startsWith("usage:") ? error.message : "native activation failed";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
