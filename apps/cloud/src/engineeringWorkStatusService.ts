import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  canonicalEngineeringWorkStatusObservationBytes,
  canonicalGoalVersionBytes,
  evaluateEngineeringEvidenceApplicability,
  evaluateEngineeringReconciliation,
  parseGoalContractPayloadByVersion,
  parseEngineeringIntentByVersion,
  predecessorAnchorFromVerificationPolicy,
  type EngineeringWorkStatusObservationWorktreeIdentityProjection as ObservationWorktreeIdentityProjection,
  type EngineeringEvidenceApplicabilityResult,
  type EngineeringReconciliationResult,
  type AuthoritativeGoalRepoBindingReadback,
  type WriterLeaseCustodyReadback,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { readEngineeringIntent, type EngineeringIntentReadback } from "./engineeringIntentService.js";
import { getAuthoritativeGoalRepoBindingReadback } from "./goalBindingService.js";
import { assertAuthoritativePredecessorAnchor, readGoalGitCustody, type GoalGitCustodyReadback } from "./goalGitCustodyService.js";
import { createWriterLeaseLedgerReaderInTransaction, readWriterLeaseCustody, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import { verifyGoalContinuationOrphanSuccessorJobLineageV2, verifyGoalContinuationSuccessorJobLineageV1 } from "./engineeringExecutionJobService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";
import type { ControlPlaneStore, ControlSessionRecord } from "./controlPlaneService.js";
import type { DeviceStore } from "./deviceService.js";
import type { AuthoritySnapshotStore } from "./authoritySnapshotService.js";
import {
  ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE,
  ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROFILE,
  verifySignedRepositoryObservationV2,
  type RepositoryObservationV2Facts,
  type VerifiedRepositoryObservationV2,
} from "./repositoryObservationV2.js";

const DEVICE_PROOF_CLOCK_WINDOW_MS = 5 * 60_000;
const OBSERVATION_PROOF_NONCE_RETENTION_MS = 15 * 60_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/u;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/u;

type ObservationProvenanceSource = "CLOUD_CONTROL_PLANE" | "DESKTOP_READONLY_OBSERVATION" | "DESKTOP_ATTESTED_OBSERVATION" | "P1_POLICY";

interface EngineeringWorkStatusObservationAttestation {
  status: "ATTESTED" | "NOT_PROVEN";
  proofVersion?: "V1" | "V2";
  requestId: string | null;
  issuedAt: string | null;
  reason: string;
}

export interface EngineeringWorkStatusQuery {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  intentId: string;
  deviceId?: string;
  /** Explicit signed-observation discriminator. Omitted means legacy V1. */
  proofVersion?: "V1" | "V2";
  repositoryId?: string;
  goalId?: string;
  goalVersionId?: string;
  goalRepoBindingId?: string;
  currentBranch?: string;
  currentHead?: string;
  currentStatusDigest?: string;
  worktreePathDigest?: string;
  worktreeDevice?: string;
  worktreeInode?: string;
  worktreeLocationRevision?: number;
  currentWorktreePathDigest?: string;
  currentWorktreeDevice?: string;
  currentWorktreeInode?: string;
  currentWorktreeLocationRevision?: number;
  observationRequestId?: string;
  observationNonce?: string;
  observationIssuedAt?: string;
  observationDeviceKeySignature?: string;
}

export interface EngineeringWorkStatusReadback {
  contractVersion: 1;
  authority: "CLOUD_AUTHORITATIVE";
  source: "CLOUD_CONTROL_PLANE";
  observedAt: string;
  freshness: "FRESH" | "PARTIAL" | "STALE" | "UNAVAILABLE" | "AMBIGUOUS" | "NOT_PROVEN";
  identity: {
    organizationId: string;
    workspaceId: string;
    sessionId: string;
    deviceId: string;
    membershipId: string | null;
    authorityRevision: number;
    sessionStatus: "ACTIVE" | "CLOSED";
  };
  goal: {
    goalId: string | null;
    goalRef: string | null;
    goalVersionId: string | null;
    goalVersion: number | null;
    intentId: string;
    intentRevision: number;
    intentRevisionId: string;
    intentState: string;
    frozenScopeDigest: string | null;
    terminal: boolean | null;
  };
  /** Provider-thread and repository-execution projections are intentionally
   * empty for this read-only service until a separately attested execution
   * source is available. They remain explicit so the MCP contract can parse
   * the complete response without inferring execution evidence. */
  providerThread: null;
  repositoryExecutions: readonly Record<string, unknown>[];
  repositoryExecutionCoverage: { completeness: "COMPLETE" | "PARTIAL"; returnedCount: number; truncated: boolean };
  executionJob: null | {
    jobId: string;
    status: "PENDING" | "CLAIMED" | "RUNNING" | "COMPLETED" | "FAILED" | "INTERRUPTED" | "CANCELLED";
    executionRunId: string | null;
    deviceId: string;
    repositoryId: string;
    repositoryBindingId: string;
    repositoryObservation: null | { observationId: string; digest: string; head: string; branch: string };
    writerLeaseId: string | null;
    createdAt: string;
    claimedAt: string | null;
    startedAt: string | null;
    terminalAt: string | null;
    terminalResult: Record<string, unknown> | null;
  };
  repository: {
    repositoryId: string | null;
    repositoryBindingId: string | null;
    canonicalRemoteIdentity: string | null;
    branch: string | null;
    inheritedHead: string | null;
    inheritedStatusDigest: string | null;
    currentBranch: string | null;
    currentHead: string | null;
    currentStatusDigest: string | null;
  };
  writer: {
    status: "ACTIVE" | "EXPIRED" | "SUPERSEDED" | "FENCED" | "NOT_FOUND" | "UNPROVEN";
    writerAuthority: "ACTIVE" | "RELEASED" | "UNPROVEN";
    leaseId: string | null;
    epoch: number | null;
    fencingToken: number | null;
    expiresAt: string | null;
    reason: string;
  };
  authorityRevision: {
    value: number;
    status: "MATCH" | "MISMATCH" | "NOT_PROVEN";
    reason: string;
  };
  runtime: {
    status: "BOUND" | "NOT_PROVEN";
    reason: string;
  };
  localObservationAttestation: EngineeringWorkStatusObservationAttestation;
  localObservation: {
    observationId: string | null;
    observedAt: string | null;
    source: "DESKTOP_READONLY_OBSERVATION" | "DESKTOP_ATTESTED_OBSERVATION";
    coherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
    worktreeIdentity: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
    goalWorktreeBinding: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
    statusDigest: string | null;
  };
  evidence: EngineeringEvidenceApplicabilityResult;
  evidenceCeiling: {
    level: "NO_LOCAL_REPO_CLAIM" | "IDENTIFIED_ONLY" | "PARTIAL_REPO_EVIDENCE" | "FRESH_REPO_EVIDENCE" | "VERIFIED_EVIDENCE" | "EXECUTION_EVIDENCE";
    reason: string;
  };
  reconciliation: EngineeringReconciliationResult;
  provenance: readonly {
    field: string;
    source: ObservationProvenanceSource;
    observedAt: string;
  }[];
  executionAuthority: false;
  automaticContinuation: false;
  contentDigest: string;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function terminalFrom(readback: AuthoritativeGoalRepoBindingReadback | null, session: ControlSessionRecord): boolean | null {
  if (session.status === "CLOSED") return true;
  if (!readback) return null;
  return readback.goal.status !== "ACTIVE"
    || readback.goal.providerState === "BLOCKED"
    || readback.goal.providerState === "COMPLETE"
    || readback.goal.planloopDisposition === "BLOCKED_MATERIAL";
}

function localFreshness(input: EngineeringWorkStatusQuery, binding: AuthoritativeGoalRepoBindingReadback | null): EngineeringWorkStatusReadback["freshness"] {
  if (!binding || !input.currentHead || !input.currentStatusDigest || !input.currentBranch) return "PARTIAL";
  if (input.currentBranch !== binding.binding.branch || input.currentHead.toLowerCase() !== binding.binding.inheritedHead.toLowerCase() || input.currentStatusDigest.toLowerCase() !== binding.binding.inheritedStatusDigest.toLowerCase()) return "STALE";
  return "FRESH";
}

function writerReadback(custody: WriterLeaseCustodyReadback | null): EngineeringWorkStatusReadback["writer"] {
  if (!custody) return { status: "UNPROVEN", writerAuthority: "UNPROVEN", leaseId: null, epoch: null, fencingToken: null, expiresAt: null, reason: "沒有 repository binding 或 writer custody readback。" };
  return {
    status: custody.resolutionStatus,
    writerAuthority: custody.writerAuthority,
    leaseId: custody.lease?.leaseId ?? null,
    epoch: custody.lease?.epoch ?? null,
    fencingToken: custody.lease?.fencingToken ?? null,
    expiresAt: custody.lease?.expiresAt ?? null,
    reason: custody.reason,
  };
}

function proofFieldsPresent(input: EngineeringWorkStatusQuery): boolean {
  return input.observationRequestId !== undefined || input.observationNonce !== undefined || input.observationIssuedAt !== undefined || input.observationDeviceKeySignature !== undefined;
}

function invalidObservationProof(message: string): never {
  throw new CloudDomainError("INVALID_DEVICE_PROOF", message, 401);
}

interface VerifiedLocalObservation {
  attestation: EngineeringWorkStatusObservationAttestation;
  proofVersion: "V1" | "V2" | null;
  worktreeIdentity: ObservationWorktreeIdentityProjection | null;
}

function worktreeField(input: EngineeringWorkStatusQuery, primary: keyof EngineeringWorkStatusQuery, alias: keyof EngineeringWorkStatusQuery): unknown {
  const first = input[primary];
  const second = input[alias];
  if (first !== undefined && second !== undefined && first !== second) invalidObservationProof(`conflicting ${String(primary)} and ${String(alias)} values`);
  return first ?? second;
}

function normalizedWorktreeIdentity(input: EngineeringWorkStatusQuery): ObservationWorktreeIdentityProjection {
  const pathDigest = worktreeField(input, "worktreePathDigest", "currentWorktreePathDigest");
  const device = worktreeField(input, "worktreeDevice", "currentWorktreeDevice");
  const inode = worktreeField(input, "worktreeInode", "currentWorktreeInode");
  const locationRevision = worktreeField(input, "worktreeLocationRevision", "currentWorktreeLocationRevision");
  return {
    pathDigest: typeof pathDigest === "string" ? pathDigest.toLowerCase() : null,
    device: typeof device === "string" ? device : null,
    inode: typeof inode === "string" ? inode : null,
    locationRevision: typeof locationRevision === "number" ? locationRevision : null,
  };
}

function assertCompleteV2Worktree(identity: ObservationWorktreeIdentityProjection): void {
  if (!identity.pathDigest || !/^[a-f0-9]{64}$/i.test(identity.pathDigest) || !identity.device || !identity.inode || identity.locationRevision === undefined || identity.locationRevision === null || !Number.isSafeInteger(identity.locationRevision) || identity.locationRevision < 1) {
    invalidObservationProof("V2 worktree identity must include pathDigest, filesystem device, inode, and locationRevision");
  }
}

async function verifyLocalObservation(
  input: EngineeringWorkStatusQuery,
  session: ControlSessionRecord,
  dependencies: {
    deviceStore: DeviceStore;
    authoritySnapshotStore?: AuthoritySnapshotStore;
    binding: AuthoritativeGoalRepoBindingReadback | null;
    deferBindingValidation?: boolean;
  },
): Promise<VerifiedLocalObservation> {
  const fields = [input.observationRequestId, input.observationNonce, input.observationIssuedAt, input.observationDeviceKeySignature];
  if (!proofFieldsPresent(input)) {
    return {
      attestation: { status: "NOT_PROVEN", requestId: null, issuedAt: null, reason: "沒有 device-attested local observation；Human Bearer 不足以證明本機 Repo reality。" },
      proofVersion: null,
      worktreeIdentity: null,
    };
  }
  if (fields.some(value => value === undefined) || !input.deviceId || !input.currentBranch || !input.currentHead || !input.currentStatusDigest) {
    invalidObservationProof("local repository observation proof must cover device, identity, and all current repository facts");
  }
  const requestId = input.observationRequestId as string;
  const nonce = input.observationNonce as string;
  const issuedAt = input.observationIssuedAt as string;
  const signatureText = input.observationDeviceKeySignature as string;
  const hasV2Context = input.repositoryId !== undefined || input.goalId !== undefined || input.goalVersionId !== undefined || input.goalRepoBindingId !== undefined
    || input.worktreePathDigest !== undefined || input.worktreeDevice !== undefined || input.worktreeInode !== undefined || input.worktreeLocationRevision !== undefined
    || input.currentWorktreePathDigest !== undefined || input.currentWorktreeDevice !== undefined || input.currentWorktreeInode !== undefined || input.currentWorktreeLocationRevision !== undefined;
  if (input.proofVersion === undefined && hasV2Context) invalidObservationProof("V2 proof discriminator is required when worktree or Goal binding context is supplied");
  const proofVersion = input.proofVersion ?? "V1";
  if (proofVersion !== "V1" && proofVersion !== "V2") invalidObservationProof("unknown signed observation proof version");
  if (!IDENTIFIER_PATTERN.test(requestId) || !NONCE_PATTERN.test(nonce) || !SIGNATURE_PATTERN.test(signatureText)) {
    invalidObservationProof("local repository observation proof identity or signature is invalid");
  }

  if (proofVersion === "V2") {
    if (!input.repositoryId || !input.goalId || !input.goalVersionId || !input.goalRepoBindingId || !input.currentBranch || !input.currentHead || !input.currentStatusDigest) {
      invalidObservationProof("V2 proof must cover the authoritative Goal, repository binding, and current repository facts");
    }
    const facts: RepositoryObservationV2Facts = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      sessionId: session.id,
      deviceId: input.deviceId as string,
      intentId: input.intentId,
      repositoryId: input.repositoryId,
      goalId: input.goalId,
      goalVersionId: input.goalVersionId,
      repositoryBindingId: input.goalRepoBindingId,
      branch: input.currentBranch,
      head: input.currentHead,
      statusDigest: input.currentStatusDigest,
      worktreeIdentity: normalizedWorktreeIdentity(input),
      requestId,
      nonce,
      issuedAt,
    };
    let verified: VerifiedRepositoryObservationV2;
    try {
      verified = await verifySignedRepositoryObservationV2({
        profile: ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROFILE,
        envelope: {
          purpose: ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE,
          facts,
          signature: signatureText,
        },
        session: {
          id: session.id,
          organizationId: session.organizationId,
          workspaceId: session.workspaceId,
          deviceId: session.deviceId,
        },
        deviceStore: dependencies.deviceStore,
        nonceStore: dependencies.authoritySnapshotStore,
      });
    } catch (error) {
      // Keep the existing Work Status API's replay error contract while the
      // shared nonce ledger now reports purpose-neutral replay failures.
      if (error instanceof CloudDomainError && error.code === "REPOSITORY_OBSERVATION_PROOF_REPLAY") {
        throw new CloudDomainError("ENGINEERING_WORK_STATUS_PROOF_REPLAY", "engineering work status observation proof nonce was already consumed", 409);
      }
      throw error;
    }
    if (!dependencies.binding && !dependencies.deferBindingValidation) {
      invalidObservationProof("V2 proof requires an authoritative GoalRepoBinding");
    }
    if (dependencies.binding && (
      verified.facts.repositoryId !== dependencies.binding.binding.repositoryId
      || verified.facts.goalId !== dependencies.binding.goal.goalId
      || verified.facts.goalVersionId !== dependencies.binding.goalVersion.goalVersionId
      || verified.facts.repositoryBindingId !== dependencies.binding.binding.bindingId
    )) {
      invalidObservationProof("V2 proof identity does not match the authoritative GoalRepoBinding");
    }
    return {
      attestation: {
        status: "ATTESTED",
        proofVersion: "V2",
        requestId,
        issuedAt: new Date(Date.parse(verified.facts.issuedAt)).toISOString(),
        reason: "由已綁定 device 在 freshness window 內簽署包含 Goal、Repo binding 與完整 worktree identity 的 V2 observation。",
      },
      proofVersion: "V2",
      worktreeIdentity: verified.facts.worktreeIdentity,
    };
  }

  // V1 retains its existing signature, freshness, nonce, and device binding
  // order. V2 is handled by the purpose-bound shared verifier above.
  const device = await dependencies.deviceStore.getDevice(input.deviceId as string);
  if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "the observation proof device was not found", 401);
  const issuedAtMs = Date.parse(issuedAt);
  const now = Date.now();
  // V1 is deliberately repo-only. Any supplemental worktree fields remain
  // unsigned metadata and can never upgrade the proof to a worktree claim.
  const canonicalBytes = canonicalEngineeringWorkStatusObservationBytes({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    sessionId: session.id,
    deviceId: input.deviceId as string,
    intentId: input.intentId,
    currentBranch: input.currentBranch as string,
    currentHead: input.currentHead as string,
    currentStatusDigest: input.currentStatusDigest as string,
    requestId,
    nonce,
    issuedAt,
  });
  try {
    const signature = Buffer.from(signatureText, "base64url");
    const publicKey = createPublicKey(device.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519" || signature.length !== 64 || signature.toString("base64url") !== signatureText || !verifySignature(null, Buffer.from(canonicalBytes), publicKey, signature)) {
      invalidObservationProof("local repository observation proof signature is invalid");
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    invalidObservationProof("local repository observation proof signature is invalid");
  }
  if (!Number.isFinite(issuedAtMs) || issuedAtMs > now || now - issuedAtMs > DEVICE_PROOF_CLOCK_WINDOW_MS) {
    throw new CloudDomainError("STALE_DEVICE_PROOF", "local repository observation proof is outside the bounded clock window", 401);
  }
  if (!dependencies.authoritySnapshotStore?.consumeEngineeringWorkStatusObservationNonce) {
    throw new CloudDomainError("RUNTIME_NOT_READY", "device observation nonce persistence is not configured", 503);
  }
  await dependencies.authoritySnapshotStore.consumeEngineeringWorkStatusObservationNonce({
    deviceId: input.deviceId as string,
    sessionId: session.id,
    requestId,
    nonce,
    issuedAt: issuedAtMs,
    retentionExpiresAt: now + OBSERVATION_PROOF_NONCE_RETENTION_MS,
  });
  if (device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "the observation proof device is not active", 403);
  if (device.organizationId !== input.organizationId || device.workspaceId !== input.workspaceId || device.id !== session.deviceId || session.deviceId !== input.deviceId) {
    throw new CloudDomainError("DEVICE_SESSION_BINDING_MISMATCH", "the observation proof device is not bound to the requested session", 401);
  }
  return {
    attestation: {
      status: "ATTESTED",
      proofVersion,
      requestId,
      issuedAt: new Date(issuedAtMs).toISOString(),
      reason: "由已綁定 device 在 freshness window 內簽署 exact local Repo observation。",
    },
    proofVersion,
    worktreeIdentity: null,
  };
}

interface HistoricalContinuationState {
  goalId: string;
  goalVersionId: string;
  repositoryId: string;
  repositoryBindingId: string;
  branch: string | null;
  worktree: string | null;
  head: string | null;
  dirtyDigest: string | null;
  writerLeaseId: string | null;
}

function worktreeKey(value: string | null | undefined): string | null {
  if (!value) return null;
  // Goal Git custody stores the historical realpath; V2 carries its digest.
  // Hashing here is a deterministic projection, not an identity inference.
  if (/^[a-f0-9]{64}$/i.test(value)) return value.toLowerCase();
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Resolve OLD facts only through the immutable typed predecessor anchor.  No
 * version ordering, timestamps, nearest rows, or current facts participate in
 * this lookup. Any malformed or unavailable historical state is represented
 * as null so the policy evaluator fails closed to PM_DECISION_REQUIRED.
 */
async function resolveHistoricalContinuationState(
  binding: AuthoritativeGoalRepoBindingReadback | null,
  dependencies: { goalBindingPrisma?: PrismaClient },
  organizationId: string,
  workspaceId: string,
): Promise<HistoricalContinuationState | null> {
  if (!binding || !dependencies.goalBindingPrisma) return null;
  const db = dependencies.goalBindingPrisma as any;
  const resolve = async (tx: any): Promise<HistoricalContinuationState | null> => {
    if (!tx.goalVersion?.findUnique || !tx.goalRepoBinding?.findUnique) return null;
    const currentVersion = await tx.goalVersion.findUnique({ where: { id: binding.goalVersion.goalVersionId } });
    if (!currentVersion || currentVersion.id !== binding.goalVersion.goalVersionId || currentVersion.goalId !== binding.goal.goalId || currentVersion.organizationId !== organizationId || currentVersion.workspaceId !== workspaceId) return null;
    const payload = parseGoalContractPayloadByVersion(currentVersion.contractPayload, currentVersion.contractSchemaVersion);
    if (typeof currentVersion.contractDigest !== "string" || !/^[a-f0-9]{64}$/i.test(currentVersion.contractDigest) || createHash("sha256").update(canonicalGoalVersionBytes(payload, currentVersion.contractSchemaVersion)).digest("hex") !== currentVersion.contractDigest.toLowerCase()) return null;
    const anchor = predecessorAnchorFromVerificationPolicy(payload.verificationPolicy);
    if (!anchor) return null;
    if (anchor.predecessorGoalVersionId === currentVersion.id) return null;

    // This validator checks exact GoalVersion/GoalRepoBinding/custody scope,
    // ledger revision, identityDigest and mixed historical-state rejection. It
    // deliberately does not apply successorAdmission/sourceCustodyClosed.
    await assertAuthoritativePredecessorAnchor(tx, binding.goal.goalId, anchor);

    const predecessorVersion = await tx.goalVersion.findUnique({ where: { id: anchor.predecessorGoalVersionId } });
    const predecessorBinding = await tx.goalRepoBinding.findUnique({ where: { id: anchor.predecessorGoalRepoBindingId } });
    if (!predecessorVersion || !predecessorBinding || predecessorVersion.id !== anchor.predecessorGoalVersionId || predecessorBinding.id !== anchor.predecessorGoalRepoBindingId) return null;
    if (predecessorVersion.goalId !== binding.goal.goalId || predecessorBinding.goalId !== binding.goal.goalId || predecessorBinding.goalVersionId !== predecessorVersion.id || predecessorBinding.organizationId !== organizationId || predecessorBinding.workspaceId !== workspaceId) return null;

    const custody = await readGoalGitCustody(tx, { organizationId, workspaceId, goalId: binding.goal.goalId, custodyId: anchor.custodyId, revision: anchor.revision });
    if (custody.custodyId !== anchor.custodyId || custody.revision !== anchor.revision || custody.identityDigest !== anchor.identityDigest || custody.repositoryBindingId !== predecessorBinding.id || custody.goalVersionId !== predecessorVersion.id) return null;
    const evaluation = custody.evaluation;
    if (evaluation.mode === "NO_SOURCE_CHANGE") {
      // NO_SOURCE_CHANGE intentionally carries no historical worktree/Git
      // identity. It remains an unresolved predecessor for continuation.
      return null;
    }
    const observation = evaluation.observation;
    const accepted = evaluation.acceptedIdentity;
    if (accepted.goalId !== predecessorVersion.goalId || accepted.goalVersionId !== predecessorVersion.id || accepted.repositoryBindingId !== predecessorBinding.id) return null;
    return {
      goalId: predecessorVersion.goalId,
      goalVersionId: predecessorVersion.id,
      repositoryId: predecessorBinding.repositoryId,
      repositoryBindingId: predecessorBinding.id,
      branch: observation.branchRef,
      worktree: worktreeKey(observation.worktreeRealpath),
      head: observation.currentHead ?? observation.canonicalHead,
      dirtyDigest: observation.worktreeStatusDigest,
      writerLeaseId: accepted.writerLease.leaseId,
    };
  };
  try {
    if (typeof db.$transaction === "function") {
      return await db.$transaction((tx: any) => resolve(tx), { isolationLevel: "Serializable" });
    }
    return await resolve(db);
  } catch {
    return null;
  }
}

export async function readAuthoritativeEngineeringWorkStatus(
  input: EngineeringWorkStatusQuery,
  dependencies: {
    engineeringIntentPrisma: PrismaClient;
    goalBindingPrisma?: PrismaClient;
    controlPlaneStore: ControlPlaneStore;
    writerLeaseCustody?: WriterLeaseCustodyStore;
    orphanDispositionSupervisorVerifier?: OrphanDispositionSupervisorVerifier | null;
    deviceStore: DeviceStore;
    authoritySnapshotStore?: AuthoritySnapshotStore;
  },
): Promise<EngineeringWorkStatusReadback> {
  const session = await dependencies.controlPlaneStore.getSession(input.sessionId);
  if (!session || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId) {
    throw new CloudDomainError("SESSION_NOT_FOUND", "the requested control session was not found in the requested scope", 404);
  }
  if (input.deviceId !== undefined && input.deviceId !== session.deviceId) {
    throw new CloudDomainError("SESSION_BINDING_MISMATCH", "the requested device does not match the control session", 409);
  }
  // The root projectRef stays immutable. A distinct Intent is accepted only
  // when Cloud revalidates its exact successor lineage under this Session.
  const intent = await readEngineeringIntent(dependencies.engineeringIntentPrisma, input.intentId, input.organizationId, input.workspaceId);
  const jobDelegate = (dependencies.engineeringIntentPrisma as any).engineeringExecutionJob;
  const jobRow = jobDelegate?.findUnique ? await jobDelegate.findUnique({ where: { intentId: input.intentId } }) : null;
  if (session.projectRef !== null && session.projectRef !== undefined && session.projectRef !== input.intentId) {
    if (!jobRow || !dependencies.writerLeaseCustody || !session.currentGoalRepoBindingId
      || typeof (dependencies.engineeringIntentPrisma as any).$transaction !== "function") {
      throw new CloudDomainError("INTENT_SESSION_BINDING_MISMATCH", "the requested Intent is not a Cloud-verified successor of this Session projectRef", 409);
    }
    const successorRootIntentId = await (dependencies.engineeringIntentPrisma as any).$transaction(async (tx: any) => {
      const [exactJob, revision, binding, currentSession] = await Promise.all([
        tx.engineeringExecutionJob.findUnique({ where: { intentId: input.intentId } }),
        tx.engineeringIntentRevision.findUnique({ where: { id: jobRow.intentRevisionId } }),
        tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } }),
        tx.controlSession.findUnique({ where: { id: session.id } }),
      ]);
      if (!exactJob || !revision || !binding || !currentSession || currentSession.status !== "ACTIVE"
        || currentSession.id !== session.id || currentSession.organizationId !== input.organizationId
        || currentSession.workspaceId !== input.workspaceId || currentSession.projectRef !== session.projectRef
        || currentSession.deviceId !== session.deviceId || currentSession.currentGoalRepoBindingId !== session.currentGoalRepoBindingId) return null;
      const payload = parseEngineeringIntentByVersion(revision.payload);
      return payload.version === 3 && payload.orphanSuccessorV2
        ? verifyGoalContinuationOrphanSuccessorJobLineageV2({ tx, organizationId: input.organizationId,
          workspaceId: input.workspaceId, session: currentSession, binding, job: exactJob, revision,
          writerLeaseCustody: createWriterLeaseLedgerReaderInTransaction(tx),
          supervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null, now: new Date() })
        : verifyGoalContinuationSuccessorJobLineageV1({
          tx, organizationId: input.organizationId, workspaceId: input.workspaceId, session: currentSession, binding,
          job: exactJob, revision, writerLeaseCustody: createWriterLeaseLedgerReaderInTransaction(tx),
          supervisorVerifier: dependencies.orphanDispositionSupervisorVerifier ?? null, now: new Date(),
        });
    }, { isolationLevel: "Serializable" });
    if (successorRootIntentId !== session.projectRef) {
      throw new CloudDomainError("INTENT_SESSION_BINDING_MISMATCH", "the requested Intent is not a Cloud-verified successor of this Session projectRef", 409);
    }
  }
  if (jobRow && (jobRow.organizationId !== input.organizationId || jobRow.workspaceId !== input.workspaceId || jobRow.intentId !== intent.intent.id || jobRow.goalId !== intent.goal.linkedGoalId)) {
    throw new CloudDomainError("EXECUTION_JOB_STATUS_BINDING_MISMATCH", "the persisted execution job does not match the requested Intent scope", 409);
  }
  const executionJob: EngineeringWorkStatusReadback["executionJob"] = jobRow ? {
    jobId: jobRow.id,
    status: jobRow.status,
    executionRunId: jobRow.executionRunId,
    deviceId: jobRow.targetDeviceId,
    repositoryId: jobRow.repositoryId,
    repositoryBindingId: jobRow.repositoryBindingId,
    repositoryObservation: jobRow.repositoryObservationId ? {
      observationId: jobRow.repositoryObservationId,
      digest: jobRow.repositoryObservationDigest,
      head: jobRow.repositoryObservationHead,
      branch: jobRow.repositoryObservationBranch,
    } : null,
    writerLeaseId: jobRow.writerLeaseId,
    createdAt: new Date(jobRow.createdAt).toISOString(),
    claimedAt: jobRow.claimedAt ? new Date(jobRow.claimedAt).toISOString() : null,
    startedAt: jobRow.startedAt ? new Date(jobRow.startedAt).toISOString() : null,
    terminalAt: jobRow.terminalAt ? new Date(jobRow.terminalAt).toISOString() : null,
    terminalResult: jobRow.terminalResult ? {
      jobId: jobRow.terminalResult.jobId,
      executionRunId: jobRow.terminalResult.executionRunId,
      deviceId: jobRow.terminalResult.deviceId,
      repositoryId: jobRow.terminalResult.repositoryId,
      repositoryBindingId: jobRow.terminalResult.repositoryBindingId,
      status: jobRow.terminalResult.status,
      finalHead: jobRow.terminalResult.finalHead,
      changedPaths: jobRow.terminalResult.changedPaths,
      changedPathsDigest: jobRow.terminalResult.changedPathsDigest,
      testSummary: jobRow.terminalResult.testSummary,
      buildSummary: jobRow.terminalResult.buildSummary,
      failureReason: jobRow.terminalResult.failureReason,
      terminalProofDigest: jobRow.terminalResult.terminalProofDigest,
      evidenceReference: jobRow.terminalResult.evidenceReference,
      terminalAt: jobRow.terminalResult.terminalAt,
    } : null,
  } : null;
  let binding: AuthoritativeGoalRepoBindingReadback | null = null;
  const explicitV2 = input.proofVersion === "V2";
  if (!explicitV2 && dependencies.goalBindingPrisma && session.status === "ACTIVE" && session.currentGoalRepoBindingId) {
    binding = await getAuthoritativeGoalRepoBindingReadback(dependencies.goalBindingPrisma, session.id);
    if (intent.goal.linkedGoalId !== null && intent.goal.linkedGoalId !== binding.goal.goalId) {
      throw new CloudDomainError("GOAL_INTENT_BINDING_MISMATCH", "the Engineering Intent linked Goal does not match the current Goal repository binding", 409);
    }
  }
  let custody: WriterLeaseCustodyReadback | null = null;
  if (binding && dependencies.writerLeaseCustody && !explicitV2) {
    custody = await readWriterLeaseCustody(dependencies.writerLeaseCustody, {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      repositoryBindingId: binding.binding.bindingId,
    });
  }

  const now = new Date().toISOString();
  const currentHead = input.currentHead?.toLowerCase() ?? null;
  const currentBranch = input.currentBranch ?? null;
  const currentStatusDigest = input.currentStatusDigest?.toLowerCase() ?? null;
  const verifiedObservation = await verifyLocalObservation(input, session, { ...dependencies, binding, deferBindingValidation: explicitV2 });
  const observationAttestation = verifiedObservation.attestation;
  const observationTrusted = observationAttestation.status === "ATTESTED";
  const currentWorktreeIdentity = verifiedObservation.worktreeIdentity;
  if (explicitV2) {
    if (!observationTrusted || !currentWorktreeIdentity) {
      invalidObservationProof("V2 proof requires a complete signed current observation");
    }
    if (!dependencies.goalBindingPrisma || session.status !== "ACTIVE" || !session.currentGoalRepoBindingId) {
      invalidObservationProof("V2 proof requires an active authoritative GoalRepoBinding");
    }
    binding = await getAuthoritativeGoalRepoBindingReadback(dependencies.goalBindingPrisma, session.id);
    if (input.repositoryId !== binding.binding.repositoryId || input.goalId !== binding.goal.goalId || input.goalVersionId !== binding.goalVersion.goalVersionId || input.goalRepoBindingId !== binding.binding.bindingId) {
      invalidObservationProof("V2 proof identity does not match the authoritative GoalRepoBinding");
    }
    if (intent.goal.linkedGoalId !== null && intent.goal.linkedGoalId !== binding.goal.goalId) {
      throw new CloudDomainError("GOAL_INTENT_BINDING_MISMATCH", "the Engineering Intent linked Goal does not match the current Goal repository binding", 409);
    }
    // Completeness is checked only after the signed proof has been matched to
    // the authoritative GoalRepoBinding (Cloud validation step 11).
    assertCompleteV2Worktree(currentWorktreeIdentity as ObservationWorktreeIdentityProjection);
    if (dependencies.writerLeaseCustody) {
      custody = await readWriterLeaseCustody(dependencies.writerLeaseCustody, {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        repositoryBindingId: binding.binding.bindingId,
      });
    }
  }
  const historical = await resolveHistoricalContinuationState(binding, dependencies, input.organizationId, input.workspaceId);
  const normalizedInput = { ...input, currentHead: currentHead ?? undefined, currentStatusDigest: currentStatusDigest ?? undefined };
  const freshness = observationTrusted
    ? localFreshness(normalizedInput, binding)
    : currentHead && currentStatusDigest && currentBranch ? "PARTIAL" as const : "NOT_PROVEN" as const;
  const previousHead = historical?.head?.toLowerCase() ?? null;
  const previousDirtyDigest = historical?.dirtyDigest?.toLowerCase() ?? null;
  const trustedHead = observationTrusted ? currentHead : null;
  const trustedBranch = observationTrusted ? currentBranch : null;
  const trustedStatusDigest = observationTrusted ? currentStatusDigest : null;
  const headLineage = trustedHead === null || previousHead === null ? "NOT_PROVEN" as const : trustedHead === previousHead ? "SAME" as const : "NOT_PROVEN" as const;
  const dirtyChange = trustedStatusDigest === null || previousDirtyDigest === null ? "NOT_PROVEN" as const : trustedStatusDigest === previousDirtyDigest ? "UNCHANGED" as const : "NOT_PROVEN" as const;
  const previousWriterLeaseId = historical?.writerLeaseId ?? null;
  const currentWriterLeaseId = custody?.lease?.leaseId ?? null;
  const writerStatus = !custody || !previousWriterLeaseId || !currentWriterLeaseId
    ? "NOT_PROVEN" as const
    : previousWriterLeaseId !== currentWriterLeaseId
      ? "MISMATCH" as const
      : custody.writerAuthority === "ACTIVE" ? "MATCH" as const : custody.writerAuthority === "RELEASED" ? "REFRESHED" as const : "NOT_PROVEN" as const;
  const authorityStatus = binding && binding.binding.authorityRevision === session.authorityRevision ? "MATCH" as const : binding ? "MISMATCH" as const : "NOT_PROVEN" as const;
  const reconciliation = evaluateEngineeringReconciliation({
    previousGoalId: historical?.goalId ?? null,
    currentGoalId: binding?.goal.goalId ?? null,
    previousGoalVersionId: historical?.goalVersionId ?? null,
    currentGoalVersionId: binding?.goalVersion.goalVersionId ?? null,
    previousRepositoryId: historical?.repositoryId ?? null,
    currentRepositoryId: binding?.binding.repositoryId ?? null,
    previousRepositoryBindingId: historical?.repositoryBindingId ?? null,
    currentRepositoryBindingId: binding?.binding.bindingId ?? null,
    previousBranch: historical?.branch ?? null,
    currentBranch: trustedBranch,
    previousWorktree: historical?.worktree ?? null,
    currentWorktree: currentWorktreeIdentity?.pathDigest ?? null,
    headLineage,
    previousHead,
    currentHead: trustedHead,
    previousDirtyDigest,
    currentDirtyDigest: trustedStatusDigest,
    dirtyChange,
    writerCustody: writerStatus,
    previousWriterLeaseId,
    currentWriterLeaseId,
    authorityRevision: authorityStatus,
    runtimeBinding: "NOT_PROVEN",
    runtimeRequired: false,
    localRepository: trustedHead && trustedStatusDigest ? "PROVEN" : "UNAVAILABLE",
    goalTerminal: terminalFrom(binding, session),
    executionRunTerminal: null,
    workIdentityTerminal: session.status === "CLOSED",
  });
  const evidence = evaluateEngineeringEvidenceApplicability({
    evidence: {},
    current: {
      goalVersionId: binding?.goalVersion.goalVersionId,
      repositoryBindingId: binding?.binding.bindingId,
      head: trustedHead ?? undefined,
      branch: trustedBranch ?? undefined,
      deviceId: observationTrusted ? session.deviceId : undefined,
      authorityRevision: session.authorityRevision,
    },
  });
  const evidenceCeiling: EngineeringWorkStatusReadback["evidenceCeiling"] = freshness === "FRESH" && observationTrusted
    ? { level: "FRESH_REPO_EVIDENCE", reason: "Repo identity、HEAD、branch 與 status digest 均已由本機 readback 與 Cloud binding 對應。" }
    : freshness === "PARTIAL" || freshness === "STALE"
      ? { level: "PARTIAL_REPO_EVIDENCE", reason: "Repo 可部分識別，但 freshness 或 cross-source correlation 尚不足以宣稱完整 Fresh Repo evidence。" }
      : { level: "NO_LOCAL_REPO_CLAIM", reason: "沒有足夠 local Repo correlation，拒絕宣稱 evidence。" };
  const writer = writerReadback(custody);
  const resultWithoutDigest: Omit<EngineeringWorkStatusReadback, "contentDigest"> = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: now,
    freshness,
    identity: { organizationId: input.organizationId, workspaceId: input.workspaceId, sessionId: session.id, deviceId: session.deviceId, membershipId: session.membershipId, authorityRevision: session.authorityRevision, sessionStatus: session.status },
    goal: { goalId: binding?.goal.goalId ?? null, goalRef: binding?.goal.codexGoalId ?? session.activeGoalRef, goalVersionId: binding?.goalVersion.goalVersionId ?? null, goalVersion: binding?.goalVersion.goalVersion ?? null, intentId: intent.intent.id, intentRevision: intent.intent.revision, intentRevisionId: intent.intent.revisionId, intentState: intent.intent.state, frozenScopeDigest: intent.intent.frozenScopeDigest, terminal: terminalFrom(binding, session) },
    providerThread: null,
    repositoryExecutions: [],
    repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: 0, truncated: false },
    executionJob,
    repository: { repositoryId: binding?.binding.repositoryId ?? session.repositoryId, repositoryBindingId: binding?.binding.bindingId ?? session.currentGoalRepoBindingId ?? null, canonicalRemoteIdentity: binding?.binding.canonicalRemoteIdentity ?? null, branch: binding?.binding.branch ?? null, inheritedHead: previousHead, inheritedStatusDigest: previousDirtyDigest, currentBranch, currentHead, currentStatusDigest },
    writer,
    authorityRevision: { value: session.authorityRevision, status: authorityStatus, reason: authorityStatus === "MATCH" ? "Control session 與 GoalRepoBinding authority revision 相符。" : "缺少或不一致的 authoritative GoalRepoBinding revision。" },
    runtime: { status: "NOT_PROVEN", reason: "此 readback 不會把 managed runtime presence 推導成 execution capability。" },
    localObservationAttestation: observationAttestation,
    localObservation: {
      observationId: observationAttestation.requestId,
      observedAt: observationAttestation.issuedAt,
      source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION",
      coherence: observationTrusted ? "COHERENT" : "NOT_PROVEN",
      worktreeIdentity: observationTrusted && currentWorktreeIdentity ? "PROVEN" : "NOT_PROVEN",
      goalWorktreeBinding: observationTrusted && currentWorktreeIdentity && binding ? "PROVEN" : "NOT_PROVEN",
      statusDigest: trustedStatusDigest,
    },
    evidence,
    evidenceCeiling,
    reconciliation,
    provenance: [
      { field: "goal", source: "CLOUD_CONTROL_PLANE", observedAt: now },
      { field: "repository.binding", source: binding || session.currentGoalRepoBindingId || session.repositoryId ? "CLOUD_CONTROL_PLANE" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.currentBranch", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.currentHead", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.currentStatusDigest", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "writer", source: custody ? "CLOUD_CONTROL_PLANE" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      ...(executionJob ? [{ field: "executionJob", source: "CLOUD_CONTROL_PLANE" as const, observedAt: now }] : []),
      { field: "evidence", source: "P1_POLICY", observedAt: now },
      { field: "reconciliation", source: "P1_POLICY", observedAt: now },
    ],
    executionAuthority: false,
    automaticContinuation: false,
  };
  return { ...resultWithoutDigest, contentDigest: digest(resultWithoutDigest) } satisfies EngineeringWorkStatusReadback;
}
