import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  canonicalProviderGoalBindingAttestationRequestBytes,
  digestProviderGoalReadback,
  ENGINEERING_INTENT_KIND,
  GOAL_CONTRACT_SCHEMA_VERSION_V2,
  PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE,
  parseProviderGoalBindingAttestationRequest,
  parseProviderGoalBindingAttestationReadback,
  type ProviderGoalBindingAttestationRequest,
  type ProviderGoalBindingAttestationReadback,
} from "@planloop/shared-contracts";
import { linkEngineeringIntentGoalInTransaction } from "./engineeringIntentService.js";
import { CloudDomainError } from "./errors.js";
import { attestProviderGoalBindingInTransaction } from "./providerGoalBindingAttestationService.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;

// This operation is intentionally bound to the already PM-accepted immutable
// Subject Hash candidate. A caller cannot use the resolver to introduce a
// replacement candidate or silently hand off a different aggregate.
export const FROZEN_SUBJECT_HASH_CANDIDATE_DIGEST = "4fe4aca89fcd61dd05bb3399c38fb8b0b6a42037d5f7fbfb164190c6bf98af25" as const;
export const LIFECYCLE_RESOLVER_OBJECTIVE = "PLANLOOP_LIFECYCLE_RESOLVER_BOOTSTRAP_PROVIDER_ADOPTION_AND_ADMIN_RECOVERY_V1" as const;

export interface ProviderGoalAdoptionRequest {
  organizationId: string;
  workspaceId: string;
  planloopGoalRef: string;
  providerGoalId: string;
  providerThreadId: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  expectedAuthorityRevision: number;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  continuationCandidateDigest: string;
  providerAttestationRequest: unknown;
}

export interface ProviderGoalAdoptionReadback {
  classification: "PROVIDER_GOAL_ADOPTED";
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  goalRepoBindingId: string;
  providerThreadBindingId: string;
  sessionId: string;
  providerGoalId: string;
  providerThreadId: string;
  authorityRevision: number;
  continuationCandidateDigest: string;
  attestation: ProviderGoalBindingAttestationReadback;
}

/**
 * Generic provider adoption for a Goal that was already created by the
 * authoritative Genesis/bootstrap flow.  Unlike the historical lifecycle
 * resolver operation below, this contract deliberately has no candidate
 * digest or lifecycle-resolver objective: the active GoalVersion is the sole
 * source of objective authority.
 */
export interface GenericProviderGoalAdoptionRequest {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  goalRepoBindingId: string;
  providerGoalId: string;
  providerThreadId: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  expectedAuthorityRevision: number;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  goalContractDigest: string;
  providerAttestationRequest: unknown;
}

export interface GenericProviderGoalAdoptionReadback {
  classification: "PROVIDER_GOAL_GENERIC_ADOPTED";
  goalId: string;
  goalVersionId: string;
  goalVersion: number;
  predecessorGoalRepoBindingId: string;
  goalRepoBindingId: string;
  providerThreadBindingId: string;
  sessionId: string;
  providerGoalId: string;
  providerThreadId: string;
  authorityRevision: number;
  attestation: ProviderGoalBindingAttestationReadback;
}

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function requiredText(value: unknown, field: string, max = 2048): string {
  if (typeof value !== "string") fail("LIFECYCLE_RESOLVER_INPUT_INVALID", `${field} must be a string`, 400);
  const normalized = value.trim();
  if (!normalized || normalized.length > max) fail("LIFECYCLE_RESOLVER_INPUT_INVALID", `${field} is invalid`, 400);
  return normalized;
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function assertDigest(value: unknown, field: string): string {
  const normalized = requiredText(value, field, 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) fail("LIFECYCLE_RESOLVER_INPUT_INVALID", `${field} must be a SHA-256 digest`, 400);
  return normalized;
}

function assertUuid(value: unknown, field: string): string {
  const normalized = requiredText(value, field, 64).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    fail("LIFECYCLE_RESOLVER_INPUT_INVALID", `${field} must be a UUID`, 400);
  }
  return normalized;
}

function assertActorMembership(membership: any | null, actorUserId: string, workspaceId: string): void {
  if (!membership || membership.userId !== actorUserId || membership.workspaceId !== workspaceId || membership.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
    fail("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace administrator is required", 403);
  }
}

function assertProviderAttestationShape(
  input: ProviderGoalAdoptionRequest,
): ProviderGoalBindingAttestationRequest {
  let request: ProviderGoalBindingAttestationRequest;
  try {
    request = parseProviderGoalBindingAttestationRequest(input.providerAttestationRequest);
  } catch {
    fail("PROVIDER_OBSERVATION_INVALID", "a signed fresh provider Goal readback is required", 400);
  }
  if (request.workspaceId !== input.workspaceId || request.sessionId !== input.sessionId || request.deviceId !== input.deviceId) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider proof scope does not match the adoption request", 400);
  }
  if (!request.providerReadback || request.providerReadback.observedState !== "ACTIVE") {
    fail("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "a fresh ACTIVE provider Goal readback is required", 409);
  }
  if (request.providerReadback.objective !== LIFECYCLE_RESOLVER_OBJECTIVE) {
    fail("GOAL_OBJECTIVE_MISMATCH", "provider Goal objective does not match the lifecycle resolver contract", 409);
  }
  if (request.providerReadback.providerGoalId !== input.providerGoalId || request.providerReadback.providerThreadId !== input.providerThreadId) {
    fail("PROVIDER_BINDING_CONTRADICTION", "provider Goal/thread identity does not match the adoption request", 409);
  }
  return request;
}

function assertGenericProviderAttestationShape(
  input: GenericProviderGoalAdoptionRequest,
): ProviderGoalBindingAttestationRequest {
  let request: ProviderGoalBindingAttestationRequest;
  try {
    request = parseProviderGoalBindingAttestationRequest(input.providerAttestationRequest);
  } catch {
    fail("PROVIDER_OBSERVATION_INVALID", "a signed fresh provider Goal readback is required", 400);
  }
  if (request.workspaceId !== input.workspaceId || request.sessionId !== input.sessionId || request.deviceId !== input.deviceId) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider proof scope does not match the adoption request", 400);
  }
  if (!request.providerReadback || request.providerReadback.observedState !== "ACTIVE") {
    fail("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "a fresh ACTIVE provider Goal readback is required", 409);
  }
  if (request.providerReadback.providerGoalId !== input.providerGoalId || request.providerReadback.providerThreadId !== input.providerThreadId) {
    fail("PROVIDER_BINDING_CONTRADICTION", "provider Goal/thread identity does not match the adoption request", 409);
  }
  return request;
}

const REPLAY_PROOF_CLOCK_WINDOW_MS = 5 * 60_000;

function adoptionRequestDigest(input: ProviderGoalAdoptionRequest, providerAttestationRequest: ProviderGoalBindingAttestationRequest): string {
  return sha256({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    planloopGoalRef: input.planloopGoalRef,
    providerGoalId: input.providerGoalId,
    providerThreadId: input.providerThreadId,
    sessionId: input.sessionId,
    deviceId: input.deviceId,
    membershipId: input.membershipId,
    repositoryId: input.repositoryId,
    expectedAuthorityRevision: input.expectedAuthorityRevision,
    canonicalRemoteIdentity: input.canonicalRemoteIdentity,
    branch: input.branch,
    inheritedHead: input.inheritedHead,
    inheritedStatusDigest: input.inheritedStatusDigest,
    continuationCandidateDigest: input.continuationCandidateDigest,
    providerAttestationRequest,
  });
}

function genericAdoptionRequestDigest(
  input: GenericProviderGoalAdoptionRequest,
  providerAttestationRequest: ProviderGoalBindingAttestationRequest,
): string {
  return sha256({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    goalId: input.goalId,
    goalVersionId: input.goalVersionId,
    goalVersion: input.goalVersion,
    goalRepoBindingId: input.goalRepoBindingId,
    providerGoalId: input.providerGoalId,
    providerThreadId: input.providerThreadId,
    sessionId: input.sessionId,
    deviceId: input.deviceId,
    membershipId: input.membershipId,
    repositoryId: input.repositoryId,
    expectedAuthorityRevision: input.expectedAuthorityRevision,
    canonicalRemoteIdentity: input.canonicalRemoteIdentity,
    branch: input.branch,
    inheritedHead: input.inheritedHead,
    inheritedStatusDigest: input.inheritedStatusDigest,
    goalContractDigest: input.goalContractDigest,
    providerAttestationRequest,
  });
}

function assertReplayProof(request: ProviderGoalBindingAttestationRequest, row: any, device: any, now: number): void {
  const proofIssuedAtMs = Date.parse(request.issuedAt);
  if (!Number.isFinite(proofIssuedAtMs) || proofIssuedAtMs > now || now - proofIssuedAtMs > REPLAY_PROOF_CLOCK_WINDOW_MS) {
    fail("STALE_DEVICE_PROOF", "the replayed device proof is outside the bounded clock window", 401);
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
      fail("INVALID_DEVICE_PROOF", "the replayed device proof signature is invalid", 401);
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    fail("INVALID_DEVICE_PROOF", "the replayed device proof signature is invalid", 401);
  }
  const proofDigest = createHash("sha256").update(canonicalBytes).digest("hex");
  if (row.proofRequestId !== request.requestId || row.deviceProofDigest !== proofDigest) {
    fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "the replay request does not match the original signed adoption proof");
  }
}

function assertReplayEvidence(request: ProviderGoalBindingAttestationRequest, row: any): void {
  const readback = request.providerReadback;
  if (!readback) fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "a replay requires the original ACTIVE provider readback");
  const { providerEvidenceDigest: _providerEvidenceDigest, ...canonicalReadback } = readback;
  if (digestProviderGoalReadback(canonicalReadback) !== readback.providerEvidenceDigest) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider evidence digest does not match canonical metadata", 400);
  }
  if (
    row.providerEvidenceDigest !== readback.providerEvidenceDigest ||
    row.providerGoalId !== readback.providerGoalId ||
    row.providerThreadId !== readback.providerThreadId ||
    row.objective !== readback.objective ||
    new Date(row.observedAt).toISOString() !== readback.observedAt ||
    row.observedState !== "ACTIVE" ||
    readback.observedState !== "ACTIVE"
  ) {
    fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "provider evidence digest was reused with different canonical metadata");
  }
}

function replayReadback(
  row: any,
  candidateDigest: string,
): ProviderGoalAdoptionReadback {
  const attestation = parseProviderGoalBindingAttestationReadback({
    classification: "VALID",
    continueSameGoal: true,
    attestation: {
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
      provenanceKind: row.provenanceKind,
      proofRequestId: row.proofRequestId,
      proofIssuedAt: new Date(row.proofIssuedAt).toISOString(),
      deviceProofDigest: row.deviceProofDigest,
      attestedByUserId: row.attestedByUserId,
      createdAt: new Date(row.createdAt).toISOString(),
    },
  });
  return {
    classification: "PROVIDER_GOAL_ADOPTED",
    goalId: row.goalId,
    goalVersionId: row.goalVersionId,
    goalVersion: row.goalVersion,
    goalRepoBindingId: row.goalRepoBindingId,
    providerThreadBindingId: row.providerThreadBindingId,
    sessionId: row.sessionId,
    providerGoalId: row.providerGoalId,
    providerThreadId: row.providerThreadId,
    authorityRevision: row.authorityRevision,
    continuationCandidateDigest: candidateDigest,
    attestation,
  };
}

function genericReadback(
  row: any,
  predecessorGoalRepoBindingId: string,
  classification: "PROVIDER_GOAL_GENERIC_ADOPTED" = "PROVIDER_GOAL_GENERIC_ADOPTED",
): GenericProviderGoalAdoptionReadback {
  const attestation = parseProviderGoalBindingAttestationReadback({
    classification: "VALID",
    continueSameGoal: true,
    attestation: {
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
      provenanceKind: row.provenanceKind,
      proofRequestId: row.proofRequestId,
      proofIssuedAt: new Date(row.proofIssuedAt).toISOString(),
      deviceProofDigest: row.deviceProofDigest,
      attestedByUserId: row.attestedByUserId,
      createdAt: new Date(row.createdAt).toISOString(),
    },
  });
  return {
    classification,
    goalId: row.goalId,
    goalVersionId: row.goalVersionId,
    goalVersion: row.goalVersion,
    predecessorGoalRepoBindingId,
    goalRepoBindingId: row.goalRepoBindingId,
    providerThreadBindingId: row.providerThreadBindingId,
    sessionId: row.sessionId,
    providerGoalId: row.providerGoalId,
    providerThreadId: row.providerThreadId,
    authorityRevision: row.authorityRevision,
    attestation,
  };
}

function genericReadbackFromAttestation(
  attestation: ProviderGoalBindingAttestationReadback,
  predecessorGoalRepoBindingId: string,
): GenericProviderGoalAdoptionReadback {
  return {
    classification: "PROVIDER_GOAL_GENERIC_ADOPTED",
    goalId: attestation.attestation.goalId,
    goalVersionId: attestation.attestation.goalVersionId,
    goalVersion: attestation.attestation.goalVersion,
    predecessorGoalRepoBindingId,
    goalRepoBindingId: attestation.attestation.goalRepoBindingId,
    providerThreadBindingId: attestation.attestation.providerThreadBindingId,
    sessionId: attestation.attestation.sessionId,
    providerGoalId: attestation.attestation.providerGoalId,
    providerThreadId: attestation.attestation.providerThreadId,
    authorityRevision: attestation.attestation.authorityRevision,
    attestation,
  };
}

async function lockScope(tx: Tx, organizationId: string, workspaceId: string): Promise<{ organization: any; workspace: any }> {
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId}::uuid AND "organizationId" = ${organizationId}::uuid FOR UPDATE`;
  const organization = await tx.organization.findUnique({ where: { id: organizationId } });
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
  if (!organization?.active || !workspace?.active || workspace.organizationId !== organizationId) {
    fail("WORKSPACE_AUTHORITY_INVALID", "organization and workspace authority must be active", 403);
  }
  return { organization, workspace };
}

async function adoptOnTransaction(
  tx: Tx,
  actorUserId: string,
  input: ProviderGoalAdoptionRequest,
): Promise<ProviderGoalAdoptionReadback> {
  const organizationId = assertUuid(input.organizationId, "organizationId");
  const workspaceId = assertUuid(input.workspaceId, "workspaceId");
  const planloopGoalRef = requiredText(input.planloopGoalRef, "planloopGoalRef", 256);
  const providerGoalId = requiredText(input.providerGoalId, "providerGoalId", 256);
  const providerThreadId = requiredText(input.providerThreadId, "providerThreadId", 512);
  const sessionId = assertUuid(input.sessionId, "sessionId");
  const deviceId = assertUuid(input.deviceId, "deviceId");
  const membershipId = assertUuid(input.membershipId, "membershipId");
  const repositoryId = assertUuid(input.repositoryId, "repositoryId");
  const canonicalRemoteIdentity = requiredText(input.canonicalRemoteIdentity, "canonicalRemoteIdentity", 2048);
  const branch = requiredText(input.branch, "branch", 255);
  const inheritedHead = requiredText(input.inheritedHead, "inheritedHead", 256);
  const inheritedStatusDigest = assertDigest(input.inheritedStatusDigest, "inheritedStatusDigest");
  const continuationCandidateDigest = assertDigest(input.continuationCandidateDigest, "continuationCandidateDigest");
  if (continuationCandidateDigest !== FROZEN_SUBJECT_HASH_CANDIDATE_DIGEST) {
    fail("FROZEN_CANDIDATE_MISMATCH", "the lifecycle continuation candidate does not match the PM-accepted immutable candidate", 409);
  }
  if (!Number.isInteger(input.expectedAuthorityRevision) || input.expectedAuthorityRevision < 1) {
    fail("LIFECYCLE_RESOLVER_INPUT_INVALID", "expectedAuthorityRevision is invalid", 400);
  }

  const providerAttestationRequest = assertProviderAttestationShape({ ...input, organizationId, workspaceId, sessionId, deviceId, providerGoalId, providerThreadId });
  const providerReadback = providerAttestationRequest.providerReadback!;
  const now = Date.now();
  const requestDigest = adoptionRequestDigest({ ...input, organizationId, workspaceId, planloopGoalRef, providerGoalId, providerThreadId, sessionId, deviceId, membershipId, repositoryId, canonicalRemoteIdentity, branch, inheritedHead, inheritedStatusDigest, continuationCandidateDigest }, providerAttestationRequest);

  await lockScope(tx, organizationId, workspaceId);
  const initialGoal = await tx.goal.findUnique({ where: { planloopGoalRef } });
  const adoptedCandidate = initialGoal
    ? null
    : await tx.goal.findUnique({ where: { codexGoalId: providerGoalId } });
  // Keep the same lock order as provider attestation and generic adoption:
  // organization, workspace, membership, then ControlSession. The historical
  // path used the reverse order, which could deadlock a concurrent adoption.
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${membershipId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  const membership = await tx.membership.findUnique({ where: { id_workspaceId: { id: membershipId, workspaceId } } });
  assertActorMembership(membership, actorUserId, workspaceId);
  await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  const session = await tx.controlSession.findUnique({ where: { id: sessionId } });
  if (!session || session.organizationId !== organizationId || session.workspaceId !== workspaceId || session.status !== "ACTIVE") {
    fail("SESSION_NOT_ACTIVE", "the control session is not active in the requested scope", 409);
  }
  if (session.deviceId !== deviceId || session.membershipId !== membershipId) {
    fail("STALE_AUTHORITY_REVISION", "the current session authority does not match the adoption request", 409);
  }

  const device = await tx.device.findUnique({ where: { id: deviceId } });
  if (!device || device.organizationId !== organizationId || device.workspaceId !== workspaceId || device.membershipId !== membershipId || device.status !== "ACTIVE" || !device.desktopLeaseExpiresAt || new Date(device.desktopLeaseExpiresAt).getTime() <= now) {
    fail("DESKTOP_LEASE_REQUIRED", "an active device lease is required", 409);
  }
  const repository = await tx.logicalRepository.findUnique({ where: { id: repositoryId } });
  if (!repository || repository.organizationId !== organizationId || repository.workspaceId !== workspaceId || repository.status !== "ACTIVE" || repository.normalizedRemoteIdentity !== canonicalRemoteIdentity || repository.defaultBranch !== branch) {
    fail("REPOSITORY_AUTHORITY_INVALID", "repository identity is not active or does not match the adoption request", 403);
  }
  const assignment = await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId, repositoryId } } });
  if (!assignment || assignment.workspaceId !== workspaceId) fail("REPOSITORY_ASSIGNMENT_REQUIRED", "the active membership is not assigned to the repository", 403);
  const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId, repositoryId } } });
  if (!location || location.organizationId !== organizationId || location.workspaceId !== workspaceId || location.membershipId !== membershipId) {
    fail("REPOSITORY_AUTHORITY_INVALID", "the device has no authoritative repository location", 403);
  }

  const goalLockId = initialGoal?.id ?? adoptedCandidate?.id;
  // Match provider-attestation lock order: GoalRepoBinding is locked before
  // Goal so concurrent adoption/attestation transactions cannot deadlock on
  // the same authority chain.
  if (goalLockId) {
    await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "goalId" = ${goalLockId}::uuid AND "sessionId" = ${sessionId}::uuid ORDER BY "boundAt" DESC FOR UPDATE`;
  }
  if (goalLockId) {
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${goalLockId}::uuid FOR UPDATE`;
  } else {
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "planloopGoalRef" = ${planloopGoalRef} FOR UPDATE`;
  }
  // Re-read after the row lock. The first lookup is only a candidate lookup;
  // using it after FOR UPDATE could adopt a stale placeholder during a
  // concurrent terminalization or successor transition.
  const goal = goalLockId
    ? await tx.goal.findUnique({ where: { id: goalLockId } })
    : await tx.goal.findUnique({ where: { planloopGoalRef } });
  if (!goal || goal.organizationId !== organizationId || goal.workspaceId !== workspaceId) {
    fail("LIFECYCLE_RESOLVER_GOAL_NOT_FOUND", "the non-provider PlanLoop Goal placeholder was not found", 404);
  }
  if (goal.status !== "ACTIVE" || goal.runtimeDisposition) fail("GOAL_TERMINAL", "a terminal Goal cannot be adopted", 409);
  const replayMode = goal.planloopGoalRef === null && goal.codexGoalId === providerGoalId;
  if (!replayMode && goal.planloopGoalRef !== planloopGoalRef) {
    fail("LIFECYCLE_RESOLVER_GOAL_NOT_FOUND", "the non-provider PlanLoop Goal placeholder was not found", 404);
  }
  if (goal.codexGoalId && goal.codexGoalId !== providerGoalId) fail("PROVIDER_GOAL_ID_CONFLICT", "the placeholder Goal is already bound to a different provider Goal", 409);

  const binding = await tx.goalRepoBinding.findFirst({ where: { goalId: goal.id, organizationId, workspaceId, sessionId, repositoryId }, orderBy: { boundAt: "desc" } });
  const expectedBindingRevision = replayMode ? input.expectedAuthorityRevision + 1 : input.expectedAuthorityRevision;
  const expectedBindingRef = replayMode ? providerGoalId : planloopGoalRef;
  if (!binding || binding.authorityRevision !== expectedBindingRevision || binding.legacyActiveGoalRef !== expectedBindingRef) {
    fail("GOAL_REPOSITORY_BINDING_REQUIRED", "the placeholder Goal repository binding is missing or stale", 409);
  }
  const goalVersion = await tx.goalVersion.findUnique({ where: { id: binding.goalVersionId } });
  if (!goalVersion || goalVersion.goalId !== goal.id || goalVersion.organizationId !== organizationId || goalVersion.workspaceId !== workspaceId || goalVersion.status !== "ACTIVE" || goalVersion.version !== binding.goalVersion) {
    fail("GOAL_VERSION_AUTHORITY_INVALID", "an ACTIVE GoalVersion is required for provider adoption", 409);
  }
  const contractPayload = goalVersion.contractPayload;
  if (!contractPayload || typeof contractPayload !== "object" || Array.isArray(contractPayload) || (contractPayload as Record<string, unknown>).objective !== LIFECYCLE_RESOLVER_OBJECTIVE) {
    fail("GOAL_OBJECTIVE_MISMATCH", "GoalVersion contract objective does not match the lifecycle resolver contract", 409);
  }

  if (!replayMode && session.authorityRevision !== input.expectedAuthorityRevision) {
    fail("STALE_AUTHORITY_REVISION", "the current session authority does not match the adoption request", 409);
  }
  if (replayMode && (session.authorityRevision !== binding.authorityRevision || session.activeGoalRef !== providerGoalId || session.currentGoalRepoBindingId !== binding.id)) {
    fail("ATTESTATION_STALE", "the persisted provider adoption is no longer the current session authority", 409);
  }

  const existingGoal = await tx.goal.findUnique({ where: { codexGoalId: providerGoalId } });
  if (existingGoal && existingGoal.id !== goal.id) fail("PROVIDER_GOAL_ID_CONFLICT", "the provider Goal identity is already bound to another Goal", 409);
  await tx.$queryRaw`SELECT "id" FROM "ProviderThreadBinding" WHERE "providerGoalId" = ${providerGoalId} OR "providerThreadId" = ${providerThreadId} ORDER BY "id" ASC FOR UPDATE`;
  const existingThread = await tx.providerThreadBinding.findFirst({ where: { OR: [{ providerGoalId }, { providerThreadId }] } });
  if (existingThread && (existingThread.goalId !== goal.id || existingThread.providerGoalId !== providerGoalId || existingThread.providerThreadId !== providerThreadId || !existingThread.reusable || existingThread.terminalDisposition || existingThread.terminalAt)) {
    fail("PROVIDER_THREAD_NOT_REUSABLE", "the provider Goal/thread identity is already bound or terminal", 409);
  }

  if (replayMode) {
    const replay = await tx.providerGoalBindingAttestation.findUnique({ where: { goalRepoBindingId_providerEvidenceDigest: { goalRepoBindingId: binding.id, providerEvidenceDigest: providerReadback.providerEvidenceDigest } } });
    if (!replay) fail("PROVIDER_GOAL_ADOPTION_ALREADY_APPLIED", "the provider Goal was already adopted with different evidence", 409);
    if (
      !existingThread ||
      replay.providerThreadBindingId !== existingThread.id ||
      replay.goalId !== goal.id ||
      replay.goalRepoBindingId !== binding.id ||
      replay.sessionId !== sessionId ||
      replay.deviceId !== deviceId ||
      replay.membershipId !== membershipId ||
      replay.repositoryId !== repositoryId ||
      replay.goalVersionId !== goalVersion.id ||
      replay.goalVersion !== goalVersion.version ||
      replay.goalContractDigest !== goalVersion.contractDigest ||
      replay.providerGoalId !== providerGoalId ||
      replay.providerThreadId !== providerThreadId ||
      replay.canonicalRemoteIdentity !== canonicalRemoteIdentity ||
      replay.branch !== branch ||
      replay.inheritedHead !== inheritedHead ||
      replay.inheritedStatusDigest !== inheritedStatusDigest ||
      replay.authorityRevision !== binding.authorityRevision ||
      replay.authorityRevision !== input.expectedAuthorityRevision + 1 ||
      replay.deviceRepositoryLocationId !== location.id ||
      replay.deviceRepositoryLocationRevision !== location.locationRevision ||
      replay.deviceRepositoryPathDigest !== location.canonicalRepoPathHash ||
      new Date(replay.deviceRepositoryObservedAt).getTime() !== new Date(location.observedAt).getTime() ||
      replay.provenanceKind !== PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE ||
      replay.attestedByUserId !== actorUserId ||
      session.currentGoalRepoBindingId !== binding.id ||
      session.currentGoalRepoBindingOrganizationId !== organizationId ||
      session.currentGoalRepoBindingWorkspaceId !== workspaceId ||
      session.authorityRevision !== binding.authorityRevision ||
      session.activeGoalRef !== providerGoalId ||
      session.deviceId !== deviceId ||
      session.membershipId !== membershipId ||
      session.repositoryId !== repositoryId
    ) {
      fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "the replay request does not match the persisted provider adoption authority");
    }
    // Recompute the provider evidence digest before consulting the persisted
    // request digest. This guarantees a reused digest cannot smuggle altered
    // provider metadata through the replay path, even when the request shape
    // is otherwise valid.
    assertReplayEvidence(providerAttestationRequest, replay);
    assertReplayProof(providerAttestationRequest, replay, device, now);
    const adoptionAudit = tx.auditEvent.findFirst
      ? await tx.auditEvent.findFirst({ where: { action: "PROVIDER_GOAL_ADOPTED", resourceId: goal.id, organizationId }, orderBy: { createdAt: "desc" } })
      : null;
    const storedRequestDigest = adoptionAudit?.metadata && typeof adoptionAudit.metadata === "object" && !Array.isArray(adoptionAudit.metadata)
      ? (adoptionAudit.metadata as Record<string, unknown>).adoptionRequestDigest
      : null;
    if (storedRequestDigest !== requestDigest) {
      fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "the replay request differs from the original adoption request");
    }
    if (new Date(replay.expiresAt).getTime() <= now) fail("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "the persisted provider attestation has expired and requires a fresh provider readback");
    return replayReadback(replay, continuationCandidateDigest);
  }

  if (!goal.codexGoalId) {
    await tx.goal.update({ where: { id: goal.id }, data: { codexGoalId: providerGoalId, planloopGoalRef: null } });
  }
  const nextAuthorityRevision = input.expectedAuthorityRevision + 1;
  await tx.goalRepoBinding.update({ where: { id: binding.id }, data: { legacyActiveGoalRef: providerGoalId, authorityRevision: nextAuthorityRevision, inheritedHead, inheritedStatusDigest } });
  await tx.controlSession.update({ where: { id: sessionId }, data: { activeGoalRef: providerGoalId, currentGoalRepoBindingId: binding.id, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, repositoryId, authorityRevision: nextAuthorityRevision } });
  const thread = existingThread ?? await tx.providerThreadBinding.create({ data: { id: randomUUID(), organizationId, workspaceId, goalId: goal.id, providerGoalId, providerThreadId, reusable: true, actorUserId } });
  const adoptedBinding = { ...binding, legacyActiveGoalRef: providerGoalId, authorityRevision: nextAuthorityRevision, inheritedHead, inheritedStatusDigest };

  // The attestation helper reads the just-updated authority rows from this
  // transaction, so the provider identity, binding, session revision, and
  // device proof either commit together or none of them do.
  const attestation = await attestProviderGoalBindingInTransaction(tx, actorUserId, providerAttestationRequest, now);
  await tx.auditEvent.create({
    data: {
      organizationId,
      actorUserId,
      action: "PROVIDER_GOAL_ADOPTED",
      resourceType: "GOAL",
      resourceId: goal.id,
      metadata: {
        classification: "PROVIDER_GOAL_ADOPTED",
        planloopGoalRef,
        providerGoalId,
        providerThreadId,
        goalRepoBindingId: binding.id,
        providerThreadBindingId: thread.id,
        authorityRevisionBefore: input.expectedAuthorityRevision,
        authorityRevisionAfter: nextAuthorityRevision,
        continuationCandidateDigest,
        providerEvidenceDigest: providerReadback.providerEvidenceDigest,
        requestDigest: sha256({ planloopGoalRef, providerGoalId, providerThreadId, sessionId, repositoryId, continuationCandidateDigest }),
        adoptionRequestDigest: requestDigest,
      },
    },
  });

  return {
    classification: "PROVIDER_GOAL_ADOPTED",
    goalId: goal.id,
    goalVersionId: goalVersion.id,
    goalVersion: goalVersion.version,
    goalRepoBindingId: adoptedBinding.id,
    providerThreadBindingId: thread.id,
    sessionId,
    providerGoalId,
    providerThreadId,
    authorityRevision: nextAuthorityRevision,
    continuationCandidateDigest,
    attestation: attestation.readback,
  };
}

export async function adoptProviderGoal(
  prisma: PrismaClient,
  actorUserId: string,
  input: ProviderGoalAdoptionRequest,
): Promise<ProviderGoalAdoptionReadback> {
  const normalizedActor = assertUuid(actorUserId, "actorUserId");
  if (!input || typeof input !== "object") fail("LIFECYCLE_RESOLVER_INPUT_INVALID", "adoption request is invalid", 400);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await (prisma as Db).$transaction((tx: Tx) => adoptOnTransaction(tx, normalizedActor, input), { isolationLevel: "Serializable" });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code !== "P2002" && code !== "P2034") throw error;
      if (attempt === 2) {
        throw new CloudDomainError("LIFECYCLE_RESOLVER_CONCURRENCY_CONFLICT", "provider Goal adoption could not be serialized", 409);
      }
    }
  }
  throw new CloudDomainError("LIFECYCLE_RESOLVER_CONCURRENCY_CONFLICT", "provider Goal adoption could not be serialized", 409);
}

async function adoptGenericOnTransaction(
  tx: Tx,
  actorUserId: string,
  input: GenericProviderGoalAdoptionRequest,
): Promise<GenericProviderGoalAdoptionReadback> {
  const organizationId = assertUuid(input.organizationId, "organizationId");
  const workspaceId = assertUuid(input.workspaceId, "workspaceId");
  const goalId = assertUuid(input.goalId, "goalId");
  const goalVersionId = assertUuid(input.goalVersionId, "goalVersionId");
  const goalRepoBindingId = assertUuid(input.goalRepoBindingId, "goalRepoBindingId");
  const providerGoalId = requiredText(input.providerGoalId, "providerGoalId", 256);
  const providerThreadId = requiredText(input.providerThreadId, "providerThreadId", 512);
  const sessionId = assertUuid(input.sessionId, "sessionId");
  const deviceId = assertUuid(input.deviceId, "deviceId");
  const membershipId = assertUuid(input.membershipId, "membershipId");
  const repositoryId = assertUuid(input.repositoryId, "repositoryId");
  const canonicalRemoteIdentity = requiredText(input.canonicalRemoteIdentity, "canonicalRemoteIdentity", 2048);
  const branch = requiredText(input.branch, "branch", 255);
  const inheritedHead = requiredText(input.inheritedHead, "inheritedHead", 256);
  const inheritedStatusDigest = assertDigest(input.inheritedStatusDigest, "inheritedStatusDigest");
  const goalContractDigest = assertDigest(input.goalContractDigest, "goalContractDigest");
  if (!Number.isInteger(input.goalVersion) || input.goalVersion < 1) fail("GENERIC_PROVIDER_ADOPTION_INPUT_INVALID", "goalVersion is invalid", 400);
  if (!Number.isInteger(input.expectedAuthorityRevision) || input.expectedAuthorityRevision < 1) fail("GENERIC_PROVIDER_ADOPTION_INPUT_INVALID", "expectedAuthorityRevision is invalid", 400);

  const providerAttestationRequest = assertGenericProviderAttestationShape({
    ...input,
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    goalRepoBindingId,
    providerGoalId,
    providerThreadId,
    sessionId,
    deviceId,
    membershipId,
    repositoryId,
    canonicalRemoteIdentity,
    branch,
    inheritedHead,
    inheritedStatusDigest,
    goalContractDigest,
  });
  const providerReadback = providerAttestationRequest.providerReadback!;
  const now = Date.now();
  const requestDigest = genericAdoptionRequestDigest({
    ...input,
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    goalRepoBindingId,
    providerGoalId,
    providerThreadId,
    sessionId,
    deviceId,
    membershipId,
    repositoryId,
    canonicalRemoteIdentity,
    branch,
    inheritedHead,
    inheritedStatusDigest,
    goalContractDigest,
  }, providerAttestationRequest);

  await lockScope(tx, organizationId, workspaceId);
  // Keep the same lock order as the attestation boundary (organization,
  // workspace, membership, session, then repository/Goal authority). This
  // prevents the adoption path from deadlocking a concurrent attestation.
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${membershipId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  const membership = await tx.membership.findUnique({ where: { id_workspaceId: { id: membershipId, workspaceId } } });
  assertActorMembership(membership, actorUserId, workspaceId);
  await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  const session = await tx.controlSession.findUnique({ where: { id: sessionId } });
  if (!session || session.organizationId !== organizationId || session.workspaceId !== workspaceId || session.status !== "ACTIVE") {
    fail("SESSION_NOT_ACTIVE", "the control session is not active in the requested scope", 409);
  }
  if (session.deviceId !== deviceId || session.membershipId !== membershipId || session.repositoryId !== repositoryId) {
    fail("STALE_AUTHORITY_REVISION", "the current session authority does not match the adoption request", 409);
  }

  const device = await tx.device.findUnique({ where: { id: deviceId } });
  if (!device || device.organizationId !== organizationId || device.workspaceId !== workspaceId || device.membershipId !== membershipId || device.status !== "ACTIVE" || !device.desktopLeaseExpiresAt || new Date(device.desktopLeaseExpiresAt).getTime() <= now) {
    fail("DESKTOP_LEASE_REQUIRED", "an active device lease is required", 409);
  }
  const repository = await tx.logicalRepository.findUnique({ where: { id: repositoryId } });
  if (!repository || repository.organizationId !== organizationId || repository.workspaceId !== workspaceId || repository.status !== "ACTIVE" || repository.normalizedRemoteIdentity !== canonicalRemoteIdentity || repository.defaultBranch !== branch) {
    fail("REPOSITORY_AUTHORITY_INVALID", "repository identity is not active or does not match the adoption request", 403);
  }
  const assignment = await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId, repositoryId } } });
  if (!assignment || assignment.workspaceId !== workspaceId) fail("REPOSITORY_ASSIGNMENT_REQUIRED", "the active membership is not assigned to the repository", 403);

  await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${goalRepoBindingId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  // Replay also needs the current successor binding. Lock it before Goal and
  // GoalVersion, matching the provider-attestation lock order and preventing
  // a Goal↔successor inversion under concurrent readback/attestation.
  const currentBindingId = session.currentGoalRepoBindingId && session.currentGoalRepoBindingId !== goalRepoBindingId
    ? session.currentGoalRepoBindingId
    : null;
  if (currentBindingId) {
    await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${currentBindingId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  }
  await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${goalId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${goalVersionId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  const predecessorBinding = await tx.goalRepoBinding.findUnique({ where: { id: goalRepoBindingId } });
  const goal = await tx.goal.findUnique({ where: { id: goalId } });
  const goalVersion = await tx.goalVersion.findUnique({ where: { id: goalVersionId } });
  if (!goal || goal.organizationId !== organizationId || goal.workspaceId !== workspaceId || goal.status !== "ACTIVE" || goal.runtimeDisposition) {
    fail("GOAL_AUTHORITY_INVALID", "an ACTIVE non-terminal PlanLoop Goal placeholder is required", 409);
  }
  if (goal.codexGoalId !== null || !goal.planloopGoalRef) {
    if (goal.codexGoalId === providerGoalId && goal.planloopGoalRef === null) {
      // The idempotent replay case is handled below after the complete
      // authority chain has been loaded and checked.
    } else if (goal.codexGoalId) {
      fail("PROVIDER_GOAL_ID_CONFLICT", "the PlanLoop Goal is already bound to a different provider Goal", 409);
    } else {
      fail("GOAL_PLACEHOLDER_REQUIRED", "generic adoption requires an existing PlanLoop Goal placeholder", 409);
    }
  }
  if (!goalVersion || goalVersion.id !== goalVersionId || goalVersion.goalId !== goal.id || goalVersion.organizationId !== organizationId || goalVersion.workspaceId !== workspaceId || goalVersion.version !== input.goalVersion || goalVersion.status !== "ACTIVE" || goalVersion.contractDigest !== goalContractDigest) {
    fail("GOAL_VERSION_AUTHORITY_INVALID", "the requested ACTIVE GoalVersion is not current", 409);
  }
  const contractPayload = goalVersion.contractPayload;
  const objective = contractPayload && typeof contractPayload === "object" && !Array.isArray(contractPayload)
    ? (contractPayload as Record<string, unknown>).objective
    : null;
  if (typeof objective !== "string" || !objective.trim()) fail("GOAL_OBJECTIVE_MISMATCH", "the active GoalVersion has no canonical objective", 409);
  if (providerReadback.objective !== objective.trim()) fail("GOAL_OBJECTIVE_MISMATCH", "provider Goal objective does not match the active GoalVersion objective", 409);
  const currentBinding = currentBindingId
    ? await tx.goalRepoBinding.findUnique({ where: { id: currentBindingId } })
    : predecessorBinding;
  const replayMode = goal.codexGoalId === providerGoalId && goal.planloopGoalRef === null && session.authorityRevision === input.expectedAuthorityRevision + 1 && session.activeGoalRef === providerGoalId && currentBinding?.id !== predecessorBinding?.id && currentBinding?.authorityRevision === input.expectedAuthorityRevision + 1;
  const expectedBindingRef = replayMode ? providerGoalId : goal.planloopGoalRef;
  if (!predecessorBinding || predecessorBinding.organizationId !== organizationId || predecessorBinding.workspaceId !== workspaceId || predecessorBinding.sessionId !== sessionId || predecessorBinding.goalId !== goal.id || predecessorBinding.goalVersionId !== goalVersion.id || predecessorBinding.goalVersion !== goalVersion.version || predecessorBinding.repositoryId !== repositoryId || predecessorBinding.canonicalRemoteIdentity !== canonicalRemoteIdentity || predecessorBinding.branch !== branch || predecessorBinding.inheritedHead !== inheritedHead || predecessorBinding.inheritedStatusDigest !== inheritedStatusDigest || predecessorBinding.authorityRevision !== input.expectedAuthorityRevision) {
    fail("STALE_AUTHORITY_REVISION", "the Genesis predecessor binding is stale or mismatched", 409);
  }
  const binding = replayMode ? currentBinding : predecessorBinding;
  if (!binding || binding.organizationId !== organizationId || binding.workspaceId !== workspaceId || binding.sessionId !== sessionId || binding.goalId !== goal.id || binding.goalVersionId !== goalVersion.id || binding.goalVersion !== goalVersion.version || binding.repositoryId !== repositoryId || binding.canonicalRemoteIdentity !== canonicalRemoteIdentity || binding.branch !== branch || binding.inheritedHead !== inheritedHead || binding.inheritedStatusDigest !== inheritedStatusDigest || binding.authorityRevision !== (replayMode ? input.expectedAuthorityRevision + 1 : input.expectedAuthorityRevision) || binding.legacyActiveGoalRef !== expectedBindingRef) {
    // A changed inherited HEAD/status or authority revision is intentionally
    // rejected instead of silently rebasing the provider adoption.
    fail("STALE_AUTHORITY_REVISION", "the Goal repository binding is stale or mismatched", 409);
  }

  // Generic adoption is intentionally limited to a placeholder chain that
  // was created by the authoritative Genesis/bootstrap flow. A merely
  // hand-created ACTIVE Goal/GoalVersion/GoalRepoBinding is not sufficient to
  // cross the bootstrap exception boundary.
  if (!replayMode) {
    await tx.$queryRaw`SELECT "id" FROM "GenesisBootstrap" WHERE "goalRepoBindingId" = ${binding.id}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
    const genesis = tx.genesisBootstrap?.findFirst
      ? await tx.genesisBootstrap.findFirst({ where: { organizationId, workspaceId, repositoryId, sessionId, deviceId, membershipId, goalId: goal.id, goalVersionId: goalVersion.id, goalVersion: goalVersion.version, goalContractDigest: goalVersion.contractDigest, goalRepoBindingId: binding.id, authorityRevision: input.expectedAuthorityRevision, canonicalRemoteIdentity, branch, inheritedHead, inheritedStatusDigest, status: "ACTIVE" }, orderBy: { createdAt: "desc" } })
      : null;
    if (genesis) await tx.$queryRaw`SELECT "id" FROM "GenesisGuard" WHERE "id" = ${genesis.guardId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
    const guard = genesis && tx.genesisGuard?.findUnique
      ? await tx.genesisGuard.findUnique({ where: { id: genesis.guardId } })
      : null;
    const genesisAudit = genesis && tx.genesisAuditEvent?.findUnique
      ? await tx.genesisAuditEvent.findUnique({ where: { genesisId: genesis.id } })
      : null;
    const genesisValid = Boolean(genesis && guard && genesisAudit && guard.id === genesis.guardId && guard.organizationId === organizationId && guard.workspaceId === workspaceId && guard.repositoryId === repositoryId && guard.operationId && guard.requestDigest && genesisAudit.genesisId === genesis.id && genesisAudit.guardId === genesis.guardId && genesisAudit.operationId === genesis.operationId && genesisAudit.organizationId === organizationId && genesisAudit.workspaceId === workspaceId && genesisAudit.action === "GENESIS_ADMITTED" && genesisAudit.requestDigest === guard.requestDigest && genesisAudit.payloadDigest && genesisAudit.auditDigest && genesis.sessionActiveGoalRef === binding.legacyActiveGoalRef && genesis.providerGoalId === null && genesis.providerThreadId === null && genesis.providerThreadBindingId === null && genesis.providerAttestationId === null && genesis.providerEvidenceDigest === null && genesis.deviceId === deviceId && genesis.membershipId === membershipId && genesis.goalId === goal.id && genesis.goalVersionId === goalVersion.id && genesis.goalVersion === goalVersion.version && genesis.goalContractDigest === goalVersion.contractDigest && genesis.goalRepoBindingId === binding.id && genesis.authorityRevision === input.expectedAuthorityRevision && genesis.canonicalRemoteIdentity === canonicalRemoteIdentity && genesis.branch === branch && genesis.inheritedHead === inheritedHead && genesis.inheritedStatusDigest === inheritedStatusDigest);
    if (!genesisValid) {
      fail("GENESIS_PROVENANCE_REQUIRED", "generic provider adoption requires an authoritative Genesis-created placeholder", 409);
    }
  }

  if (!replayMode) {
    if (goal.codexGoalId !== null) fail("PROVIDER_GOAL_ID_CONFLICT", "the PlanLoop Goal is already bound to a provider Goal", 409);
    if (session.authorityRevision !== input.expectedAuthorityRevision || session.currentGoalRepoBindingId !== binding.id || session.activeGoalRef !== binding.legacyActiveGoalRef) {
      fail("STALE_AUTHORITY_REVISION", "the current session authority is stale or mismatched", 409);
    }
  }

  const existingGoal = await tx.goal.findUnique({ where: { codexGoalId: providerGoalId } });
  if (existingGoal && existingGoal.id !== goal.id) fail("PROVIDER_GOAL_ID_CONFLICT", "the provider Goal identity is already bound to another Goal", 409);
  await tx.$queryRaw`SELECT "id" FROM "ProviderThreadBinding" WHERE "providerGoalId" = ${providerGoalId} OR "providerThreadId" = ${providerThreadId} ORDER BY "id" ASC FOR UPDATE`;
  const existingThread = await tx.providerThreadBinding.findFirst({ where: { OR: [{ providerGoalId }, { providerThreadId }] } });

  if (replayMode) {
    const replay = await tx.providerGoalBindingAttestation.findUnique({ where: { goalRepoBindingId_providerEvidenceDigest: { goalRepoBindingId: binding.id, providerEvidenceDigest: providerReadback.providerEvidenceDigest } } });
    if (!replay) fail("PROVIDER_GOAL_ADOPTION_ALREADY_APPLIED", "the provider Goal was already adopted with different evidence", 409);
    if (!existingThread || existingThread.id !== replay.providerThreadBindingId || existingThread.goalId !== goal.id || existingThread.providerGoalId !== providerGoalId || existingThread.providerThreadId !== providerThreadId || !existingThread.reusable || existingThread.terminalDisposition || existingThread.terminalAt) {
      fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "the persisted provider thread binding does not match the adoption replay", 409);
    }
    if (replay.goalId !== goal.id || replay.goalRepoBindingId !== binding.id || replay.sessionId !== sessionId || replay.deviceId !== deviceId || replay.membershipId !== membershipId || replay.repositoryId !== repositoryId || replay.goalVersionId !== goalVersion.id || replay.goalVersion !== goalVersion.version || replay.goalContractDigest !== goalVersion.contractDigest || replay.providerGoalId !== providerGoalId || replay.providerThreadId !== providerThreadId || replay.objective !== objective.trim() || replay.canonicalRemoteIdentity !== canonicalRemoteIdentity || replay.branch !== branch || replay.inheritedHead !== inheritedHead || replay.inheritedStatusDigest !== inheritedStatusDigest || replay.authorityRevision !== binding.authorityRevision) {
      fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "the replay request does not match the persisted generic provider adoption authority", 409);
    }
    assertReplayEvidence(providerAttestationRequest, replay);
    assertReplayProof(providerAttestationRequest, replay, device, now);
    const adoptionAudit = tx.auditEvent.findFirst
      ? await tx.auditEvent.findFirst({ where: { action: "PROVIDER_GOAL_GENERIC_ADOPTED", resourceId: goal.id, organizationId }, orderBy: { createdAt: "desc" } })
      : null;
    const storedRequestDigest = adoptionAudit?.metadata && typeof adoptionAudit.metadata === "object" && !Array.isArray(adoptionAudit.metadata)
      ? (adoptionAudit.metadata as Record<string, unknown>).genericAdoptionRequestDigest
      : null;
    const adoptionMetadata = adoptionAudit?.metadata && typeof adoptionAudit.metadata === "object" && !Array.isArray(adoptionAudit.metadata)
      ? adoptionAudit.metadata as Record<string, unknown>
      : null;
    if (
      storedRequestDigest !== requestDigest ||
      adoptionMetadata?.predecessorGoalRepoBindingId !== predecessorBinding.id ||
      adoptionMetadata?.successorGoalRepoBindingId !== binding.id
    ) {
      fail("PROVIDER_EVIDENCE_REPLAY_CONFLICT", "the replay request differs from the original generic provider adoption authority");
    }
    if (new Date(replay.expiresAt).getTime() <= now) fail("FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED", "the persisted provider attestation has expired and requires a fresh ACTIVE readback");
    return genericReadback(replay, predecessorBinding.id);
  }

  if (existingThread) fail("PROVIDER_THREAD_ID_CONFLICT", "the provider Goal or thread identity is already bound", 409);
  const providerObservedAtMs = Date.parse(providerReadback.observedAt);
  if (!Number.isFinite(providerObservedAtMs) || providerObservedAtMs <= new Date(predecessorBinding.boundAt).getTime()) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider observation must be after the Genesis binding snapshot", 400);
  }
  if (!tx.readonlyCapability || typeof tx.readonlyCapability.updateMany !== "function") {
    fail("RUNTIME_NOT_READY", "readonly capability persistence is required for authority transition", 503);
  }
  const nextAuthorityRevision = input.expectedAuthorityRevision + 1;
  const successorBinding = await tx.goalRepoBinding.create({
    data: {
      id: randomUUID(),
      organizationId,
      workspaceId,
      sessionId,
      goalId: goal.id,
      goalVersionId: goalVersion.id,
      goalVersion: goalVersion.version,
      legacyActiveGoalRef: providerGoalId,
      repositoryId,
      canonicalRemoteIdentity,
      branch,
      inheritedHead,
      inheritedStatusDigest,
      authorityRevision: nextAuthorityRevision,
      // The provider readback is the observation that authorizes this new
      // immutable authority snapshot. Binding it at that instant preserves
      // the attestation boundary's "observation not before binding" rule.
      boundAt: new Date(providerObservedAtMs),
      boundByUserId: actorUserId,
    },
  });
  if (!successorBinding || successorBinding.id === predecessorBinding.id) {
    fail("GENERIC_PROVIDER_ADOPTION_CONCURRENCY_CONFLICT", "successor Goal repository binding could not be created", 409);
  }
  await tx.goal.update({ where: { id: goal.id }, data: { codexGoalId: providerGoalId, planloopGoalRef: null } });
  await tx.controlSession.update({ where: { id: sessionId }, data: { activeGoalRef: providerGoalId, currentGoalRepoBindingId: successorBinding.id, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, repositoryId, authorityRevision: nextAuthorityRevision } });
  await tx.readonlyCapability.updateMany({ where: { sessionId, revokedAt: null }, data: { revokedAt: new Date(now) } });

  // The attestation helper observes the just-updated rows inside the same
  // serializable transaction. It creates the ProviderThreadBinding and
  // attestation against the successor snapshot only if every proof and
  // authority invariant succeeds.
  const adoptedAuthorityBinding = successorBinding;
  const attestation = await attestProviderGoalBindingInTransaction(tx, actorUserId, providerAttestationRequest, now);
  const policy = contractPayload?.verificationPolicy;
  if (goalVersion.contractSchemaVersion === GOAL_CONTRACT_SCHEMA_VERSION_V2
    && policy?.source === ENGINEERING_INTENT_KIND
    && typeof policy.intentId === "string"
    && policy.intentId === session.projectRef) {
    const linkedIntent = await tx.engineeringIntent.findUnique({ where: { id: policy.intentId } });
    if (linkedIntent?.goalId === goal.id) {
      if (typeof policy.intentRevisionId !== "string") {
        fail("INTENT_GOAL_PROVENANCE_INVALID", "the GoalVersion does not pin its linked Engineering Intent revision", 409);
      }
      await linkEngineeringIntentGoalInTransaction(tx, actorUserId, {
        organizationId, workspaceId, actorMembershipId: membershipId, intentId: linkedIntent.id, goalId: goal.id,
      }, { revisionId: policy.intentRevisionId });
      const job = await tx.engineeringExecutionJob.findUnique({ where: { intentId: linkedIntent.id } });
      if (!job || job.repositoryBindingId !== successorBinding.id || job.targetDeviceId !== deviceId) {
        fail("EXECUTION_JOB_IDENTITY_CONFLICT", "the Engineering Intent Job does not match the adopted repository binding and device", 409);
      }
    }
  }
  await tx.auditEvent.create({
    data: {
      organizationId,
      actorUserId,
      action: "PROVIDER_GOAL_GENERIC_ADOPTED",
      resourceType: "GOAL",
      resourceId: goal.id,
      metadata: {
        classification: "PROVIDER_GOAL_GENERIC_ADOPTED",
        goalId: goal.id,
        goalVersionId: goalVersion.id,
        goalRepoBindingId: adoptedAuthorityBinding.id,
        predecessorGoalRepoBindingId: predecessorBinding.id,
        successorGoalRepoBindingId: adoptedAuthorityBinding.id,
        providerGoalId,
        providerThreadId,
        authorityRevisionBefore: input.expectedAuthorityRevision,
        authorityRevisionAfter: nextAuthorityRevision,
        providerEvidenceDigest: providerReadback.providerEvidenceDigest,
        genericAdoptionRequestDigest: requestDigest,
      },
    },
  });
  return genericReadbackFromAttestation(attestation.readback, predecessorBinding.id);
}

/**
 * Converts an authoritative Genesis-created PlanLoop placeholder Goal into a
 * provider-backed Goal. This is intentionally separate from the frozen
 * lifecycle-resolver candidate operation and never accepts its candidate
 * digest or objective.
 */
export async function adoptGenericProviderGoal(
  prisma: PrismaClient,
  actorUserId: string,
  input: GenericProviderGoalAdoptionRequest,
): Promise<GenericProviderGoalAdoptionReadback> {
  const normalizedActor = assertUuid(actorUserId, "actorUserId");
  if (!input || typeof input !== "object") fail("GENERIC_PROVIDER_ADOPTION_INPUT_INVALID", "generic adoption request is invalid", 400);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await (prisma as Db).$transaction((tx: Tx) => adoptGenericOnTransaction(tx, normalizedActor, input), { isolationLevel: "Serializable" });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code !== "P2002" && code !== "P2034") throw error;
      if (attempt === 2) {
        throw new CloudDomainError("GENERIC_PROVIDER_ADOPTION_CONCURRENCY_CONFLICT", "generic provider Goal adoption could not be serialized", 409);
      }
    }
  }
  throw new CloudDomainError("GENERIC_PROVIDER_ADOPTION_CONCURRENCY_CONFLICT", "generic provider Goal adoption could not be serialized", 409);
}
