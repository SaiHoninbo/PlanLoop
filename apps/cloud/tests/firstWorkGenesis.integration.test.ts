import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CANDIDATE_INTEGRITY_VERIFIER_V1,
  PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  canonicalProviderGoalBindingAttestationRequestBytes,
  canonicalExecutionAdmissionObservationV1Bytes,
  digestProviderGoalReadback,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  parseAuthoritativeGoalRepoBindingReadbackV2,
  parseControlAccessExchangeResponse,
  parseEngineeringIntent,
  parseEngineeringIntentV2,
  parseGoalContractPayloadV2,
  projectGoalV2ExecutableVerification,
  type ProviderGoalReadback,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { canonicalGenesisDeviceProofBytes, type GenesisAdmissionRequest } from "../src/genesisService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";
import { PrismaDesktopConcurrencyStore } from "../src/stores/prismaDesktopConcurrencyStore.js";
import { PrismaWriterLeaseCustodyStore } from "../src/writerLeaseRecoveryService.js";
import { PrismaDeviceStore } from "../src/stores/prismaDeviceStore.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const bundledRuntime = process.env.TEST_M2C_BUNDLED_CODEX_RUNTIME;
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

async function observeBundledCodexGoal(runtime: string, objective: string, cloudGoalId: string): Promise<ProviderGoalReadback> {
  const scratch = await mkdtemp(join(await realpath(tmpdir()), "planloop-pg-provider-"));
  const managedHome = join(scratch, "codex-home");
  const workspaces = join(scratch, "workspaces");
  try {
    await Promise.all([mkdir(managedHome, { mode: 0o700 }), mkdir(workspaces, { mode: 0o700 })]);
    const entrypoint = fileURLToPath(new URL("../../../runtimes/codex-companion/dist/src/companionProcess.js", import.meta.url));
    function command(mode: string, input: object) {
      return spawnSync(join(runtime, "node"), [entrypoint, mode], {
        cwd: scratch,
        env: {
          PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", CODEX_HOME: managedHome,
          PLANLOOP_ISOLATED_WORKSPACE_ROOT: workspaces, PLANLOOP_RUNTIME_DIRECTORY: runtime,
        },
        input: JSON.stringify(input), encoding: "utf8", timeout: 20_000, maxBuffer: 65_536,
      });
    }
    const preparedResult = command("--prepare-provider-goal", { objective, cloudGoalId });
    expect(preparedResult.status, preparedResult.stderr).toBe(0);
    const prepared = JSON.parse(preparedResult.stdout) as Pick<ProviderGoalReadback, "providerGoalId" | "providerThreadId" | "objective">;
    expect(prepared.providerGoalId).not.toBe(prepared.providerThreadId);
    const activeReadRequest = { cloudGoalId, providerGoalId: prepared.providerGoalId };
    const pausedRead = command("--read-active-provider-goal", activeReadRequest);
    expect(pausedRead.status).toBe(1);
    expect(pausedRead.stderr.trim()).toBe("CODEX_PROVIDER_GOAL_NOT_ACTIVE");
    const unknownCloudGoal = command("--read-active-provider-goal", { ...activeReadRequest, cloudGoalId: randomUUID() });
    expect(unknownCloudGoal.status).toBe(1);
    expect(await readdir(workspaces)).toEqual([`provider-goal-metadata-${cloudGoalId}`]);
    const prepareAgain = command("--prepare-provider-goal", { objective, cloudGoalId });
    expect(prepareAgain.status, prepareAgain.stderr).toBe(0);
    expect(JSON.parse(prepareAgain.stdout)).toEqual(prepared);
    const differentObjective = command("--prepare-provider-goal", { objective: objective + " Changed.", cloudGoalId });
    expect(differentObjective.status).toBe(1);
    expect(differentObjective.stderr.trim()).toBe("CODEX_GOAL_READBACK_MISMATCH");
    const mismatched = command("--observe-provider-goal", { ...prepared, providerGoalId: randomUUID() });
    expect(mismatched.status).toBe(1);
    expect(mismatched.stderr.trim()).toBe("CODEX_GOAL_IDENTITY_MISMATCH");
    const adopted = command("--observe-provider-goal", prepared);
    expect(adopted.status, adopted.stderr).toBe(0);
    const readback = JSON.parse(adopted.stdout) as ProviderGoalReadback;
    expect(readback).toMatchObject({ ...prepared, observedState: "ACTIVE" });
    const renewed = command("--read-active-provider-goal", activeReadRequest);
    expect(renewed.status, renewed.stderr).toBe(0);
    const renewalReadback = JSON.parse(renewed.stdout) as ProviderGoalReadback;
    expect(renewalReadback).toMatchObject({ ...prepared, observedState: "ACTIVE" });
    expect(renewalReadback.providerEvidenceDigest).toBe(digestProviderGoalReadback(renewalReadback));
    expect(renewalReadback.providerEvidenceDigest).not.toBe(readback.providerEvidenceDigest);
    const wrongGoal = command("--read-active-provider-goal", { ...activeReadRequest, providerGoalId: randomUUID() });
    expect(wrongGoal.status).toBe(1);
    expect(wrongGoal.stderr.trim()).toBe("CODEX_GOAL_IDENTITY_MISMATCH");
    const replay = command("--observe-provider-goal", prepared);
    expect(replay.status, replay.stderr).toBe(0);
    expect(JSON.parse(replay.stdout)).toMatchObject({ ...prepared, observedState: "ACTIVE" });
    const recoverAfterActivation = command("--prepare-provider-goal", { objective, cloudGoalId });
    expect(recoverAfterActivation.status, recoverAfterActivation.stderr).toBe(0);
    expect(JSON.parse(recoverAfterActivation.stdout)).toEqual(prepared);
    return readback;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

describe.skipIf(!databaseUrl)("first work through the Cloud API and PostgreSQL", () => {
  it(`issues the first Writer lease only after exact scope and workspace approval, then replays the same lease${bundledRuntime ? " using bundled Codex" : ""}`, async () => {
    const prisma = await freshPrismaTestDatabase(databaseUrl!);
    const identity = await createPrismaFixture(prisma);
    const { organizationId, workspaceId, userId, membershipId } = identity;
    const scope = { organizationId, workspaceId, membershipId };
    const deviceId = randomUUID();
    const keys = generateKeyPairSync("ed25519");
    const intentId = `local-first-work-${randomUUID()}`;
    const intentScope = { organizationId, workspaceId };
    const bearer = await issueNativeApiTestBearer(organizationId, userId, { membershipId });
    const cloud = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new PrismaDeviceStore(prisma),
      controlPlaneStore: new PrismaControlPlaneStore(prisma),
      desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
      repoLocalAuthorityPrisma: prisma,
      goalBindingPrisma: prisma,
      engineeringIntentPrisma: prisma,
      writerLeaseCustody: new PrismaWriterLeaseCustodyStore(prisma),
      cloudAdministrationPrisma: prisma,
      nativeHumanAuth: createNativeApiTestRuntime(organizationId, { userId, membershipId }),
      resolveMembership: async (identity, candidateWorkspaceId) => ({
        membershipActive: identity.organizationId === organizationId && candidateWorkspaceId === workspaceId,
        membershipId,
        userId,
        role: "workspace_owner",
      }),
    });
    const headers = { authorization: `Bearer ${bearer}` };
    const post = async <T>(url: string, payload: object, status = 201, method: "POST" | "PUT" = "POST"): Promise<T> => {
      const response = await cloud.inject({ method, url, headers, payload });
      expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
      return response.json<T>();
    };
    const bootstrap = async () => {
      const response = await cloud.inject({ method: "GET", url: `/v1/pm/bootstrap?intentId=${intentId}&workspaceId=${workspaceId}`, headers });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };

    try {
      await prisma.device.create({ data: {
        ...scope,
        id: deviceId,
        publicKeyPem: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
        publicKeyHash: sha256(deviceId),
        status: "ACTIVE",
      } });
      const approvedPaths = ["components/planloop-mcp/tests/engineeringIntentMcpAdapter.test.ts"];
      const unapprovedPath = "components/planloop-mcp/src/pm/engineeringIntentMcp.ts";
      const requestedPaths = [unapprovedPath, ...approvedPaths];
      const draft = parseEngineeringIntent({
        kind: "planloop.engineering-intent", version: 1, intentId, state: "INTENT_DRAFT",
        originalHumanIntentReference: `fixture-${intentId}`, problem: "Connect the first authored work to its approved Goal.",
        desiredOutcome: "A single Desktop receives one job for the approved revision.",
        currentReality: "The local integration workspace starts with no Goals.",
        targetCapability: "Desktop first work", engineeringDelta: "Exercise the scoped handoff.",
        nonGoals: [], assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
        acceptance: [], revisionIdentity: { revisionId: `${intentId}-1`, revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
      });
      await post("/v1/engineering-intents", { ...intentScope, payload: draft, payloadDigest: engineeringIntentDigest(draft) });
      expect(await bootstrap()).toMatchObject({ intent: { id: intentId, revision: 1, state: "INTENT_DRAFT" }, goal: { id: null }, authority: { executionAuthorized: false } });
      const ready = parseEngineeringIntentV2({
        ...draft, version: 2, state: "INTENT_READY", requestedPaths,
        semanticRequirements: [{
          semanticId: "exact-work", statement: "Preserve the same workspace and target device.",
          semanticClass: "INVARIANT", closureBlocking: false,
        }],
        candidateIntegrityCriterionId: "candidate",
        acceptance: [{
          criterionId: "candidate", description: "Verify the pinned candidate content.",
          required: true, verification: {
            ...CANDIDATE_INTEGRITY_VERIFIER_V1, typedParameters: { timeoutMs: 60_000 },
            expectedResult: { status: "PASS" }, freeFormCommand: false,
          },
        }],
        revisionIdentity: { revisionId: `${intentId}-2`, revisionNumber: 2, reason: "VERIFICATION_GAP" },
      });
      await post(`/v1/engineering-intents/${intentId}/revisions`, {
        ...intentScope, expectedCurrentRevision: 1, payload: ready, payloadDigest: engineeringIntentDigest(ready),
      });
      expect(await bootstrap()).toMatchObject({ intent: { revision: 2, state: "INTENT_READY" }, goal: { id: null } });
      await post(`/v1/devices/${deviceId}/desktop-lease`, scope);
      const endpointIdentity = randomUUID().replaceAll("-", "");
      await post(`/v1/devices/${deviceId}/endpoint`, { endpointIdentity }, 200, "PUT");
      const remote = "https://example.test/first-work";
      const pathHash = sha256("local integration checkout");
      const declared = await post<{ logicalRepositoryId: string; canonicalAlias: string; locationRevision: number; registryRevision: number; deviceRepositoryLocationId: string; deviceRepositoryObservedAt: string }>(
        "/v1/repositories/declarations", {
          ...scope, deviceId, logicalKey: "first-work", canonicalAlias: "first-work", displayName: "First work",
          normalizedRemoteIdentity: remote, defaultBranch: "main", canonicalRepoPathHash: pathHash,
        },
      );
      const repositoryId = declared.logicalRepositoryId;
      await post(`/v1/admin/workspaces/${workspaceId}/members/${membershipId}/repositories/${repositoryId}`, { assigned: true }, 200, "PUT");
      const session = await post<{ sessionId: string; authorityRevision: number }>("/v1/control-sessions", { workspaceId, deviceId, projectRef: intentId });
      const binding = await post<{ authorityRevision: number }>("/v1/repositories/bind", {
        ...scope, deviceId, sessionId: session.sessionId, repositoryId, expectedAuthorityRevision: session.authorityRevision,
        expectedLocationRevision: declared.locationRevision, expectedRegistryRevision: declared.registryRevision,
      });
      const requestFor = (intent: typeof ready): GenesisAdmissionRequest => {
        const unsigned: GenesisAdmissionRequest = {
          ...scope, repositoryId, sessionId: session.sessionId, deviceId, operationId: randomUUID(),
          goalRef: intentId, goalContractSchemaVersion: 2, goalContractPayload: engineeringIntentToGoalContractPayloadV2(intent),
          linkReadyIntent: true, expectedAuthorityRevision: binding.authorityRevision,
          canonicalRemoteIdentity: remote, branch: "main", inheritedHead: "a".repeat(40), inheritedStatusDigest: sha256("status"),
          deviceRepositoryLocationId: declared.deviceRepositoryLocationId, deviceRepositoryLocationRevision: declared.locationRevision,
          deviceRepositoryPathDigest: pathHash, deviceRepositoryObservedAt: declared.deviceRepositoryObservedAt,
          proofRequestId: randomUUID(), proofNonce: randomUUID(), proofIssuedAt: new Date().toISOString(), deviceProofDigest: sha256("placeholder"),
        };
        const proof = canonicalGenesisDeviceProofBytes(unsigned);
        return { ...unsigned, deviceProofDigest: sha256(proof), deviceKeySignature: sign(null, Buffer.from(proof), keys.privateKey).toString("base64url") };
      };
      const stale = { ...ready, revisionIdentity: { ...ready.revisionIdentity, revisionId: `${intentId}-stale` } };
      await expect(post("/v1/genesis", requestFor(stale), 409)).resolves.toEqual({ error: "INTENT_REVISION_CONFLICT" });
      await expect(prisma.goal.count({ where: { workspaceId } })).resolves.toBe(0);
      await expect(prisma.engineeringExecutionJob.count({ where: { intentId } })).resolves.toBe(0);
      await expect(prisma.controlSession.findUniqueOrThrow({ where: { id: session.sessionId } })).resolves.toMatchObject({
        authorityRevision: binding.authorityRevision, currentGoalRepoBindingId: null, activeGoalRef: null,
      });
      const signed = requestFor(ready);
      const admitted = await post<{ genesisId: string; goalId: string; goalVersionId: string; goalContractDigest: string; goalRepoBindingId: string; authorityRevision: number }>("/v1/genesis", signed);
      await expect(post("/v1/genesis", signed, 200)).resolves.toMatchObject({
        created: false,
        genesisId: admitted.genesisId,
        goalId: admitted.goalId,
        goalVersionId: admitted.goalVersionId,
        goalContractDigest: admitted.goalContractDigest,
        goalRepoBindingId: admitted.goalRepoBindingId,
      });
      expect(await bootstrap()).toMatchObject({ intent: { revision: 2, state: "INTENT_READY" }, goal: { id: admitted.goalId }, authority: { executionAuthorized: false } });
      await expect(prisma.engineeringExecutionJob.count({ where: { intentId } })).resolves.toBe(0);
      await expect(post("/v1/engineering-execution-jobs/claim", { workspaceId, sessionId: session.sessionId, deviceId }, 200)).resolves.toMatchObject({ job: null });
      const capabilityPath = `/v1/control-sessions/${session.sessionId}/capabilities`;
      await expect(post(capabilityPath, { ttlSeconds: 120 }, 409)).resolves.toEqual({ error: "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED" });
      const stored = await prisma.goalVersion.findUniqueOrThrow({ where: { id: admitted.goalVersionId } });
      expect(admitted.goalContractDigest).toBe(stored.contractDigest);
      const resumed = await post("/v1/control-sessions", { workspaceId, deviceId, projectRef: intentId });
      expect(resumed).toMatchObject({
        sessionId: session.sessionId, activeGoalRef: intentId, authorityRevision: admitted.authorityRevision,
        pendingProviderGenesis: {
          receipt: { created: false, genesisId: admitted.genesisId, goalId: admitted.goalId,
            goalVersionId: admitted.goalVersionId, goalContractDigest: admitted.goalContractDigest,
            goalRepoBindingId: admitted.goalRepoBindingId, authorityRevision: admitted.authorityRevision },
          goalContractPayload: stored.contractPayload,
          canonicalRemoteIdentity: signed.canonicalRemoteIdentity, branch: signed.branch,
          inheritedHead: signed.inheritedHead, inheritedStatusDigest: signed.inheritedStatusDigest,
        },
      });
      expect(resumed).not.toHaveProperty("adoptedGoalBinding");
      await expect(prisma.genesisBootstrap.count({ where: { sessionId: session.sessionId } })).resolves.toBe(1);
      const inspection = await prisma.goalRepoBinding.findUniqueOrThrow({ where: { id: admitted.goalRepoBindingId } });
      while (Date.now() <= inspection.boundAt.getTime() + 5) await new Promise(resolve => setTimeout(resolve, 5));
      const objective = parseGoalContractPayloadV2(stored.contractPayload).objective;
      const observed = bundledRuntime
        ? await observeBundledCodexGoal(bundledRuntime, objective, admitted.goalId)
        : {
          providerGoalId: `local-provider-${randomUUID()}`, providerThreadId: `local-thread-${randomUUID()}`,
          objective, observedState: "ACTIVE" as const, observedAt: new Date().toISOString(),
        };
      const evidenceDigest = digestProviderGoalReadback(observed);
      if ("providerEvidenceDigest" in observed) expect(observed.providerEvidenceDigest).toBe(evidenceDigest);
      const proof = {
        attestationRequestVersion: 1 as const, workspaceId, sessionId: session.sessionId, deviceId, requestId: randomUUID(),
        issuedAt: new Date().toISOString(), nonce: randomUUID(), httpMethod: "POST" as const, requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
        providerReadback: { ...observed, providerEvidenceDigest: evidenceDigest },
      };
      const adoptionRequest = {
        ...scope, goalId: admitted.goalId, goalVersionId: admitted.goalVersionId, goalVersion: stored.version,
        goalRepoBindingId: admitted.goalRepoBindingId, providerGoalId: observed.providerGoalId, providerThreadId: observed.providerThreadId,
        sessionId: session.sessionId, deviceId, repositoryId, expectedAuthorityRevision: admitted.authorityRevision,
        canonicalRemoteIdentity: remote, branch: signed.branch, inheritedHead: signed.inheritedHead, inheritedStatusDigest: signed.inheritedStatusDigest,
        goalContractDigest: admitted.goalContractDigest, includeCapabilityPolicyV2: true, providerAttestationRequest: {
          ...proof, deviceKeySignature: sign(null, Buffer.from(canonicalProviderGoalBindingAttestationRequestBytes(proof)), keys.privateKey).toString("base64url"),
        },
      };
      const adopted = await post<{ goalRepoBindingId: string; capabilityPolicyV2: unknown }>("/v1/provider-goals/adoption", adoptionRequest);
      const reconnected = await post("/v1/control-sessions", { workspaceId, deviceId, projectRef: intentId });
      expect(reconnected).not.toHaveProperty("pendingProviderGenesis");
      expect(reconnected).toMatchObject({
        adoptedGoalBinding: {
          organizationId, workspaceId, sessionId: session.sessionId, repositoryId, authorityRevision: admitted.authorityRevision + 1,
          codexGoalId: observed.providerGoalId, goalId: admitted.goalId, goalVersionId: admitted.goalVersionId,
          goalRepoBindingId: adopted.goalRepoBindingId,
        },
      });
      expect(adopted.goalRepoBindingId).not.toBe(admitted.goalRepoBindingId);
      expect(adopted.capabilityPolicyV2).toMatchObject({
        sessionId: session.sessionId, workspaceId, deviceId, repositoryId,
        activeGoalRef: observed.providerGoalId, authorityRevision: admitted.authorityRevision + 1, defaultEffect: "DENY",
      });
      await expect(post(`/v1/workspaces/${workspaceId}/capability-policy`, {
        organizationId, expectedRevision: 0,
        overrides: [{ capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" }],
      }, 200, "PUT")).resolves.toMatchObject({ revision: 1 });
      const exchange = { endpointIdentity, exchangeVersion: 1, repositoryAlias: declared.canonicalAlias };
      expect(await post("/v1/plugin-access/exchange", exchange)).not.toHaveProperty("capabilityPolicyV2");
      const fresh = parseControlAccessExchangeResponse(await post("/v1/plugin-access/exchange", { ...exchange, includeCapabilityPolicyV2: true }));
      expect(fresh.capabilityPolicyV2).toMatchObject({
        sessionId: session.sessionId, workspaceId, deviceId, repositoryId, canonicalRepoPathHash: pathHash,
        activeGoalRef: observed.providerGoalId, authorityRevision: admitted.authorityRevision + 1, defaultEffect: "DENY",
        capabilities: [{ capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" }],
      });
      await expect(post("/v1/provider-goals/adoption", adoptionRequest)).resolves.toMatchObject({ goalRepoBindingId: adopted.goalRepoBindingId });
      await expect(prisma.engineeringExecutionJob.count({ where: { intentId, repositoryBindingId: adopted.goalRepoBindingId } })).resolves.toBe(1);
      const capability = await post<{ token: string }>(capabilityPath, { ttlSeconds: 120 });
      const bindingPath = `/v1/control-capabilities/goal-repo-bindings/current/${session.sessionId}`;
      const readBinding = (query: string) => cloud.inject({ method: "GET", url: bindingPath + query, headers: { authorization: `Bearer ${capability.token}` } });
      const liveBinding = await readBinding("?readbackVersion=2");
      expect(liveBinding.statusCode, liveBinding.body).toBe(200);
      expect(parseAuthoritativeGoalRepoBindingReadbackV2(liveBinding.json())).toMatchObject({
        goal: { goalId: admitted.goalId, codexGoalId: observed.providerGoalId },
        binding: { bindingId: adopted.goalRepoBindingId, legacyActiveGoalRef: observed.providerGoalId, repositoryId },
      });
      expect((await readBinding(`?readbackVersion=2&codexGoalId=${intentId}`)).statusCode).toBe(409);
      expect(projectGoalV2ExecutableVerification(parseGoalContractPayloadV2(stored.contractPayload))?.proofObligationBindings)
        .toEqual([{ obligationId: "candidate:proof", claimId: "candidate", semanticScope: "CANDIDATE_INTEGRITY_V1" }]);
      const claim = await post<{ job: { jobId: string } }>("/v1/engineering-execution-jobs/claim", { workspaceId, sessionId: session.sessionId, deviceId }, 200);
      expect(claim.job).toMatchObject({
        intentId, intentRevisionId: ready.revisionIdentity.revisionId, goalId: admitted.goalId,
        goalVersionId: admitted.goalVersionId, repositoryBindingId: adopted.goalRepoBindingId, deviceId, requestedPaths, status: "CLAIMED",
      });
      await expect(prisma.engineeringExecutionJob.count({ where: { intentId } })).resolves.toBe(1);
      const facts = {
        organizationId, workspaceId, sessionId: session.sessionId, deviceId, intentId, repositoryId,
        goalId: admitted.goalId, goalVersionId: admitted.goalVersionId, repositoryBindingId: adopted.goalRepoBindingId,
        branch: signed.branch, head: signed.inheritedHead, statusDigest: signed.inheritedStatusDigest,
        worktreeIdentity: { pathDigest: pathHash, device: "42", inode: "911", locationRevision: declared.locationRevision },
        requestId: randomUUID(), nonce: randomUUID(), issuedAt: new Date().toISOString(),
      };
      const request = {
        requestVersion: 1, purpose: "EXECUTION_ADMISSION", facts,
        signature: sign(null, Buffer.from(canonicalExecutionAdmissionObservationV1Bytes(facts)), keys.privateKey).toString("base64url"),
      };
      await expect(post("/v1/execution-admissions", request, 409)).resolves.toEqual({ error: "EXECUTION_SCOPE_NOT_ACTIVE" });
      const approvalPath = `/v1/goals/${admitted.goalId}/execution-scope-approvals`;
      const ownerReview = {
        workspaceId, goalVersionId: admitted.goalVersionId, repositoryBindingId: adopted.goalRepoBindingId,
        firstExecutionJobId: claim.job.jobId, allowedRelativePaths: approvedPaths,
        planPayload: {
          schema: "planloop.execution-plan", version: 2, operationClass: "SOURCE_MUTATION",
          action: "Update the approved isolated fixture to exercise the first Writer run",
        },
      };
      await expect(post(approvalPath, {
        ...ownerReview, allowedRelativePaths: [...approvedPaths, "components/planloop-mcp/tests"],
      }, 409)).resolves.toEqual({ error: "EXECUTION_SCOPE_JOB_PATHS_MISMATCH" });
      const [approval, replayedApproval] = await Promise.all([
        post<{ id: string; scopeDigest: string }>(approvalPath, ownerReview),
        post<{ id: string; scopeDigest: string }>(approvalPath, ownerReview),
      ]);
      expect(replayedApproval).toEqual(approval);
      expect(approval).toMatchObject({ allowedRelativePaths: approvedPaths });
      await expect(prisma.executionScopeApprovalVersion.count({ where: { repositoryBindingId: adopted.goalRepoBindingId } })).resolves.toBe(1);
      await expect(post("/v1/execution-admissions", request, 403))
        .resolves.toEqual({ error: "EXECUTION_SOURCE_WRITE_NOT_ALLOWED" });
      await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: claim.job.jobId } }))
        .resolves.toMatchObject({ status: "CLAIMED", executionRunId: null, writerLeaseId: null });
      await expect(prisma.authoritySnapshotNonce.count({ where: { requestId: facts.requestId } })).resolves.toBe(0);
      await expect(prisma.auditEvent.count({
        where: { organizationId, resourceType: "WRITER_LEASE", resourceId: adopted.goalRepoBindingId, action: "WRITER_LEASE_ISSUED" },
      })).resolves.toBe(0);
      await expect(post(`/v1/workspaces/${workspaceId}/capability-policy`, {
        organizationId, expectedRevision: 1,
        overrides: [
          { capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" },
          { capabilityId: "LOCAL_SOURCE_WRITE", effect: "ALLOW" },
        ],
      }, 200, "PUT")).resolves.toMatchObject({ revision: 2 });
      const execution = await post<{ executionRunId: string; scopeApprovalId: string; writerLease: { leaseId: string } }>("/v1/execution-admissions", request);
      expect(execution).toMatchObject({ engineeringExecutionJobId: claim.job.jobId, scopeApprovalId: approval.id, scopeDigest: approval.scopeDigest,
        writerLease: { ownerId: deviceId, repositoryBindingId: adopted.goalRepoBindingId, allowedRelativePaths: approvedPaths, expectedHead: facts.head, epoch: 1, fencingToken: 1 },
      });
      await expect(post("/v1/execution-admissions", request, 200)).resolves.toEqual({ ...execution, reused: true });
      const directivePath = `/v1/execution-admissions/${facts.requestId}/trusted-intent`;
      await expect(post(directivePath, { requestedPaths }, 409)).resolves.toEqual({ error: "EXECUTION_SCOPE_EXPANSION_REQUIRED" });
      const trusted = await post<{ directiveIntent: unknown }>(directivePath, { requestedPaths: approvedPaths }, 200);
      expect(trusted.directiveIntent).toMatchObject({
        action: ownerReview.planPayload.action, operationClass: "SOURCE_MUTATION",
        requestedPaths: approvedPaths, approvedRelativePaths: approvedPaths, scopeDigest: approval.scopeDigest,
        writerLeaseId: execution.writerLease.leaseId, executionRunId: execution.executionRunId,
        repositoryBindingId: adopted.goalRepoBindingId,
      });
      await expect(prisma.engineeringExecutionJob.findUniqueOrThrow({ where: { id: claim.job.jobId } })).resolves.toMatchObject({
        status: "RUNNING", intentRevisionId: ready.revisionIdentity.revisionId, goalId: admitted.goalId,
        goalVersionId: admitted.goalVersionId, repositoryBindingId: adopted.goalRepoBindingId,
        executionRunId: execution.executionRunId, writerLeaseId: execution.writerLease.leaseId,
      });
      await expect(prisma.engineeringIntent.findUniqueOrThrow({ where: { id: intentId } })).resolves.toMatchObject({
        goalId: admitted.goalId, currentRevision: ready.revisionIdentity.revisionNumber,
      });
      await expect(prisma.engineeringIntentRevision.findUniqueOrThrow({
        where: { id: ready.revisionIdentity.revisionId },
      })).resolves.toMatchObject({ payloadDigest: engineeringIntentDigest(ready), payload: ready });
      await expect(prisma.goalVersion.findUniqueOrThrow({ where: { id: admitted.goalVersionId } }))
        .resolves.toMatchObject({ contractDigest: stored.contractDigest });
      await expect(prisma.goalRepoBinding.findUniqueOrThrow({ where: { id: adopted.goalRepoBindingId } }))
        .resolves.toMatchObject({ inheritedHead: signed.inheritedHead });

    } finally {
      await cloud.close();
      await prisma.$disconnect();
    }
  }, 30_000);
});
