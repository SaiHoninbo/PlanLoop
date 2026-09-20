import { pathToFileURL } from "node:url";
import { isAbsolute } from "node:path";
import { CloudDomainError } from "./errors.js";
import {
  JsonFixtureManifestStore,
  OperatorDisposableFixtureService,
  normalizeDisposableFixtureNamespace,
  type AuthenticatedOperatorPrincipal,
  type ExistingCloudFixtureServiceAdapter,
} from "./operatorDisposableFixtureService.js";
import { createOperatorFixtureRuntimeAdapter } from "./operatorDisposableFixtureRuntimeAdapter.js";

type FixtureOperation = "create" | "inspect" | "retire";

interface ParsedArguments {
  operation: FixtureOperation;
  namespace: string;
  manifestPath: string;
  disposable: boolean;
  ttlSeconds?: number;
  expiresAt?: string;
  targetScope?: "DISPOSABLE" | "CUSTOMER" | "PRODUCTION";
}

/**
 * The operator-runtime module lives in the operator's authenticated execution
 * environment. It must validate an existing Cloud principal and adapt the
 * existing Cloud services. An environment variable only locates that module;
 * its presence is never treated as authority.
 */
export interface OperatorFixtureCliRuntime {
  authenticateOperator(): Promise<AuthenticatedOperatorPrincipal>;
  services: ExistingCloudFixtureServiceAdapter;
}

interface OperatorFixtureCliModule {
  createOperatorFixtureRuntime?: () => Promise<OperatorFixtureCliRuntime> | OperatorFixtureCliRuntime;
  default?: { createOperatorFixtureRuntime?: OperatorFixtureCliModule["createOperatorFixtureRuntime"] };
}

export function parseFixtureCliArguments(argv: readonly string[]): ParsedArguments {
  const [operationValue, ...rest] = argv;
  if (operationValue !== "create" && operationValue !== "inspect" && operationValue !== "retire") {
    throw new CloudDomainError("FIXTURE_COMMAND_INVALID", "expected fixture create, inspect, or retire", 2);
  }
  const values = new Map<string, string>();
  let disposable = false;
  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index];
    if (item === "--disposable") {
      if (disposable) throw new CloudDomainError("FIXTURE_ARGUMENT_DUPLICATE", "duplicate --disposable", 2);
      disposable = true;
      continue;
    }
    if (!item.startsWith("--")) throw new CloudDomainError("FIXTURE_ARGUMENT_INVALID", "unexpected positional argument", 2);
    const key = item.slice(2);
    if (!["namespace", "manifest", "ttl-seconds", "expires-at", "target-scope"].includes(key)) {
      throw new CloudDomainError("FIXTURE_ARGUMENT_INVALID", "unknown fixture CLI option", 2);
    }
    if (values.has(key)) throw new CloudDomainError("FIXTURE_ARGUMENT_DUPLICATE", `duplicate --${key}`, 2);
    const value = rest[index + 1];
    if (!value || value.startsWith("--")) throw new CloudDomainError("FIXTURE_ARGUMENT_VALUE_REQUIRED", `--${key} requires a value`, 2);
    values.set(key, value);
    index += 1;
  }

  const namespace = values.get("namespace");
  const manifestPath = values.get("manifest");
  if (!namespace || !manifestPath || !isAbsolute(manifestPath)) {
    throw new CloudDomainError("FIXTURE_ARGUMENTS_INCOMPLETE", "--namespace and an absolute --manifest path are required", 2);
  }
  const normalizedNamespace = normalizeDisposableFixtureNamespace(namespace);
  const ttlValue = values.get("ttl-seconds");
  const expiresAt = values.get("expires-at");
  if (ttlValue !== undefined && expiresAt !== undefined) throw new CloudDomainError("FIXTURE_TTL_AMBIGUOUS", "use only one of --ttl-seconds or --expires-at", 2);
  let ttlSeconds: number | undefined;
  if (ttlValue !== undefined) {
    if (!/^\d+$/u.test(ttlValue)) throw new CloudDomainError("INVALID_FIXTURE_TTL", "--ttl-seconds must be an integer", 2);
    ttlSeconds = Number(ttlValue);
  }
  const targetScopeValue = values.get("target-scope");
  if (targetScopeValue !== undefined && !["disposable", "customer", "production"].includes(targetScopeValue.toLowerCase())) {
    throw new CloudDomainError("FIXTURE_TARGET_SCOPE_INVALID", "--target-scope must be disposable, customer, or production", 2);
  }
  const targetScope = targetScopeValue?.toUpperCase() as ParsedArguments["targetScope"];

  if (operationValue === "create") {
    if (!disposable) throw new CloudDomainError("NON_DISPOSABLE_FIXTURE_TARGET", "fixture create requires --disposable", 2);
    if (ttlSeconds === undefined && expiresAt === undefined) throw new CloudDomainError("FIXTURE_TTL_REQUIRED", "fixture create requires --ttl-seconds or --expires-at", 2);
  } else if (disposable || ttlSeconds !== undefined || expiresAt !== undefined || targetScope !== undefined) {
    throw new CloudDomainError("FIXTURE_ARGUMENT_NOT_APPLICABLE", "create-only options are not valid for inspect or retire", 2);
  }

  return { operation: operationValue, namespace: normalizedNamespace, manifestPath, disposable, ttlSeconds, expiresAt, targetScope };
}

export async function runFixtureCli(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<Record<string, unknown>> {
  const args = parseFixtureCliArguments(argv);
  const runtimeModulePath = env.PLANLOOP_OPERATOR_FIXTURE_RUNTIME_MODULE?.trim();
  if (!runtimeModulePath || !isAbsolute(runtimeModulePath)) {
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "an authenticated Cloud operator runtime module is required", 401);
  }

  let imported: OperatorFixtureCliModule;
  try {
    imported = await import(pathToFileURL(runtimeModulePath).href) as OperatorFixtureCliModule;
  } catch {
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "the authenticated Cloud operator runtime could not be loaded", 401);
  }
  const createRuntime = imported.createOperatorFixtureRuntime ?? imported.default?.createOperatorFixtureRuntime;
  if (typeof createRuntime !== "function") {
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "the operator runtime does not expose an authenticated Cloud integration", 401);
  }

  let runtimeModuleRuntime: OperatorFixtureCliRuntime;
  try {
    runtimeModuleRuntime = await createRuntime();
  } catch (error) {
    // Preserve the distinction between an absent authenticated operator
    // channel and an authenticated module that has not wired the safe
    // disposable provisioner yet.
    if (error instanceof CloudDomainError) throw error;
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "the operator principal could not be authenticated", 401);
  }

  let runtime: OperatorFixtureCliRuntime;
  try {
    runtime = createOperatorFixtureRuntimeAdapter({
      authenticateOperator: runtimeModuleRuntime?.authenticateOperator,
      existingCloudServices: runtimeModuleRuntime?.services,
    });
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    throw new CloudDomainError("SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING", "a safe disposable workspace provisioner is unavailable", 503);
  }

  let principal: AuthenticatedOperatorPrincipal;
  try {
    principal = await runtime.authenticateOperator();
  } catch {
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "the operator principal could not be authenticated", 401);
  }

  const service = new OperatorDisposableFixtureService(runtime.services, new JsonFixtureManifestStore(args.manifestPath));
  switch (args.operation) {
    case "create": {
      const result = await service.create({
        namespace: args.namespace,
        disposable: true,
        ttlSeconds: args.ttlSeconds,
        expiresAt: args.expiresAt,
        targetScope: args.targetScope,
      }, principal);
      return { operation: "fixture create", result: result.idempotent ? "EXISTING" : "CREATED", fixture: result.manifest };
    }
    case "inspect": {
      const result = await service.inspect(args.namespace, principal);
      return { operation: "fixture inspect", result: "READ_ONLY", fixture: result.manifest, authoritativeReadback: result.readback };
    }
    case "retire": {
      const result = await service.retire(args.namespace, principal);
      return { operation: "fixture retire", result: result.idempotent ? "ALREADY_RETIRED" : "RETIRED", fixture: result.manifest, revoked: result.revoked };
    }
  }
}

async function main(): Promise<void> {
  try {
    const result = await runFixtureCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    const safeCode = error instanceof CloudDomainError ? error.code : "OPERATOR_FIXTURE_COMMAND_FAILED";
    const safeStatus = error instanceof CloudDomainError ? error.httpStatus : 1;
    process.stderr.write(`${JSON.stringify({ error: safeCode })}\n`);
    process.exitCode = safeStatus === 2 ? 2 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
