import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { evaluateInformationAccessV1, parseControlAuthoritySnapshotV2 } from "@planloop/shared-contracts";
import { PrismaSourcesRuntimeV1 } from "../src/prismaSourcesRuntime.js";
import { sourceObservationFactsDigestV1, type SourceObservationAcceptanceRequestV1 } from "../src/sourceObservationAcceptanceService.js";
import { projectAuthorizedSourceFactToGoalEvidenceItemV1 } from "../src/sourceEvidenceProjectionService.js";

const organizationId = "00000000-0000-4000-8000-000000000901";
const workspaceId = "00000000-0000-4000-8000-000000000902";
const membershipId = "00000000-0000-4000-8000-000000000903";
const userId = "00000000-0000-4000-8000-000000000904";
const sessionId = "00000000-0000-4000-8000-000000000905";
const bindingId = "railway-binding-1";
const producerIdentity = "railway-cloud-staging";
const realitySourceId = "railway-source-1";

function observationRequest(observationId: string, status: string): SourceObservationAcceptanceRequestV1 {
  const observedAt = new Date(Date.now() - 1_000).toISOString();
  const facts = [{ sourceFactCapabilityId: "railway-deployment-status", factType: "deployment-status", value: status }];
  const digest = sourceObservationFactsDigestV1(facts);
  return {
    workspaceId,
    bindingId,
    producerIdentity,
    policyRevision: 2,
    sourceRevision: `revision-${observationId}`,
    contentDigest: digest,
    informationPolicyRevision: 3,
    observation: {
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
    },
  };
}

function databaseBinding() {
  return {
    id: bindingId,
    organizationId,
    workspaceId,
    realitySourceId,
    membershipId,
    producerIdentity,
    authorityReference: "railway-authority-1",
    authorityRevision: 1,
    sourcePolicyId: "source-policy-1",
    sourcePolicyRevision: 2,
    informationPolicyId: "source-information-policy-1",
    informationPolicyRevision: 3,
    revokedAt: null,
    organization: { id: organizationId, active: true },
    workspace: { id: workspaceId, organizationId, active: true },
    membership: { id: membershipId, status: "ACTIVE", workspaceId, user: { active: true } },
    realitySource: {
      id: realitySourceId,
      organizationId,
      workspaceId,
      connectionId: "railway-connection-1",
      resourceId: "railway-resource-1",
      authorityReference: "railway-authority-1",
      connection: {
        id: "railway-connection-1",
        organizationId,
        workspaceId,
        provider: "RAILWAY",
        externalIdentity: "railway-project-staging",
      },
      resource: {
        id: "railway-resource-1",
        organizationId,
        workspaceId,
        connectionId: "railway-connection-1",
        externalResourceId: "railway-deployment-1",
        resourceKind: "deployment",
        displayName: "PlanLoop Staging",
        informationClass: "WORKSPACE",
      },
      factCapabilities: [{
        id: "railway-deployment-status",
        organizationId,
        workspaceId,
        realitySourceId,
        factType: "deployment-status",
        informationClass: "WORKSPACE",
        allowedPurposes: ["ADMIN_READ", "PM_READ"],
        evidenceClass: "OBSERVED_SOURCE_FACT",
        derivationAllowed: true,
      }],
    },
    sourcePolicy: {
      id: "source-policy-1",
      organizationId,
      workspaceId,
      revision: 2,
      allowedProviders: ["RAILWAY"],
      allowedPurposes: ["ADMIN_READ", "PM_READ"],
      maxObservationAgeMs: 60 * 60_000,
      expiresAt: new Date(Date.now() + 60 * 60_000),
      contentDigest: "a".repeat(64),
    },
    informationPolicy: {
      id: "source-information-policy-1",
      organizationId,
      workspaceId,
      revision: 3,
      allowedClasses: ["PUBLIC", "WORKSPACE"],
      allowedPurposes: ["ADMIN_READ", "PM_READ"],
      derivationAllowed: true,
      expiresAt: new Date(Date.now() + 60 * 60_000),
      contentDigest: "b".repeat(64),
    },
  };
}

function createPrismaFixture() {
  const binding = databaseBinding();
  const observations: Array<Record<string, any>> = [];
  const transactionOptions: unknown[] = [];
  const observationDelegate = {
    findUnique: vi.fn(async ({ where }: any) => observations.find(row =>
      row.organizationId === where.organizationId_workspaceId_bindingId_producerIdentity_observationId.organizationId
      && row.workspaceId === where.organizationId_workspaceId_bindingId_producerIdentity_observationId.workspaceId
      && row.bindingId === where.organizationId_workspaceId_bindingId_producerIdentity_observationId.bindingId
      && row.producerIdentity === where.organizationId_workspaceId_bindingId_producerIdentity_observationId.producerIdentity
      && row.observationId === where.organizationId_workspaceId_bindingId_producerIdentity_observationId.observationId,
    ) ?? null),
    create: vi.fn(async ({ data }: any) => {
      const row = { ...data, acceptedAt: new Date(Date.now() + observations.length) };
      observations.push(row);
      return { acceptedAt: row.acceptedAt };
    }),
  };
  const bindingDelegate = {
    findFirst: vi.fn(async ({ where }: any) => where.workspaceId === workspaceId && where.id === bindingId && !binding.revokedAt ? binding : null),
    findMany: vi.fn(async () => [{ ...binding, observations: [...observations].sort((a, b) => b.acceptedAt.getTime() - a.acceptedAt.getTime()).slice(0, 1) }]),
  };
  const prisma: any = {
    realitySourceBinding: bindingDelegate,
    realityObservation: observationDelegate,
    $transaction: vi.fn(async (fn: any, options: unknown) => {
      transactionOptions.push(options);
      return fn({ realitySourceBinding: bindingDelegate, realityObservation: observationDelegate });
    }),
  } as unknown as PrismaClient;
  return { prisma, binding, observations, transactionOptions, bindingDelegate, observationDelegate };
}

function controlPlane() {
  const snapshot = parseControlAuthoritySnapshotV2({
    snapshotVersion: 2,
    sessionId,
    workspaceId,
    deviceId: "00000000-0000-4000-8000-000000000906",
    repositoryId: "repo-sources-1",
    canonicalAlias: "planloop",
    canonicalRepoPathHash: "c".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef: "goal-existing-only-for-access-session",
    authorityRevision: 7,
    defaultEffect: "DENY",
    issuedAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    capabilities: [],
  });
  const session = {
    id: sessionId,
    organizationId,
    workspaceId,
    deviceId: "00000000-0000-4000-8000-000000000906",
    membershipId,
    projectRef: "project-reference",
    repositoryId: "repo-sources-1",
    activeGoalRef: "goal-existing-only-for-access-session",
    authorityRevision: 7,
    status: "ACTIVE",
    createdByUserId: userId,
    closedAt: null,
  } as const;
  return {
    getSession: vi.fn(async (id: string) => id === sessionId ? session : null),
    readCapabilityPolicyV2ForSession: vi.fn(async () => snapshot),
  };
}

describe("Prisma Sources runtime", () => {
  it("persists accepted observations append-only, deduplicates exact retries and keeps history", async () => {
    const fixture = createPrismaFixture();
    const runtime = new PrismaSourcesRuntimeV1(fixture.prisma, controlPlane());

    const firstRequest = observationRequest("deployment-1", "SUCCESS");
    const first = await runtime.acceptObservation(firstRequest);
    const retry = await runtime.acceptObservation(firstRequest);
    await runtime.acceptObservation(observationRequest("deployment-2", "DEGRADED"));

    expect(first).toMatchObject({ accepted: true, duplicate: false, observationId: "deployment-1" });
    expect(retry).toMatchObject({ accepted: true, duplicate: true, acceptedAt: first.acceptedAt });
    expect(fixture.observations).toHaveLength(2);
    expect(fixture.observations.every(row => !("goalId" in row))).toBe(true);
    expect(fixture.transactionOptions).toEqual([
      { isolationLevel: "Serializable" },
      { isolationLevel: "Serializable" },
      { isolationLevel: "Serializable" },
    ]);

    const records = await runtime.listForMembership({ workspaceId, membershipId });
    expect(records).toHaveLength(1);
    expect(records[0]?.observation.observationId).toBe("deployment-2");
    expect(records[0]?.observation.facts[0]?.value).toBe("DEGRADED");
    expect(fixture.observationDelegate.create).toHaveBeenCalledTimes(2);
  });

  it("rejects reuse of a provider observation identity with changed content", async () => {
    const fixture = createPrismaFixture();
    const runtime = new PrismaSourcesRuntimeV1(fixture.prisma, controlPlane());
    await runtime.acceptObservation(observationRequest("stable-provider-id", "SUCCESS"));
    await expect(runtime.acceptObservation(observationRequest("stable-provider-id", "FAILED")))
      .rejects.toMatchObject({ code: "SOURCE_OBSERVATION_IDENTITY_CONFLICT", httpStatus: 409 });
    expect(fixture.observations).toHaveLength(1);
  });

  it("rejects wrong workspace and stale binding policy without writing", async () => {
    const fixture = createPrismaFixture();
    const runtime = new PrismaSourcesRuntimeV1(fixture.prisma, controlPlane());
    await expect(runtime.acceptObservation({
      ...observationRequest("wrong-workspace", "SUCCESS"),
      workspaceId: "00000000-0000-4000-8000-000000000999",
    })).rejects.toMatchObject({ code: "SOURCE_BINDING_NOT_FOUND", httpStatus: 404 });
    await expect(runtime.acceptObservation({
      ...observationRequest("stale-policy", "SUCCESS"),
      policyRevision: 1,
    })).rejects.toMatchObject({ code: "SOURCE_POLICY_STALE", httpStatus: 409 });
    expect(fixture.observations).toHaveLength(0);
  });

  it("derives projection authority from the caller’s existing active Cloud session", async () => {
    const fixture = createPrismaFixture();
    const existingControl = controlPlane();
    const runtime = new PrismaSourcesRuntimeV1(fixture.prisma, existingControl);
    const identity = { organizationId } as any;
    const result = await runtime.resolveAuthority(identity, { workspaceId, membershipId, userId, sessionId });
    expect(result.capabilityRequest).toMatchObject({
      capabilityId: "EXTERNAL_MCP_CONNECTORS",
      workspaceId,
      sessionId,
      deviceId: "00000000-0000-4000-8000-000000000906",
      repositoryId: "repo-sources-1",
      goalRef: "goal-existing-only-for-access-session",
      authorityRevision: 7,
    });
    expect(existingControl.readCapabilityPolicyV2ForSession).toHaveBeenCalledWith(sessionId, expect.any(Number));

    await expect(runtime.resolveAuthority(identity, { workspaceId, membershipId, userId: "other-user", sessionId }))
      .rejects.toMatchObject({ code: "SOURCE_SESSION_AUTHORITY_INVALID", httpStatus: 403 });
  });

  it("projects an accepted observation into the existing Goal-scoped EvidenceItem only on adoption", async () => {
    const fixture = createPrismaFixture();
    const runtime = new PrismaSourcesRuntimeV1(fixture.prisma, controlPlane());
    await runtime.acceptObservation(observationRequest("goal-adopted-deployment", "SUCCESS"));
    const [record] = await runtime.listForMembership({ workspaceId, membershipId });
    expect(record).toBeTruthy();

    const issuedAt = new Date(Date.now() - 1_000).toISOString();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const snapshot = parseControlAuthoritySnapshotV2({
      snapshotVersion: 2,
      sessionId,
      workspaceId,
      deviceId: "00000000-0000-4000-8000-000000000906",
      repositoryId: "repo-sources-1",
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "c".repeat(64),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: "existing-goal-ref",
      authorityRevision: 1,
      defaultEffect: "DENY",
      issuedAt,
      expiresAt,
      capabilities: [{
        capabilityId: "EXTERNAL_MCP_CONNECTORS",
        effect: "ALLOW",
        binding: {
          workspaceId,
          sessionId,
          deviceId: "00000000-0000-4000-8000-000000000906",
          repositoryId: "repo-sources-1",
          goalRef: "existing-goal-ref",
        },
        authorityRevision: 1,
        issuedAt,
        expiresAt,
      }],
    });
    const evaluation = evaluateInformationAccessV1({
      authorization: {
        membershipId,
        membershipAuthorized: true,
        capabilityRequest: {
          capabilityId: "EXTERNAL_MCP_CONNECTORS",
          workspaceId,
          sessionId,
          deviceId: "00000000-0000-4000-8000-000000000906",
          repositoryId: "repo-sources-1",
          goalRef: "existing-goal-ref",
          authorityRevision: 1,
        },
        authoritySnapshot: snapshot,
      },
      record: record!,
      purpose: "PM_READ",
    });
    const evidence = projectAuthorizedSourceFactToGoalEvidenceItemV1({
      goalId: "goal-adopts-source-observation",
      record: record!,
      evaluation,
      sourceFactCapabilityId: "railway-deployment-status",
    });
    expect(evidence).toMatchObject({
      goalId: "goal-adopts-source-observation",
      evidenceClass: "OBSERVED_SOURCE_FACT",
      payloadDigest: record?.observation.evidence.payloadDigest,
      provenance: {
        kind: "ACCEPTED_SOURCE_OBSERVATION_V1",
        observationId: "goal-adopted-deployment",
      },
      scope: { workspaceId, realitySourceId, sourceFactCapabilityId: "railway-deployment-status" },
    });
    expect(evidence.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(fixture.observations).toHaveLength(1);
  });
});
