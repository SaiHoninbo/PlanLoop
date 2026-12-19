import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  PROVIDER_GOAL_BINDING_ATTESTATION_TTL_MS,
  PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
  canonicalProviderGoalBindingAttestationRequestBytes,
  digestProviderGoalReadback,
  parseProviderGoalBindingAttestationRequest,
  type ProviderGoalBindingAttestation,
  type ProviderGoalBindingAttestationReadback,
  type ProviderGoalBindingAttestationRequest,
  type ProviderGoalReadback,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;

export const MAX_PROVIDER_OBSERVATION_AGE_MS = 5 * 60_000;
const DEVICE_PROOF_CLOCK_WINDOW_MS = 5 * 60_000;
const PROOF_NONCE_RETENTION_MS = 15 * 60_000;
const GOAL_AUTHORITY_ROLES = new Set(["workspace_owner", "workspace_admin"]);

export interface ProviderGoalBindingAttestationResult {
  readback: ProviderGoalBindingAttestationReadback;
  created: boolean;
}

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function isRetryableTransactionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "P2002" || code === "P2034";
}

function goalObjective(goalVersion: any): string {
  const payload = goalVersion?.contractPayload;
  const objective = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>).objective
    : null;
  if (typeof objective !== "string" || !objective.trim()) {
    fail("PROVIDER_BINDING_CONTRADICTION", "the active GoalVersion has no canonical objective");
  }
  return objective.trim();
}

function mapAttestation(row: any): ProviderGoalBindingAttestation {
  return {
    attestationId: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    goalId: row.goalId,
    goalRepoBindingId: row.goalRepoBindingId,
    providerThreadBindingId: row.providerThreadBindingId,
    sessionId: row.sessionId,
    deviceId: row.deviceId,
    membershipId: row.membershipId,
    repositoryId: row.repositoryId,
    goalVersionId: row.goalVersionId,
    goalVersion: row.goalVersion,
    goalContractDigest: row.goalContractDigest,
    providerGoalId: row.providerGoalId,
    providerThreadId: row.providerThreadId,
    objective: row.objective,
    observedState: "ACTIVE",
    observedAt: new Date(row.observedAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
    providerEvidenceDigest: row.providerEvidenceDigest,
    canonicalRemoteIdentity: row.canonicalRemoteIdentity,
    branch: row.branch,
    inheritedHead: row.inheritedHead,
    inheritedStatusDigest: row.inheritedStatusDigest,
    authorityRevision: row.authorityRevision,
    deviceRepositoryLocationId: row.deviceRepositoryLocationId,
    deviceRepositoryLocationRevision: row.deviceRepositoryLocationRevision,
    deviceRepositoryPathDigest: row.deviceRepositoryPathDigest,
    deviceRepositoryObservedAt: new Date(row.deviceRepositoryObservedAt).toISOString(),
    provenanceKind: PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
    proofRequestId: row.proofRequestId,
    proofIssuedAt: new Date(row.proofIssuedAt).toISOString(),
    deviceProofDigest: row.deviceProofDigest,
    attestedByUserId: row.attestedByUserId,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function result(row: any, classification: "VALID" | "PROVIDER_READBACK_DEGRADED", created: boolean): ProviderGoalBindingAttestationResult {
  return {
    created,
    readback: {
      classification,
      continueSameGoal: true,
      attestation: mapAttestation(row),
    },
  };
}

function assertDeviceProof(
  request: ProviderGoalBindingAttestationRequest,
  device: any,
  now: number,
): { proofIssuedAt: Date; deviceProofDigest: string } {
  if (request.deviceId !== device.id) fail("INVALID_DEVICE_PROOF", "the proof device is not bound to the control session", 401);
  const proofIssuedAtMs = Date.parse(request.issuedAt);
  if (!Number.isFinite(proofIssuedAtMs) || proofIssuedAtMs > now || now - proofIssuedAtMs > DEVICE_PROOF_CLOCK_WINDOW_MS) {
    fail("STALE_DEVICE_PROOF", "device proof is outside the bounded clock window", 401);
  }
  const { deviceKeySignature: _deviceKeySignature, ...unsignedRequest } = request;
  const canonicalBytes = canonicalProviderGoalBindingAttestationRequestBytes(unsignedRequest);
  try {
    const signature = Buffer.from(request.deviceKeySignature, "base64url");
    const publicKey = createPublicKey(device.publicKeyPem);
    if (
      publicKey.asymmetricKeyType !== "ed25519" ||
      signature.length !== 64 ||
      signature.toString("base64url") !== request.deviceKeySignature ||
      !verifySignature(null, Buffer.from(canonicalBytes), publicKey, signature)
    ) {
      fail("INVALID_DEVICE_PROOF", "device proof signature is invalid", 401);
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    fail("INVALID_DEVICE_PROOF", "device proof signature is invalid", 401);
  }
  return {
    proofIssuedAt: new Date(proofIssuedAtMs),
    deviceProofDigest: createHash("sha256").update(canonicalBytes).digest("hex"),
  };
}

function assertObservationIntegrity(readback: ProviderGoalReadback, binding: any, now: number, proofIssuedAt: Date): Date {
  const observedAtMs = Date.parse(readback.observedAt);
  if (!Number.isFinite(observedAtMs) || observedAtMs > now) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider observation timestamp is invalid or in the future", 400);
  }
  if (observedAtMs < new Date(binding.boundAt).getTime()) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider observation predates the current Goal repository binding", 400);
  }
  if (observedAtMs > proofIssuedAt.getTime()) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider observation is newer than its device proof", 400);
  }
  const { providerEvidenceDigest: _providerEvidenceDigest, ...canonicalReadback } = readback;
  if (digestProviderGoalReadback(canonicalReadback) !== readback.providerEvidenceDigest) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider evidence digest does not match canonical metadata", 400);
  }
  return new Date(observedAtMs);
}

function assertFreshObservation(observedAt: Date, now: number): void {
  if (now - observedAt.getTime() > MAX_PROVIDER_OBSERVATION_AGE_MS) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider observation is outside the bounded freshness window", 400);
  }
}

function assertCurrentAttestation(row: any, authority: AuthorityState): void {
  const { membership, session, device, binding, goal, goalVersion, repository, repositoryLocation, thread } = authority;
  if (
    row.organizationId !== session.organizationId ||
    row.workspaceId !== session.workspaceId ||
    row.goalId !== goal.id ||
    row.goalRepoBindingId !== binding.id ||
    row.providerThreadBindingId !== thread.id ||
    row.sessionId !== session.id ||
    row.deviceId !== device.id ||
    row.membershipId !== membership.id ||
    row.repositoryId !== repository.id ||
    row.goalVersionId !== goalVersion.id ||
    row.goalVersion !== goalVersion.version ||
    row.goalContractDigest !== goalVersion.contractDigest ||
    row.providerGoalId !== thread.providerGoalId ||
    row.providerThreadId !== thread.providerThreadId ||
    row.canonicalRemoteIdentity !== binding.canonicalRemoteIdentity ||
    row.branch !== binding.branch ||
    row.inheritedHead !== binding.inheritedHead ||
    row.inheritedStatusDigest !== binding.inheritedStatusDigest ||
    row.authorityRevision !== binding.authorityRevision ||
    row.deviceRepositoryLocationId !== repositoryLocation.id ||
    row.deviceRepositoryLocationRevision !== repositoryLocation.locationRevision ||
    row.deviceRepositoryPathDigest !== repositoryLocation.canonicalRepoPathHash ||
    new Date(row.deviceRepositoryObservedAt).getTime() !== new Date(repositoryLocation.observedAt).getTime() ||
    row.provenanceKind !== PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE ||
    session.currentGoalRepoBindingId !== binding.id ||
    session.authorityRevision !== binding.authorityRevision ||
    session.deviceId !== device.id ||
    session.membershipId !== membership.id ||
    session.repositoryId !== repository.id ||
    session.activeGoalRef !== goal.codexGoalId
  ) {
    fail("ATTESTATION_STALE", "the attested authority snapshot is no longer current");
  }
}

interface AuthorityState {
  organization: any;
  workspace: any;
  membership: any;
  session: any;
  device: any;
  binding: any;
  goal: any;
  goalVersion: any;
  repository: any;
  repositoryLocation: any;
  thread: any;
  latestAttestation: any | null;
}

async function readAndLockAuthority(
  tx: Tx,
  actorUserId: string,
  request: ProviderGoalBindingAttestationRequest,
  now: number,
): Promise<Omit<AuthorityState, "thread"> & { threads: any[] }> {
  const sessionProbe = await tx.controlSession.findUnique({ where: { id: request.sessionId } });
  if (!sessionProbe || sessionProbe.workspaceId !== request.workspaceId) fail("SESSION_NOT_ACTIVE", "control session is not active in the requested workspace");

  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${sessionProbe.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${request.workspaceId}::uuid AND "organizationId" = ${sessionProbe.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${actorUserId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid ORDER BY "id" ASC FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${request.sessionId}::uuid AND "organizationId" = ${sessionProbe.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;

  const organization = await tx.organization.findUnique({ where: { id: sessionProbe.organizationId } });
  const workspace = await tx.workspace.findUnique({ where: { id: request.workspaceId } });
  const membership = await tx.membership.findFirst({ where: { userId: actorUserId, workspaceId: request.workspaceId }, orderBy: { id: "asc" } });
  const session = await tx.controlSession.findUnique({ where: { id: request.sessionId } });

  if (!organization?.active || !workspace?.active || workspace.organizationId !== organization.id) {
    fail("MEMBERSHIP_NOT_AUTHORIZED", "organization and workspace authority must be active", 403);
  }
  if (!membership || membership.status !== "ACTIVE" || !GOAL_AUTHORITY_ROLES.has(membership.role) || session?.membershipId !== membership.id) {
    fail("MEMBERSHIP_NOT_AUTHORIZED", "an active bound workspace administrator is required", 403);
  }
  if (!session || session.status !== "ACTIVE" || !session.currentGoalRepoBindingId) {
    fail("SESSION_NOT_ACTIVE", "control session is not active or has no current Goal binding");
  }

  await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${session.deviceId}::uuid AND "organizationId" = ${session.organizationId}::uuid AND "workspaceId" = ${session.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${session.currentGoalRepoBindingId}::uuid AND "organizationId" = ${session.organizationId}::uuid AND "workspaceId" = ${session.workspaceId}::uuid FOR UPDATE`;
  const device = await tx.device.findUnique({ where: { id: session.deviceId } });
  const binding = await tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } });

  if (!device || device.status !== "ACTIVE" || device.membershipId !== membership.id || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId || !device.desktopLeaseExpiresAt || new Date(device.desktopLeaseExpiresAt).getTime() <= now) {
    fail("DESKTOP_LEASE_REQUIRED", "the bound session device requires an active desktop lease");
  }
  if (
    !binding ||
    binding.sessionId !== session.id ||
    binding.organizationId !== session.organizationId ||
    binding.workspaceId !== session.workspaceId ||
    binding.authorityRevision !== session.authorityRevision ||
    session.repositoryId !== binding.repositoryId ||
    session.activeGoalRef !== binding.legacyActiveGoalRef
  ) {
    fail("ATTESTATION_STALE", "the current Goal repository binding pointer or revision is stale");
  }

  await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${binding.goalId}::uuid AND "organizationId" = ${binding.organizationId}::uuid AND "workspaceId" = ${binding.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${binding.goalVersionId}::uuid AND "organizationId" = ${binding.organizationId}::uuid AND "workspaceId" = ${binding.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "LogicalRepository" WHERE "id" = ${binding.repositoryId}::uuid AND "organizationId" = ${binding.organizationId}::uuid AND "workspaceId" = ${binding.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "DeviceRepositoryLocation" WHERE "deviceId" = ${session.deviceId}::uuid AND "repositoryId" = ${binding.repositoryId}::uuid FOR UPDATE`;

  const goal = await tx.goal.findUnique({ where: { id: binding.goalId } });
  const goalVersion = await tx.goalVersion.findUnique({ where: { id: binding.goalVersionId } });
  const repository = await tx.logicalRepository.findUnique({ where: { id: binding.repositoryId } });
  const repositoryLocation = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: session.deviceId, repositoryId: binding.repositoryId } } });

  if (!goal || goal.organizationId !== binding.organizationId || goal.workspaceId !== binding.workspaceId) fail("GOAL_NOT_FOUND", "the bound Goal was not found", 404);
  if (goal.status !== "ACTIVE" || goal.runtimeDisposition) fail("GOAL_TERMINAL", "a terminal Goal cannot receive a provider binding attestation");
  if (!goalVersion || goalVersion.goalId !== goal.id || goalVersion.status !== "ACTIVE" || goalVersion.organizationId !== goal.organizationId || goalVersion.workspaceId !== goal.workspaceId || goalVersion.version !== binding.goalVersion) {
    fail("ATTESTATION_STALE", "the bound GoalVersion is no longer active");
  }
  if (!repository || repository.status !== "ACTIVE" || repository.organizationId !== binding.organizationId || repository.workspaceId !== binding.workspaceId || repository.normalizedRemoteIdentity !== binding.canonicalRemoteIdentity || repository.defaultBranch !== binding.branch) {
    fail("REPOSITORY_AUTHORITY_INVALID", "repository identity is not active or no longer matches the binding", 403);
  }
  if (!repositoryLocation || repositoryLocation.organizationId !== binding.organizationId || repositoryLocation.workspaceId !== binding.workspaceId || repositoryLocation.membershipId !== membership.id || repositoryLocation.deviceId !== device.id || repositoryLocation.repositoryId !== repository.id) {
    fail("REPOSITORY_AUTHORITY_INVALID", "the active device has no authoritative local repository declaration", 403);
  }

  if (request.providerReadback === null) {
    await tx.$queryRaw`SELECT "id" FROM "ProviderThreadBinding" WHERE "goalId" = ${goal.id}::uuid ORDER BY "id" ASC FOR UPDATE`;
  } else {
    await tx.$queryRaw`SELECT "id" FROM "ProviderThreadBinding" WHERE "goalId" = ${goal.id}::uuid OR "providerGoalId" = ${request.providerReadback.providerGoalId} OR "providerThreadId" = ${request.providerReadback.providerThreadId} ORDER BY "id" ASC FOR UPDATE`;
  }
  await tx.$queryRaw`SELECT "id" FROM "ProviderGoalBindingAttestation" WHERE "goalRepoBindingId" = ${binding.id}::uuid ORDER BY "expiresAt" DESC, "createdAt" DESC FOR UPDATE`;
  const threads = await tx.providerThreadBinding.findMany({
    where: request.providerReadback === null
      ? { goalId: goal.id }
      : {
          OR: [
            { goalId: goal.id },
            { providerGoalId: request.providerReadback.providerGoalId },
            { providerThreadId: request.providerReadback.providerThreadId },
          ],
        },
    orderBy: { id: "asc" },
  });
  const latestAttestation = await tx.providerGoalBindingAttestation.findFirst({
    where: { goalRepoBindingId: binding.id, organizationId: goal.organizationId, workspaceId: goal.workspaceId },
    orderBy: [{ expiresAt: "desc" }, { createdAt: "desc" }],
  });

  return { organization, workspace, membership, session, device, binding, goal, goalVersion, repository, repositoryLocation, threads, latestAttestation };
}

function exactThread(threads: any[], goal: any, readback: ProviderGoalReadback): any | null {
  const candidates = threads.filter(thread => thread.providerGoalId === readback.providerGoalId || thread.providerThreadId === readback.providerThreadId);
  if (candidates.length === 0) return null;
  if (candidates.length !== 1) fail("PROVIDER_BINDING_CONTRADICTION", "provider Goal and thread identities resolve to different bindings");
  const thread = candidates[0];
  if (thread.goalId !== goal.id || thread.organizationId !== goal.organizationId || thread.workspaceId !== goal.workspaceId || thread.providerGoalId !== readback.providerGoalId || thread.providerThreadId !== readback.providerThreadId) {
    fail("PROVIDER_BINDING_CONTRADICTION", "provider Goal or thread is bound to another authority scope");
  }
  if (!thread.reusable || thread.terminalDisposition || thread.terminalAt) fail("PROVIDER_THREAD_NOT_REUSABLE", "provider thread is terminal or fenced");
  return thread;
}

function assertProviderIdentity(authority: Omit<AuthorityState, "thread">, readback: ProviderGoalReadback): void {
  const objective = goalObjective(authority.goalVersion);
  if (authority.goal.codexGoalId !== readback.providerGoalId || authority.binding.legacyActiveGoalRef !== readback.providerGoalId || objective !== readback.objective) {
    fail("PROVIDER_BINDING_CONTRADICTION", "provider Goal identity or objective contradicts the current Goal binding");
  }
}

async function consumeProviderEvidenceProof(
  tx: Tx,
  authority: Omit<AuthorityState, "thread">,
  request: ProviderGoalBindingAttestationRequest,
  proof: { proofIssuedAt: Date },
  attestationId: string,
  providerEvidenceDigest: string,
): Promise<void> {
  await tx.providerGoalBindingAttestationNonce.create({
    data: {
      id: randomUUID(),
      organizationId: authority.binding.organizationId,
      workspaceId: authority.binding.workspaceId,
      deviceId: authority.device.id,
      sessionId: authority.session.id,
      attestationId,
      requestId: request.requestId,
      nonce: request.nonce,
      providerEvidenceDigest,
      proofIssuedAt: proof.proofIssuedAt,
      retentionExpiresAt: new Date(proof.proofIssuedAt.getTime() + PROOF_NONCE_RETENTION_MS),
    },
  });
}

async function transactOnTx(
  tx: Tx,
  actorUserId: string,
  request: ProviderGoalBindingAttestationRequest,
  now: number,
): Promise<ProviderGoalBindingAttestationResult> {
    const locked = await readAndLockAuthority(tx, actorUserId, request, now);
    const proof = assertDeviceProof(request, locked.device, now);

    if (request.providerReadback === null) {
      const row = locked.latestAttestation;
      if (!row || new Date(row.expiresAt).getTime() <= now) {
        fail("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "a fresh ACTIVE provider readback is required");
      }
      const thread = locked.threads.find(candidate => candidate.id === row.providerThreadBindingId);
      if (!thread) fail("ATTESTATION_STALE", "the attested provider thread binding no longer exists");
      if (!thread.reusable || thread.terminalDisposition || thread.terminalAt) fail("PROVIDER_THREAD_NOT_REUSABLE", "provider thread is terminal or fenced");
      const authority: AuthorityState = { ...locked, thread };
      assertCurrentAttestation(row, authority);
      if (row.objective !== goalObjective(locked.goalVersion) || row.providerGoalId !== locked.goal.codexGoalId) {
        fail("PROVIDER_BINDING_CONTRADICTION", "the persisted provider identity contradicts the current Goal");
      }
      return result(row, "PROVIDER_READBACK_DEGRADED", false);
    }

    const readback = request.providerReadback;
    await tx.$queryRaw`SELECT "id" FROM "ProviderGoalBindingAttestationNonce" WHERE "deviceId" = ${locked.device.id}::uuid AND ("nonce" = ${request.nonce} OR "requestId" = ${request.requestId}::uuid) ORDER BY "id" ASC FOR UPDATE`;
    const replayedProof = await tx.providerGoalBindingAttestationNonce.findFirst({
      where: {
        deviceId: locked.device.id,
        OR: [{ nonce: request.nonce }, { requestId: request.requestId }],
      },
    });
    if (replayedProof) fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "the signed provider observation request was already consumed");

    assertProviderIdentity(locked, readback);
    const observedAt = assertObservationIntegrity(readback, locked.binding, now, proof.proofIssuedAt);
    let thread = exactThread(locked.threads, locked.goal, readback);
    const existing = await tx.providerGoalBindingAttestation.findUnique({
      where: {
        goalRepoBindingId_providerEvidenceDigest: {
          goalRepoBindingId: locked.binding.id,
          providerEvidenceDigest: readback.providerEvidenceDigest,
        },
      },
    });
    if (existing) {
      if (
        existing.providerGoalId !== readback.providerGoalId ||
        existing.providerThreadId !== readback.providerThreadId ||
        existing.objective !== readback.objective ||
        new Date(existing.observedAt).toISOString() !== readback.observedAt ||
        existing.observedState !== "ACTIVE" ||
        existing.observedState !== readback.observedState
      ) {
        fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "provider evidence digest was reused with different canonical metadata");
      }
      if (!thread) fail("ATTESTATION_STALE", "the attested provider thread binding no longer exists");
      const authority: AuthorityState = { ...locked, thread };
      assertCurrentAttestation(existing, authority);
      if (new Date(existing.expiresAt).getTime() <= now) fail("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "the attestation has expired and requires a fresh ACTIVE readback");
      await consumeProviderEvidenceProof(tx, locked, request, proof, existing.id, readback.providerEvidenceDigest);
      return result(existing, "VALID", false);
    }

    assertFreshObservation(observedAt, now);
    if (readback.observedState !== "ACTIVE") {
      if (!thread) fail("PROVIDER_BINDING_CONTRADICTION", "a terminal provider observation has no matching provider thread binding");
      if (readback.observedState === "BLOCKED") fail("PROVIDER_GOAL_BLOCKED", "the provider Goal is blocked");
      fail("PROVIDER_GOAL_COMPLETE", "provider completion does not establish PlanLoop or PM completion");
    }
    if (!thread) {
      thread = await tx.providerThreadBinding.create({
        data: {
          id: randomUUID(),
          organizationId: locked.goal.organizationId,
          workspaceId: locked.goal.workspaceId,
          goalId: locked.goal.id,
          providerGoalId: readback.providerGoalId,
          providerThreadId: readback.providerThreadId,
          reusable: true,
          actorUserId,
        },
      });
    }

    const attestationId = randomUUID();
    const row = await tx.providerGoalBindingAttestation.create({
      data: {
        id: attestationId,
        organizationId: locked.binding.organizationId,
        workspaceId: locked.binding.workspaceId,
        goalId: locked.binding.goalId,
        goalRepoBindingId: locked.binding.id,
        providerThreadBindingId: thread.id,
        sessionId: locked.binding.sessionId,
        deviceId: locked.device.id,
        membershipId: locked.membership.id,
        repositoryId: locked.binding.repositoryId,
        goalVersionId: locked.goalVersion.id,
        goalVersion: locked.goalVersion.version,
        goalContractDigest: locked.goalVersion.contractDigest,
        providerGoalId: readback.providerGoalId,
        providerThreadId: readback.providerThreadId,
        objective: readback.objective,
        observedState: "ACTIVE",
        observedAt,
        expiresAt: new Date(observedAt.getTime() + PROVIDER_GOAL_BINDING_ATTESTATION_TTL_MS),
        providerEvidenceDigest: readback.providerEvidenceDigest,
        canonicalRemoteIdentity: locked.binding.canonicalRemoteIdentity,
        branch: locked.binding.branch,
        inheritedHead: locked.binding.inheritedHead,
        inheritedStatusDigest: locked.binding.inheritedStatusDigest,
        authorityRevision: locked.binding.authorityRevision,
        deviceRepositoryLocationId: locked.repositoryLocation.id,
        deviceRepositoryLocationRevision: locked.repositoryLocation.locationRevision,
        deviceRepositoryPathDigest: locked.repositoryLocation.canonicalRepoPathHash,
        deviceRepositoryObservedAt: locked.repositoryLocation.observedAt,
        provenanceKind: PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
        proofRequestId: request.requestId,
        proofIssuedAt: proof.proofIssuedAt,
        deviceProofDigest: proof.deviceProofDigest,
        attestedByUserId: actorUserId,
      },
    });
    await consumeProviderEvidenceProof(tx, locked, request, proof, attestationId, readback.providerEvidenceDigest);
    await tx.auditEvent.create({
      data: {
        organizationId: locked.binding.organizationId,
        actorUserId,
        action: "PROVIDER_GOAL_BINDING_ATTESTED",
        resourceType: "PROVIDER_GOAL_BINDING_ATTESTATION",
        resourceId: row.id,
        metadata: {
          classification: "VALID",
          goalId: locked.binding.goalId,
          goalRepoBindingId: locked.binding.id,
          providerThreadBindingId: thread.id,
          deviceId: locked.device.id,
          proofRequestId: request.requestId,
          deviceProofDigest: proof.deviceProofDigest,
          provenanceKind: PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
          providerEvidenceDigest: readback.providerEvidenceDigest,
          expiresAt: new Date(row.expiresAt).toISOString(),
        },
      },
    });
    return result(row, "VALID", true);
}

async function transact(
  prisma: Db,
  actorUserId: string,
  request: ProviderGoalBindingAttestationRequest,
  now: number,
): Promise<ProviderGoalBindingAttestationResult> {
  return prisma.$transaction((tx: Tx) => transactOnTx(tx, actorUserId, request, now), { isolationLevel: "Serializable" });
}

/**
 * Runs the attestation state machine inside an already-open serializable
 * transaction. The lifecycle resolver uses this to keep provider adoption,
 * repository binding, session authority, and the device-attested proof
 * atomic. Callers must provide a transaction opened with Serializable
 * isolation; this helper intentionally does not open a nested transaction.
 */
export async function attestProviderGoalBindingInTransaction(
  tx: Tx,
  actorUserId: string,
  input: unknown,
  now = Date.now(),
): Promise<ProviderGoalBindingAttestationResult> {
  let request: ProviderGoalBindingAttestationRequest;
  try {
    request = parseProviderGoalBindingAttestationRequest(input);
  } catch {
    fail("PROVIDER_OBSERVATION_INVALID", "provider Goal binding attestation request is invalid", 400);
  }
  return transactOnTx(tx, actorUserId, request, now);
}

export async function attestProviderGoalBinding(
  prisma: PrismaClient,
  actorUserId: string,
  input: unknown,
  now = Date.now(),
): Promise<ProviderGoalBindingAttestationResult> {
  let request: ProviderGoalBindingAttestationRequest;
  try {
    request = parseProviderGoalBindingAttestationRequest(input);
  } catch {
    fail("PROVIDER_OBSERVATION_INVALID", "provider Goal binding attestation request is invalid", 400);
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await transact(prisma as Db, actorUserId, request, now);
    } catch (error) {
      if (!isRetryableTransactionError(error)) throw error;
      if (attempt === 2) {
        throw new CloudDomainError("PROVIDER_ATTESTATION_CONCURRENCY_CONFLICT", "provider attestation could not be serialized", 409);
      }
    }
  }
  throw new CloudDomainError("PROVIDER_ATTESTATION_CONCURRENCY_CONFLICT", "provider attestation could not be serialized", 409);
}
