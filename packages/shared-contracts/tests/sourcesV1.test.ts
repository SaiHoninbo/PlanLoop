import { describe, expect, it } from "vitest";
import { parseControlAuthoritySnapshotV2 } from "../src/capabilityPolicy.js";
import {
  assertSourceRecordV1,
  deriveSourceResultV1,
  dispatchAuthorizedSourceComputeV1,
  evaluateInformationAccessV1,
  projectCloudAdminSourcesV1,
  projectWebPmSourcesV1,
  type ExistingSourceAuthorizationV1,
  type InformationClassV1,
  type SourceProviderV1,
  type SourceRecordV1,
} from "../src/sourcesV1.js";

const observedAt = "2026-10-07T00:00:00.000Z";
const now = Date.parse("2026-10-07T00:01:00.000Z");

const capabilityRequest = {
  capabilityId: "EXTERNAL_MCP_CONNECTORS",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  repositoryId: "repository-1",
  goalRef: "goal-1",
  authorityRevision: 5,
} as const;

const authoritySnapshot = parseControlAuthoritySnapshotV2({
  snapshotVersion: 2,
  sessionId: "session-1",
  workspaceId: "workspace-1",
  deviceId: "device-1",
  repositoryId: "repository-1",
  canonicalAlias: "planloop",
  canonicalRepoPathHash: "b".repeat(64),
  locationRevision: 1,
  registryRevision: 1,
  activeGoalRef: "goal-1",
  authorityRevision: 5,
  defaultEffect: "DENY",
  issuedAt: "2026-10-06T00:00:00.000Z",
  expiresAt: "2026-10-08T00:00:00.000Z",
  capabilities: [{
    capabilityId: "EXTERNAL_MCP_CONNECTORS",
    effect: "ALLOW",
    binding: {
      workspaceId: "workspace-1",
      sessionId: "session-1",
      deviceId: "device-1",
      repositoryId: "repository-1",
      goalRef: "goal-1",
    },
    authorityRevision: 5,
    issuedAt: "2026-10-06T00:00:00.000Z",
    expiresAt: "2026-10-08T00:00:00.000Z",
  }],
});

const authorization: ExistingSourceAuthorizationV1 = {
  membershipId: "membership-1",
  membershipAuthorized: true,
  capabilityRequest,
  authoritySnapshot,
};

function sourceRecord(input: {
  provider: SourceProviderV1;
  id: string;
  informationClass?: InformationClassV1;
  externalIdentity: string;
}): SourceRecordV1 {
  const realitySourceId = "source-" + input.id;
  const bindingId = "binding-" + input.id;
  const informationClass = input.informationClass ?? "WORKSPACE";
  const evidenceId = "evidence-" + input.id;
  const payloadDigest = "a".repeat(64);
  return {
    connection: {
      version: 1,
      connectionId: "connection-" + input.id,
      workspaceId: "workspace-1",
      provider: input.provider,
      externalIdentity: input.externalIdentity,
    },
    resource: {
      version: 1,
      resourceId: "resource-" + input.id,
      connectionId: "connection-" + input.id,
      externalResourceId: "external-" + input.id,
      resourceKind: input.provider === "GITHUB" ? "repository" : input.provider === "RAILWAY" ? "environment" : "api-document",
      displayName: input.provider + " " + input.id,
      informationClass,
    },
    realitySource: {
      version: 1,
      realitySourceId,
      connectionId: "connection-" + input.id,
      resourceId: "resource-" + input.id,
      authorityReference: "existing-authority-" + input.id,
    },
    factCapabilities: [
      {
        version: 1,
        sourceFactCapabilityId: "fact-capability-" + input.id,
        realitySourceId,
        factType: "summary",
        informationClass,
        allowedPurposes: ["ADMIN_READ", "PM_READ"],
        evidenceClass: "OBSERVED_SOURCE_FACT",
        derivationAllowed: true,
      },
      {
        version: 1,
        sourceFactCapabilityId: "restricted-capability-" + input.id,
        realitySourceId,
        factType: "private-detail",
        informationClass: "RESTRICTED",
        allowedPurposes: ["ADMIN_READ"],
        evidenceClass: "OBSERVED_SOURCE_FACT",
        derivationAllowed: false,
      },
    ],
    binding: {
      version: 1,
      bindingId,
      workspaceId: "workspace-1",
      membershipId: "membership-1",
      realitySourceId,
      authorityReference: "existing-authority-" + input.id,
      authorityRevision: 5,
    },
    observation: {
      version: 1,
      observationId: "observation-" + input.id,
      bindingId,
      realitySourceId,
      observedAt,
      evidence: {
        id: evidenceId,
        payloadDigest,
        observedAt,
        sourceRef: realitySourceId,
      },
      facts: [
        {
          sourceFactCapabilityId: "fact-capability-" + input.id,
          factType: "summary",
          value: input.provider + " release status",
        },
        {
          sourceFactCapabilityId: "restricted-capability-" + input.id,
          factType: "private-detail",
          value: "must not be projected",
        },
      ],
    },
    policy: {
      version: 1,
      policyId: "source-policy-" + input.id,
      workspaceId: "workspace-1",
      allowedProviders: ["GITHUB", "RAILWAY", "OPENAPI"],
      allowedPurposes: ["ADMIN_READ", "PM_READ"],
      maxObservationAgeMs: 60 * 60 * 1000,
      expiresAt: "2026-10-08T00:00:00.000Z",
    },
    informationPolicy: {
      version: 1,
      informationPolicyId: "information-policy-" + input.id,
      workspaceId: "workspace-1",
      allowedClasses: ["PUBLIC", "WORKSPACE"],
      allowedPurposes: ["ADMIN_READ", "PM_READ"],
      derivationAllowed: true,
      expiresAt: "2026-10-08T00:00:00.000Z",
    },
  };
}

const donors: readonly SourceRecordV1[] = [
  sourceRecord({ provider: "GITHUB", id: "github", externalIdentity: "https://github.com/acme/planloop" }),
  sourceRecord({ provider: "RAILWAY", id: "railway", externalIdentity: "railway://project-1/environment-1" }),
  sourceRecord({ provider: "OPENAPI", id: "openapi", externalIdentity: "https://api.example.test/openapi.json" }),
];

describe("Sources V1 shared model", () => {
  it("accepts GitHub, Railway, and OpenAPI donors through the same seven seams", () => {
    for (const record of donors) {
      assertSourceRecordV1(record);
      expect(Object.keys(record).sort()).toEqual([
        "binding",
        "connection",
        "factCapabilities",
        "informationPolicy",
        "observation",
        "policy",
        "realitySource",
        "resource",
      ]);
      expect(record.connection.provider).toMatch(/^(GITHUB|RAILWAY|OPENAPI)$/);
    }
  });

  it("maps existing membership, capability, authority, and evidence without storing a user or role", () => {
    const evaluation = evaluateInformationAccessV1({
      authorization,
      record: donors[0],
      purpose: "PM_READ",
      now,
    });
    expect(evaluation.allowed).toBe(true);
    expect(evaluation.facts).toHaveLength(1);
    expect(evaluation.facts[0]?.evidenceId).toBe("evidence-github");
    expect(JSON.stringify(evaluation)).not.toMatch(/userId|role|private-detail|must not be projected/);
  });

  it("does not leak a hidden source through counts, coverage, or relevance", () => {
    const visible = donors[0];
    const hidden = sourceRecord({
      provider: "RAILWAY",
      id: "hidden",
      informationClass: "RESTRICTED",
      externalIdentity: "railway://hidden-project/environment",
    });
    const baseline = projectCloudAdminSourcesV1({
      authorization,
      records: [visible],
      purpose: "ADMIN_READ",
      query: "github release",
      now,
    });
    const withHidden = projectCloudAdminSourcesV1({
      authorization,
      records: [visible, hidden],
      purpose: "ADMIN_READ",
      query: "github release",
      now,
    });
    expect(withHidden).toEqual(baseline);
    expect(JSON.stringify(withHidden)).not.toMatch(/hidden|private-detail|must not be projected/);
  });

  it("gives Cloud Admin and Web PM the same authorized projection, with no surface-based authority", () => {
    const input = { authorization, records: donors, purpose: "PM_READ", query: "release", now };
    const admin = projectCloudAdminSourcesV1(input);
    const pm = projectWebPmSourcesV1(input);
    expect(admin.sources).toEqual(pm.sources);
    expect(admin.summary).toEqual(pm.summary);
    expect(admin.surface).toBe("CLOUD_ADMIN");
    expect(pm.surface).toBe("WEB_PM");
    expect(pm.summary.visibleSourceCount).toBe(3);
    expect(pm.summary.visibleFactCount).toBe(3);
    expect(pm.summary.coverage).toBe(1);
  });

  it("carries evidence lineage and the strictest information limit into derived results", () => {
    const original = sourceRecord({ provider: "OPENAPI", id: "derived", externalIdentity: "https://api.example.test/openapi.json" });
    const record: SourceRecordV1 = {
      ...original,
      informationPolicy: {
        ...original.informationPolicy,
        allowedClasses: ["PUBLIC", "WORKSPACE", "RESTRICTED"],
      },
      factCapabilities: original.factCapabilities.map((capability, index) => index === 0
        ? { ...capability, informationClass: "RESTRICTED", allowedPurposes: ["PM_READ"] }
        : capability),
    };
    const evaluation = evaluateInformationAccessV1({
      authorization,
      record,
      purpose: "PM_READ",
      now,
    });
    const derived = deriveSourceResultV1({
      resultId: "derived-summary-1",
      value: { status: "ready" },
      evaluations: [evaluation],
    });
    expect(derived?.lineage).toHaveLength(1);
    expect(derived?.lineage[0]?.evidenceId).toBe("evidence-derived");
    expect(derived?.effectiveInformationLimits.maximumInformationClass).toBe("RESTRICTED");
    expect(derived?.effectiveInformationLimits.allowedPurposes).toEqual(["PM_READ"]);
    expect(deriveSourceResultV1({
      resultId: "blocked",
      value: "no",
      evaluations: [{ ...evaluation, effectiveInformationLimits: { ...evaluation.effectiveInformationLimits!, derivationAllowed: false } }],
    })).toBeNull();
    expect(deriveSourceResultV1({
      resultId: "cross-workspace",
      value: "no",
      evaluations: [
        evaluation,
        {
          ...evaluation,
          authorizationScope: { ...evaluation.authorizationScope!, workspaceId: "workspace-2" },
        },
      ],
    })).toBeNull();
  });

  it("loads source data and dispatches compute only after existing authorization", async () => {
    const events: string[] = [];
    const result = await dispatchAuthorizedSourceComputeV1({
      authorize: () => {
        events.push("authorize");
        return authorization;
      },
      load: () => {
        events.push("load");
        return donors[0];
      },
      purpose: "PM_READ",
      now,
      compute: evaluation => {
        events.push("compute");
        return evaluation.facts[0]?.value;
      },
    });
    expect(events).toEqual(["authorize", "load", "compute"]);
    expect(result.dispatched).toBe(true);
    if (result.dispatched) expect(result.value).toBe("GITHUB release status");

    const deniedEvents: string[] = [];
    const denied = await dispatchAuthorizedSourceComputeV1({
      authorize: () => {
        deniedEvents.push("authorize");
        return { ...authorization, membershipAuthorized: false };
      },
      load: () => {
        deniedEvents.push("load");
        return donors[0];
      },
      purpose: "PM_READ",
      now,
      compute: () => {
        deniedEvents.push("compute");
        return "should not execute";
      },
    });
    expect(denied.dispatched).toBe(false);
    expect(deniedEvents).toEqual(["authorize"]);
  });

  it("fails closed for scope drift and credential-bearing donor URLs", () => {
    expect(evaluateInformationAccessV1({
      authorization,
      record: {
        ...donors[0],
        binding: { ...donors[0].binding, authorityRevision: 6 },
      },
      purpose: "PM_READ",
      now,
    }).allowed).toBe(false);
    expect(() => assertSourceRecordV1(sourceRecord({
      provider: "OPENAPI",
      id: "credential-url",
      externalIdentity: "https://user:password@example.test/openapi.json",
    }))).toThrow("SOURCE_CONNECTION_IDENTITY_INVALID");
  });
});
