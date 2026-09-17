import { stdin as input } from "node:process";
import { createProductionServer } from "./server.js";
import { activateCanonicalNativeAccount } from "./nativeAccountActivationService.js";
import { verifyNativePasswordActivationOtp } from "./emailOtpHumanAuthService.js";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for the trusted activation command`);
  return value;
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || (mode !== "bind" && mode !== "complete")) {
    throw new Error("usage: nativeAccountActivationCommand.js bind|complete");
  }
  const server = await createProductionServer();
  try {
    const runtime = server.firstPartyHumanAuth?.emailOtpRuntime;
    if (!runtime) throw new Error("native activation is not configured on this trusted execution surface");

    if (mode === "bind") {
      const config = server.providerBindingReconciliation?.config;
      const operator = server.providerBindingReconciliationOperator;
      if (!config || !operator) throw new Error("native activation operator custody is not configured on this trusted execution surface");
      if (!runtime.persistence.findNativeActivationAudit || !runtime.persistence.recordAudit) {
        throw new Error("native activation durable audit/idempotency is not configured on this trusted execution surface");
      }
      const bearer = required("PLANLOOP_NATIVE_ACTIVATION_OPERATOR_BEARER");
      const rawOperatorKey = required("PLANLOOP_NATIVE_ACTIVATION_OPERATOR_KEY");
      const identity = await operator({ headers: { authorization: `Bearer ${bearer}` } });
      const result = await activateCanonicalNativeAccount(runtime, { config, identity, rawOperatorKey });
      process.stdout.write(JSON.stringify({ status: result.status, challengeId: result.challengeId, organizationId: result.principal.organizationId, userId: result.principal.userId, membershipId: result.principal.membershipId }) + "\n");
      return;
    }

    if (mode === "complete") {
      const challengeId = required("PLANLOOP_NATIVE_ACTIVATION_CHALLENGE_ID");
      const raw = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        input.on("data", chunk => chunks.push(Buffer.from(chunk)));
        input.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        input.on("error", reject);
      });
      const [otp, newPassword] = raw.replace(/\r\n/gu, "\n").split("\n", 2);
      if (!otp || !newPassword) throw new Error("activation completion requires OTP and password on separate stdin lines");
      await verifyNativePasswordActivationOtp(runtime, { challengeId, otp, newPassword });
      process.stdout.write(JSON.stringify({ status: "PASSWORD_ACTIVATED" }) + "\n");
      return;
    }
    throw new Error("usage: nativeAccountActivationCommand.js bind|complete");
  } finally {
    await server.app.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : "native activation failed"}\n`);
    process.exitCode = 1;
  });
}
