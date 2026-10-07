import { describe, expect, it } from "vitest";
import type {
  BindingV1,
  ConnectionV1,
  InformationPolicyV1,
  ObservationV1,
  PolicyV1,
  RealitySourceV1,
  ResourceV1,
  SourceFactCapabilityV1,
} from "@planloop/shared-contracts";
import {
  acceptSourceObservationV1,
  sourceAcceptanceAuthorityFingerprintV1,
  sourceObservationFactsDigestV1,
  type AcceptedSourceObservationWriteV1,
  type SourceObservationAcceptanceContextV1,
  type SourceObservationAcceptanceRequestV1,
  type SourceObservationAcceptanceStoreV1,
} from "../src/sourceObservationAcceptanceService.js";

const now = Date.parse("2026-10-07T12:00:00.000Z");
const organizationId = "org-sources-1";
const workspaceId = "workspace-sources-1";
const bindingId = "binding-sources-1";
const realitySourceId = "source-sources-1";
const connectionId = "connection-sources-1";
const resourceId = "resource-sources-1";
const producerIdentity = "railway-planloop-cloud-staging";
const factCapabilityId = "fact-deployment-status";

const connection: ConnectionV1 = {
  version: 1,
  connectionId,
  workspaceId,
  provider: "RAILWAY",
  externalIdentity: "railway-project-staging",
};
const resource: ResourceV1 = {
  version: 1,
  resourceId,
  connectionId,
  externalResourceId: "railway-deployment-7",
  resourceKind: "deployment",
  displayName: "PlanLoop staging deployment",
  informationClass: "WORKSPACE",
};
const realitySource: RealitySourceV1 = {
  version: 1,
  realitySourceId,
  connectionId,
  resourceId,
  authorityReference: "source-authority-1",
};
const factCapabilities: SourceFactCapabilityV1[] = [{
  version: 1,
  sourceFactCapabilityId: factCapabilityId,
  realitySourceId,
  factType: "deployment-status",
  informationClass: "WORKSPACE",
  allowedPurposes: ["ADMIN_READ", "PM_READ"],
  evidenceClass: "OBSERVED_SOURCE_FACT",
  derivationAllowed: true,
}];
const binding: BindingV1 = {
  version: 1,
  bindingId,
  workspaceId,
  membershipId: "membership-sources-1",
  realitySourceId,
  authorityReference: "source-authority-1",
  authorityRevision: 3,
};
const policy: PolicyV1 = {
  version: 1,
  policyId: "policy-sources-1",
  workspaceId,
  allowedProviders: ["RAILWAY"],
  allowedPurposes: ["ADMIN_READ", "PM_READ"],
  maxObservationAgeMs: 60 * 60 * 1000,
  expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
};
const informationPolicy: InformationPolicyV1 = {
  version: 1,
  informationPolicyId: "information-policy-sources-1",
  workspaceId,
  allowedClasses: ["PUBLIC", "WORKSPACE"],
  allowedPurposes: ["ADMIN_READ", "PM_READ"],
  derivationAllowed: true,
  expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
};

function makeContext(overrides: Partial<SourceObservationAcceptanceContextV1> = {}): SourceObservationAcceptanceContextV1 {
  const base = {
    organizationId,
    workspaceId,
    membershipActive: true,
    workspaceActive: true,
    organizationActive: true,
    producerIdentity,
    connection,
    resource,
    realitySource,
    factCapabilities,
    binding,
    policy,
    informationPolicy,
    policyRevision: 4,
    informationPolicyRevision: 6,
  };
  const context = { ...base, ...overrides };
  return { ...context, authorityFingerprint: sourceAcceptanceAuthorityFingerprintV1(context) };
}

function makeRequest(observationId: string, value = "SUCCESS", overrides: Partial<SourceObservationAcceptanceRequestV1> = {}) {
  const observedAt = new Date(now - 1_000).toISOString();
  const facts = [{ sourceFactCapabilityId: factCapabilityId, factType: "deployment-status", value }];
  const digest = sourceObservationFactsDigestV1(facts);
  const observation: ObservationV1 = {
    version: 1,
    observationId,
    bindingId,
    realitySourceId,
    observedAt,
    evidence: {
      id: `evidence-${observationId}`,
      payloadDigest: digest,
      observedAt,
      sourceRef: realitySourceId,
    },
    facts,
  };
  return {
    workspaceId,
    bindingId,
    producerIdentity,
    policyRevision: 4,
    sourceRevision: `deployment-revision-${observationId}`,
    contentDigest: digest,
    informationPolicyRevision: 6,
    observation,
    ...overrides,
  } satisfies SourceObservationAcceptanceRequestV1;
}

class MemoryObservationStore implements SourceObservationAcceptanceStoreV1 {
  readonly rows: AcceptedSourceObservationWriteV1[] = [];
  readonly acceptedAtById = new Map<string, string>();
  context: SourceObservationAcceptanceContextV1 | null = makeContext();

  async loadContext(input: { workspaceId: string; bindingId: string }) {
    if (input.workspaceId !== this.context?.workspaceId || input.bindingId !== this.context?.binding.bindingId) return null;
    return this.context;
  }

  async appendObservation(input: AcceptedSourceObservationWriteV1) {
    if (this.context?.authorityFingerprint !== input.authorityFingerprint) {
      throw Object.assign(new Error("authority changed"), { code: "SOURCE_AUTHORITY_CHANGED", httpStatus: 409 });
    }
    const existing = this.rows.find(row => row.observation.observationId === input.observation.observationId);
    if (existing) {
      const same = existing.contentDigest === input.contentDigest
        && existing.sourceRevision === input.sourceRevision
        && existing.policyRevision === input.policyRevision
        && existing.informationPolicyRevision === input.informationPolicyRevision;
      if (!same) throw Object.assign(new Error("identity conflict"), { code: "SOURCE_OBSERVATION_IDENTITY_CONFLICT", httpStatus: 409 });
      return { acceptedAt: this.acceptedAtById.get(input.observation.observationId)!, duplicate: true };
    }
    this.rows.push(input);
    const acceptedAt = new Date(now + this.rows.length).toISOString();
    this.acceptedAtById.set(input.observation.observationId, acceptedAt);
    return { acceptedAt, duplicate: false };
  }
}

function runtime(store = new MemoryObservationStore()) {
  return { store, now: () => now };
}

describe("Source observation acceptance", () => {
  it("accepts and persists project-level observations without a Goal", async () => {
    const sources = runtime();
    const result = await acceptSourceObservationV1(sources, makeRequest("railway-deployment-7"));
    expect(result).toMatchObject({ accepted: true, duplicate: false, organizationId, workspaceId, realitySourceId });
    expect((sources.store as MemoryObservationStore).rows).toHaveLength(1);
    expect("goalId" in (sources.store as MemoryObservationStore).rows[0]!).toBe(false);
  });

  it("rejects bindings outside the requested workspace or source", async () => {
    const sources = runtime();
    await expect(acceptSourceObservationV1(sources, makeRequest("wrong-workspace", undefined, { workspaceId: "other-workspace" })))
      .rejects.toMatchObject({ code: "SOURCE_BINDING_NOT_FOUND", httpStatus: 404 });
    const wrongBindingBase = makeRequest("wrong-source-id");
    const mismatchedBinding = makeRequest("wrong-source-binding", "SUCCESS", {
      observation: { ...wrongBindingBase.observation, bindingId: "other-binding" },
    });
    await expect(acceptSourceObservationV1(sources, mismatchedBinding))
      .rejects.toMatchObject({ code: "SOURCE_OBSERVATION_SCOPE_INVALID", httpStatus: 403 });
    const mismatchedSource = makeRequest("wrong-source-id", "SUCCESS", {
      observation: { ...wrongBindingBase.observation, realitySourceId: "other-source" },
    });
    await expect(acceptSourceObservationV1(sources, mismatchedSource))
      .rejects.toMatchObject({ code: "SOURCE_OBSERVATION_SCOPE_INVALID", httpStatus: 403 });
    expect((sources.store as MemoryObservationStore).rows).toHaveLength(0);
  });

  it("rejects stale policy revisions before persistence", async () => {
    const sources = runtime();
    await expect(acceptSourceObservationV1(sources, makeRequest("stale-policy", "SUCCESS", { policyRevision: 3 })))
      .rejects.toMatchObject({ code: "SOURCE_POLICY_STALE", httpStatus: 409 });
    await expect(acceptSourceObservationV1(sources, makeRequest("stale-information-policy", "SUCCESS", { informationPolicyRevision: 5 })))
      .rejects.toMatchObject({ code: "SOURCE_POLICY_STALE", httpStatus: 409 });
    expect((sources.store as MemoryObservationStore).rows).toHaveLength(0);
  });

  it("treats identical observation identity as idempotent and conflicting reuse as a conflict", async () => {
    const sources = runtime();
    const first = makeRequest("stable-deployment-id");
    const accepted = await acceptSourceObservationV1(sources, first);
    const repeated = await acceptSourceObservationV1(sources, first);
    expect(accepted.duplicate).toBe(false);
    expect(repeated).toMatchObject({ accepted: true, duplicate: true, observationId: "stable-deployment-id" });
    await expect(acceptSourceObservationV1(sources, makeRequest("stable-deployment-id", "FAILED")))
      .rejects.toMatchObject({ code: "SOURCE_OBSERVATION_IDENTITY_CONFLICT", httpStatus: 409 });
    expect((sources.store as MemoryObservationStore).rows).toHaveLength(1);
  });

  it("retains prior observations instead of overwriting current state", async () => {
    const sources = runtime();
    const first = await acceptSourceObservationV1(sources, makeRequest("deployment-6", "SUCCESS"));
    const second = await acceptSourceObservationV1(sources, makeRequest("deployment-7", "FAILED"));
    const rows = (sources.store as MemoryObservationStore).rows;
    expect(first.observationId).toBe("deployment-6");
    expect(second.observationId).toBe("deployment-7");
    expect(rows.map(row => row.observation.observationId)).toEqual(["deployment-6", "deployment-7"]);
  });

  it("rejects inactive membership, invalid provenance and stale observations", async () => {
    const inactive = new MemoryObservationStore();
    inactive.context = makeContext({ membershipActive: false });
    await expect(acceptSourceObservationV1(runtime(inactive), makeRequest("inactive-membership")))
      .rejects.toMatchObject({ code: "SOURCE_BINDING_SCOPE_INVALID", httpStatus: 403 });

    const badProvenanceBase = makeRequest("bad-provenance");
    const badProvenance = {
      ...badProvenanceBase,
      observation: {
        ...badProvenanceBase.observation,
        evidence: { ...badProvenanceBase.observation.evidence, sourceRef: "https://railway.app/deploy?token=must-not-be-stored" },
      },
    };
    await expect(acceptSourceObservationV1(runtime(), badProvenance))
      .rejects.toMatchObject({ code: "SOURCE_OBSERVATION_INVALID", httpStatus: 400 });

    const staleBase = makeRequest("stale-observation");
    const staleTime = new Date(now - 2 * 60 * 60 * 1000).toISOString();
    const stale = {
      ...staleBase,
      observation: {
        ...staleBase.observation,
        observedAt: staleTime,
        evidence: { ...staleBase.observation.evidence, observedAt: staleTime },
      },
    };
    await expect(acceptSourceObservationV1(runtime(), stale))
      .rejects.toMatchObject({ code: "SOURCE_OBSERVATION_STALE", httpStatus: 409 });
  });

  it("rejects undeclared fact fields before persistence", async () => {
    const base = makeRequest("undeclared-fact-field");
    const request = {
      ...base,
      observation: {
        ...base.observation,
        facts: [{ ...base.observation.facts[0], privateProviderPayload: "must-not-be-stored" }],
      },
    } as unknown as SourceObservationAcceptanceRequestV1;
    const store = new MemoryObservationStore();

    await expect(acceptSourceObservationV1(runtime(store), request))
      .rejects.toMatchObject({ code: "SOURCE_OBSERVATION_INVALID", httpStatus: 400 });
    expect(store.rows).toHaveLength(0);
  });
});
