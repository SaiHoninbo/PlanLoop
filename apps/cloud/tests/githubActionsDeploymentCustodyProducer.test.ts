import { afterEach, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { createDeploymentCustodyRecord, createRuntimeDeploymentIdentityV1 } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import {
  DeploymentCustodySourceTreeFailure,
  GitHubActionsDeploymentCustodyProducer,
  githubActionsDeploymentCustodyTrustFromEnvironment,
  GITHUB_ACTIONS_OIDC_ISSUER,
  type GitHubCommitTreeResolver,
} from "../src/githubActionsDeploymentCustodyProducer.js";
import { GitHubApiCommitTreeResolver } from "../src/githubCommitTreeResolver.js";
import { GitHubApiDeploymentStatusResolver, githubDeploymentStatusResolverFromEnvironment } from "../src/githubDeploymentStatusResolver.js";
import { PrismaDeploymentCustodyStore, type DeploymentCustodyStore, type RecordDeploymentCustodyInput } from "../src/deploymentCustodyService.js";
import { PLANLOOP_CLOUD_STAGING_BRANCH, PLANLOOP_CLOUD_STAGING_SERVICE_NAME } from "../src/runtimeDeploymentIdentity.js";

const trust = {
  audience: "https://cloud.planloop.ai/deployment-custody",
  repository: "SaiHoninbo/PlanLoop",
  ref: "refs/heads/main",
  workflowRef: "SaiHoninbo/PlanLoop/.github/workflows/deploy-cloud.yml@refs/heads/main",
  environment: "production" as const,
  organizationId: "123e4567-e89b-42d3-a456-426614174000",
  railwayProjectId: "223e4567-e89b-42d3-a456-426614174000",
  railwayEnvironmentId: "323e4567-e89b-42d3-a456-426614174000",
  railwayServiceId: "423e4567-e89b-42d3-a456-426614174000",
};

const runtimeIdentity = createRuntimeDeploymentIdentityV1({
  providerId: "RAILWAY",
  projectId: trust.railwayProjectId,
  projectName: "PlanLoop-Cloud",
  environmentId: trust.railwayEnvironmentId,
  environmentName: "production",
  serviceId: trust.railwayServiceId,
  serviceName: "planloop-cloud",
  deploymentId: "railway-deployment-id",
  commitSha: "0123456789abcdef0123456789abcdef01234567",
  branch: "main",
});

const stagingRef = `refs/heads/${PLANLOOP_CLOUD_STAGING_BRANCH}`;
const stagingTrust = {
  ...trust,
  audience: "planloop-deployment-custody-staging",
  ref: stagingRef,
  workflowRef: `SaiHoninbo/PlanLoop/.github/workflows/record-staging-deployment-custody.yml@${stagingRef}`,
  environment: "staging" as const,
};
const stagingRuntimeIdentity = createRuntimeDeploymentIdentityV1({
  providerId: "RAILWAY",
  projectId: stagingTrust.railwayProjectId,
  projectName: "PlanLoop-Cloud",
  environmentId: stagingTrust.railwayEnvironmentId,
  environmentName: "staging",
  serviceId: stagingTrust.railwayServiceId,
  serviceName: PLANLOOP_CLOUD_STAGING_SERVICE_NAME,
  deploymentId: "railway-staging-deployment-id",
  commitSha: "0123456789abcdef0123456789abcdef01234567",
  branch: PLANLOOP_CLOUD_STAGING_BRANCH,
});

const sourceCommit = "0123456789abcdef0123456789abcdef01234567";
const sourceTree = "fedcba9876543210fedcba9876543210fedcba98";
const deploymentEvidence = { deploymentId: "987654321", deploymentStatusId: "987654322" } as const;

async function signedToken(
  privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"],
  now: number,
  overrides: Record<string, unknown> = {},
  tokenTrust: {
    audience: string;
    repository: string;
    ref: string;
    workflowRef: string;
    environment: "production" | "staging";
  } = trust,
): Promise<string> {
  const unixNow = Math.floor(now / 1_000);
  return new SignJWT({
    repository: tokenTrust.repository,
    repository_id: "1302331945",
    repository_owner_id: "240328136",
    ref: tokenTrust.ref,
    workflow_ref: tokenTrust.workflowRef,
    environment: tokenTrust.environment,
    event_name: "deployment_status",
    sha: "0123456789abcdef0123456789abcdef01234567",
    run_id: "81234567",
    run_attempt: "2",
    jti: "github-actions-token-id",
    ...overrides,
  })
    .setProtectedHeader({ alg: "RS256", kid: "github-test-key" })
    .setIssuer(GITHUB_ACTIONS_OIDC_ISSUER)
    .setSubject(typeof overrides.sub === "string"
      ? overrides.sub
      : `repo:SaiHoninbo@240328136/PlanLoop@1302331945:environment:${tokenTrust.environment}`)
    .setAudience(tokenTrust.audience)
    .setIssuedAt(unixNow)
    .setExpirationTime(unixNow + 300)
    .sign(privateKey);
}

async function producerFixture() {
  const now = Date.now();
  const { publicKey, privateKey } = await generateKeyPair("RS256", { modulusLength: 2048 });
  const publicJwk = await exportJWK(publicKey) as JWK;
  publicJwk.kid = "github-test-key";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";
  const keyResolver = { resolve: vi.fn(async () => [publicJwk]) };
  const sourceTreeResolver: GitHubCommitTreeResolver = { resolve: vi.fn(async commitSha => ({ commitSha, treeSha: sourceTree })) };
  const deploymentStatusResolver = { verify: vi.fn(async () => undefined) };
  const records: RecordDeploymentCustodyInput[] = [];
  const custodyStore = {
    record: vi.fn(async (input: RecordDeploymentCustodyInput) => {
      records.push(input);
      return createDeploymentCustodyRecord(String(input.organizationId), input as never);
    }),
    read: vi.fn(async () => null),
  };
  const producer = new GitHubActionsDeploymentCustodyProducer({
    trust,
    keyResolver,
    sourceTreeResolver,
    deploymentStatusResolver,
    runtimeDeploymentIdentity: runtimeIdentity,
    custodyStore,
    now: () => now,
  });
  return { now, privateKey, keyResolver, sourceTreeResolver, deploymentStatusResolver, custodyStore, records, producer };
}

function prismaAuditEventFixture() {
  const rows: Array<Record<string, unknown>> = [];
  const auditEvent = {
    findMany: vi.fn(async (input: { where: Record<string, unknown> }) => rows.filter(row =>
      Object.entries(input.where).every(([key, value]) => row[key] === value),
    )),
    create: vi.fn(async (input: { data: Record<string, unknown> }) => {
      rows.push(input.data);
      return input.data;
    }),
  };
  const prisma = {
    auditEvent,
    $transaction: vi.fn(async (operation: (tx: { auditEvent: typeof auditEvent }) => Promise<unknown>) => operation({ auditEvent })),
  };
  return { prisma, rows };
}

describe("GitHub Actions deployment custody producer", () => {
  const apps: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map(app => app.close()));
  });

  it("records only GitHub OIDC commit plus the matching Railway runtime identity", async () => {
    const fixture = await producerFixture();
    const token = await signedToken(fixture.privateKey, fixture.now);

    const record = await fixture.producer.recordFromOidcToken(token, deploymentEvidence);

    expect(fixture.keyResolver.resolve).toHaveBeenCalledWith(
      "https://token.actions.githubusercontent.com/.well-known/jwks",
      "github-test-key",
    );
    expect(fixture.custodyStore.record).toHaveBeenCalledTimes(1);
    expect(record.organizationId).toBe(trust.organizationId);
    expect(record.deploymentId).toBe("railway-deployment-id");
    expect(record.environment).toBe("production");
    expect(record.service).toBe("planloop-cloud");
    expect(fixture.sourceTreeResolver.resolve).toHaveBeenCalledWith(sourceCommit);
    expect(fixture.deploymentStatusResolver.verify).toHaveBeenCalledWith({
      ...deploymentEvidence,
      sourceCommit,
      ref: trust.ref,
      environment: trust.environment,
    });
    expect(record.sourceCommit).toBe(sourceCommit);
    expect(record.sourceTree).toBe(sourceTree);
    expect(record.sourceDiffDigest).toBeNull();
    expect(record.buildContextDigest).toBeNull();
    expect(record.imageDigest).toBeNull();
    expect(record.runtimeManifestDigest).toBeNull();
    expect(record.classification).not.toBe("COMPLETE");
    expect(fixture.records[0]).not.toHaveProperty("recordedByUserId");
  });

  it("fails closed when GitHub cannot independently confirm the successful deployment status", async () => {
    const fixture = await producerFixture();
    const deploymentStatusResolver = { verify: vi.fn(async () => { throw { kind: "MISMATCH" }; }) };
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver: fixture.sourceTreeResolver,
      deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore: fixture.custodyStore as unknown as DeploymentCustodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_GITHUB_STATUS_MISMATCH",
      httpStatus: 409,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("fails closed when trusted GitHub deployment status readback is not configured", async () => {
    const fixture = await producerFixture();
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver: fixture.sourceTreeResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore: fixture.custodyStore as unknown as DeploymentCustodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_GITHUB_STATUS_UNPROVEN",
      httpStatus: 503,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("resolves the verified OIDC commit through GitHub API and reads its tree back from the Prisma custody store", async () => {
    const fixture = await producerFixture();
    const { prisma, rows } = prismaAuditEventFixture();
    const custodyStore = new PrismaDeploymentCustodyStore(prisma as never);
    const treeFetch = vi.fn(async () => new Response(JSON.stringify({
      sha: sourceCommit,
      tree: { sha: sourceTree },
    }), { status: 200 }));
    const sourceTreeResolver = new GitHubApiCommitTreeResolver("approved-read-token", treeFetch);
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    const written = await producer.recordFromOidcToken(token, deploymentEvidence);
    const readback = await custodyStore.read({
      organizationId: trust.organizationId,
      deploymentId: "railway-deployment-id",
    });

    expect(rows).toHaveLength(1);
    expect(treeFetch).toHaveBeenCalledWith(
      `https://api.github.com/repos/${trust.repository}/git/commits/${sourceCommit}`,
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer approved-read-token" }),
      }),
    );
    expect(written.sourceCommit).toBe(sourceCommit);
    expect(written.sourceTree).toBe(sourceTree);
    expect(readback?.sourceCommit).toBe(sourceCommit);
    expect(readback?.sourceTree).toBe(sourceTree);
    expect(readback?.deploymentId).toBe("railway-deployment-id");
    expect(readback?.environment).toBe("production");
    expect(readback?.service).toBe("planloop-cloud");
    expect(readback?.sourceDiffDigest).toBeNull();
    expect(readback?.buildContextDigest).toBeNull();
    expect(readback?.imageDigest).toBeNull();
    expect(readback?.runtimeManifestDigest).toBeNull();
    expect(readback?.classification).not.toBe("COMPLETE");
  });

  it("treats a repeated workflow submission as idempotent in the Prisma custody store", async () => {
    const fixture = await producerFixture();
    const { prisma, rows } = prismaAuditEventFixture();
    const custodyStore = new PrismaDeploymentCustodyStore(prisma as never);
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver: fixture.sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    const first = await producer.recordFromOidcToken(token, deploymentEvidence);
    const repeated = await producer.recordFromOidcToken(token, deploymentEvidence);

    expect(first.recordDigest).toBe(repeated.recordDigest);
    expect(repeated.sourceCommit).toBe(sourceCommit);
    expect(repeated.sourceTree).toBe(sourceTree);
    expect(rows).toHaveLength(1);
  });

  it("keeps the existing store rule that an unbound commit is not promoted without a tree", async () => {
    const { prisma } = prismaAuditEventFixture();
    const custodyStore = new PrismaDeploymentCustodyStore(prisma as never);

    await custodyStore.record({
      organizationId: trust.organizationId,
      idempotencyKey: "unbound-source-commit",
      deploymentId: "unbound-deployment-id",
      environment: "production",
      service: "planloop-cloud",
      sourceCommit,
      sourceTree: null,
      sourceDiffDigest: null,
      buildContextDigest: null,
      imageDigest: null,
      runtimeManifestDigest: null,
    });

    const readback = await custodyStore.read({
      organizationId: trust.organizationId,
      deploymentId: "unbound-deployment-id",
    });
    expect(readback?.sourceCommit).toBeNull();
    expect(readback?.sourceTree).toBeNull();
    expect(readback?.classification).toBe("NOT_PROVEN");
  });

  it("does not append a partial custody record when the verified commit tree cannot be resolved", async () => {
    const fixture = await producerFixture();
    const sourceTreeResolver: GitHubCommitTreeResolver = { resolve: vi.fn(async () => { throw new Error("GitHub API unavailable"); }) };
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore: fixture.custodyStore as unknown as DeploymentCustodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN",
      httpStatus: 503,
      diagnosticCode: "GITHUB_LOOKUP_FAILED",
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("preserves only the safe GitHub status classification inside the producer", async () => {
    const fixture = await producerFixture();
    const sourceTreeResolver = new GitHubApiCommitTreeResolver(
      "approved-read-token",
      vi.fn(async () => new Response("private upstream detail", { status: 403 })),
    );
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore: fixture.custodyStore as unknown as DeploymentCustodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN",
      httpStatus: 503,
      diagnosticCode: "GITHUB_AUTH_FAILED",
      upstreamStatus: 403,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("fails closed when Cloud has no trusted commit-tree resolver configured", async () => {
    const fixture = await producerFixture();
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore: fixture.custodyStore as unknown as DeploymentCustodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN",
      httpStatus: 503,
      diagnosticCode: "TOKEN_NOT_CONFIGURED",
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("does not append custody when the trusted resolver returns a malformed tree SHA", async () => {
    const fixture = await producerFixture();
    const sourceTreeResolver: GitHubCommitTreeResolver = {
      resolve: vi.fn(async commitSha => ({ commitSha, treeSha: "caller-shaped-but-not-a-git-tree" })),
    };
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore: fixture.custodyStore as unknown as DeploymentCustodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN",
      httpStatus: 503,
      diagnosticCode: "GITHUB_RESPONSE_INVALID",
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("does not accept a tree resolution bound to a different commit", async () => {
    const fixture = await producerFixture();
    const sourceTreeResolver: GitHubCommitTreeResolver = {
      resolve: vi.fn(async () => ({ commitSha: "abcdefabcdefabcdefabcdefabcdefabcdefabcd", treeSha: sourceTree })),
    };
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: runtimeIdentity,
      custodyStore: fixture.custodyStore as unknown as DeploymentCustodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN",
      httpStatus: 503,
      diagnosticCode: "GITHUB_IDENTITY_MISMATCH",
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("rejects a signed token from a different workflow without writing custody", async () => {
    const fixture = await producerFixture();
    const token = await signedToken(fixture.privateKey, fixture.now, {
      workflow_ref: "SaiHoninbo/PlanLoop/.github/workflows/untrusted.yml@refs/heads/main",
    });

    await expect(fixture.producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_OIDC_REJECTED",
      httpStatus: 401,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("requires GitHub's immutable repository and owner IDs in the OIDC subject and claims", async () => {
    const fixture = await producerFixture();
    const legacyNameOnlyToken = await signedToken(fixture.privateKey, fixture.now, {
      sub: `repo:${trust.repository}:environment:${trust.environment}`,
    });
    const wrongRepositoryIdToken = await signedToken(fixture.privateKey, fixture.now, {
      repository_id: "1302331946",
    });
    const wrongOwnerIdToken = await signedToken(fixture.privateKey, fixture.now, {
      repository_owner_id: "240328137",
    });

    for (const token of [legacyNameOnlyToken, wrongRepositoryIdToken, wrongOwnerIdToken]) {
      await expect(fixture.producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
        code: "DEPLOYMENT_CUSTODY_OIDC_REJECTED",
        httpStatus: 401,
      });
    }
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("rejects push tokens under production trust", async () => {
    const fixture = await producerFixture();
    const token = await signedToken(fixture.privateKey, fixture.now, { event_name: "push" });

    await expect(fixture.producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_OIDC_REJECTED",
      httpStatus: 401,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("accepts a scoped staging push only when its commit and tree match the live Railway runtime", async () => {
    const fixture = await producerFixture();
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust: stagingTrust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver: fixture.sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: stagingRuntimeIdentity,
      custodyStore: fixture.custodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now, { event_name: "push" }, stagingTrust);

    const record = await producer.recordFromOidcToken(token);

    expect(fixture.deploymentStatusResolver.verify).not.toHaveBeenCalled();
    expect(fixture.custodyStore.record).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: stagingTrust.organizationId,
      deploymentId: "railway-staging-deployment-id",
      environment: "staging",
      service: PLANLOOP_CLOUD_STAGING_SERVICE_NAME,
      sourceCommit,
      sourceTree,
    }));
    expect(record.environment).toBe("staging");
  });

  it("rejects a deployment_status token under staging trust", async () => {
    const fixture = await producerFixture();
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust: stagingTrust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver: fixture.sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: stagingRuntimeIdentity,
      custodyStore: fixture.custodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now, { event_name: "deployment_status" }, stagingTrust);

    await expect(producer.recordFromOidcToken(token)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_OIDC_REJECTED",
      httpStatus: 401,
    });
    expect(fixture.deploymentStatusResolver.verify).not.toHaveBeenCalled();
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("rejects caller-supplied GitHub deployment IDs for staging", async () => {
    const fixture = await producerFixture();
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust: stagingTrust,
      keyResolver: fixture.keyResolver,
      sourceTreeResolver: fixture.sourceTreeResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: stagingRuntimeIdentity,
      custodyStore: fixture.custodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now, { event_name: "push" }, stagingTrust);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_GITHUB_STATUS_UNEXPECTED",
      httpStatus: 400,
    });
    expect(fixture.deploymentStatusResolver.verify).not.toHaveBeenCalled();
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("rejects a token whose signature is not from the GitHub Actions JWKS key", async () => {
    const fixture = await producerFixture();
    const { privateKey: untrustedPrivateKey } = await generateKeyPair("RS256", { modulusLength: 2048 });
    const token = await signedToken(untrustedPrivateKey, fixture.now);

    await expect(fixture.producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_OIDC_REJECTED",
      httpStatus: 401,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("rejects an OIDC commit that does not match the running Railway deployment", async () => {
    const fixture = await producerFixture();
    const token = await signedToken(fixture.privateKey, fixture.now, {
      sha: "abcdefabcdefabcdefabcdefabcdefabcdefabcd",
    });

    await expect(fixture.producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_RUNTIME_IDENTITY_MISMATCH",
      httpStatus: 409,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("rejects a same-named Cloud service outside the pinned Railway environment", async () => {
    const fixture = await producerFixture();
    const otherEnvironment = createRuntimeDeploymentIdentityV1({
      ...runtimeIdentity.identity!,
      environmentId: "523e4567-e89b-42d3-a456-426614174000",
    });
    const producer = new GitHubActionsDeploymentCustodyProducer({
      trust,
      keyResolver: fixture.keyResolver,
      deploymentStatusResolver: fixture.deploymentStatusResolver,
      runtimeDeploymentIdentity: otherEnvironment,
      custodyStore: fixture.custodyStore,
      now: () => fixture.now,
    });
    const token = await signedToken(fixture.privateKey, fixture.now);

    await expect(producer.recordFromOidcToken(token, deploymentEvidence)).rejects.toMatchObject({
      code: "DEPLOYMENT_CUSTODY_RUNTIME_IDENTITY_MISMATCH",
      httpStatus: 409,
    });
    expect(fixture.custodyStore.record).not.toHaveBeenCalled();
  });

  it("leaves custody production disabled until every trust binding is configured", () => {
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({})).toBeNull();
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({
      PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE: trust.audience,
    })).toBeNull();

    expect(githubActionsDeploymentCustodyTrustFromEnvironment({
      PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE: trust.audience,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF: trust.workflowRef,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT: trust.environment,
      PLANLOOP_DEPLOYMENT_CUSTODY_ORGANIZATION_ID: trust.organizationId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_PROJECT_ID: trust.railwayProjectId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_ENVIRONMENT_ID: trust.railwayEnvironmentId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_SERVICE_ID: trust.railwayServiceId,
    }),).toEqual(trust);

    const stagingRef = "refs/heads/codex/planloop-capability-staging-20261022";
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({
      PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE: trust.audience,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF: `SaiHoninbo/PlanLoop/.github/workflows/record-staging-deployment-custody.yml@${stagingRef}`,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT: "staging",
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_REF: stagingRef,
      PLANLOOP_DEPLOYMENT_CUSTODY_ORGANIZATION_ID: trust.organizationId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_PROJECT_ID: trust.railwayProjectId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_ENVIRONMENT_ID: trust.railwayEnvironmentId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_SERVICE_ID: trust.railwayServiceId,
    })).toMatchObject({
      environment: "staging",
      ref: stagingRef,
      workflowRef: `SaiHoninbo/PlanLoop/.github/workflows/record-staging-deployment-custody.yml@${stagingRef}`,
    });
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({
      PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE: trust.audience,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF: `SaiHoninbo/PlanLoop/.github/workflows/record-staging-deployment-custody.yml@${stagingRef}`,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT: "staging",
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_REF: "refs/heads/main",
      PLANLOOP_DEPLOYMENT_CUSTODY_ORGANIZATION_ID: trust.organizationId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_PROJECT_ID: trust.railwayProjectId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_ENVIRONMENT_ID: trust.railwayEnvironmentId,
      PLANLOOP_DEPLOYMENT_CUSTODY_RAILWAY_SERVICE_ID: trust.railwayServiceId,
    })).toBeNull();
  });

  it("accepts status lookup IDs or an empty staging request, but no caller-supplied custody fields", async () => {
    const record = createDeploymentCustodyRecord(trust.organizationId, {
      deploymentId: "railway-deployment-id",
      environment: "production",
      service: "planloop-cloud",
      sourceCommit: "0123456789abcdef0123456789abcdef01234567",
      sourceTree: null,
      sourceDiffDigest: null,
      buildContextDigest: null,
      imageDigest: null,
      runtimeManifestDigest: null,
    });
    const recordFromOidcToken = vi.fn(async (token: string, evidence?: typeof deploymentEvidence) => {
      expect(token).toBe("signed-github-token");
      if (evidence !== undefined) expect(evidence).toEqual(deploymentEvidence);
      return record;
    });
    const app = buildCloudApp({
      providerStore: {} as never,
      deviceStore: {} as never,
      deploymentCustodyProducer: { recordFromOidcToken },
    } as never);
    apps.push(app);

    const accepted = await app.inject({
      method: "POST",
      url: "/v1/runtime/deployment-custody/record",
      headers: { authorization: "Bearer signed-github-token" },
      payload: deploymentEvidence,
    });
    expect(accepted.statusCode).toBe(201);
    expect(recordFromOidcToken).toHaveBeenCalledTimes(1);
    expect(recordFromOidcToken).toHaveBeenCalledWith("signed-github-token", deploymentEvidence);

    const stagingRequest = await app.inject({
      method: "POST",
      url: "/v1/runtime/deployment-custody/record",
      headers: { authorization: "Bearer signed-github-token" },
    });
    expect(stagingRequest.statusCode).toBe(201);
    expect(recordFromOidcToken).toHaveBeenCalledTimes(2);
    expect(recordFromOidcToken).toHaveBeenLastCalledWith("signed-github-token", undefined);

    const callerSuppliedEvidence = await app.inject({
      method: "POST",
      url: "/v1/runtime/deployment-custody/record",
      headers: { authorization: "Bearer signed-github-token", "content-type": "application/json" },
      payload: { imageDigest: "sha256:caller-asserted" },
    });
    expect(callerSuppliedEvidence.statusCode).toBe(400);
    expect(recordFromOidcToken).toHaveBeenCalledTimes(2);

    const partialStatusLookup = await app.inject({
      method: "POST",
      url: "/v1/runtime/deployment-custody/record",
      headers: { authorization: "Bearer signed-github-token", "content-type": "application/json" },
      payload: { deploymentId: "987654321" },
    });
    expect(partialStatusLookup.statusCode).toBe(400);
    expect(recordFromOidcToken).toHaveBeenCalledTimes(2);
  });

  it("logs only a safe source-tree classification while keeping the public 503 generic", async () => {
    const bearerSecret = "do-not-log-this-bearer-value";
    const app = buildCloudApp({
      providerStore: {} as never,
      deviceStore: {} as never,
      deploymentCustodyProducer: {
        recordFromOidcToken: vi.fn(async () => {
          throw new DeploymentCustodySourceTreeFailure("GITHUB_AUTH_FAILED", 403);
        }),
      },
    } as never);
    apps.push(app);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/runtime/deployment-custody/record",
        headers: { authorization: `Bearer ${bearerSecret}` },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "DEPLOYMENT_CUSTODY_SOURCE_TREE_UNPROVEN" });
      expect(warn).toHaveBeenCalledTimes(1);
      const logLine = String(warn.mock.calls[0]?.[0] ?? "");
      expect(JSON.parse(logLine)).toEqual({
        event: "deploymentCustody.sourceTreeResolutionFailed",
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
        classification: "GITHUB_AUTH_FAILED",
        upstreamStatus: 403,
      });
      expect(logLine).not.toContain(bearerSecret);
      expect(logLine).not.toContain("Bearer");
    } finally {
      warn.mockRestore();
    }
  });
});
