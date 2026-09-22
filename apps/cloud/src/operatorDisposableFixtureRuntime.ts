import type { PrismaClient } from "@prisma/client";
import {
  createPrismaOperatorFixtureRuntime,
  type OperatorDeviceSigner,
  type PrismaOperatorDisposableFixtureProvisionerInput,
} from "./operatorDisposableFixtureProvisioner.js";
import type { OperatorFixtureRuntimeAdapter } from "./operatorDisposableFixtureRuntimeAdapter.js";
import type { AuthenticatedOperatorPrincipal } from "./operatorDisposableFixtureService.js";
import { CloudDomainError } from "./errors.js";

/**
 * The operator-runtime module is deliberately a composition boundary.  The
 * five values below must be supplied by the authenticated operator process;
 * this package never discovers credentials, creates authority, or turns an
 * environment variable into an identity.
 */
export interface OperatorDisposableFixtureRuntimeBindings {
  prisma: PrismaClient;
  authenticateOperator: PrismaOperatorDisposableFixtureProvisionerInput["authenticateOperator"];
  resolveValidatedIdentity: PrismaOperatorDisposableFixtureProvisionerInput["resolveValidatedIdentity"];
  createDeviceSigner: PrismaOperatorDisposableFixtureProvisionerInput["createDeviceSigner"];
  retainReadonlyCapabilityToken: PrismaOperatorDisposableFixtureProvisionerInput["retainReadonlyCapabilityToken"];
  readProviderGoal: PrismaOperatorDisposableFixtureProvisionerInput["readProviderGoal"];
  worktreeRoot: string;
  now?: () => number;
}

export interface OperatorDisposableFixtureRuntimeModule {
  createOperatorFixtureRuntime(): OperatorFixtureRuntimeAdapter;
}

function failClosed(message: string): never {
  throw new CloudDomainError(
    "PRODUCTION_OPERATOR_FIXTURE_RUNTIME_NOT_MATERIALIZED",
    `PRODUCTION_OPERATOR_FIXTURE_RUNTIME_NOT_MATERIALIZED: ${message}`,
    503,
  );
}

function assertBindings(input: OperatorDisposableFixtureRuntimeBindings): void {
  if (!input || !input.prisma) failClosed("Prisma client is required");
  if (typeof input.authenticateOperator !== "function") failClosed("authenticateOperator input is required");
  if (typeof input.resolveValidatedIdentity !== "function") failClosed("resolveValidatedIdentity input is required");
  if (typeof input.createDeviceSigner !== "function") failClosed("createDeviceSigner input is required");
  if (typeof input.retainReadonlyCapabilityToken !== "function") failClosed("readonly capability secret channel is required");
  if (typeof input.readProviderGoal !== "function") failClosed("authoritative provider readback input is required");
  if (typeof input.worktreeRoot !== "string" || input.worktreeRoot.trim().length === 0) failClosed("operator worktreeRoot input is required");
}

/**
 * Build the concrete runtime module consumed by `operatorDisposableFixtureCli`.
 * All persistence and ordering remain in the existing Prisma provisioner; this
 * function only binds operator-owned runtime inputs and exposes the exact
 * `createOperatorFixtureRuntime()` module contract expected by the CLI.
 */
export function createOperatorDisposableFixtureRuntimeModule(
  input: OperatorDisposableFixtureRuntimeBindings,
): OperatorDisposableFixtureRuntimeModule {
  assertBindings(input);
  const runtime = createPrismaOperatorFixtureRuntime({
    prisma: input.prisma,
    authenticateOperator: input.authenticateOperator,
    resolveValidatedIdentity: input.resolveValidatedIdentity,
    createDeviceSigner: input.createDeviceSigner,
    retainReadonlyCapabilityToken: input.retainReadonlyCapabilityToken,
    readProviderGoal: input.readProviderGoal,
    worktreeRoot: input.worktreeRoot,
    now: input.now,
  });
  return Object.freeze({
    createOperatorFixtureRuntime: () => runtime,
  });
}

/**
 * Alias used by operator-owned entrypoints that prefer a factory name rather
 * than the module-oriented name.  It intentionally returns the same frozen
 * runtime module and does not add a second authority path.
 */
export const createProductionOperatorFixtureRuntime = createOperatorDisposableFixtureRuntimeModule;

// Keep these types available to operator module implementers without making
// them reconstruct the provisioning contract from internal files.
export type { AuthenticatedOperatorPrincipal, OperatorDeviceSigner };
