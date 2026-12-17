import { describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  acceptedCandidateReviewEvidenceSetDigestV1,
  acceptedCandidateVerifierEvidenceDigestV1,
  matchesAcceptedCandidateVerifierEvidenceDigestV1,
} from "../src/acceptedCandidateEscrowAuthorityService.js";
import {
  PlatformCapabilityLifecycleService,
  type PlatformCapabilityRuntimeEvidenceSources,
} from "../src/platformCapabilityLifecycleService.js";
import {
  createDeploymentIdentityV1,
  createDeploymentTargetBindingsV1,
  createDeploymentCustodyRecord,
  deploymentIdentityV1Digest,
  type CapabilityRuntimeEvidenceReadbackV1,
  type DeploymentIdentityV1,
} from "@planloop/shared-contracts";

const NOW = Date.parse("2026-10-21T00:00:00.000Z");
const SOURCE_COMMIT = "a".repeat(40);
const INTEGRATION_DIGEST = "b".repeat(64);
const ARTIFACT_DIGEST = "d".repeat(64);
const POLICY_DIGEST = "e".repeat(64);
const REPORT_DIGEST = "f".repeat(64);
const ACTOR_USER_ID = "11111111-1111-4111-8111-111111111111";
const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const DEPLOYMENT_TARGET_BINDINGS = createDeploymentTargetBindingsV1({
  CLOUD: {
    target: "CLOUD", providerId: "RAILWAY", projectId: "33333333-3333-4333-8333-333333333333",
    projectName: "PlanLoop Production", environmentId: "44444444-4444-4444-8444-444444444444",
    environmentName: "production", serviceId: "55555555-5555-4555-8555-555555555555",
    serviceName: "planloop-cloud", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
  NATIVE_MCP: {
    target: "NATIVE_MCP", providerId: "RAILWAY", projectId: "33333333-3333-4333-8333-333333333333",
    projectName: "PlanLoop Production", environmentId: "44444444-4444-4444-8444-444444444444",
    environmentName: "production", serviceId: "66666666-6666-4666-8666-666666666666",
    serviceName: "planloop-cloud-native-mcp", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
});

function deploymentIdentity(): DeploymentIdentityV1 {
  return createDeploymentIdentityV1({
    ...DEPLOYMENT_TARGET_BINDINGS.NATIVE_MCP,
    deploymentId: "10000000-0000-4000-8000-000000000005",
    commitSha: SOURCE_COMMIT,
    sourceTree: "e".repeat(64),
  }, DEPLOYMENT_TARGET_BINDINGS.NATIVE_MCP);
}

function trustedRuntimeEvidenceSources(identity: DeploymentIdentityV1): PlatformCapabilityRuntimeEvidenceSources {
  const custody = createDeploymentCustodyRecord(ORGANIZATION_ID, {
    deploymentId: identity.deploymentId,
    environment: identity.environmentName,
    service: identity.serviceName,
    sourceCommit: identity.commitSha,
    sourceTree: identity.sourceTree!,
    sourceDiffDigest: "1".repeat(64),
    buildContextDigest: "2".repeat(64),
    imageDigest: "3".repeat(64),
    runtimeManifestDigest: "4".repeat(64),
    targetIdentity: identity,
    trustEvidence: {
      issuer: "https://token.actions.githubusercontent.com",
      repository: "saihoninbo/planloop",
      repositoryId: "1302331945",
      repositoryOwnerId: "240328136",
      ref: "refs/heads/main",
      workflowRef: "saihoninbo/planloop/.github/workflows/record-deployment-custody.yml@refs/heads/main",
      environment: "planloop-deployment-custody-production",
      audience: "planloop.deployment-custody.native_mcp:run:101:attempt:1:deployment:3001:status:4001",
      runId: "101",
      runAttempt: "1",
      statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
      targetServiceId: identity.serviceId,
      targetEnvironmentId: identity.environmentId,
      githubDeploymentId: "3001",
      githubDeploymentStatusId: "4001",
    },
  }, new Date(NOW).toISOString());
  return {
    runtimeDeploymentIdentity: null,
    deploymentTargetBindings: DEPLOYMENT_TARGET_BINDINGS,
    deploymentCustodyOrganizationId: ORGANIZATION_ID,
    approvedDeploymentIdentity: {
      approve: async () => { throw new Error("the service test must not create deployment approvals"); },
      read: async () => null,
    },
    deploymentCustody: {
      record: async () => { throw new Error("the service test must not write deployment custody"); },
      read: async () => null,
      readLatestTarget: async ({ target }: { target: "CLOUD" | "NATIVE_MCP" }) => target === "NATIVE_MCP"
        ? custody
        : null,
    },
    resolveCurrentDeploymentIdentity: async ({ binding }: { binding: { target: string } }) => binding.target === "NATIVE_MCP" ? identity : null,
  };
}

function evidence(identity: DeploymentIdentityV1): CapabilityRuntimeEvidenceReadbackV1 {
  const identityDigest = deploymentIdentityV1Digest(identity);
  return {
    contractVersion: 1,
    source: "CLOUD_AUTHORITATIVE",
    executionAuthority: false,
    capabilityId: "LOCAL_REPO_READONLY",
    runtimeId: "planloop-mcp",
    readAt: "2026-10-20T23:00:00.000Z",
    validUntil: "2026-10-22T00:00:00.000Z",
    integration: { sourceCommit: SOURCE_COMMIT, integrationDigest: INTEGRATION_DIGEST },
    deployment: {
      status: "PROVEN",
      target: "NATIVE_MCP",
      deploymentId: identity.deploymentId,
      sourceCommit: identity.commitSha,
      sourceTree: identity.sourceTree!,
      identityDigest,
      approvedIdentityDigest: identityDigest,
      artifactDigest: ARTIFACT_DIGEST,
    },
    verification: {
      status: "PASS",
      sourceCommit: SOURCE_COMMIT,
      integrationDigest: INTEGRATION_DIGEST,
      deploymentIdentityDigest: identityDigest,
      artifactDigest: ARTIFACT_DIGEST,
      verifierId: "planloop-mcp-contract-verifier",
      verifierVersion: "1.0.0",
      policyDigest: POLICY_DIGEST,
      reportDigest: REPORT_DIGEST,
      verifiedAt: "2026-10-20T23:00:00.000Z",
    },
  };
}

function createFakePrisma(): { prisma: PrismaClient; auditEvents: unknown[] } {
  const capabilities = new Map<string, any>();
  const runtimeEvidence: any[] = [];
  const auditEvents: unknown[] = [];
  let nextId = 0;

  const platformCapability = {
    findMany: async () => [...capabilities.values()].map(row => ({
      ...row,
      runtimeEvidence: runtimeEvidence.filter(item => item.capabilityId === row.capabilityId),
    })),
    findUnique: async (args: any) => {
      const row = capabilities.get(args.where.capabilityId);
      return row ? {
        ...row,
        ...(args.include?.runtimeEvidence ? {
          runtimeEvidence: runtimeEvidence.filter(item => item.capabilityId === row.capabilityId),
        } : {}),
      } : null;
    },
    create: async ({ data }: any) => {
      const row = { id: `capability-${++nextId}`, ...data, publication: data.publication === Prisma.DbNull ? null : data.publication };
      capabilities.set(row.capabilityId, row);
      return row;
    },
    update: async ({ where, data }: any) => {
      const current = [...capabilities.values()].find(row => row.id === where.id);
      if (!current) throw new Error("fake capability row missing");
      const row = { ...current, ...data };
      capabilities.set(row.capabilityId, row);
      return row;
    },
  };
  const platformCapabilityRuntimeEvidenceDelegate = {
    create: async ({ data }: any) => {
      const row = { id: `evidence-${++nextId}`, ...data };
      runtimeEvidence.push(row);
      return row;
    },
    findUnique: async ({ where }: any) => runtimeEvidence.find(item =>
      item.capabilityId === where.capabilityId_runtimeId_recordDigest.capabilityId
      && item.runtimeId === where.capabilityId_runtimeId_recordDigest.runtimeId
      && item.recordDigest === where.capabilityId_runtimeId_recordDigest.recordDigest,
    ) ?? null,
  };
  const platformCapabilityAuditEvent = {
    create: async ({ data }: any) => {
      auditEvents.push(data);
      return data;
    },
  };
  const client: any = {
    platformCapability,
    platformCapabilityRuntimeEvidence: platformCapabilityRuntimeEvidenceDelegate,
    platformCapabilityAuditEvent,
    $queryRaw: async () => [],
  };
  client.$transaction = async (work: (transaction: unknown) => Promise<unknown>) => work(client);
  return { prisma: client as PrismaClient, auditEvents };
}

function persistEvidenceForServiceTest(lifecycle: PlatformCapabilityLifecycleService, value: unknown) {
  return (lifecycle as any).recordRuntimeEvidenceFromTrustedVerifier(value);
}

describe("PlatformCapabilityLifecycleService", () => {
  it("rebuilds the accepted escrow review digest from current candidate evidence", () => {
    const input = {
      job: {
        organizationId: "22222222-2222-4222-8222-222222222222",
        workspaceId: "33333333-3333-4333-8333-333333333333",
        goalId: "66666666-6666-4666-8666-666666666666",
        goalVersionId: "77777777-7777-4777-8777-777777777777",
        repositoryBindingId: "88888888-8888-4888-8888-888888888888",
        repositoryId: "99999999-9999-4999-8999-999999999999",
        targetDeviceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        id: "44444444-4444-4444-8444-444444444444",
        executionRunId: "55555555-5555-4555-8555-555555555555",
      },
      acceptance: {
        terminalProofDigest: "a".repeat(64),
        reviewedCustodyRevision: 2,
        reviewedBaselineCommit: SOURCE_COMMIT,
        reviewedDiffSha256: "b".repeat(64),
        reviewedChangedPathsDigest: "c".repeat(64),
      },
      candidateContentDigest: "d".repeat(64),
      evidenceRows: [{
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        evidenceClass: "INDEPENDENT_VERIFIER",
        payloadDigest: "f".repeat(64),
        observedAt: new Date("2026-10-20T23:00:00.000Z"),
        freshnessExpiresAt: new Date("2026-10-22T00:00:00.000Z"),
      }],
    };
    const expectedDigest = acceptedCandidateReviewEvidenceSetDigestV1(input);

    expect(expectedDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(acceptedCandidateReviewEvidenceSetDigestV1(input)).toBe(expectedDigest);
    expect(acceptedCandidateReviewEvidenceSetDigestV1({
      ...input,
      evidenceRows: [{ ...input.evidenceRows[0], payloadDigest: "9".repeat(64) }],
    })).not.toBe(expectedDigest);
  });

  it("rebuilds the accepted-candidate verifier digest from current persisted verifier fields", () => {
    const input = {
      job: {
        organizationId: "22222222-2222-4222-8222-222222222222",
        workspaceId: "33333333-3333-4333-8333-333333333333",
        goalId: "66666666-6666-4666-8666-666666666666",
        goalVersionId: "77777777-7777-4777-8777-777777777777",
        repositoryBindingId: "88888888-8888-4888-8888-888888888888",
        repositoryId: "99999999-9999-4999-8999-999999999999",
        targetDeviceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        id: "44444444-4444-4444-8444-444444444444",
        executionRunId: "55555555-5555-4555-8555-555555555555",
      },
      acceptance: {
        terminalProofDigest: "a".repeat(64),
        evidenceDigest: "b".repeat(64),
      },
      verification: {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        claim: {
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          epistemicState: "SUPPORTED",
          classificationReason: "NONE",
          applicability: "APPLICABLE",
        },
        epistemicState: "SUPPORTED",
        classificationReason: "NONE",
        independent: true,
        complete: true,
        fresh: true,
        verifierId: "independent-verifier",
        verifierVersion: "1.0.0",
        evaluatedAt: new Date("2026-10-20T23:00:00.000Z"),
        evidenceItemIds: ["dddddddd-dddd-4ddd-8ddd-dddddddddddd"],
      },
      candidateContentDigest: "e".repeat(64),
    };
    const expectedDigest = acceptedCandidateVerifierEvidenceDigestV1(input);
    expect(expectedDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(matchesAcceptedCandidateVerifierEvidenceDigestV1({ ...input, expectedDigest })).toBe(true);
    expect(matchesAcceptedCandidateVerifierEvidenceDigestV1({
      ...input,
      verification: { ...input.verification, verifierVersion: "2.0.0" },
      expectedDigest,
    })).toBe(false);
  });

  it("keeps a verified publication selectable and withdraws selection when evidence expires", async () => {
    const { prisma, auditEvents } = createFakePrisma();
    const currentIdentity = deploymentIdentity();
    const lifecycle = new PlatformCapabilityLifecycleService(prisma, trustedRuntimeEvidenceSources(currentIdentity));
    const candidate = await lifecycle.upsertCandidate({
      actorUserId: ACTOR_USER_ID,
      expectedRevision: 0,
      draft: {
        capabilityId: "LOCAL_REPO_READONLY",
        parentCapabilityId: null,
        categoryId: "engineering",
        displayName: "Repository read access",
        summary: "Read repository files and metadata.",
        supportedRuntimeIds: ["planloop-mcp"],
        integrations: [{
          runtimeId: "planloop-mcp",
          sourceCommit: SOURCE_COMMIT,
          integrationDigest: INTEGRATION_DIGEST,
        }],
      },
    });
    expect(candidate.status).toBe("INTEGRATION_IN_PROGRESS");
    expect(await lifecycle.isSelectable(candidate.capabilityId, NOW)).toBe(false);

    await persistEvidenceForServiceTest(lifecycle, evidence(currentIdentity));
    const publication = await lifecycle.publish({
      capabilityId: candidate.capabilityId,
      expectedRevision: candidate.revision,
      actorUserId: ACTOR_USER_ID,
      now: NOW,
    });

    expect(publication.capability?.status).toBe("PUBLISHED");
    expect(publication.capability?.publication?.sourceRevision).toBe(candidate.revision);
    expect(await lifecycle.isSelectable(candidate.capabilityId, NOW)).toBe(true);
    expect(await lifecycle.isSelectable(candidate.capabilityId, Date.parse("2026-10-23T00:00:00.000Z"))).toBe(false);
    expect(auditEvents).toHaveLength(2);
  });

  it("rejects evidence that is not bound to the current integration declaration", async () => {
    const { prisma } = createFakePrisma();
    const lifecycle = new PlatformCapabilityLifecycleService(prisma);
    await lifecycle.upsertCandidate({
      actorUserId: ACTOR_USER_ID,
      expectedRevision: 0,
      draft: {
        capabilityId: "LOCAL_REPO_READONLY",
        parentCapabilityId: null,
        categoryId: "engineering",
        displayName: "Repository read access",
        summary: "Read repository files and metadata.",
        supportedRuntimeIds: ["planloop-mcp"],
        integrations: [{
          runtimeId: "planloop-mcp",
          sourceCommit: SOURCE_COMMIT,
          integrationDigest: INTEGRATION_DIGEST,
        }],
      },
    });

    await expect(persistEvidenceForServiceTest(lifecycle, {
      ...evidence(deploymentIdentity()),
      integration: { sourceCommit: SOURCE_COMMIT, integrationDigest: "9".repeat(64) },
    })).rejects.toMatchObject({ code: "CAPABILITY_EVIDENCE_INTEGRATION_MISMATCH" });
  });

  it("does not create evidence when the trusted deployment and verifier sources are absent", async () => {
    const { prisma } = createFakePrisma();
    const lifecycle = new PlatformCapabilityLifecycleService(prisma);

    await expect(lifecycle.refreshRuntimeEvidenceFromTrustedSources({
      organizationId: "22222222-2222-4222-8222-222222222222",
      workspaceId: "33333333-3333-4333-8333-333333333333",
      capabilityId: "LOCAL_REPO_READONLY",
      jobId: "44444444-4444-4444-8444-444444444444",
      executionRunId: "55555555-5555-4555-8555-555555555555",
      now: NOW,
    })).rejects.toMatchObject({ code: "CAPABILITY_EVIDENCE_SOURCE_NOT_CONFIGURED" });
  });

});
