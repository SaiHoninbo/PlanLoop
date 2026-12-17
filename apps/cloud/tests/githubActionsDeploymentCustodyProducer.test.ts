import { describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { InMemoryDeploymentCustodyStore } from "../src/deploymentCustodyService.js";
import {
  GITHUB_ACTIONS_OIDC_ISSUER,
  GITHUB_ACTIONS_OIDC_JWKS_URI,
  GitHubActionsDeploymentCustodyProducer,
  githubActionsDeploymentCustodyEventAudience,
  githubActionsDeploymentCustodyTrustFromEnvironment,
  TRUSTED_GITHUB_ENVIRONMENT,
  TRUSTED_GITHUB_OIDC_AUDIENCE,
  TRUSTED_GITHUB_OWNER_ID,
  TRUSTED_GITHUB_REPOSITORY,
  TRUSTED_GITHUB_REPOSITORY_ID,
  TRUSTED_GITHUB_WORKFLOW_REF,
  type GitHubActionsDeploymentCustodyTrust,
  type GitHubCommitTreeResolver,
  type RailwayDeploymentIdentityResolver,
} from "../src/githubActionsDeploymentCustodyProducer.js";
import type { GitHubDeploymentStatusEvidence, GitHubDeploymentStatusResolver } from "../src/githubDeploymentStatusResolver.js";
import { createDeploymentTargetBindingsV1, type DeploymentTargetBindingV1, type DeploymentTargetV1 } from "@planloop/shared-contracts";

const organizationId = "77777777-7777-4777-8777-777777777777";
const projectId = "11111111-1111-4111-8111-111111111111";
const environmentId = "22222222-2222-4222-8222-222222222222";
const commitSha = "a".repeat(40);
const sourceTree = "b".repeat(40);
const deploymentId = "55555555-5555-4555-8555-555555555555";
const defaultEvidence: GitHubDeploymentStatusEvidence = { deploymentId: "3001", deploymentStatusId: "4001" };
const fixedNow = Date.parse("2026-12-16T00:00:00.000Z");

const bindings = createDeploymentTargetBindingsV1({
  CLOUD: {
    target: "CLOUD", providerId: "RAILWAY", projectId, projectName: "PlanLoop Production",
    environmentId, environmentName: "production", serviceId: "33333333-3333-4333-8333-333333333333",
    serviceName: "planloop-cloud", repository: TRUSTED_GITHUB_REPOSITORY, branch: "main",
  },
  NATIVE_MCP: {
    target: "NATIVE_MCP", providerId: "RAILWAY", projectId, projectName: "PlanLoop Production",
    environmentId, environmentName: "production", serviceId: "44444444-4444-4444-8444-444444444444",
    serviceName: "planloop-cloud-native-mcp", repository: TRUSTED_GITHUB_REPOSITORY, branch: "main",
  },
});

function trust(target: DeploymentTargetV1): GitHubActionsDeploymentCustodyTrust {
  return {
    target,
    audience: TRUSTED_GITHUB_OIDC_AUDIENCE[target],
    repository: TRUSTED_GITHUB_REPOSITORY,
    ref: "refs/heads/main",
    workflowRef: TRUSTED_GITHUB_WORKFLOW_REF,
    githubEnvironment: TRUSTED_GITHUB_ENVIRONMENT,
    organizationId,
    deploymentCreatorId: "123456789",
    binding: bindings[target],
  };
}

async function signedToken(
  value: GitHubActionsDeploymentCustodyTrust,
  overrides: Record<string, unknown> = {},
  evidence: GitHubDeploymentStatusEvidence = defaultEvidence,
): Promise<{ token: string; jwk: JWK }> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "test-key";
  jwk.use = "sig";
  jwk.alg = "RS256";
  const now = Math.floor(fixedNow / 1_000);
  const payload = {
    repository: TRUSTED_GITHUB_REPOSITORY,
    repository_id: TRUSTED_GITHUB_REPOSITORY_ID,
    repository_owner_id: TRUSTED_GITHUB_OWNER_ID,
    ref: "refs/heads/main",
    workflow_ref: value.workflowRef,
    environment: value.githubEnvironment,
    event_name: "deployment_status",
    sha: commitSha,
    run_id: "101",
    run_attempt: "1",
    ...overrides,
  };
  const token = await new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(GITHUB_ACTIONS_OIDC_ISSUER)
    .setAudience(githubActionsDeploymentCustodyEventAudience({
      target: value.target,
      runId: String(payload.run_id),
      runAttempt: String(payload.run_attempt),
      deploymentId: evidence.deploymentId,
      deploymentStatusId: evidence.deploymentStatusId,
    }))
    .setSubject(typeof overrides.sub === "string"
      ? overrides.sub
      : `repo:SaiHoninbo@${TRUSTED_GITHUB_OWNER_ID}/PlanLoop@${TRUSTED_GITHUB_REPOSITORY_ID}:environment:${value.githubEnvironment}`)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .setJti("test-token-1")
    .sign(privateKey);
  return { token, jwk };
}

function producer(target: DeploymentTargetV1, jwk: JWK, custodyStore: InMemoryDeploymentCustodyStore, overrides: {
  statusResolver?: GitHubDeploymentStatusResolver;
  treeResolver?: GitHubCommitTreeResolver;
  railwayResolver?: RailwayDeploymentIdentityResolver;
} = {}) {
  const selectedTrust = trust(target);
  const identity = {
    ...selectedTrust.binding,
    deploymentId,
    commitSha,
    sourceTree,
  };
  return new GitHubActionsDeploymentCustodyProducer({
    trust: selectedTrust,
    keyResolver: { resolve: async (uri, kid) => { expect(uri).toBe(GITHUB_ACTIONS_OIDC_JWKS_URI); return kid === jwk.kid ? [jwk] : []; } },
    sourceTreeResolver: overrides.treeResolver ?? { resolve: async (sha: string) => ({ commitSha: sha, treeSha: sourceTree }) },
    deploymentStatusResolver: overrides.statusResolver ?? { verify: async input => {
      if (input.sourceCommit !== commitSha) {
        throw Object.assign(new Error("mismatch"), { kind: "MISMATCH" });
      }
      expect(input.environment).toBe("production");
      expect(input.environmentId).toBe(selectedTrust.binding.environmentId);
      expect(input.serviceId).toBe(selectedTrust.binding.serviceId);
    } },
    railwayDeploymentResolver: overrides.railwayResolver ?? { resolve: async input => ({ identity, imageDigest: null }) },
    railwayApiToken: "railway-project-read-token",
    custodyStore,
    now: () => fixedNow,
  });
}

describe("target-bound GitHub Actions deployment custody producer", () => {
  it("requires separate audiences, service bindings, and immutable GitHub repository IDs", () => {
    const env = {
      PLANLOOP_DEPLOYMENT_TARGET_BINDINGS_JSON: JSON.stringify(bindings),
      PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID: organizationId,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF: TRUSTED_GITHUB_WORKFLOW_REF,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT_CLOUD: TRUSTED_GITHUB_ENVIRONMENT,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_ENVIRONMENT_NATIVE_MCP: TRUSTED_GITHUB_ENVIRONMENT,
      PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE_CLOUD: TRUSTED_GITHUB_OIDC_AUDIENCE.CLOUD,
      PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE_NATIVE_MCP: TRUSTED_GITHUB_OIDC_AUDIENCE.NATIVE_MCP,
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_DEPLOYMENT_CREATOR_ID_CLOUD: "123456789",
      PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_DEPLOYMENT_CREATOR_ID_NATIVE_MCP: "123456789",
    };
    const cloud = githubActionsDeploymentCustodyTrustFromEnvironment(env, "CLOUD");
    const native = githubActionsDeploymentCustodyTrustFromEnvironment(env, "NATIVE_MCP");
    expect(cloud?.binding.serviceId).toBe(bindings.CLOUD.serviceId);
    expect(native?.binding.serviceId).toBe(bindings.NATIVE_MCP.serviceId);
    expect(cloud?.audience).not.toBe(native?.audience);
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({ ...env, PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE_CLOUD: TRUSTED_GITHUB_OIDC_AUDIENCE.NATIVE_MCP }, "CLOUD")).toBeNull();
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({ ...env, PLANLOOP_DEPLOYMENT_CUSTODY_OIDC_AUDIENCE_NATIVE_MCP: TRUSTED_GITHUB_OIDC_AUDIENCE.CLOUD }, "NATIVE_MCP")).toBeNull();
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({ ...env, PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF: `${TRUSTED_GITHUB_REPOSITORY}/.github/workflows/other.yml@refs/heads/main` }, "CLOUD")).toBeNull();
    expect(githubActionsDeploymentCustodyTrustFromEnvironment({ ...env, PLANLOOP_DEPLOYMENT_CUSTODY_GITHUB_WORKFLOW_REF: "other/repo/.github/workflows/evil.yml@refs/heads/main" }, "CLOUD")).toBeNull();
  });

  it("records a V2 identity under the independently verified target service", async () => {
    const selectedTrust = trust("CLOUD");
    const { token, jwk } = await signedToken(selectedTrust);
    const store = new InMemoryDeploymentCustodyStore();
    const record = await producer("CLOUD", jwk, store).recordFromOidcToken(token, { deploymentId: "3001", deploymentStatusId: "4001" });
    expect(record).toMatchObject({
      contractVersion: "DEPLOYMENT_CUSTODY_V2",
      classification: "PARTIAL",
      targetIdentity: { target: "CLOUD", serviceId: bindings.CLOUD.serviceId, commitSha, sourceTree },
    });
    expect(record?.trustEvidence?.audience).toBe(githubActionsDeploymentCustodyEventAudience({
      target: "CLOUD", runId: "101", runAttempt: "1", ...defaultEvidence,
    }));
  });

  it("rejects a valid workflow token replayed against different deployment event IDs", async () => {
    const selectedTrust = trust("CLOUD");
    const { token, jwk } = await signedToken(selectedTrust);
    for (const mismatchedEvidence of [
      { ...defaultEvidence, deploymentId: "3002" },
      { ...defaultEvidence, deploymentStatusId: "4002" },
    ]) {
      const store = new InMemoryDeploymentCustodyStore();
      await expect(producer("CLOUD", jwk, store).recordFromOidcToken(token, mismatchedEvidence))
        .rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_OIDC_REJECTED" });
      await expect(store.read({ organizationId, deploymentId })).resolves.toBeNull();
    }
  });

  it("accepts both exact GitHub environment subject formats while binding immutable IDs separately", async () => {
    const selectedTrust = trust("CLOUD");
    const subjects = [
      `repo:${TRUSTED_GITHUB_REPOSITORY}:environment:${selectedTrust.githubEnvironment}`,
      `repo:SaiHoninbo@${TRUSTED_GITHUB_OWNER_ID}/PlanLoop@${TRUSTED_GITHUB_REPOSITORY_ID}:environment:${selectedTrust.githubEnvironment}`,
    ];
    for (const sub of subjects) {
      const { token, jwk } = await signedToken(selectedTrust, { sub });
      const store = new InMemoryDeploymentCustodyStore();
      await expect(producer("CLOUD", jwk, store).recordFromOidcToken(token, { deploymentId: "3001", deploymentStatusId: "4001" }))
        .resolves.toMatchObject({ targetIdentity: { target: "CLOUD", serviceId: bindings.CLOUD.serviceId } });
    }
  });

  it("keeps target identities separate across deployment events emitted by one GitHub status trigger", async () => {
    const store = new InMemoryDeploymentCustodyStore();
    const cloud = trust("CLOUD");
    const native = trust("NATIVE_MCP");
    const cloudToken = await signedToken(cloud);
    const nativeEvidence = { deploymentId: "3002", deploymentStatusId: "4002" };
    const nativeToken = await signedToken(native, {}, nativeEvidence);
    const nativeDeploymentId = "77777777-7777-4777-8777-777777777777";
    const cloudRecord = await producer("CLOUD", cloudToken.jwk, store).recordFromOidcToken(cloudToken.token, { deploymentId: "3001", deploymentStatusId: "4001" });
    const nativeRecord = await producer("NATIVE_MCP", nativeToken.jwk, store, {
      railwayResolver: { resolve: async () => ({ identity: { ...native.binding, deploymentId: nativeDeploymentId, commitSha, sourceTree }, imageDigest: null }) },
    }).recordFromOidcToken(nativeToken.token, nativeEvidence);
    expect(cloudRecord?.targetIdentity?.serviceId).toBe(bindings.CLOUD.serviceId);
    expect(nativeRecord?.targetIdentity?.serviceId).toBe(bindings.NATIVE_MCP.serviceId);
    expect(cloudRecord?.recordDigest).not.toBe(nativeRecord?.recordDigest);
    expect(cloudRecord?.trustEvidence).toMatchObject({
      statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
      targetServiceId: bindings.CLOUD.serviceId,
      targetEnvironmentId: bindings.CLOUD.environmentId,
    });
    expect(nativeRecord?.trustEvidence).toMatchObject({
      statusScope: "REPOSITORY_ENVIRONMENT_COMMIT",
      targetServiceId: bindings.NATIVE_MCP.serviceId,
      targetEnvironmentId: bindings.NATIVE_MCP.environmentId,
    });
  });

  it("rejects wrong immutable repository IDs, workflow, ref, and event", async () => {
    const selectedTrust = trust("CLOUD");
    for (const overrides of [
      { repository_id: "999999999" },
      { repository_owner_id: "999999999" },
      { sub: "repo:other-owner/PlanLoop:environment:planloop-deployment-custody-production" },
      { workflow_ref: "SaiHoninbo/PlanLoop/.github/workflows/other.yml@refs/heads/main" },
      { ref: "refs/heads/release" },
      { event_name: "push" },
    ]) {
      const { token, jwk } = await signedToken(selectedTrust, overrides);
      const store = new InMemoryDeploymentCustodyStore();
      await expect(producer("CLOUD", jwk, store).recordFromOidcToken(token, { deploymentId: "3001", deploymentStatusId: "4001" }))
        .rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_OIDC_REJECTED" });
    }
  });

  it("rejects a valid token commit that does not match GitHub deployment status", async () => {
    const selectedTrust = trust("CLOUD");
    const { token, jwk } = await signedToken(selectedTrust, { sha: "f".repeat(40) });
    const store = new InMemoryDeploymentCustodyStore();
    await expect(producer("CLOUD", jwk, store).recordFromOidcToken(token, { deploymentId: "3001", deploymentStatusId: "4001" }))
      .rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_GITHUB_STATUS_MISMATCH" });
    await expect(store.read({ organizationId, deploymentId })).resolves.toBeNull();
  });

  it("does not write when GitHub deployment evidence fails", async () => {
    const selectedTrust = trust("NATIVE_MCP");
    const { token, jwk } = await signedToken(selectedTrust);
    const store = new InMemoryDeploymentCustodyStore();
    await expect(producer("NATIVE_MCP", jwk, store, {
      statusResolver: { verify: async () => { throw Object.assign(new Error("mismatch"), { kind: "MISMATCH" }); } },
    }).recordFromOidcToken(token, { deploymentId: "3001", deploymentStatusId: "4001" }))
      .rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_GITHUB_STATUS_MISMATCH" });
    await expect(store.read({ organizationId, deploymentId })).resolves.toBeNull();
  });

  it("fails visibly and does not write when a GitHub deployment is from another Railway environment", async () => {
    const selectedTrust = trust("NATIVE_MCP");
    const { token, jwk } = await signedToken(selectedTrust);
    const store = new InMemoryDeploymentCustodyStore();
    await expect(producer("NATIVE_MCP", jwk, store, {
      statusResolver: { verify: async input => {
        expect(input.environmentId).toBe(bindings.NATIVE_MCP.environmentId);
        throw Object.assign(new Error("the GitHub deployment payload belongs to another Railway environment"), { kind: "TARGET_MISMATCH" });
      } },
    }).recordFromOidcToken(token, { deploymentId: "3001", deploymentStatusId: "4001" }))
      .rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_GITHUB_TARGET_MISMATCH" });

    await expect(store.read({ organizationId, deploymentId })).resolves.toBeNull();
  });

  it("does not write when the actual Railway service identity differs from the trusted target", async () => {
    const selectedTrust = trust("CLOUD");
    const { token, jwk } = await signedToken(selectedTrust);
    const store = new InMemoryDeploymentCustodyStore();
    await expect(producer("CLOUD", jwk, store, {
      railwayResolver: { resolve: async () => { throw Object.assign(new Error("wrong service"), { reason: "MISMATCH" }); } },
    }).recordFromOidcToken(token, { deploymentId: "3001", deploymentStatusId: "4001" }))
      .rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_RAILWAY_IDENTITY_UNPROVEN" });
    await expect(store.read({ organizationId, deploymentId })).resolves.toBeNull();
  });
});
