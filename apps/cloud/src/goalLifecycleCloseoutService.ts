import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  canonicalGoalLifecycleCloseoutAttestationBytes,
  goalLifecycleCloseoutProofDigest,
  parseGoalLifecycleCloseoutAttestationRequest,
  type GoalLifecycleCloseoutAttestationRequest,
  type UnsignedGoalLifecycleCloseoutAttestationRequest,
} from "@planloop/shared-contracts";
import { getGoalLifecycle } from "./goalService.js";
import { CloudDomainError } from "./errors.js";
import { assertAuthoritativeCloseoutCustody } from "./goalGitCustodyService.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;

const PROOF_CLOCK_WINDOW_MS = 5 * 60_000;

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function unsigned(request: GoalLifecycleCloseoutAttestationRequest): UnsignedGoalLifecycleCloseoutAttestationRequest {
  const { deviceKeySignature: _signature, ...rest } = request;
  return rest;
}

function proofDigest(goalId: string, request: GoalLifecycleCloseoutAttestationRequest): string {
  return goalLifecycleCloseoutProofDigest(goalId, unsigned(request));
}

function assertProofTime(request: GoalLifecycleCloseoutAttestationRequest, now: number): void {
  const issuedAt = Date.parse(request.issuedAt);
  const expiresAt = Date.parse(request.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || issuedAt > now || expiresAt <= now || expiresAt <= issuedAt || now - issuedAt > PROOF_CLOCK_WINDOW_MS || expiresAt - issuedAt > PROOF_CLOCK_WINDOW_MS) {
    fail("STALE_DEVICE_PROOF", "the closeout device proof is outside the bounded clock window", 401);
  }
}

function assertSignature(goalId: string, request: GoalLifecycleCloseoutAttestationRequest, device: any): string {
  const canonical = canonicalGoalLifecycleCloseoutAttestationBytes(goalId, unsigned(request));
  const digest = createHash("sha256").update(canonical).digest("hex");
  try {
    const signature = Buffer.from(request.deviceKeySignature, "base64url");
    const publicKey = createPublicKey(device.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519" || signature.length !== 64 || signature.toString("base64url") !== request.deviceKeySignature || !verifySignature(null, Buffer.from(canonical), publicKey, signature)) {
      fail("INVALID_DEVICE_PROOF", "the closeout device proof signature is invalid", 401);
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    fail("INVALID_DEVICE_PROOF", "the closeout device proof signature is invalid", 401);
  }
  return digest;
}

async function transactOnTx(tx: Tx, actorUserId: string, goalId: string, request: GoalLifecycleCloseoutAttestationRequest, now: number): Promise<void> {
  const goal = await tx.goal.findUnique({ where: { id: goalId } });
  if (!goal || goal.organizationId !== request.organizationId || goal.workspaceId !== request.workspaceId) fail("GOAL_NOT_FOUND", "the Goal was not found in the requested scope", 404);
  if (goal.codexGoalId !== request.codexGoalId || request.goalId !== goal.id || request.providerGoalId !== request.codexGoalId) fail("PROVIDER_GOAL_ID_MISMATCH", "provider Goal identity does not match the persisted Goal", 409);
  if (goal.status !== "BLOCKED" || goal.runtimeDisposition !== "BLOCKED_MATERIAL") fail("GOAL_TERMINAL_DISPOSITION_REQUIRED", "a persisted blocked Goal is required", 409);

  await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${goal.id}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${goal.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${goal.workspaceId}::uuid AND "organizationId" = ${goal.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${request.membershipId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${request.deviceId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${request.sessionId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalLifecycleDisposition" WHERE "goalId" = ${goal.id}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "LogicalRepository" WHERE "id" = ${request.repositoryId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${request.goalRepoBindingId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${request.goalVersionId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "DeviceRepositoryLocation" WHERE "id" = ${request.deviceRepositoryLocationId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ProviderThreadBinding" WHERE "goalId" = ${goal.id}::uuid AND "providerGoalId" = ${request.providerGoalId} AND "providerThreadId" = ${request.providerThreadId} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ProviderGoalBindingAttestation" WHERE "id" = ${request.providerAttestationId}::uuid AND "organizationId" = ${goal.organizationId}::uuid AND "workspaceId" = ${goal.workspaceId}::uuid FOR UPDATE`;

  const [disposition, membership, session, device, repository, binding, version, location, providerThread, providerAttestation] = await Promise.all([
    tx.goalLifecycleDisposition.findUnique({ where: { goalId_organizationId_workspaceId: { goalId, organizationId: goal.organizationId, workspaceId: goal.workspaceId } } }),
    tx.membership.findUnique({ where: { id_workspaceId: { id: request.membershipId, workspaceId: goal.workspaceId } } }),
    tx.controlSession.findUnique({ where: { id: request.sessionId } }),
    tx.device.findUnique({ where: { id: request.deviceId } }),
    tx.logicalRepository.findUnique({ where: { id: request.repositoryId } }),
    tx.goalRepoBinding.findUnique({ where: { id: request.goalRepoBindingId } }),
    tx.goalVersion.findUnique({ where: { id: request.goalVersionId } }),
    tx.deviceRepositoryLocation.findUnique({ where: { id: request.deviceRepositoryLocationId } }),
    tx.providerThreadBinding.findUnique({ where: { providerGoalId: request.providerGoalId } }),
    tx.providerGoalBindingAttestation.findUnique({ where: { id: request.providerAttestationId } }),
  ]);
  if (!disposition || disposition.providerState !== "BLOCKED" || disposition.disposition !== "BLOCKED_MATERIAL" || disposition.providerGoalId !== request.providerGoalId || disposition.providerThreadId !== request.providerThreadId) fail("GOAL_TERMINAL_DISPOSITION_REQUIRED", "a matching blocked provider disposition is required");
  if (!membership || membership.userId !== actorUserId || membership.workspaceId !== goal.workspaceId || membership.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(membership.role)) fail("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace administrator is required", 403);
  if (!session || session.status !== "ACTIVE" || session.organizationId !== goal.organizationId || session.workspaceId !== goal.workspaceId || session.deviceId !== request.deviceId || session.membershipId !== request.membershipId || session.currentGoalRepoBindingId !== request.goalRepoBindingId || session.authorityRevision !== request.authorityRevision) fail("STALE_AUTHORITY_REVISION", "the signed session authority is stale", 409);
  if (!device || device.status !== "ACTIVE" || device.organizationId !== goal.organizationId || device.workspaceId !== goal.workspaceId || device.membershipId !== request.membershipId || !device.desktopLeaseExpiresAt || new Date(device.desktopLeaseExpiresAt).getTime() <= now) fail("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required", 409);
  if (!repository || repository.status !== "ACTIVE" || repository.organizationId !== goal.organizationId || repository.workspaceId !== goal.workspaceId || repository.normalizedRemoteIdentity !== request.canonicalRemoteIdentity || repository.defaultBranch !== request.branch) fail("REPOSITORY_AUTHORITY_INVALID", "the signed repository authority is stale", 403);
  if (!binding || binding.organizationId !== goal.organizationId || binding.workspaceId !== goal.workspaceId || binding.goalId !== goal.id || binding.goalVersionId !== request.goalVersionId || binding.goalVersion !== request.goalVersion || binding.sessionId !== request.sessionId || binding.repositoryId !== request.repositoryId || binding.canonicalRemoteIdentity !== request.canonicalRemoteIdentity || binding.branch !== request.branch || binding.inheritedHead !== request.inheritedHead || binding.inheritedStatusDigest !== request.inheritedStatusDigest || binding.authorityRevision !== request.authorityRevision) fail("STALE_AUTHORITY_REVISION", "the signed Goal repository binding is stale", 409);
  if (!version || version.organizationId !== goal.organizationId || version.workspaceId !== goal.workspaceId || version.goalId !== goal.id || version.status !== "ACTIVE" || version.version !== request.goalVersion || version.contractDigest !== request.goalContractDigest) fail("GOAL_VERSION_MISMATCH", "the signed ACTIVE GoalVersion does not match the binding", 409);
  if (!location || location.organizationId !== goal.organizationId || location.workspaceId !== goal.workspaceId || location.membershipId !== request.membershipId || location.deviceId !== request.deviceId || location.repositoryId !== request.repositoryId || location.locationRevision !== request.deviceRepositoryLocationRevision || location.canonicalRepoPathHash !== request.deviceRepositoryPathDigest || new Date(location.observedAt).toISOString() !== request.deviceRepositoryObservedAt) fail("REPOSITORY_AUTHORITY_INVALID", "the signed repository location is stale", 403);
  if (request.baselineCommit !== request.inheritedHead) fail("BASELINE_MISMATCH", "the signed candidate baseline must equal the repository authority HEAD", 409);
  // Closeout follows terminalization: the provider attestation must have been
  // issued while the Goal/thread was ACTIVE, then consumed against the
  // immutable BLOCKED terminal binding within its bounded provider TTL.
  if (!providerThread || providerThread.organizationId !== goal.organizationId || providerThread.workspaceId !== goal.workspaceId || providerThread.goalId !== goal.id || providerThread.providerGoalId !== request.providerGoalId || providerThread.providerThreadId !== request.providerThreadId || providerThread.reusable !== false || providerThread.terminalDisposition !== "BLOCKED_MATERIAL" || !providerThread.terminalAt) fail("PROVIDER_ATTESTATION_INVALID", "the provider Goal/thread binding is not the expected terminal blocked binding", 409);
  if (!providerAttestation || providerAttestation.organizationId !== goal.organizationId || providerAttestation.workspaceId !== goal.workspaceId || providerAttestation.goalId !== goal.id || providerAttestation.goalRepoBindingId !== binding.id || providerAttestation.providerThreadBindingId !== providerThread.id || providerAttestation.sessionId !== request.sessionId || providerAttestation.deviceId !== request.deviceId || providerAttestation.membershipId !== request.membershipId || providerAttestation.repositoryId !== request.repositoryId || providerAttestation.goalVersionId !== request.goalVersionId || providerAttestation.goalVersion !== request.goalVersion || providerAttestation.goalContractDigest !== request.goalContractDigest || providerAttestation.providerGoalId !== request.providerGoalId || providerAttestation.providerThreadId !== request.providerThreadId || providerAttestation.providerEvidenceDigest !== request.providerEvidenceDigest || providerAttestation.canonicalRemoteIdentity !== request.canonicalRemoteIdentity || providerAttestation.branch !== request.branch || providerAttestation.inheritedHead !== request.inheritedHead || providerAttestation.inheritedStatusDigest !== request.inheritedStatusDigest || providerAttestation.authorityRevision !== request.authorityRevision || providerAttestation.deviceRepositoryLocationId !== request.deviceRepositoryLocationId || providerAttestation.deviceRepositoryLocationRevision !== request.deviceRepositoryLocationRevision || providerAttestation.deviceRepositoryPathDigest !== request.deviceRepositoryPathDigest || new Date(providerAttestation.deviceRepositoryObservedAt).toISOString() !== request.deviceRepositoryObservedAt || providerAttestation.observedState !== "ACTIVE" || providerAttestation.provenanceKind !== "DEVICE_ATTESTED_PROVIDER_OBSERVATION" || new Date(providerAttestation.expiresAt).getTime() <= now || new Date(providerAttestation.observedAt).getTime() > new Date(providerThread.terminalAt).getTime() || new Date(providerAttestation.proofIssuedAt).getTime() > new Date(providerThread.terminalAt).getTime()) fail("PROVIDER_ATTESTATION_INVALID", "the provider attestation is missing, stale, or mismatched", 409);
  if (request.candidateBytesPreserved === "VERIFIED") fail("CUSTODY_ATTESTATION_REQUIRED", "verified candidate bytes require an independently authenticated escrow authority", 409);

  const custody = await assertAuthoritativeCloseoutCustody(tx, goalId, request.goalGitCustodyId === undefined ? undefined : {
    custodyId: request.goalGitCustodyId,
    revision: request.goalGitCustodyRevision!,
    identityDigest: request.goalGitCustodyIdentityDigest!,
  });

  // Verify freshness and the enrolled-device signature before any idempotent
  // replay path. A matching idempotency key must never turn an unsigned or
  // stale request into a successful readback.
  assertProofTime(request, now);
  const digest = proofDigest(goalId, request);
  const deviceProofDigest = assertSignature(goalId, request, device);
  if (deviceProofDigest !== digest) fail("INVALID_DEVICE_PROOF", "the closeout proof digest could not be established", 401);

  const existing = await tx.goalLifecycleCloseout.findFirst({ where: { goalId, organizationId: goal.organizationId, workspaceId: goal.workspaceId } });
  if (existing) {
    if (existing.closeoutIdempotencyKey === request.idempotencyKey && existing.closeoutRequestDigest === digest) return;
    if (existing.closeoutIdempotencyKey === request.idempotencyKey) fail("GOAL_IDEMPOTENCY_CONFLICT", "the idempotency key was reused with a different closeout", 409);
    fail("GOAL_CLOSEOUT_ALREADY_EXISTS", "the Goal already has an immutable administrative closeout", 409);
  }
  const replay = await tx.goalLifecycleCloseout.findFirst({ where: { OR: [{ deviceId: request.deviceId, proofRequestId: request.proofRequestId }, { deviceId: request.deviceId, proofNonce: request.proofNonce }] } });
  if (replay) fail("CLOSEOUT_PROOF_REPLAY", "the device proof request or nonce has already been consumed", 409);

  const closeout = await tx.goalLifecycleCloseout.create({ data: {
    id: randomUUID(), organizationId: goal.organizationId, workspaceId: goal.workspaceId, goalId: goal.id, dispositionId: disposition.id,
    goalGitCustodyId: custody?.custodyId ?? null, goalGitCustodyRevisionId: custody?.revisionId ?? null, goalGitCustodyRevision: custody?.revision ?? null, goalGitCustodyIdentityDigest: custody?.identityDigest ?? null,
    providerGoalId: request.providerGoalId, providerThreadId: request.providerThreadId, providerAttestationId: request.providerAttestationId, providerEvidenceDigest: request.providerEvidenceDigest, finalObservedProviderState: "BLOCKED", closeoutMode: request.closeoutMode,
    acceptedCandidateDiffSha256: request.acceptedCandidateDiffSha256, acceptedCandidateEscrowDigest: request.acceptedCandidateEscrowDigest, candidateIdentityPreserved: true, candidateBytesPreserved: request.candidateBytesPreserved, custodyVerificationMethod: request.custodyVerificationMethod, rewritten: false, planloopClosed: true,
    baselineCommit: request.baselineCommit, changedPathsDigest: request.changedPathsDigest, sessionId: request.sessionId, deviceId: request.deviceId, membershipId: request.membershipId, repositoryId: request.repositoryId, goalRepoBindingId: request.goalRepoBindingId, goalVersionId: request.goalVersionId, goalVersion: request.goalVersion, goalContractDigest: request.goalContractDigest, authorityRevision: request.authorityRevision,
    canonicalRemoteIdentity: request.canonicalRemoteIdentity, branch: request.branch, inheritedHead: request.inheritedHead, inheritedStatusDigest: request.inheritedStatusDigest, deviceRepositoryLocationId: request.deviceRepositoryLocationId, deviceRepositoryLocationRevision: request.deviceRepositoryLocationRevision, deviceRepositoryPathDigest: request.deviceRepositoryPathDigest, deviceRepositoryObservedAt: new Date(request.deviceRepositoryObservedAt), proofRequestId: request.proofRequestId, proofNonce: request.proofNonce, proofIssuedAt: new Date(request.issuedAt), attestationExpiresAt: new Date(request.expiresAt), providerAttestationExpiresAt: new Date(providerAttestation.expiresAt), deviceProofDigest,
    closeoutActorUserId: actorUserId, closeoutIdempotencyKey: request.idempotencyKey, closeoutRequestDigest: digest, closeoutAttestationDigest: digest, closedAt: new Date(now),
  } });
  await tx.auditEvent.create({ data: { organizationId: goal.organizationId, actorUserId, action: "GOAL_LIFECYCLE_CLOSEOUT_RECORDED", resourceType: "GOAL", resourceId: goal.id, metadata: { closeoutId: closeout.id, dispositionId: disposition.id, closeoutMode: request.closeoutMode, candidateBytesPreserved: request.candidateBytesPreserved, acceptedCandidateDiffSha256: request.acceptedCandidateDiffSha256, acceptedCandidateEscrowDigest: request.acceptedCandidateEscrowDigest, baselineCommit: request.baselineCommit, changedPathsDigest: request.changedPathsDigest, providerAttestationId: request.providerAttestationId, providerEvidenceDigest: request.providerEvidenceDigest, authorityRevision: request.authorityRevision, proofRequestId: request.proofRequestId, deviceProofDigest } } });
}

export async function createGoalLifecycleCloseout(prisma: PrismaClient, actorUserId: string, goalId: string, input: unknown, now = Date.now()): Promise<Awaited<ReturnType<typeof getGoalLifecycle>>> {
  let request: GoalLifecycleCloseoutAttestationRequest;
  try { request = parseGoalLifecycleCloseoutAttestationRequest(input); } catch (error) { throw new CloudDomainError("GOAL_CLOSEOUT_REQUEST_INVALID", error instanceof Error ? error.message : "closeout request is invalid", 400); }
  if (request.goalId !== goalId) fail("GOAL_PATH_BINDING_MISMATCH", "the signed Goal identity does not match the request path", 400);
  await (prisma as Db).$transaction((tx: Tx) => transactOnTx(tx, actorUserId, goalId, request, now), { isolationLevel: "Serializable" });
  return getGoalLifecycle(prisma, goalId, request.workspaceId);
}
