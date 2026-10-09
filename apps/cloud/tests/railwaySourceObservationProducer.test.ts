import { describe, expect, it, vi } from "vitest";
import {
  type SourceObservationAcceptanceContextV1,
  type SourceObservationAcceptanceRequestV1,
  type SourceObservationAcceptanceResultV1,
} from "../src/sourceObservationAcceptanceService.js";
import {
  createRailwaySourceObservationProducer,
  RailwaySourceObservationProducerError,
} from "../src/railwaySourceObservationProducer.js";
import { loadRuntimeConfig } from "../src/runtimeConfig.js";

const bindingId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const producerIdentity = "33333333-3333-4333-8333-333333333333";
const realitySourceId = "44444444-4444-4444-8444-444444444444";
const capabilityId = "55555555-5555-4555-8555-555555555555";
const observedAt = "2026-10-08T02:00:00.000Z";

function context(overrides: Partial<SourceObservationAcceptanceContextV1> = {}): SourceObservationAcceptanceContextV1 {
  return {
    organizationId: "66666666-6666-4666-8666-666666666666",
    workspaceId,
    membershipActive: true,
    workspaceActive: true,
    organizationActive: true,
    producerIdentity,
    connection: {
      version: 1,
      connectionId: "77777777-7777-4777-8777-777777777777",
      workspaceId,
      provider: "RAILWAY",
      externalIdentity: "railway://project/project-staging/environment/environment-staging/service/service-cloud-staging",
    },
    resource: {
      version: 1,
      resourceId: "88888888-8888-4888-8888-888888888888",
      connectionId: "77777777-7777-4777-8777-777777777777",
      externalResourceId: "service-cloud-staging",
      resourceKind: "service_instance",
      displayName: "PlanLoop Cloud staging",
      informationClass: "WORKSPACE",
    },
    realitySource: {
      version: 1,
      realitySourceId,
      connectionId: "77777777-7777-4777-8777-777777777777",
      resourceId: "88888888-8888-4888-8888-888888888888",
      authorityReference: "99999999-9999-4999-8999-999999999999",
    },
    factCapabilities: [{
      version: 1,
      sourceFactCapabilityId: capabilityId,
      realitySourceId,
      factType: "railway.deployment.status",
      informationClass: "WORKSPACE",
      allowedPurposes: ["runtime-reconciliation"],
      evidenceClass: "deployment-readback",
      derivationAllowed: true,
    }],
    binding: {
      version: 1,
      bindingId,
      workspaceId,
      membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      realitySourceId,
      authorityReference: "99999999-9999-4999-8999-999999999999",
      authorityRevision: 2,
    },
    policy: {
      version: 1,
      policyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      workspaceId,
      maxObservationAgeMs: 60_000,
      expiresAt: "2027-01-01T00:00:00.000Z",
      allowedProviders: ["RAILWAY"],
      allowedPurposes: ["runtime-reconciliation"],
    },
    informationPolicy: {
      version: 1,
      informationPolicyId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      workspaceId,
      expiresAt: "2027-01-01T00:00:00.000Z",
      allowedClasses: ["WORKSPACE"],
      allowedPurposes: ["runtime-reconciliation"],
      derivationAllowed: true,
    },
    policyRevision: 3,
    informationPolicyRevision: 4,
    authorityFingerprint: "d".repeat(64),
    ...overrides,
  };
}

function railwayPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: {
      project: {
        id: "project-staging",
        name: "PlanLoop-Cloud",
        environments: { edges: [{ node: { id: "environment-staging", name: "staging" } }] },
      },
      service: { id: "service-cloud-staging", name: "PlanLoop Cloud", projectId: "project-staging" },
      serviceInstance: {
        id: "instance-staging",
        serviceName: "PlanLoop Cloud",
        region: "us-west2",
        latestDeployment: {
          id: "deployment-3625b0c",
          status: "SUCCESS",
          createdAt: "2026-10-08T01:59:00.000Z",
        },
        ...overrides,
      },
    },
  };
}

function makeFetch(payload: unknown) {
  return vi.fn(async (_input: URL | RequestInfo, _init?: RequestInit) => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as unknown as typeof fetch;
}

function acceptanceResult(): SourceObservationAcceptanceResultV1 {
  return {
    accepted: true,
    duplicate: false,
    organizationId: "66666666-6666-4666-8666-666666666666",
    workspaceId,
    realitySourceId,
    observationId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    acceptedAt: observedAt,
  };
}

describe("Railway source observation producer", () => {
  it("uses the bound Railway identity, server producer identity, and existing acceptance path", async () => {
    const fetchImpl = makeFetch(railwayPayload({ producerIdentity: "spoofed", workspaceId: "spoofed", authorityReference: "spoofed" }));
    const acceptObservation = vi.fn(async (_input: SourceObservationAcceptanceRequestV1) => acceptanceResult());
    const runtime = { loadProducerContext: vi.fn(async () => context()), acceptObservation };
    const producer = createRailwaySourceObservationProducer({
      accessToken: "test-only-project-viewer-access-token",
      bindingId,
      runtime,
      fetchImpl,
      now: () => Date.parse(observedAt),
    });

    await expect(producer.runOnce()).resolves.toMatchObject({ accepted: true });

    const request = acceptObservation.mock.calls[0]?.[0];
    expect(runtime.loadProducerContext).toHaveBeenCalledWith(bindingId);
    expect(request?.producerIdentity).toBe(producerIdentity);
    expect(request?.workspaceId).toBe(workspaceId);
    expect(request?.bindingId).toBe(bindingId);
    expect(request?.policyRevision).toBe(3);
    expect(request?.informationPolicyRevision).toBe(4);
    expect(request?.observation.facts).toEqual([{
      sourceFactCapabilityId: capabilityId,
      factType: "railway.deployment.status",
      value: "SUCCESS",
    }]);
    expect(request?.observation.evidence.sourceRef).toBe(realitySourceId);

    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://backboard.railway.com/graphql/v2");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-only-project-viewer-access-token");
    const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, string> };
    expect(body.query).toContain("query PlanLoopSourcesRailwayReadback");
    expect(body.query.toLowerCase()).not.toContain("mutation");
    expect(body.variables).toEqual({ projectId: "project-staging", environmentId: "environment-staging", serviceId: "service-cloud-staging" });
  });

  it("rejects a response whose project identity does not match the bound source", async () => {
    const fetchImpl = makeFetch({
      ...railwayPayload(),
      data: {
        ...(railwayPayload() as { data: Record<string, unknown> }).data,
        project: {
          id: "different-project",
          name: "Other project",
          environments: { edges: [{ node: { id: "environment-staging", name: "staging" } }] },
        },
      },
    });
    const acceptObservation = vi.fn(async (_input: SourceObservationAcceptanceRequestV1) => acceptanceResult());
    const producer = createRailwaySourceObservationProducer({
      accessToken: "test-only-project-viewer-access-token",
      bindingId,
      runtime: { loadProducerContext: async () => context(), acceptObservation },
      fetchImpl,
      now: () => Date.parse(observedAt),
    });

    await expect(producer.runOnce()).rejects.toMatchObject({ code: "RAILWAY_PROJECT_IDENTITY_MISMATCH" });
    expect(acceptObservation).not.toHaveBeenCalled();
  });

  it("rejects a resource whose service differs from the bound Railway identity", async () => {
    const base = context();
    const fetchImpl = makeFetch(railwayPayload());
    const acceptObservation = vi.fn(async (_input: SourceObservationAcceptanceRequestV1) => acceptanceResult());
    const producer = createRailwaySourceObservationProducer({
      accessToken: "test-only-project-viewer-access-token",
      bindingId,
      runtime: {
        loadProducerContext: async () => ({
          ...base,
          connection: {
            ...base.connection,
            externalIdentity: "railway://project/project-staging/environment/environment-staging/service/other-service",
          },
        }),
        acceptObservation,
      },
      fetchImpl,
      now: () => Date.parse(observedAt),
    });

    await expect(producer.runOnce()).rejects.toMatchObject({ code: "RAILWAY_SERVICE_IDENTITY_MISMATCH" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(acceptObservation).not.toHaveBeenCalled();
  });

  it("fails closed for unsupported capabilities and ignores provider-claimed authority", async () => {
    const acceptObservation = vi.fn(async (_input: SourceObservationAcceptanceRequestV1) => acceptanceResult());
    const producer = createRailwaySourceObservationProducer({
      accessToken: "test-only-project-viewer-access-token",
      bindingId,
      runtime: {
        loadProducerContext: async () => context({
          factCapabilities: [{
            version: 1,
            sourceFactCapabilityId: capabilityId,
            realitySourceId,
            factType: "railway.secret.token",
            informationClass: "RESTRICTED",
            allowedPurposes: ["runtime-reconciliation"],
            evidenceClass: "deployment-readback",
            derivationAllowed: false,
          }],
        }),
        acceptObservation,
      },
      fetchImpl: makeFetch(railwayPayload()),
      now: () => Date.parse(observedAt),
    });

    await expect(producer.runOnce()).rejects.toMatchObject({ code: "RAILWAY_FACT_CAPABILITY_UNSUPPORTED" });
    expect(acceptObservation).not.toHaveBeenCalled();
  });

  it("does not expose GraphQL errors or token material", async () => {
    const token = "do-not-leak-this-test-token";
    const producer = createRailwaySourceObservationProducer({
      accessToken: token,
      bindingId,
      runtime: {
        loadProducerContext: async () => context(),
        acceptObservation: async (_input: SourceObservationAcceptanceRequestV1) => acceptanceResult(),
      },
      fetchImpl: makeFetch({ errors: [{ message: `request failed ${token}` }] }),
      now: () => Date.parse(observedAt),
    });

    let caught: unknown;
    try { await producer.runOnce(); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(RailwaySourceObservationProducerError);
    expect((caught as Error).message).toBe("RAILWAY_GRAPHQL_QUERY_FAILED");
    expect((caught as Error).message).not.toContain(token);
  });

  it("keeps the access token out of runtime config and accepts an opaque bounded binding selector", () => {
    const configuredBindingId = "railway-stg-3625-binding";
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_SOURCES_RAILWAY_BINDING_ID: configuredBindingId,
      PLANLOOP_RAILWAY_PROJECT_VIEWER_ACCESS_TOKEN: "test-only-access-token",
    });
    expect(config.railwaySourceObservation).toEqual({ bindingId: configuredBindingId });
    expect(JSON.stringify(config)).not.toContain("test-only-access-token");
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_SOURCES_RAILWAY_BINDING_ID: configuredBindingId }))
      .toThrow("PLANLOOP_RAILWAY_PROJECT_VIEWER_ACCESS_TOKEN is required");
  });
});
