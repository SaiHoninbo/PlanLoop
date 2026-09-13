import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  canonicalEngineeringWorkStatusObservationBytes,
  canonicalEngineeringWorkStatusObservationBytesWithLegacyRealitySlots,
  architectureInvariantProjectionDigest,
  evaluateEngineeringEvidenceApplicability,
  evaluateEngineeringReconciliation,
  projectGoalWorktreeBinding,
  type EngineeringEvidenceApplicabilityResult,
  type EngineeringReconciliationResult,
  type AuthoritativeGoalRepoBindingReadback,
  type GoalContractPayload,
  type WriterLeaseCustodyReadback,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { readEngineeringIntent, type EngineeringIntentReadback } from "./engineeringIntentService.js";
import { getAuthoritativeGoalRepoBindingReadback, getRepositoryExecutionReadback, type RepositoryExecutionCoverage, type RepositoryExecutionReadback } from "./goalBindingService.js";
import { readWriterLeaseCustody, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import type { ControlPlaneStore, ControlSessionRecord } from "./controlPlaneService.js";
import type { DeviceStore } from "./deviceService.js";
import type { AuthoritySnapshotStore } from "./authoritySnapshotService.js";

const DEVICE_PROOF_CLOCK_WINDOW_MS = 5 * 60_000;
const OBSERVATION_PROOF_NONCE_RETENTION_MS = 15 * 60_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/u;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/u;

type ObservationProvenanceSource = "CLOUD_CONTROL_PLANE" | "DESKTOP_READONLY_OBSERVATION" | "DESKTOP_ATTESTED_OBSERVATION" | "P1_POLICY";
type ObservationCoherence = "COHERENT" | "PARTIAL" | "NOT_PROVEN";
type WorktreeIdentityStatus = "PROVEN" | "PARTIAL" | "NOT_PROVEN";

interface EngineeringWorkStatusObservationAttestation {
  status: "ATTESTED" | "NOT_PROVEN";
  requestId: string | null;
  issuedAt: string | null;
  reason: string;
}

export interface EngineeringWorkStatusRepositoryReality {
  observationId: string | null;
  observedAt: string | null;
  observationSource: "DESKTOP_READONLY_OBSERVATION" | "DESKTOP_ATTESTED_OBSERVATION";
  observationCoherence: ObservationCoherence;
  worktreeIdentity: WorktreeIdentityStatus;
  goalWorktreeBinding: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "STALE" | "MISMATCH";
  localVsTrackingRef: "ALIGNED" | "AHEAD" | "BEHIND" | "DIVERGED" | "NOT_PROVEN";
  localVsLiveRemote: "ALIGNED" | "AHEAD" | "BEHIND" | "DIVERGED" | "NOT_PROVEN";
}

interface EngineeringWorkStatusLocalObservation {
  observationId: string | null;
  observedAt: string | null;
  source: "DESKTOP_READONLY_OBSERVATION" | "DESKTOP_ATTESTED_OBSERVATION";
  coherence: ObservationCoherence;
  worktreeIdentity: WorktreeIdentityStatus;
  goalWorktreeBinding: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
  statusDigest: string | null;
  filesystemDeviceId: string | null;
  filesystemInode: string | null;
}

export interface EngineeringWorkStatusQuery {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  intentId: string;
  deviceId?: string;
  currentBranch?: string;
  currentHead?: string;
  currentStatusDigest?: string;
  observationRequestId?: string;
  observationNonce?: string;
  observationIssuedAt?: string;
  observationDeviceKeySignature?: string;
  observationId?: string;
  observationObservedAt?: string;
  observationCoherence?: ObservationCoherence;
  worktreeIdentityDigest?: string;
  filesystemDeviceId?: string;
  filesystemInode?: string;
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
    /** Validated GoalVersion contract for downstream readonly projections. */
    goalContract?: {
      contractSchemaVersion: number;
      contractDigest: string;
      architectureInvariants: GoalContractPayload["architectureInvariants"] | null;
      projectionDigest: string;
    } | null;
  };
  providerThread: {
    providerGoalId: string;
    providerThreadId: string;
    reusable: boolean;
    executionState: "ACTIVE_ATTESTED" | "TERMINAL" | "BOUND_NOT_PROVEN";
    objective: string | null;
    observedAt: string | null;
    expiresAt: string | null;
    terminalDisposition: string | null;
    terminalAt: string | null;
  } | null;
  repositoryExecutions: RepositoryExecutionReadback[];
  repositoryExecutionCoverage: RepositoryExecutionCoverage;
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
  repositoryReality: EngineeringWorkStatusRepositoryReality;
  localObservation: EngineeringWorkStatusLocalObservation;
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
  return readback.goal.providerState === "BLOCKED" || readback.goal.providerState === "COMPLETE" || readback.goal.planloopDisposition === "BLOCKED_MATERIAL";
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

function trustedPhysicalIdentity(trusted: boolean, value: string | undefined): string | undefined {
  return trusted && value !== undefined ? value : undefined;
}

function invalidObservationProof(message: string): never {
  throw new CloudDomainError("INVALID_DEVICE_PROOF", message, 401);
}

async function verifyLocalObservation(
  input: EngineeringWorkStatusQuery,
  session: ControlSessionRecord,
  dependencies: {
    deviceStore: DeviceStore;
    authoritySnapshotStore?: AuthoritySnapshotStore;
  },
): Promise<EngineeringWorkStatusObservationAttestation> {
  const hasFilesystemDevice = input.filesystemDeviceId !== undefined;
  const hasFilesystemInode = input.filesystemInode !== undefined;
  if (hasFilesystemDevice !== hasFilesystemInode) {
    invalidObservationProof("filesystemDeviceId and filesystemInode must be supplied together");
  }
  if (hasFilesystemDevice && (!IDENTIFIER_PATTERN.test(input.filesystemDeviceId as string) || !IDENTIFIER_PATTERN.test(input.filesystemInode as string))) {
    invalidObservationProof("filesystem identity is invalid");
  }
  const fields = [input.observationRequestId, input.observationNonce, input.observationIssuedAt, input.observationDeviceKeySignature];
  if (!proofFieldsPresent(input)) {
    return {
      status: "NOT_PROVEN",
      requestId: null,
      issuedAt: null,
      reason: "沒有 device-attested local observation；Human Bearer 不足以證明本機 Repo reality。",
    };
  }
  if (fields.some(value => value === undefined) || !input.deviceId || !input.currentBranch || !input.currentHead || !input.currentStatusDigest) {
    invalidObservationProof("local repository observation proof must cover device, identity, and all current repository facts");
  }
  const requestId = input.observationRequestId as string;
  const nonce = input.observationNonce as string;
  const issuedAt = input.observationIssuedAt as string;
  const signatureText = input.observationDeviceKeySignature as string;
  const now = Date.now();
  if (!IDENTIFIER_PATTERN.test(requestId) || !NONCE_PATTERN.test(nonce) || !SIGNATURE_PATTERN.test(signatureText)) {
    invalidObservationProof("local repository observation proof identity or signature is invalid");
  }
  if (input.observationId !== undefined && !/^[a-f0-9]{64}$/iu.test(input.observationId)) invalidObservationProof("observationId is invalid");
  if (input.observationObservedAt !== undefined) {
    const observedAtMs = Date.parse(input.observationObservedAt);
    if (!Number.isFinite(observedAtMs)) invalidObservationProof("observationObservedAt is invalid");
    if (observedAtMs > now || now - observedAtMs > DEVICE_PROOF_CLOCK_WINDOW_MS) {
      throw new CloudDomainError("STALE_DEVICE_PROOF", "local repository observation is outside the bounded freshness window", 401);
    }
  }
  if (input.observationCoherence !== undefined && !["COHERENT", "PARTIAL", "NOT_PROVEN"].includes(input.observationCoherence)) invalidObservationProof("observationCoherence is invalid");
  if (input.worktreeIdentityDigest !== undefined && !/^[a-f0-9]{64}$/iu.test(input.worktreeIdentityDigest)) invalidObservationProof("worktreeIdentityDigest is invalid");
  const issuedAtMs = Date.parse(issuedAt);
  if (!Number.isFinite(issuedAtMs) || issuedAtMs > now || now - issuedAtMs > DEVICE_PROOF_CLOCK_WINDOW_MS) {
    throw new CloudDomainError("STALE_DEVICE_PROOF", "local repository observation proof is outside the bounded clock window", 401);
  }
  const device = await dependencies.deviceStore.getDevice(input.deviceId as string);
  if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "the observation proof device was not found", 401);
  if (device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "the observation proof device is not active", 403);
  if (device.organizationId !== input.organizationId || device.workspaceId !== input.workspaceId || device.id !== session.deviceId || session.deviceId !== input.deviceId) {
    throw new CloudDomainError("DEVICE_SESSION_BINDING_MISMATCH", "the observation proof device is not bound to the requested session", 401);
  }
  const canonicalBytes = canonicalEngineeringWorkStatusObservationBytes({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    sessionId: session.id,
    deviceId: input.deviceId as string,
    intentId: input.intentId,
    currentBranch: input.currentBranch as string,
    currentHead: input.currentHead as string,
    currentStatusDigest: input.currentStatusDigest as string,
    ...(input.observationId !== undefined ? { observationId: input.observationId } : {}),
    ...(input.observationObservedAt !== undefined ? { observationObservedAt: input.observationObservedAt } : {}),
    ...(input.observationCoherence !== undefined ? { observationCoherence: input.observationCoherence } : {}),
    ...(input.worktreeIdentityDigest !== undefined ? { worktreeIdentityDigest: input.worktreeIdentityDigest } : {}),
    ...(input.filesystemDeviceId !== undefined ? { filesystemDeviceId: input.filesystemDeviceId } : {}),
    ...(input.filesystemInode !== undefined ? { filesystemInode: input.filesystemInode } : {}),
    requestId,
    nonce,
    issuedAt,
  });
  try {
    const signature = Buffer.from(signatureText, "base64url");
    const publicKey = createPublicKey(device.publicKeyPem);
    const verified = publicKey.asymmetricKeyType === "ed25519"
      && signature.length === 64
      && signature.toString("base64url") === signatureText
      && verifySignature(null, Buffer.from(canonicalBytes), publicKey, signature);
    // A deployed V1 Desktop build briefly emitted the four repository-reality
    // slots as explicit nulls. Accept that exact historical layout only for
    // requests that do not carry physical identity; it cannot be used to
    // authenticate unsigned filesystem facts or an extended request.
    const legacyVerified = !hasFilesystemDevice
      && input.observationId === undefined
      && input.observationObservedAt === undefined
      && input.observationCoherence === undefined
      && input.worktreeIdentityDigest === undefined
      && publicKey.asymmetricKeyType === "ed25519"
      && signature.length === 64
      && signature.toString("base64url") === signatureText
      && verifySignature(null, Buffer.from(canonicalEngineeringWorkStatusObservationBytesWithLegacyRealitySlots({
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
      })), publicKey, signature);
    if (!verified && !legacyVerified) {
      invalidObservationProof("local repository observation proof signature is invalid");
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    invalidObservationProof("local repository observation proof signature is invalid");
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
  return {
    status: "ATTESTED",
    requestId,
    issuedAt: new Date(issuedAtMs).toISOString(),
    reason: "由已綁定 device 在 freshness window 內簽署 exact local Repo observation。",
  };
}

export async function readAuthoritativeEngineeringWorkStatus(
  input: EngineeringWorkStatusQuery,
  dependencies: {
    engineeringIntentPrisma: PrismaClient;
    goalBindingPrisma?: PrismaClient;
    controlPlaneStore: ControlPlaneStore;
    writerLeaseCustody?: WriterLeaseCustodyStore;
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
  // Desktop sends its immutable projectRef as the Engineering Intent identity.
  // Do not compose a session with a caller-selected Intent from another
  // project; a missing legacy projectRef remains explicitly unproven.
  if (session.projectRef !== null && session.projectRef !== undefined && session.projectRef !== input.intentId) {
    throw new CloudDomainError("INTENT_SESSION_BINDING_MISMATCH", "the requested Engineering Intent does not match the control session project binding", 409);
  }
  const intent = await readEngineeringIntent(dependencies.engineeringIntentPrisma, input.intentId, input.organizationId, input.workspaceId);
  let binding: AuthoritativeGoalRepoBindingReadback | null = null;
  if (dependencies.goalBindingPrisma && session.status === "ACTIVE" && session.currentGoalRepoBindingId) {
    binding = await getAuthoritativeGoalRepoBindingReadback(dependencies.goalBindingPrisma, session.id);
    if (intent.goal.linkedGoalId !== null && intent.goal.linkedGoalId !== binding.goal.goalId) {
      throw new CloudDomainError("GOAL_INTENT_BINDING_MISMATCH", "the Engineering Intent linked Goal does not match the current Goal repository binding", 409);
    }
  }
  const repositoryExecutionReadback = binding && dependencies.goalBindingPrisma
    ? await getRepositoryExecutionReadback(dependencies.goalBindingPrisma, {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      repositoryId: binding.binding.repositoryId,
    })
    : { executions: [], coverage: { completeness: "COMPLETE" as const, returnedCount: 0, truncated: false } };
  let custody: WriterLeaseCustodyReadback | null = null;
  if (binding && dependencies.writerLeaseCustody) {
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
  const observationAttestation = await verifyLocalObservation(input, session, dependencies);
  const observationTrusted = observationAttestation.status === "ATTESTED";
  const authorityStatus = binding && binding.binding.authorityRevision === session.authorityRevision ? "MATCH" as const : binding ? "MISMATCH" as const : "NOT_PROVEN" as const;
  const worktreeIdentity: WorktreeIdentityStatus = observationTrusted && input.worktreeIdentityDigest ? "PROVEN" : "NOT_PROVEN";
  // Compare the signed local path/physical tuple with the existing provider
  // Goal attestation's repository-location projection. No repository id,
  // branch, HEAD, or reconnect fact is sufficient by itself.
  const observedWorktreeIdentity = {
    status: observationTrusted && input.worktreeIdentityDigest && input.filesystemDeviceId && input.filesystemInode ? "PROVEN" as const : observationTrusted && (input.worktreeIdentityDigest || input.filesystemDeviceId || input.filesystemInode) ? "PARTIAL" as const : "NOT_PROVEN" as const,
    pathDigest: observationTrusted ? (input.worktreeIdentityDigest ?? null) : null,
    device: observationTrusted ? (input.filesystemDeviceId ?? null) : null,
    inode: observationTrusted ? (input.filesystemInode ?? null) : null,
    locationRevision: observationTrusted && input.worktreeIdentityDigest && input.filesystemDeviceId && input.filesystemInode && binding?.repositoryLocation
      ? binding.repositoryLocation.locationRevision
      : null,
  };
  const goalWorktreeProjection = binding && binding.repositoryLocation && authorityStatus === "MATCH"
    ? projectGoalWorktreeBinding({
      goalId: binding.goal.goalId,
      repositoryId: binding.binding.repositoryId,
      bindingId: binding.binding.bindingId,
      boundGoalId: binding.goal.goalId,
      boundRepositoryId: binding.binding.repositoryId,
      boundWorktreeIdentity: { status: "PROVEN", pathDigest: binding.repositoryLocation.pathDigest, device: null, inode: null, locationRevision: binding.repositoryLocation.locationRevision },
      observedWorktreeIdentity,
      freshness: observationTrusted ? "FRESH" : "NOT_PROVEN",
      provenance: "DESKTOP_ATTESTED_OBSERVATION",
    })
    : null;
  const goalWorktreeBinding: EngineeringWorkStatusRepositoryReality["goalWorktreeBinding"] = goalWorktreeProjection?.status ?? "NOT_PROVEN";
  const observationCoherence: ObservationCoherence = observationTrusted && input.observationCoherence
    ? input.observationCoherence === "COHERENT" && goalWorktreeBinding !== "PROVEN" ? "PARTIAL" : input.observationCoherence
    : "NOT_PROVEN";
  const repositoryReality: EngineeringWorkStatusRepositoryReality = {
    observationId: observationTrusted ? (input.observationId ?? null) : null,
    observedAt: observationTrusted ? (input.observationObservedAt ?? observationAttestation.issuedAt) : null,
    observationSource: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION",
    observationCoherence,
    worktreeIdentity,
    goalWorktreeBinding,
    localVsTrackingRef: "NOT_PROVEN",
    localVsLiveRemote: "NOT_PROVEN",
  };
  const localObservation: EngineeringWorkStatusLocalObservation = {
    observationId: observationTrusted ? (input.observationId ?? null) : null,
    observedAt: observationTrusted ? (input.observationObservedAt ?? observationAttestation.issuedAt) : null,
    source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION",
    coherence: observationCoherence,
    worktreeIdentity,
    goalWorktreeBinding: goalWorktreeBinding === "MISMATCH" || goalWorktreeBinding === "STALE" ? "NOT_PROVEN" : goalWorktreeBinding,
    statusDigest: observationTrusted ? currentStatusDigest : null,
    filesystemDeviceId: observationTrusted ? (input.filesystemDeviceId ?? null) : null,
    filesystemInode: observationTrusted ? (input.filesystemInode ?? null) : null,
  };
  const normalizedInput = { ...input, currentHead: currentHead ?? undefined, currentStatusDigest: currentStatusDigest ?? undefined };
  const freshness = observationTrusted
    ? localFreshness(normalizedInput, binding)
    : currentHead && currentStatusDigest && currentBranch ? "PARTIAL" as const : "NOT_PROVEN" as const;
  const previousHead = binding?.binding.inheritedHead?.toLowerCase() ?? null;
  const previousDirtyDigest = binding?.binding.inheritedStatusDigest?.toLowerCase() ?? null;
  const trustedHead = observationTrusted ? currentHead : null;
  const trustedBranch = observationTrusted ? currentBranch : null;
  const trustedStatusDigest = observationTrusted ? currentStatusDigest : null;
  const headLineage = trustedHead === null || previousHead === null ? "NOT_PROVEN" as const : trustedHead === previousHead ? "SAME" as const : "NOT_PROVEN" as const;
  const dirtyChange = trustedStatusDigest === null || previousDirtyDigest === null ? "NOT_PROVEN" as const : trustedStatusDigest === previousDirtyDigest ? "UNCHANGED" as const : "NOT_PROVEN" as const;
  const writerStatus = custody?.writerAuthority === "ACTIVE" ? "MATCH" as const : custody?.writerAuthority === "RELEASED" ? "REFRESHED" as const : "NOT_PROVEN" as const;
  const reconciliation = evaluateEngineeringReconciliation({
    previousGoalId: binding?.goal.goalId ?? null,
    currentGoalId: binding?.goal.goalId ?? null,
    previousGoalVersionId: binding?.goalVersion.goalVersionId ?? null,
    currentGoalVersionId: binding?.goalVersion.goalVersionId ?? null,
    previousRepositoryId: binding?.binding.repositoryId ?? null,
    currentRepositoryId: binding?.binding.repositoryId ?? null,
    previousRepositoryBindingId: binding?.binding.bindingId ?? null,
    currentRepositoryBindingId: binding?.binding.bindingId ?? null,
    previousBranch: binding?.binding.branch ?? null,
    currentBranch: trustedBranch,
    previousWorktree: null,
    currentWorktree: null,
    currentFilesystemDeviceId: trustedPhysicalIdentity(observationTrusted, input.filesystemDeviceId),
    currentFilesystemInode: trustedPhysicalIdentity(observationTrusted, input.filesystemInode),
    headLineage,
    previousHead,
    currentHead: trustedHead,
    previousDirtyDigest,
    currentDirtyDigest: trustedStatusDigest,
    dirtyChange,
    writerCustody: writerStatus,
    previousWriterLeaseId: custody?.lease?.leaseId ?? null,
    currentWriterLeaseId: custody?.lease?.leaseId ?? null,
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
  const evidenceCeiling: EngineeringWorkStatusReadback["evidenceCeiling"] = freshness === "FRESH" && observationTrusted && repositoryReality.observationCoherence === "COHERENT" && repositoryReality.worktreeIdentity === "PROVEN" && repositoryReality.goalWorktreeBinding === "PROVEN"
    ? { level: "FRESH_REPO_EVIDENCE", reason: "Repo identity、HEAD、branch、status digest、worktree identity 與 Goal/worktree binding 均已由一致的本機 observation 對應。" }
    : freshness === "FRESH" || freshness === "PARTIAL" || freshness === "STALE"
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
    goal: { goalId: binding?.goal.goalId ?? null, goalRef: binding?.goal.codexGoalId ?? session.activeGoalRef, goalVersionId: binding?.goalVersion.goalVersionId ?? null, goalVersion: binding?.goalVersion.goalVersion ?? null, intentId: intent.intent.id, intentRevision: intent.intent.revision, intentRevisionId: intent.intent.revisionId, intentState: intent.intent.state, frozenScopeDigest: intent.intent.frozenScopeDigest, terminal: terminalFrom(binding, session), goalContract: binding ? { contractSchemaVersion: binding.goalVersion.contractSchemaVersion, contractDigest: binding.goalVersion.contractDigest, architectureInvariants: binding.goalVersion.architectureInvariants ?? null, projectionDigest: architectureInvariantProjectionDigest({ contractSchemaVersion: binding.goalVersion.contractSchemaVersion, contractDigest: binding.goalVersion.contractDigest, architectureInvariants: binding.goalVersion.architectureInvariants }) } : null },
    providerThread: binding?.providerThread ?? null,
    repositoryExecutions: repositoryExecutionReadback.executions,
    repositoryExecutionCoverage: repositoryExecutionReadback.coverage,
    repository: { repositoryId: binding?.binding.repositoryId ?? session.repositoryId, repositoryBindingId: binding?.binding.bindingId ?? session.currentGoalRepoBindingId ?? null, canonicalRemoteIdentity: binding?.binding.canonicalRemoteIdentity ?? null, branch: binding?.binding.branch ?? null, inheritedHead: previousHead, inheritedStatusDigest: previousDirtyDigest, currentBranch, currentHead, currentStatusDigest },
    writer,
    authorityRevision: { value: session.authorityRevision, status: authorityStatus, reason: authorityStatus === "MATCH" ? "Control session 與 GoalRepoBinding authority revision 相符。" : "缺少或不一致的 authoritative GoalRepoBinding revision。" },
    runtime: { status: "NOT_PROVEN", reason: "此 readback 不會把 managed runtime presence 推導成 execution capability。" },
    localObservationAttestation: observationAttestation,
    repositoryReality,
    localObservation,
    evidence,
    evidenceCeiling,
    reconciliation,
    provenance: [
      { field: "goal", source: "CLOUD_CONTROL_PLANE", observedAt: now },
      { field: "repository.binding", source: binding || session.currentGoalRepoBindingId || session.repositoryId ? "CLOUD_CONTROL_PLANE" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.currentBranch", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.currentHead", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.currentStatusDigest", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.reality", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "repository.localObservation", source: observationTrusted ? "DESKTOP_ATTESTED_OBSERVATION" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "writer", source: custody ? "CLOUD_CONTROL_PLANE" : "DESKTOP_READONLY_OBSERVATION", observedAt: now },
      { field: "evidence", source: "P1_POLICY", observedAt: now },
      { field: "reconciliation", source: "P1_POLICY", observedAt: now },
    ],
    executionAuthority: false,
    automaticContinuation: false,
  };
  return { ...resultWithoutDigest, contentDigest: digest(resultWithoutDigest) } satisfies EngineeringWorkStatusReadback;
}
