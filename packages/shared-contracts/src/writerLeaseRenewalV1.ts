import { canonicalContractBytes } from "./canonical.js";

export const WRITER_LEASE_RENEWAL_PROOF_VERSION_V1 = 1 as const;
export const WRITER_LEASE_RENEWAL_PROOF_PURPOSE_V1 = "PLANLOOP_WRITER_LEASE_RENEWAL_V1" as const;
export const WRITER_LEASE_RENEWAL_HTTP_METHOD_V1 = "POST" as const;
export const WRITER_LEASE_RENEWAL_REQUEST_PATH_V1 = "/v1/writer-leases/renew" as const;

/** Device-signed, purpose-bound facts for renewal of one exact active Run lease. */
export interface WriterLeaseRenewalProofFactsV1 {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryId: string;
  repositoryBindingId: string;
  jobId: string;
  executionRunId: string;
  leaseId: string;
  expectedEpoch: number;
  expectedFencingToken: number;
  expectedExpiresAt: string;
  expectedRenewBy: string;
  requestId: string;
  nonce: string;
  issuedAt: string;
  locationRevision: number;
  locationPathDigest: string;
}

export interface WriterLeaseRenewalDeviceProofV1 {
  requestId: string;
  nonce: string;
  issuedAt: string;
  locationRevision: number;
  locationPathDigest: string;
  deviceKeySignature: string;
}

/**
 * Canonical Ed25519 signing bytes for POST /v1/writer-leases/renew.
 * Keep this field order and the fixed purpose/method/path identical in every
 * Cloud and Desktop implementation.
 */
export function canonicalWriterLeaseRenewalProofV1Bytes(facts: WriterLeaseRenewalProofFactsV1): Uint8Array {
  return canonicalContractBytes("WRITER_LEASE_RENEWAL_PROOF", [
    ["purpose", WRITER_LEASE_RENEWAL_PROOF_PURPOSE_V1],
    ["http_method", WRITER_LEASE_RENEWAL_HTTP_METHOD_V1],
    ["request_path", WRITER_LEASE_RENEWAL_REQUEST_PATH_V1],
    ["organization_id", facts.organizationId],
    ["workspace_id", facts.workspaceId],
    ["session_id", facts.sessionId],
    ["device_id", facts.deviceId],
    ["goal_id", facts.goalId],
    ["goal_version_id", facts.goalVersionId],
    ["repository_id", facts.repositoryId],
    ["repository_binding_id", facts.repositoryBindingId],
    ["job_id", facts.jobId],
    ["execution_run_id", facts.executionRunId],
    ["lease_id", facts.leaseId],
    ["expected_epoch", String(facts.expectedEpoch)],
    ["expected_fencing_token", String(facts.expectedFencingToken)],
    ["expected_expires_at", facts.expectedExpiresAt],
    ["expected_renew_by", facts.expectedRenewBy],
    ["request_id", facts.requestId],
    ["nonce", facts.nonce],
    ["issued_at", facts.issuedAt],
    ["location_revision", String(facts.locationRevision)],
    ["location_path_digest", facts.locationPathDigest],
  ]);
}
