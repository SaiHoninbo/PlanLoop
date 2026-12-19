import { createPublicKey, verify as verifySignature } from "node:crypto";
import {
  canonicalEngineeringWorkStatusObservationV2Bytes,
  canonicalExecutionAdmissionObservationV1Bytes,
  canonicalGoalGitCustodyObservationV1Bytes,
  canonicalGoalGitCustodyObservationV2Bytes,
  canonicalWriterLeaseNoChangeObservationV1Bytes,
  EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE,
  GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE,
  GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE as GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE_CONTRACT,
  WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE,
  type EngineeringWorkStatusObservationV2ProofPayload,
  type GoalGitCustodyObservationV1Facts,
  type GoalGitCustodyObservationV2Facts,
  type UnstartedExecutionAdmissionObservationV1,
  type WriterLeaseNoChangeObservationV1Facts,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { DeviceStore } from "./deviceService.js";
import type { RepositoryObservationNonceStore } from "./authoritySnapshotService.js";

export const ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE = "ENGINEERING_WORK_STATUS_OBSERVATION" as const;
export const EXECUTION_ADMISSION_OBSERVATION_PURPOSE = EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE;
export const GOAL_GIT_CUSTODY_OBSERVATION_PURPOSE = GOAL_GIT_CUSTODY_OBSERVATION_V1_PURPOSE;
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE = GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE_CONTRACT;
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_PURPOSE = WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PURPOSE;

const DEVICE_PROOF_CLOCK_WINDOW_MS = 5 * 60_000;
const OBSERVATION_PROOF_NONCE_RETENTION_MS = 15 * 60_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/u;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/u;

/**
 * The signed, purpose-neutral repository facts carried by observation V2.
 * This is a verified statement about a device's observation, not an authority
 * decision. RepoBinding, approved-scope, and admission policy remain with the
 * consumer.
 */
export interface RepositoryObservationV2Facts {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  intentId: string;
  repositoryId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  branch: string;
  head: string;
  statusDigest: string;
  worktreeIdentity: RepositoryObservationWorktreeIdentity;
  requestId: string;
  nonce: string;
  issuedAt: string;
  unstartedRecovery?: UnstartedExecutionAdmissionObservationV1;
}

export interface RepositoryObservationWorktreeIdentity {
  pathDigest: string | null;
  device: string | null;
  inode: string | null;
  locationRevision?: number | null;
}

/** Purpose-bound, server-owned canonicalization profile. */
export interface RepositoryObservationV2PurposeProfile<
  Purpose extends string = string,
  Facts extends RepositoryObservationV2Facts = RepositoryObservationV2Facts,
> {
  /** Never populate this profile from request data. */
  purpose: Purpose;
  canonicalBytes(facts: Facts): Uint8Array;
}

export interface SignedRepositoryObservationV2<Facts extends RepositoryObservationV2Facts = RepositoryObservationV2Facts> {
  purpose: string;
  facts: Facts;
  signature: string;
}

export interface VerifiedRepositoryObservationV2<
  Purpose extends string = string,
  Facts extends RepositoryObservationV2Facts = RepositoryObservationV2Facts,
> {
  purpose: Purpose;
  facts: Facts;
  observedAt: string;
}

/** Existing Work Status V2 GET profile. Admission must provide its own profile. */
export const ENGINEERING_WORK_STATUS_OBSERVATION_V2_PROFILE: RepositoryObservationV2PurposeProfile<typeof ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE> = {
  purpose: ENGINEERING_WORK_STATUS_OBSERVATION_PURPOSE,
  canonicalBytes: facts => canonicalEngineeringWorkStatusObservationV2Bytes(workStatusPayload(facts)),
};

/** Admission has a separate domain, method, path, and purpose from Work Status. */
export const EXECUTION_ADMISSION_OBSERVATION_V1_PROFILE: RepositoryObservationV2PurposeProfile<typeof EXECUTION_ADMISSION_OBSERVATION_PURPOSE> = {
  purpose: EXECUTION_ADMISSION_OBSERVATION_PURPOSE,
  canonicalBytes: facts => canonicalExecutionAdmissionObservationV1Bytes({
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    sessionId: facts.sessionId,
    deviceId: facts.deviceId,
    intentId: facts.intentId,
    repositoryId: facts.repositoryId,
    goalId: facts.goalId,
    goalVersionId: facts.goalVersionId,
    repositoryBindingId: facts.repositoryBindingId,
    branch: facts.branch,
    head: facts.head,
    statusDigest: facts.statusDigest,
    worktreeIdentity: {
      // Admission's strict wire parser requires a complete worktree identity;
      // the shared V2 facts type remains nullable for Work Status consumers.
      pathDigest: facts.worktreeIdentity.pathDigest as string,
      device: facts.worktreeIdentity.device as string,
      inode: facts.worktreeIdentity.inode as string,
      locationRevision: facts.worktreeIdentity.locationRevision as number,
    },
    requestId: facts.requestId,
    nonce: facts.nonce,
    issuedAt: facts.issuedAt,
    ...(facts.unstartedRecovery ? { unstartedRecovery: facts.unstartedRecovery } : {}),
  }),
};

/** Goal custody uses the same device/session verification core but an independent purpose/domain/path contract. */
export const GOAL_GIT_CUSTODY_OBSERVATION_V1_PROFILE: RepositoryObservationV2PurposeProfile<
  typeof GOAL_GIT_CUSTODY_OBSERVATION_PURPOSE,
  GoalGitCustodyObservationV1Facts
> = {
  purpose: GOAL_GIT_CUSTODY_OBSERVATION_PURPOSE,
  canonicalBytes: facts => canonicalGoalGitCustodyObservationV1Bytes(facts),
};

/** V2 custody observations have a separate purpose/domain/canonical contract. */
export const GOAL_GIT_CUSTODY_OBSERVATION_V2_PROFILE: RepositoryObservationV2PurposeProfile<
  typeof GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE,
  GoalGitCustodyObservationV2Facts
> = {
  purpose: GOAL_GIT_CUSTODY_OBSERVATION_V2_PURPOSE,
  canonicalBytes: facts => canonicalGoalGitCustodyObservationV2Bytes(facts),
};

/** No-change closure has its own purpose/domain and complete source-status payload. */
export const WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PROFILE: RepositoryObservationV2PurposeProfile<
  typeof WRITER_LEASE_NO_CHANGE_OBSERVATION_PURPOSE,
  WriterLeaseNoChangeObservationV1Facts
> = {
  purpose: WRITER_LEASE_NO_CHANGE_OBSERVATION_PURPOSE,
  canonicalBytes: facts => canonicalWriterLeaseNoChangeObservationV1Bytes(facts),
};

export interface RepositoryObservationSessionBinding {
  id: string;
  organizationId: string;
  workspaceId: string;
  deviceId: string;
}

function invalidObservationProof(message: string): never {
  throw new CloudDomainError("INVALID_DEVICE_PROOF", message, 401);
}

function workStatusPayload(facts: RepositoryObservationV2Facts): EngineeringWorkStatusObservationV2ProofPayload {
  return {
    proofVersion: "V2",
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    sessionId: facts.sessionId,
    deviceId: facts.deviceId,
    intentId: facts.intentId,
    repositoryId: facts.repositoryId,
    goalId: facts.goalId,
    goalVersionId: facts.goalVersionId,
    goalRepoBindingId: facts.repositoryBindingId,
    currentBranch: facts.branch,
    currentHead: facts.head,
    currentStatusDigest: facts.statusDigest,
    worktreeIdentity: facts.worktreeIdentity,
    requestId: facts.requestId,
    nonce: facts.nonce,
    issuedAt: facts.issuedAt,
  };
}

/**
 * Verifies the cryptographic and device/session envelope for a signed V2
 * repository observation. A purpose profile binds its own canonical domain,
 * method, and path. The returned facts are still only device-attested
 * observations; callers must apply their own purpose-specific authority policy.
 */
export async function verifySignedRepositoryObservationV2<
  Purpose extends string,
  Facts extends RepositoryObservationV2Facts,
>(input: {
  profile: RepositoryObservationV2PurposeProfile<Purpose, Facts>;
  envelope: SignedRepositoryObservationV2<Facts> & { purpose: Purpose };
  session: RepositoryObservationSessionBinding;
  deviceStore: Pick<DeviceStore, "getDevice">;
  nonceStore?: RepositoryObservationNonceStore;
  /** Defaults to true. Admission performs request-receipt lookup before nonce consumption. */
  consumeNonce?: boolean;
  /** Defaults to true. Idempotent receipt recovery may verify an older signed request. */
  enforceFreshness?: boolean;
  now?: number;
}): Promise<VerifiedRepositoryObservationV2<Purpose, Facts>> {
  const { envelope, session } = input;
  if (envelope.purpose !== input.profile.purpose) {
    invalidObservationProof("repository observation V2 proof purpose is unsupported");
  }

  const { facts, signature } = envelope;
  if (
    !facts.organizationId || !facts.workspaceId || !facts.sessionId || !facts.deviceId || !facts.intentId
    || !facts.repositoryId || !facts.goalId || !facts.goalVersionId || !facts.repositoryBindingId
    || !facts.branch || !facts.head || !facts.statusDigest
    || facts.sessionId !== session.id
    || !IDENTIFIER_PATTERN.test(facts.requestId)
    || !NONCE_PATTERN.test(facts.nonce)
    || !SIGNATURE_PATTERN.test(signature)
  ) {
    invalidObservationProof("V2 proof must cover valid device, session, Goal binding, repository, and observation facts");
  }

  const device = await input.deviceStore.getDevice(facts.deviceId);
  if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "the observation proof device was not found", 401);

  const issuedAtMs = Date.parse(facts.issuedAt);
  const now = input.now ?? Date.now();

  try {
    const decodedSignature = Buffer.from(signature, "base64url");
    const publicKey = createPublicKey(device.publicKeyPem);
    const canonicalBytes = input.profile.canonicalBytes(facts);
    if (
      publicKey.asymmetricKeyType !== "ed25519"
      || decodedSignature.length !== 64
      || decodedSignature.toString("base64url") !== signature
      || !verifySignature(null, Buffer.from(canonicalBytes), publicKey, decodedSignature)
    ) {
      invalidObservationProof("local repository observation proof signature is invalid");
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    invalidObservationProof("local repository observation proof signature is invalid");
  }

  if (!Number.isFinite(issuedAtMs) || issuedAtMs > now || (input.enforceFreshness !== false && now - issuedAtMs > DEVICE_PROOF_CLOCK_WINDOW_MS)) {
    throw new CloudDomainError("STALE_DEVICE_PROOF", "local repository observation proof is outside the bounded clock window", 401);
  }

  if (input.consumeNonce !== false) {
    if (!input.nonceStore?.consumeRepositoryObservationNonce) {
      throw new CloudDomainError("RUNTIME_NOT_READY", "device observation nonce persistence is not configured", 503);
    }
    await input.nonceStore.consumeRepositoryObservationNonce({
      deviceId: facts.deviceId,
      sessionId: facts.sessionId,
      requestId: facts.requestId,
      nonce: facts.nonce,
      purpose: envelope.purpose,
      issuedAt: issuedAtMs,
      retentionExpiresAt: now + OBSERVATION_PROOF_NONCE_RETENTION_MS,
    });
  }

  if (device.status !== "ACTIVE") throw new CloudDomainError("DEVICE_NOT_ACTIVE", "the observation proof device is not active", 403);
  if (
    device.organizationId !== facts.organizationId
    || device.workspaceId !== facts.workspaceId
    || facts.organizationId !== session.organizationId
    || facts.workspaceId !== session.workspaceId
    || device.id !== session.deviceId
    || session.deviceId !== facts.deviceId
  ) {
    throw new CloudDomainError("DEVICE_SESSION_BINDING_MISMATCH", "the observation proof device is not bound to the requested session", 401);
  }

  return {
    purpose: envelope.purpose,
    facts,
    observedAt: new Date(now).toISOString(),
  };
}
