import { createHash, createSecretKey, generateKeyPairSync, randomUUID, sign as signBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canonicalEngineeringWorkStatusObservationBytes,
  canonicalEngineeringWorkStatusObservationV2Bytes,
  canonicalGoalVersionBytes,
  engineeringIntentDigest,
  type EngineeringWorkStatusObservationV2ProofPayload,
  type GoalContractPayload,
  type WriterLease,
} from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryAuthoritySnapshotStore } from "../src/authoritySnapshotService.js";
import { InMemoryDeviceStore, type DeviceRecord } from "../src/deviceService.js";
import { createEngineeringIntent } from "../src/engineeringIntentService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import {
  bindRepository,
  createControlSession,
  InMemoryControlPlaneStore,
  issueReadonlyCapability,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import {
  InMemoryWriterLeaseCustodyStore,
  type WriterLeaseCustodyStore,
} from "../src/writerLeaseRecoveryService.js";
import { HttpControlPlaneClient } from "../../../components/planloop-mcp/src/controlPlaneClient.js";
import {
  CloudEngineeringWorkStatusReader,
  createLiveManagedCodexExecutionIngress,
  CodexAppServerProcess,
  createExecutionBinding,
  FailClosedAdmission,
  GitIsolatedWorkspaceProvider,
  type CodexExecutionBinding,
  type IsolatedWorkspace,
  type ManagedExecutionRunBinding,
} from "../../../runtimes/codex-companion/src/index.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const deviceId = "55555555-5555-4555-8555-555555555555";
const membershipId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const repositoryId = "99999999-9999-4999-8999-999999999999";
const goalId = "66666666-6666-4666-8666-666666666666";
const goalVersionId = "77777777-7777-4777-8777-777777777777";
const bindingId = "88888888-8888-4888-8888-888888888888";
const intentId = "intent-live-authority-e2e-1";
const goalRef = "goal-live-authority-e2e-1";
const defaultCodexBinary = "/Applications/ChatGPT.app/Contents/Resources/codex";
const codexBinary = process.env.CODEX_BINARY ?? (existsSync(defaultCodexBinary) ? defaultCodexBinary : undefined);

const provider: ProviderCandidate = {
  id: "provider-live-authority-e2e",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: createSecretKey(Buffer.from("live-authority-e2e-provider-secret-32")),
};

function intentPayload() {
  return {
    kind: "planloop.engineering-intent",
    version: 1,
    intentId,
    state: "INTENT_DRAFT",
    originalHumanIntentReference: "human-live-authority-e2e",
    problem: "A managed execution needs one live authoritative readback.",
    desiredOutcome: "The Companion starts only after Cloud identity and custody match.",
    currentReality: "Local runtime must prove the full HTTP authority chain.",
    targetCapability: "Live authority local E2E runtime proof.",
    engineeringDelta: "Exercise the existing Cloud capability route through MCP and Companion.",
    nonGoals: ["production"],
    acceptance: [],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: { revisionId: "revision-live-authority-e2e-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  };
}

function intentPersistence() {
  const state: any = { heads: new Map<string, any>(), revisions: new Map<string, any>(), decisions: new Map<string, any>(), audits: [] as any[], goals: new Map<string, any>() };
  const tx: any = {
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    engineeringIntent: {
      findUnique: async ({ where }: any) => state.heads.get(where.id) ?? null,
      create: async ({ data }: any) => { state.heads.set(data.id, { ...data }); return data; },
      update: async ({ where, data }: any) => Object.assign(state.heads.get(where.id), data),
    },
    engineeringIntentRevision: {
      findUnique: async ({ where }: any) => state.revisions.get(`${where.intentId_revisionNumber.intentId}:${where.intentId_revisionNumber.revisionNumber}`) ?? null,
      create: async ({ data }: any) => { state.revisions.set(`${data.intentId}:${data.revisionNumber}`, { ...data }); return data; },
    },
    engineeringProposalDecision: { findFirst: async ({ where }: any) => [...state.decisions.values()].find((row: any) => row.intentId === where.intentId && row.intentRevision === where.intentRevision) ?? null },
    goal: { findUnique: async ({ where }: any) => state.goals.get(where.id) ?? null },
    auditEvent: { findUnique: async ({ where }: any) => state.audits.find((row: any) => row.id === where.id) ?? null },
  };
  return { state, $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

function goalContract(): GoalContractPayload {
  return { objective: "live authority local E2E", acceptanceCriteria: [], constraints: [], nonGoals: ["production"], stopConditions: [], verificationPolicy: {} };
}

function formalBinding(input: { branch: string; head: string; statusDigest: string }) {
  return {
    id: bindingId,
    organizationId,
    workspaceId,
    sessionId: "SESSION_PLACEHOLDER",
    goalId,
    goalVersionId,
    goalVersion: 1,
    legacyActiveGoalRef: goalRef,
    repositoryId,
    canonicalRemoteIdentity: "https://github.com/example/planloop.git",
    branch: input.branch,
    inheritedHead: input.head,
    inheritedStatusDigest: input.statusDigest,
    authorityRevision: 3,
    boundAt: new Date("2026-09-15T00:00:00.000Z"),
    boundByUserId: actorUserId,
  };
}

function bindingPrisma(input: { branch: string; head: string; statusDigest: string; sessionId: string }) {
  const binding = { ...formalBinding(input), sessionId: input.sessionId };
  const payload = goalContract();
  const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
  const session = {
    id: input.sessionId,
    organizationId,
    workspaceId,
    deviceId,
    membershipId,
    projectRef: intentId,
    repositoryId,
    activeGoalRef: goalRef,
    currentGoalRepoBindingId: bindingId,
    currentGoalRepoBindingOrganizationId: organizationId,
    currentGoalRepoBindingWorkspaceId: workspaceId,
    authorityRevision: 3,
    status: "ACTIVE",
    createdByUserId: actorUserId,
    closedAt: null,
    currentGoalRepoBinding: binding,
  };
  const tx: any = {
    controlSession: { findUnique: async () => session },
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: binding.branch }) },
    goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: goalRef, status: "ACTIVE", runtimeDisposition: null }) },
    goalVersion: { findUnique: async () => ({ id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest, contractSchemaVersion: 1 }) },
    goalLifecycleDisposition: { findUnique: async () => null },
    membership: { findUnique: async () => ({ id: membershipId, workspaceId, status: "ACTIVE", role: "workspace_owner" }) },
    device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE" }) },
  };
  return { $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

function fixedStatusDigest(): string {
  return createHash("sha256").update("").digest("hex");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

async function gitFixture(): Promise<{ path: string; head: string }> {
  const path = await mkdtemp(join(tmpdir(), "planloop-live-authority-e2e-"));
  execFileSync("git", ["init", "-q"], { cwd: path });
  execFileSync("git", ["config", "user.email", "planloop-e2e@example.test"], { cwd: path });
  execFileSync("git", ["config", "user.name", "PlanLoop E2E"], { cwd: path });
  await writeFile(join(path, "README.md"), "disposable live authority fixture\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: path });
  execFileSync("git", ["commit", "-qm", "fixture"], { cwd: path });
  return { path, head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: path, encoding: "utf8" }).trim() };
}

async function signedQuery(input: {
  sessionId: string;
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  query: {
    workspaceId: string;
    sessionId: string;
    intentId: string;
    deviceId: string;
    proofVersion?: "V1" | "V2";
    repositoryId?: string;
    goalId?: string;
    goalVersionId?: string;
    goalRepoBindingId?: string;
    currentBranch: string;
    currentHead: string;
    currentStatusDigest: string;
    worktreePathDigest?: string;
    worktreeDevice?: string;
    worktreeInode?: string;
    worktreeLocationRevision?: number;
  };
  counter: number;
}) {
  const requestId = `e2e-request-${input.counter}`;
  const nonce = `e2e-nonce-${input.counter}`;
  const issuedAt = new Date().toISOString();
  const unsigned = input.query.proofVersion === "V2"
    ? {
      proofVersion: "V2" as const,
      organizationId,
      workspaceId,
      sessionId: input.sessionId,
      deviceId,
      intentId,
      repositoryId: input.query.repositoryId ?? null,
      goalId: input.query.goalId ?? null,
      goalVersionId: input.query.goalVersionId ?? null,
      goalRepoBindingId: input.query.goalRepoBindingId ?? null,
      currentBranch: input.query.currentBranch,
      currentHead: input.query.currentHead,
      currentStatusDigest: input.query.currentStatusDigest,
      worktreeIdentity: {
        pathDigest: input.query.worktreePathDigest ?? null,
        device: input.query.worktreeDevice ?? null,
        inode: input.query.worktreeInode ?? null,
        locationRevision: input.query.worktreeLocationRevision ?? null,
      },
      requestId,
      nonce,
      issuedAt,
    } satisfies EngineeringWorkStatusObservationV2ProofPayload
    : {
      organizationId,
      workspaceId,
      sessionId: input.sessionId,
      deviceId,
      intentId,
      currentBranch: input.query.currentBranch,
      currentHead: input.query.currentHead,
      currentStatusDigest: input.query.currentStatusDigest,
      requestId,
      nonce,
      issuedAt,
    };
  const canonical = input.query.proofVersion === "V2"
    ? canonicalEngineeringWorkStatusObservationV2Bytes(unsigned as EngineeringWorkStatusObservationV2ProofPayload)
    : canonicalEngineeringWorkStatusObservationBytes(unsigned);
  const signature = signBytes(null, Buffer.from(canonical), input.privateKey).toString("base64url");
  return {
    ...input.query,
    observationRequestId: requestId,
    observationNonce: nonce,
    observationIssuedAt: issuedAt,
    observationDeviceKeySignature: signature,
  };
}

class ToggleableWriterLeaseStore implements WriterLeaseCustodyStore {
  active = true;
  constructor(private readonly inner: InMemoryWriterLeaseCustodyStore) {}
  listEvents(scope: Parameters<InMemoryWriterLeaseCustodyStore["listEvents"]>[0]) { return this.active ? this.inner.listEvents(scope) : Promise.resolve([]); }
  appendEvent(event: Parameters<InMemoryWriterLeaseCustodyStore["appendEvent"]>[0]) { return this.inner.appendEvent(event); }
  withScopeLock<T>(scope: Parameters<InMemoryWriterLeaseCustodyStore["withScopeLock"]>[0], work: (store: WriterLeaseCustodyStore) => Promise<T>): Promise<T> { return work(this); }
}

describe("live authority local E2E runtime", () => {
  it("proves HTTP capability → Cloud readback → MCP reader → managed ingress → real app-server and fails closed", { timeout: 120_000, skip: !codexBinary }, async () => {
    const fixture = await gitFixture();
    const codexHome = await mkdtemp(join(tmpdir(), "planloop-codex-home-e2e-"));
    const statusDigest = fixedStatusDigest();
    const branch = `planloop/live-authority-e2e-${randomUUID().slice(0, 8)}`;
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const devices = new InMemoryDeviceStore();
    const device: DeviceRecord = { id: deviceId, organizationId, workspaceId, membershipId, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), status: "ACTIVE", lastHeartbeatAt: null };
    await devices.saveDevice(device);

    const controlPlane = new InMemoryControlPlaneStore();
    controlPlane.addMembership(membershipId);
    controlPlane.addRepository({ id: repositoryId, organizationId, workspaceId, logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: "https://github.com/example/planloop.git", status: "ACTIVE" });
    controlPlane.addDeviceRepositoryDeclaration(membershipId, repositoryId, workspaceId, deviceId, { canonicalAlias: "planloop", canonicalRepoPathHash: createHash("sha256").update(fixture.path, "utf8").digest("hex") });
    const session = await createControlSession({ subject: actorUserId, normalizedIssuer: provider.normalizedIssuer, organizationId, membershipId, membershipActive: true, providerBindingId: provider.id, tenantClaimValue: null, claims: {} }, { workspaceId, deviceId, membershipId, projectRef: intentId }, controlPlane, devices);
    await bindRepository(session.id, repositoryId, controlPlane);
    await setActiveGoal(session.id, goalRef, controlPlane);
    const current = await controlPlane.getSession(session.id);
    if (!current) throw new Error("session fixture was not created");
    const formal = { ...current, currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId };
    (controlPlane as any).sessions.set(session.id, formal);
    controlPlane.addFormalGoalFilesystemAuthority(session.id);
    const worktreeStat = await stat(fixture.path);
    const worktreePathDigest = createHash("sha256").update(fixture.path, "utf8").digest("hex");

    const payload = intentPayload();
    const persistence = intentPersistence();
    await createEngineeringIntent(persistence, actorUserId, { organizationId, workspaceId, payload, payloadDigest: engineeringIntentDigest(payload as any) });

    const leaseIssuedAt = new Date(Date.now() - 1_000).toISOString();
    const lease: WriterLease = {
      contractVersion: 1,
      messageType: "writer.lease",
      leaseId: "lease-live-authority-e2e-1",
      ownerId: "writer-live-authority-e2e-1",
      repositoryBindingId: bindingId,
      executionRunId: "run-live-authority-e2e-1",
      scopeDigest: "a".repeat(64),
      expectedHead: fixture.head,
      allowedRelativePaths: ["README.md"],
      issuedAt: leaseIssuedAt,
      expiresAt: "2099-01-01T00:00:00.000Z",
      renewBy: "2098-12-01T00:00:00.000Z",
      epoch: 3,
      fencingToken: 7,
    };
    const leaseInner = new InMemoryWriterLeaseCustodyStore();
    leaseInner.seedLease({ organizationId, workspaceId, lease });
    const leaseStore = new ToggleableWriterLeaseStore(leaseInner);
    const authoritySnapshotStore = new InMemoryAuthoritySnapshotStore(controlPlane, devices);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      engineeringIntentPrisma: persistence,
      goalBindingPrisma: bindingPrisma({ branch, head: fixture.head, statusDigest, sessionId: session.id }),
      controlPlaneStore: controlPlane,
      writerLeaseCustody: leaseStore,
      authoritySnapshotStore,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId: actorUserId }),
    });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = new HttpControlPlaneClient(address, 10_000);
    const issued = await issueReadonlyCapability(session.id, { ttlSeconds: 300 }, controlPlane);
    const baseQuery = {
      workspaceId,
      sessionId: session.id,
      intentId,
      deviceId,
      proofVersion: "V2" as const,
      repositoryId,
      goalId,
      goalVersionId,
      goalRepoBindingId: bindingId,
      currentBranch: branch,
      currentHead: fixture.head,
      currentStatusDigest: statusDigest,
      worktreePathDigest,
      worktreeDevice: String(worktreeStat.dev),
      worktreeInode: String(worktreeStat.ino),
      worktreeLocationRevision: 1,
    };
    let counter = 0;
    const readbacks: Record<string, unknown>[] = [];
    const acquire = async (query: any) => {
      const proof = await signedQuery({ sessionId: session.id, privateKey, query, counter: ++counter });
      const value = await client.getEngineeringWorkStatus(issued.token, proof);
      readbacks.push(value);
      return value;
    };
    const reader = new CloudEngineeringWorkStatusReader(acquire, baseQuery);
    const delegate = new (class extends FailClosedAdmission {
      terminalRecorded = false;
      async recordTerminalAfterTurn() { this.terminalRecorded = true; }
    })();
    const workspaceProvider = new GitIsolatedWorkspaceProvider(fixture.path, tmpdir());
    const live = createLiveManagedCodexExecutionIngress({
      provider: workspaceProvider,
      reader,
      delegate,
      createTransport: context => new CodexAppServerProcess({ binaryPath: codexBinary!, cwd: context.repositoryPath, timeoutMs: 30_000, env: { ...process.env, CODEX_HOME: codexHome } }),
    });
    const runBinding: ManagedExecutionRunBinding & { branchRef: string } = {
      goalVersionId,
      repositoryBindingId: bindingId,
      expectedBranch: branch,
      branchRef: branch,
      execution: { goalVersionId, repositoryBindingId: bindingId, executionRunId: lease.executionRunId, expectedHead: fixture.head, leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken },
    };
    const before = execFileSync("git", ["status", "--porcelain=v2", "--untracked-files=all"], { cwd: fixture.path, encoding: "utf8" });
    let after = "";
    try {
      await live.ingress.run(runBinding, {
        goal: goalRef,
        action: "Run the bounded read-only engineering probe",
        scope: ["apps/cloud/tests/liveAuthorityLocalE2E.test.ts"],
        source: "PM_DIRECTIVE",
        authority: { kind: "PM_DIRECTIVE", verified: true, authorityRef: "pm-directive-live-e2e-v1" },
        directiveText: "NEXT_EXECUTION_DIRECTIVE: GO",
        materialGate: "NONE",
      }, async ({ host, workspace }) => {
        expect(workspace.requireIsolatedWorkspace).toBe(true);
        expect(workspace.branchRef).toBe(branch);
        expect(workspace.lease).toMatchObject({ leaseId: lease.leaseId, epoch: 3, fencingToken: 7 });
        expect(workspace.authorityReadback.binding.worktreeIdentity).toBe("PROVEN");
        await host.start();
        const turnId = await host.startTurn([{ type: "text", text: "Run a bounded read-only probe: execute /bin/zsh -lc 'sleep 4' in this disposable repository, then reply READY. Do not modify files." }]);
        expect(turnId).toMatch(/^[0-9a-f-]{36}$/i);
        await new Promise(resolve => setTimeout(resolve, 1_000));
        const proof = await host.fenceAndInterrupt();
        expect(proof?.status).toBe("interrupted");
        expect(proof?.threadId).toBe(host.currentBinding.threadId);
        expect(proof?.turnId).toBe(turnId);
        await host.recordTerminalAfterTurn(proof);
        expect(delegate.terminalRecorded).toBe(true);
      });
      after = execFileSync("git", ["status", "--porcelain=v2", "--untracked-files=all"], { cwd: fixture.path, encoding: "utf8" });
      expect(after).toBe(before);
      expect(live.lifecycle.activeWorkspace).toBeUndefined();
      expect(readbacks.length).toBeGreaterThanOrEqual(4);
      expect(readbacks.at(-1)).toMatchObject({
        authority: "CLOUD_AUTHORITATIVE",
        source: "CLOUD_CONTROL_PLANE",
        freshness: "FRESH",
        executionAuthority: false,
        automaticContinuation: false,
        localObservationAttestation: { status: "ATTESTED", proofVersion: "V2" },
        localObservation: { coherence: "COHERENT", worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN" },
        identity: { workspaceId, sessionId: session.id, deviceId, authorityRevision: 3 },
        goal: { goalVersionId, goalRef },
        repository: { repositoryId, repositoryBindingId: bindingId, branch, currentBranch: branch, currentHead: fixture.head },
        writer: { status: "ACTIVE", writerAuthority: "ACTIVE", leaseId: lease.leaseId, epoch: 3, fencingToken: 7 },
      });

      const workspaceEvidence: IsolatedWorkspace & { branchRef: string } = { path: join(tmpdir(), "live-authority-e2e-proof"), canonicalPath: fixture.path, baselineHead: fixture.head, branchRef: branch };
      const executionBinding = live.authority;
      const bound = runBinding.execution;
      const makeBinding = (overrides: Partial<typeof bound> = {}): CodexExecutionBinding => createExecutionBinding({ ...bound, ...overrides });
      await expect(executionBinding.read(makeBinding({ repositoryBindingId: "other-repository-binding" }), workspaceEvidence, branch)).rejects.toThrow(/LIVE_AUTHORITY_NOT_PROVEN/);
      await expect(executionBinding.read(makeBinding(), workspaceEvidence, "other-branch")).rejects.toThrow(/LIVE_AUTHORITY_NOT_PROVEN/);
      await expect(executionBinding.read(makeBinding({ expectedHead: "b".repeat(40) }), workspaceEvidence, branch)).rejects.toThrow(/LIVE_AUTHORITY_NOT_PROVEN/);
      leaseStore.active = false;
      await expect(executionBinding.read(makeBinding(), workspaceEvidence, branch)).rejects.toThrow(/LIVE_AUTHORITY_NOT_PROVEN/);
      leaseStore.active = true;

      await expect(client.getEngineeringWorkStatus(issued.token, { ...baseQuery, sessionId: randomUUID() })).rejects.toMatchObject({ code: "CAPABILITY_STALE" });
      await expect(client.getEngineeringWorkStatus(issued.token, { ...baseQuery, workspaceId: "33333333-3333-4333-8333-333333333333" })).rejects.toMatchObject({ code: "CAPABILITY_STALE" });
      (controlPlane as any).sessions.set(session.id, { ...(await controlPlane.getSession(session.id))!, authorityRevision: 4 });
      controlPlane.addFormalGoalFilesystemAuthority(session.id, { authorityRevision: 4 });
      await expect(client.getEngineeringWorkStatus(issued.token, baseQuery)).rejects.toMatchObject({ code: "CAPABILITY_STALE" });
      (controlPlane as any).sessions.set(session.id, { ...(await controlPlane.getSession(session.id))!, authorityRevision: 3 });
      controlPlane.addFormalGoalFilesystemAuthority(session.id, { authorityRevision: 3 });
      const capabilityHash = hashToken(issued.token);
      const capability = (controlPlane as any).capabilities.get(capabilityHash);
      (controlPlane as any).capabilities.set(capabilityHash, { ...capability, expiresAt: Date.now() - 1 });
      await expect(client.getEngineeringWorkStatus(issued.token, baseQuery)).rejects.toMatchObject({ code: "CAPABILITY_EXPIRED" });
    } finally {
      await app.close();
      await rm(codexHome, { recursive: true, force: true });
      await rm(fixture.path, { recursive: true, force: true });
    }
  });
});
