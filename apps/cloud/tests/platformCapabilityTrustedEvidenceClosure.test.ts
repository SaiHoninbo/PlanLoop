import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  candidateContentIdentityV1DigestFromManifest,
  canonicalContractBytes,
  computePayloadDigest,
  computeWriterLeaseDigest,
  createApprovedDeploymentIdentityV1,
  createDeploymentCustodyRecord,
  createDeploymentIdentityV1,
  createDeploymentTargetBindingsV1,
  createRuntimeDeploymentIdentityV1,
  sha256Hex,
} from "@planloop/shared-contracts";
import { composeAcceptedCandidateEscrowAuthority } from "../src/acceptedCandidateEscrowAuthorityService.js";
import { composeExternalDurableEscrowAdmission } from "../src/externalDurableEscrowAdmissionService.js";
import { canonicalEngineeringExecutionPmAcceptanceDecisionV2Bytes } from "../src/engineeringExecutionPmAcceptanceService.js";
import { PlatformCapabilityLifecycleService } from "../src/platformCapabilityLifecycleService.js";
import { InMemoryWriterLeaseCustodyStore, recordWriterLeaseTerminal } from "../src/writerLeaseRecoveryService.js";

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID = "33333333-3333-4333-8333-333333333333";
const GOAL_ID = "66666666-6666-4666-8666-666666666666";
const GOAL_VERSION_ID = "77777777-7777-4777-8777-777777777777";
const REPOSITORY_BINDING_ID = "88888888-8888-4888-8888-888888888888";
const REPOSITORY_ID = "99999999-9999-4999-8999-999999999999";
const DEVICE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JOB_ID = "44444444-4444-4444-8444-444444444444";
const EXECUTION_RUN_ID = "55555555-5555-4555-8555-555555555555";
const ACCEPTANCE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ACTOR_USER_ID = "11111111-1111-4111-8111-111111111111";
const VERIFICATION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const EVIDENCE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const LEASE_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const DEPLOYMENT_TARGET_BINDINGS = createDeploymentTargetBindingsV1({
  CLOUD: {
    target: "CLOUD", providerId: "RAILWAY", projectId: "10000000-0000-4000-8000-000000000001",
    projectName: "PlanLoop Production", environmentId: "10000000-0000-4000-8000-000000000002",
    environmentName: "production", serviceId: "10000000-0000-4000-8000-000000000003",
    serviceName: "planloop-cloud", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
  NATIVE_MCP: {
    target: "NATIVE_MCP", providerId: "RAILWAY", projectId: "10000000-0000-4000-8000-000000000001",
    projectName: "PlanLoop Production", environmentId: "10000000-0000-4000-8000-000000000002",
    environmentName: "production", serviceId: "10000000-0000-4000-8000-000000000004",
    serviceName: "planloop-cloud-native-mcp", repository: "SaiHoninbo/PlanLoop", branch: "main",
  },
});
const TERMINAL_PROOF_DIGEST = "9".repeat(64);
const SOURCE_COMMIT = "a".repeat(40);
const NOW = new Date("2026-10-21T00:00:00.000Z");
const CHANGED_PATHS = ["apps/cloud/src/platformCapabilityLifecycleService.ts"];
const FILE_BYTES = new TextEncoder().encode("verified capability source\n");
const FILES = [{
  path: CHANGED_PATHS[0]!,
  byteLength: FILE_BYTES.byteLength,
  sha256: sha256Hex(FILE_BYTES),
}];
const CHANGED_PATHS_DIGEST = computePayloadDigest({ changedPaths: CHANGED_PATHS });
const PATCH_DIGEST = sha256Hex(new TextEncoder().encode("accepted deployment patch"));
const CANDIDATE_DIGEST = candidateContentIdentityV1DigestFromManifest({
  baselineCommit: SOURCE_COMMIT,
  binaryPatchSha256: PATCH_DIGEST,
  files: FILES,
});

function createTrustedEvidencePrisma() {
  const evidenceRows = [{
    id: EVIDENCE_ID,
    evidenceClass: "INDEPENDENT_VERIFIER",
    payloadDigest: "f".repeat(64),
    observedAt: new Date(NOW.getTime() - 60_000),
    freshnessExpiresAt: new Date(NOW.getTime() + 60 * 60_000),
    scope: {
      goalId: GOAL_ID,
      goalVersionId: GOAL_VERSION_ID,
      repositoryBindingId: REPOSITORY_BINDING_ID,
      executionRunId: EXECUTION_RUN_ID,
      engineeringExecutionJobId: JOB_ID,
      terminalProofDigest: TERMINAL_PROOF_DIGEST,
      candidateContentDigest: CANDIDATE_DIGEST,
      custodyRevision: 2,
      baselineCommit: SOURCE_COMMIT,
      diffSha256: PATCH_DIGEST,
      changedPathsDigest: CHANGED_PATHS_DIGEST,
    },
  }];
  const evidenceDigest = createHash("sha256").update(canonicalContractBytes(
    "ENGINEERING_EXECUTION_PM_ACCEPTANCE_EVIDENCE_V1",
    [[EVIDENCE_ID, `${evidenceRows[0]!.evidenceClass}:${evidenceRows[0]!.payloadDigest}:${evidenceRows[0]!.observedAt.toISOString()}:${evidenceRows[0]!.freshnessExpiresAt.toISOString()}`]],
  )).digest("hex");
  const job = {
    id: JOB_ID,
    organizationId: ORGANIZATION_ID,
    workspaceId: WORKSPACE_ID,
    goalId: GOAL_ID,
    goalVersionId: GOAL_VERSION_ID,
    repositoryBindingId: REPOSITORY_BINDING_ID,
    repositoryId: REPOSITORY_ID,
    targetDeviceId: DEVICE_ID,
    executionRunId: EXECUTION_RUN_ID,
    writerLeaseId: LEASE_ID,
    status: "COMPLETED",
    terminalResult: {
      jobId: JOB_ID,
      executionRunId: EXECUTION_RUN_ID,
      deviceId: DEVICE_ID,
      repositoryBindingId: REPOSITORY_BINDING_ID,
      terminalProofDigest: TERMINAL_PROOF_DIGEST,
      status: "COMPLETED",
      candidateContentDigest: CANDIDATE_DIGEST,
      changedPathsDigest: CHANGED_PATHS_DIGEST,
    },
  };
  const verification = {
    id: VERIFICATION_ID,
    organizationId: ORGANIZATION_ID,
    workspaceId: WORKSPACE_ID,
    goalId: GOAL_ID,
    claimId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    epistemicState: "SUPPORTED",
    classificationReason: "NONE",
    independent: true,
    complete: true,
    fresh: true,
    verifierId: "planloop.independent-verifier",
    verifierVersion: "1.0.0",
    evaluatedAt: new Date(NOW.getTime() - 60_000),
    obligationIds: ["capability.runtime.available"],
    evidenceItemIds: [EVIDENCE_ID],
    claim: {
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      goalId: GOAL_ID,
      epistemicState: "SUPPORTED",
      classificationReason: "NONE",
      applicability: "APPLICABLE",
    },
  };
  const acceptance: Record<string, any> = {
    id: ACCEPTANCE_ID,
    organizationId: ORGANIZATION_ID,
    workspaceId: WORKSPACE_ID,
    goalId: GOAL_ID,
    goalVersionId: GOAL_VERSION_ID,
    repositoryBindingId: REPOSITORY_BINDING_ID,
    repositoryId: REPOSITORY_ID,
    deviceId: DEVICE_ID,
    jobId: JOB_ID,
    executionRunId: EXECUTION_RUN_ID,
    terminalProofDigest: TERMINAL_PROOF_DIGEST,
    reviewedCandidateSchemaVersion: 2,
    reviewedCustodyRevision: 2,
    reviewedBaselineCommit: SOURCE_COMMIT,
    reviewedEscrowDigest: null,
    reviewedCandidateContentDigest: CANDIDATE_DIGEST,
    reviewedDiffSha256: PATCH_DIGEST,
    reviewedChangedPathsDigest: CHANGED_PATHS_DIGEST,
    decision: "ACCEPTED",
    acceptedClaimCeiling: "EXECUTION_EVIDENCE",
    verificationId: VERIFICATION_ID,
    verifierId: verification.verifierId,
    verifierVersion: verification.verifierVersion,
    evidenceItemIds: [EVIDENCE_ID],
    evidenceDigest,
    actorUserId: ACTOR_USER_ID,
    requestDigest: "1".repeat(64),
    decisionDigest: "0".repeat(64),
    decidedAt: NOW,
  };
  acceptance.decisionDigest = createHash("sha256").update(canonicalEngineeringExecutionPmAcceptanceDecisionV2Bytes({
    acceptanceId: ACCEPTANCE_ID,
    jobId: JOB_ID,
    executionRunId: EXECUTION_RUN_ID,
    terminalProofDigest: TERMINAL_PROOF_DIGEST,
    decision: acceptance.decision,
    reviewedCustodyRevision: acceptance.reviewedCustodyRevision,
    reviewedBaselineCommit: SOURCE_COMMIT,
    reviewedCandidateContentDigest: CANDIDATE_DIGEST,
    reviewedDiffSha256: PATCH_DIGEST,
    reviewedChangedPathsDigest: CHANGED_PATHS_DIGEST,
    acceptedClaimCeiling: acceptance.acceptedClaimCeiling,
    verificationId: VERIFICATION_ID,
    evidenceDigest,
    actorUserId: ACTOR_USER_ID,
    decidedAt: NOW.toISOString(),
  })).digest("hex");

  let acceptedAuthority: Record<string, any> | null = null;
  let externalAdmission: Record<string, any> | null = null;
  const capabilities = new Map<string, any>();
  const runtimeEvidence: any[] = [];
  const auditEvents: unknown[] = [];
  let nextId = 0;
  const client: any = {
    $queryRaw: async () => [],
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(client),
    engineeringExecutionJob: {
      findUnique: async () => job,
      findFirst: async () => job,
    },
    engineeringExecutionPmAcceptance: {
      findFirst: async () => acceptance,
      findUnique: async () => ({
        ...acceptance,
        auditEvent: {
          action: "ENGINEERING_EXECUTION_PM_DECISION_RECORDED",
          metadata: { decisionDigest: acceptance.decisionDigest, evidenceDigest },
        },
        verification,
        goalVersion: {
          contractSchemaVersion: 2,
          contractDigest: "2".repeat(64),
          contractPayload: {
            objective: "verify the capability runtime",
            acceptanceClaims: [{
              claimId: "capability.runtime.claim",
              proposition: "the selected capability runtime passed its independent verification",
              scope: { kind: "CANDIDATE_INTEGRITY_V1" },
              required: true,
              criticality: "REQUIRED",
              applicability: "APPLICABLE",
            }],
            proofObligations: [{
              obligationId: "capability.runtime.available",
              claimId: "capability.runtime.claim",
              acceptableEvidenceClasses: ["TEST"],
              freshnessRequirement: { required: true },
              independenceRequirement: { required: true },
              completenessRequirement: { required: true },
            }],
            constraints: [],
            nonGoals: [],
            stopConditions: [],
            verificationPolicy: {
              executableVerifierBindingsV1: {
                schemaVersion: 1,
                bindings: [{
                  obligationId: "capability.runtime.available",
                  verification: {
                    verifierId: "planloop.independent-verifier",
                    verifierVersion: "1.0.0",
                    verifierPolicyVersion: "capability-lifecycle-v1",
                    typedParameters: {},
                    expectedResult: { status: "PASS" },
                    freeFormCommand: false,
                  },
                }],
              },
            },
          },
        },
        job,
      }),
    },
    verification: { findUnique: async () => verification },
    evidenceItem: { findMany: async () => evidenceRows },
    acceptedCandidateEscrowAuthority: {
      findFirst: async () => acceptedAuthority,
      create: async ({ data }: { data: Record<string, any> }) => {
        acceptedAuthority = { ...data };
        return acceptedAuthority;
      },
    },
    externalDurableEscrowAdmission: {
      findFirst: async () => externalAdmission,
      create: async ({ data }: { data: Record<string, any> }) => {
        externalAdmission = { ...data };
        return externalAdmission;
      },
    },
    auditEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        auditEvents.push(data);
        return data;
      },
    },
    platformCapability: {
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
        const row = {
          ...current,
          ...data,
          ...(data.publication === Prisma.DbNull ? { publication: null } : {}),
        };
        capabilities.set(row.capabilityId, row);
        return row;
      },
    },
    platformCapabilityRuntimeEvidence: {
      create: async ({ data }: any) => {
        const row = { id: `runtime-evidence-${++nextId}`, ...data };
        runtimeEvidence.push(row);
        return row;
      },
      findUnique: async ({ where }: any) => runtimeEvidence.find(item =>
        item.capabilityId === where.capabilityId_runtimeId_recordDigest.capabilityId
        && item.runtimeId === where.capabilityId_runtimeId_recordDigest.runtimeId
        && item.recordDigest === where.capabilityId_runtimeId_recordDigest.recordDigest,
      ) ?? null,
    },
    platformCapabilityAuditEvent: {
      create: async ({ data }: any) => {
        auditEvents.push(data);
        return data;
      },
    },
  };
  const writerLeaseCustody = new InMemoryWriterLeaseCustodyStore();
  const lease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: LEASE_ID,
    ownerId: ACTOR_USER_ID,
    repositoryBindingId: REPOSITORY_BINDING_ID,
    executionRunId: EXECUTION_RUN_ID,
    scopeDigest: "3".repeat(64),
    expectedHead: SOURCE_COMMIT,
    allowedRelativePaths: CHANGED_PATHS,
    issuedAt: "2026-10-20T23:00:00.000Z",
    expiresAt: "2099-10-21T01:00:00.000Z",
    renewBy: "2099-10-21T00:50:00.000Z",
    epoch: 1,
    fencingToken: 1,
  };
  writerLeaseCustody.seedLease({ organizationId: ORGANIZATION_ID, workspaceId: WORKSPACE_ID, lease });

  return {
    prisma: client as PrismaClient,
    writerLeaseCustody,
    job,
    acceptance,
    verification,
    evidenceRows,
    runtimeEvidence,
    auditEvents,
    getAcceptedAuthority: () => acceptedAuthority,
    getExternalAdmission: () => externalAdmission,
  };
}

function externalEvidence(expected: any, observedAt: Date) {
  const objectBytesSha256 = sha256Hex(new TextEncoder().encode("independently read immutable object bytes"));
  const objectIdentityDigest = "4".repeat(64);
  const objectVersion = "capability-candidate-v1";
  const files = expected.candidate.files.map((file: any) => ({ ...file }));
  return {
    schemaVersion: 1,
    purpose: "EXTERNAL_DURABLE_ESCROW_ADMISSION",
    scope: { ...expected.scope },
    candidate: { ...expected.candidate, files },
    object: {
      providerId: "test-immutable-store",
      providerAccountScopeDigest: "5".repeat(64),
      objectIdentityDigest,
      objectVersion,
      objectBytesSha256,
    },
    writeAcknowledgement: {
      receiptDigest: "6".repeat(64),
      objectIdentityDigest,
      objectVersion,
      objectBytesSha256,
      acknowledgedAt: new Date(observedAt.getTime() - 20_000).toISOString(),
    },
    independentReadback: {
      readbackDigest: "7".repeat(64),
      objectIdentityDigest,
      objectVersion,
      objectBytesSha256,
      manifestDigest: expected.candidate.acceptedEscrowDigest,
      candidateContentDigest: expected.candidate.candidateContentDigest,
      acceptedDiffSha256: expected.candidate.acceptedDiffSha256,
      changedPathsDigest: expected.candidate.changedPathsDigest,
      files,
      observedAt: new Date(observedAt.getTime() - 10_000).toISOString(),
    },
    durabilityProvenance: {
      authorityId: "test.immutable-retention.v1",
      evidenceDigest: "8".repeat(64),
      immutabilityMode: "VERSIONED_IMMUTABLE",
      retainUntil: "2027-10-21T00:00:00.000Z",
    },
  };
}

describe("trusted capability runtime evidence closure", () => {
  it("composes production-bound sources through independent escrow readback, owner publication, and selection", async () => {
    const fixture = createTrustedEvidencePrisma();
    const issuedLease = {
      contractVersion: 1 as const,
      messageType: "writer.lease" as const,
      leaseId: LEASE_ID,
      ownerId: ACTOR_USER_ID,
      repositoryBindingId: REPOSITORY_BINDING_ID,
      executionRunId: EXECUTION_RUN_ID,
      scopeDigest: "3".repeat(64),
      expectedHead: SOURCE_COMMIT,
      allowedRelativePaths: CHANGED_PATHS,
      issuedAt: "2026-10-20T23:00:00.000Z",
      expiresAt: "2099-10-21T01:00:00.000Z",
      renewBy: "2099-10-21T00:50:00.000Z",
      epoch: 1,
      fencingToken: 1,
    };
    fixture.writerLeaseCustody.seedLease({ organizationId: ORGANIZATION_ID, workspaceId: WORKSPACE_ID, lease: issuedLease });
    await recordWriterLeaseTerminal(fixture.writerLeaseCustody, {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      repositoryBindingId: REPOSITORY_BINDING_ID,
      leaseId: LEASE_ID,
      expectedEpoch: 1,
      expectedFencingToken: 1,
      expectedLeaseDigest: computeWriterLeaseDigest(issuedLease),
      terminalProofDigest: TERMINAL_PROOF_DIGEST,
      canonicalHead: SOURCE_COMMIT,
      changedPathsDigest: CHANGED_PATHS_DIGEST,
      executionStatus: "completed",
      testSummary: null,
      buildSummary: null,
      candidateContentDigest: CANDIDATE_DIGEST,
      occurredAt: NOW.toISOString(),
      terminalAt: NOW.toISOString(),
      now: NOW.getTime(),
    });

    const acceptedAuthority = await composeAcceptedCandidateEscrowAuthority(
      fixture.prisma,
      fixture.writerLeaseCustody,
      {
        organizationId: ORGANIZATION_ID,
        workspaceId: WORKSPACE_ID,
        jobId: JOB_ID,
        executionRunId: EXECUTION_RUN_ID,
        terminalProofDigest: TERMINAL_PROOF_DIGEST,
        changedPaths: CHANGED_PATHS,
        files: FILES,
        idempotencyKey: "capability-accepted-candidate-v1",
        actorUserId: ACTOR_USER_ID,
        now: NOW,
      },
    );
    expect(acceptedAuthority.durableEscrowProven).toBe(false);

    await composeExternalDurableEscrowAdmission(
      fixture.prisma,
      fixture.writerLeaseCustody,
      {
        verifyIndependentReadback: async ({ expected, now }) => ({
          evidence: externalEvidence(expected, now),
          objectByteLength: 512,
          recomputedCandidateContentDigest: expected.candidate.candidateContentDigest,
        }),
      },
      {
        organizationId: ORGANIZATION_ID,
        workspaceId: WORKSPACE_ID,
        jobId: JOB_ID,
        executionRunId: EXECUTION_RUN_ID,
        evidence: { opaqueProviderReceipt: "accepted-by-independent-provider-verifier" },
        idempotencyKey: "capability-external-admission-v1",
        actorUserId: ACTOR_USER_ID,
        now: NOW,
      },
    );
    expect(fixture.getExternalAdmission()?.durableEscrowProven).toBe(true);

    const deploymentIdentity = createDeploymentIdentityV1({
      ...DEPLOYMENT_TARGET_BINDINGS.CLOUD,
      deploymentId: "10000000-0000-4000-8000-000000000005",
      commitSha: SOURCE_COMMIT,
      sourceTree: "e".repeat(64),
    }, DEPLOYMENT_TARGET_BINDINGS.CLOUD);
    const runtimeIdentity = createRuntimeDeploymentIdentityV1("CLOUD", deploymentIdentity, DEPLOYMENT_TARGET_BINDINGS.CLOUD);
    const custody = createDeploymentCustodyRecord(ORGANIZATION_ID, {
      deploymentId: runtimeIdentity.identity!.deploymentId,
      environment: "production",
      service: "planloop-cloud",
      sourceCommit: SOURCE_COMMIT,
      sourceTree: deploymentIdentity.sourceTree!,
      sourceDiffDigest: PATCH_DIGEST,
      buildContextDigest: "b".repeat(64),
      imageDigest: "c".repeat(64),
      runtimeManifestDigest: CANDIDATE_DIGEST,
      targetIdentity: deploymentIdentity,
      trustEvidence: {
        issuer: "https://token.actions.githubusercontent.com",
        repository: "saihoninbo/planloop",
        repositoryId: "1302331945",
        repositoryOwnerId: "240328136",
        ref: "refs/heads/main",
        workflowRef: "saihoninbo/planloop/.github/workflows/record-deployment-custody.yml@refs/heads/main",
        environment: "planloop-deployment-custody-production",
        audience: "planloop.deployment-custody.cloud:run:101:attempt:1:deployment:3001:status:4001",
        runId: "101",
        runAttempt: "1",
        statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
        targetServiceId: deploymentIdentity.serviceId,
        targetEnvironmentId: deploymentIdentity.environmentId,
        githubDeploymentId: "3001",
        githubDeploymentStatusId: "4001",
      },
    }, NOW.toISOString());
    const approved = createApprovedDeploymentIdentityV1({
      approvalId: "10000000-0000-4000-8000-000000000006",
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      approvedByUserId: ACTOR_USER_ID,
      approvedAt: NOW.toISOString(),
      target: "CLOUD",
      identity: deploymentIdentity,
      sourceCustodyRecordDigest: custody.recordDigest,
    });
    const lifecycle = new PlatformCapabilityLifecycleService(fixture.prisma, {
      runtimeDeploymentIdentity: runtimeIdentity,
      deploymentTargetBindings: DEPLOYMENT_TARGET_BINDINGS,
      deploymentCustodyOrganizationId: ORGANIZATION_ID,
      resolveCurrentDeploymentIdentity: async ({ binding }) => binding.target === "CLOUD" ? deploymentIdentity : null,
      approvedDeploymentIdentity: {
        approve: async () => { throw new Error("the refresh path must not create deployment approval"); },
        read: async (_organizationId, _workspaceId, target) => target === "CLOUD" ? approved : null,
      },
      deploymentCustody: {
        record: async () => { throw new Error("the refresh path must not write deployment custody"); },
        read: async query => query.deploymentId === deploymentIdentity.deploymentId ? custody : null,
        readLatestTarget: async query => query.target === "CLOUD" ? custody : null,
      },
    });
    const candidate = await lifecycle.upsertCandidate({
      actorUserId: ACTOR_USER_ID,
      expectedRevision: 0,
      draft: {
        capabilityId: "CLOUD_SYNC",
        parentCapabilityId: null,
        categoryId: "cloud",
        displayName: "Cloud synchronization",
        summary: "Synchronize authorized workspace projects.",
        supportedRuntimeIds: ["planloop-cloud"],
        integrations: [{
          runtimeId: "planloop-cloud",
          sourceCommit: SOURCE_COMMIT,
          integrationDigest: CANDIDATE_DIGEST,
        }],
      },
    });
    const evidence = await lifecycle.refreshRuntimeEvidenceFromTrustedSources({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: candidate.capabilityId,
      jobId: JOB_ID,
      executionRunId: EXECUTION_RUN_ID,
      now: NOW.getTime(),
    });

    expect(evidence).toMatchObject({ capabilityId: "CLOUD_SYNC", runtimeId: "planloop-cloud" });
    expect(fixture.runtimeEvidence).toHaveLength(1);
    expect(fixture.runtimeEvidence[0]!.readback).toMatchObject({
      source: "CLOUD_AUTHORITATIVE",
      executionAuthority: false,
      deployment: { status: "PROVEN", identityDigest: runtimeIdentity.identityDigest },
      verification: {
        status: "PASS",
        verifierId: fixture.verification.verifierId,
        reportDigest: acceptedAuthority.verifierEvidenceDigest,
      },
    });

    const publication = await lifecycle.publish({
      capabilityId: "CLOUD_SYNC",
      expectedRevision: candidate.revision,
      actorUserId: ACTOR_USER_ID,
      now: NOW.getTime(),
    });
    expect(publication.capability?.status).toBe("PUBLISHED");
    expect(await lifecycle.isSelectable("CLOUD_SYNC", NOW.getTime())).toBe(true);
    const productionLifecycle = new PlatformCapabilityLifecycleService(fixture.prisma);
    expect(await productionLifecycle.isSelectable("CLOUD_SYNC", NOW.getTime())).toBe(false);
    const withdrawal = await lifecycle.withdraw({
      capabilityId: "CLOUD_SYNC",
      expectedRevision: publication.capability!.revision,
      actorUserId: ACTOR_USER_ID,
    });
    expect(withdrawal.status).toBe("WITHDRAWN");
    expect(await lifecycle.isSelectable("CLOUD_SYNC", NOW.getTime())).toBe(false);
    expect(fixture.auditEvents).toHaveLength(5);
  });
});
