import { describe, expect, it, vi } from "vitest";
import {
  createOperatorDisposableFixtureRuntimeModule,
  createProductionOperatorFixtureRuntime,
} from "../src/operatorDisposableFixtureRuntime.js";

function bindings(overrides: Record<string, unknown> = {}) {
  return {
    prisma: {},
    authenticateOperator: vi.fn(async () => ({
      authenticated: true as const,
      source: "CLOUD_OPERATOR_CHANNEL" as const,
      subject: "operator-subject",
      organizationId: "operator-organization",
      userId: "operator-user",
      role: "workspace_admin" as const,
    })),
    resolveValidatedIdentity: vi.fn(async () => ({
      authenticated: true as const,
      source: "CLOUD_OPERATOR_CHANNEL" as const,
      subject: "operator-subject",
      normalizedIssuer: "https://operator.example",
      organizationId: "operator-organization",
      providerBindingId: "provider-binding",
      tenantClaimValue: null,
      claims: {},
      userId: "operator-user",
      membershipId: "membership",
      membershipActive: true as const,
      role: "workspace_admin",
    })),
    createDeviceSigner: vi.fn(),
    retainReadonlyCapabilityToken: vi.fn(),
    readProviderGoal: vi.fn(),
    worktreeRoot: "/private/tmp/planloop-fixtures",
    ...overrides,
  };
}

describe("operator disposable fixture runtime composition", () => {
  it("binds the five operator-owned inputs to the existing Prisma provisioner", () => {
    const input = bindings();
    const module = createOperatorDisposableFixtureRuntimeModule(input as never);
    const runtime = module.createOperatorFixtureRuntime();
    expect(typeof runtime.authenticateOperator).toBe("function");
    expect(typeof runtime.services.provision).toBe("function");
    expect(runtime.authenticateOperator).toBe(input.authenticateOperator);
  });

  it("exposes the production alias without creating another runtime path", () => {
    const input = bindings();
    const module = createProductionOperatorFixtureRuntime(input as never);
    expect(module.createOperatorFixtureRuntime()).toBe(module.createOperatorFixtureRuntime());
  });

  it.each([
    ["authenticateOperator", undefined],
    ["resolveValidatedIdentity", undefined],
    ["createDeviceSigner", undefined],
    ["retainReadonlyCapabilityToken", undefined],
    ["readProviderGoal", undefined],
    ["worktreeRoot", ""],
  ])("fails closed when %s is absent", (name, value) => {
    expect(() => createOperatorDisposableFixtureRuntimeModule(bindings({ [name]: value }) as never)).toThrow("PRODUCTION_OPERATOR_FIXTURE_RUNTIME_NOT_MATERIALIZED");
  });
});
