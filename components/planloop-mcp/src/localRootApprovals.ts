import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  normalizeCanonicalRepositoryAlias,
  type DeviceRepoMappingRecord,
} from "./deviceRepoMappings.js";

export type LocalRootApprovalStatus =
  | "NOT_REQUESTED"
  | "PENDING_LOCAL_APPROVAL"
  | "APPROVED"
  | "REJECTED"
  | "EXPIRED"
  | "STALE";

export interface LocalRootApproval {
  deviceId: string;
  workspaceId: string;
  logicalRepoId: string;
  alias: string;
  mappingFingerprint: string;
  mappingUpdatedAt: string;
  approvedAt: string;
  approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION";
  approvalStatus: LocalRootApprovalStatus;
  expiresAt?: string;
}

export interface LocalRootApprovalsFileV1 {
  schemaVersion: 1;
  approvals: LocalRootApproval[];
}

export type LocalRootApprovalsErrorCode =
  | "FILE_NOT_FOUND"
  | "FILE_NOT_READABLE"
  | "MALFORMED_JSON"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "INVALID_APPROVAL_RECORD";

export type LocalRootApprovalsLoadResult =
  | {
      ok: true;
      schemaVersion: 1;
      approvals: LocalRootApproval[];
    }
  | {
      ok: false;
      errorCode: LocalRootApprovalsErrorCode;
      safeMessage: string;
    };

function invalidResult(
  errorCode: LocalRootApprovalsErrorCode,
  safeMessage: string,
): Extract<LocalRootApprovalsLoadResult, { ok: false }> {
  return {
    ok: false,
    errorCode,
    safeMessage,
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isAuthorityIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
}

function isApprovalStatus(value: unknown): value is LocalRootApprovalStatus {
  return (
    value === "NOT_REQUESTED" ||
    value === "PENDING_LOCAL_APPROVAL" ||
    value === "APPROVED" ||
    value === "REJECTED" ||
    value === "EXPIRED" ||
    value === "STALE"
  );
}

function parseTimestamp(value: unknown): string | null {
  if (!isNonEmptyString(value) || Number.isNaN(Date.parse(value))) {
    return null;
  }

  return new Date(value).toISOString();
}

function parseApproval(raw: unknown): LocalRootApproval | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const candidate = raw as Record<string, unknown>;
  const allowedKeys = new Set([
    "deviceId", "workspaceId", "logicalRepoId", "alias", "mappingFingerprint", "mappingUpdatedAt",
    "approvedAt", "approvalSource", "approvalStatus", "expiresAt",
  ]);
  if (Object.keys(candidate).some(key => !allowedKeys.has(key))) {
    return null;
  }
  if (
    !isAuthorityIdentifier(candidate.deviceId) ||
    !isAuthorityIdentifier(candidate.workspaceId) ||
    !isAuthorityIdentifier(candidate.logicalRepoId) ||
    !isNonEmptyString(candidate.alias) ||
    typeof candidate.mappingFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(candidate.mappingFingerprint) ||
    candidate.approvalSource !== "DEVICE_LOCAL_STARTUP_DECLARATION" ||
    !isApprovalStatus(candidate.approvalStatus)
  ) {
    return null;
  }

  let alias: string;
  try {
    alias = normalizeCanonicalRepositoryAlias(candidate.alias);
  } catch {
    return null;
  }

  const mappingUpdatedAt = parseTimestamp(candidate.mappingUpdatedAt);
  const approvedAt = parseTimestamp(candidate.approvedAt);
  if (!mappingUpdatedAt || !approvedAt) {
    return null;
  }

  const expiresAt =
    candidate.expiresAt === undefined ? undefined : parseTimestamp(candidate.expiresAt);
  if (candidate.expiresAt !== undefined && !expiresAt) {
    return null;
  }

  return {
    deviceId: candidate.deviceId.trim(),
    workspaceId: candidate.workspaceId.trim(),
    logicalRepoId: candidate.logicalRepoId.trim(),
    alias,
    mappingFingerprint: candidate.mappingFingerprint.trim(),
    mappingUpdatedAt,
    approvedAt,
    approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
    approvalStatus: candidate.approvalStatus,
    ...(expiresAt ? { expiresAt } : {}),
  };
}

export function computeMappingFingerprint(mapping: DeviceRepoMappingRecord): string {
  const payload = {
    deviceId: mapping.deviceId,
    workspaceId: mapping.workspaceId,
    logicalRepoId: mapping.logicalRepoId,
    alias: mapping.alias,
    absolutePath: path.resolve(mapping.absolutePath),
    mappingUpdatedAt: new Date(mapping.updatedAt).toISOString(),
    ...(mapping.canonicalRepoPathHash === undefined ? {} : { canonicalRepoPathHash: mapping.canonicalRepoPathHash }),
    ...(mapping.locationRevision === undefined ? {} : { locationRevision: mapping.locationRevision }),
    ...(mapping.registryRevision === undefined ? {} : { registryRevision: mapping.registryRevision }),
    ...(mapping.filesystemDeviceId === undefined ? {} : { filesystemDeviceId: mapping.filesystemDeviceId }),
    ...(mapping.filesystemInode === undefined ? {} : { filesystemInode: mapping.filesystemInode }),
  };

  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function approvalKey(approval: LocalRootApproval): string {
  return `${approval.deviceId}\u0000${approval.workspaceId}\u0000${approval.logicalRepoId}\u0000${approval.alias}`;
}

export async function loadLocalRootApprovals(
  filePath: string,
): Promise<LocalRootApprovalsLoadResult> {
  let rawContent: string;

  try {
    rawContent = await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return invalidResult(
        "FILE_NOT_FOUND",
        "Local root approvals file was not found.",
      );
    }

    return invalidResult(
      "FILE_NOT_READABLE",
      "Local root approvals file could not be read.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return invalidResult(
      "MALFORMED_JSON",
      "Local root approvals file contains malformed JSON.",
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return invalidResult(
      "INVALID_APPROVAL_RECORD",
      "Local root approvals file must contain an object payload.",
    );
  }

  const candidate = parsed as Record<string, unknown>;
  if (Object.keys(candidate).some(key => key !== "schemaVersion" && key !== "approvals")) {
    return invalidResult(
      "INVALID_APPROVAL_RECORD",
      "Local root approvals file contains unsupported fields.",
    );
  }
  if (candidate.schemaVersion !== 1) {
    return invalidResult(
      "UNSUPPORTED_SCHEMA_VERSION",
      "Local root approvals schema version is not supported.",
    );
  }

  if (!Array.isArray(candidate.approvals)) {
    return invalidResult(
      "INVALID_APPROVAL_RECORD",
      "Local root approvals file must contain an approvals array.",
    );
  }

  const approvals: LocalRootApproval[] = [];
  const seenIdentities = new Set<string>();
  for (const rawApproval of candidate.approvals) {
    const approval = parseApproval(rawApproval);
    if (!approval) {
      return invalidResult(
        "INVALID_APPROVAL_RECORD",
        "Local root approvals file contains an invalid approval record.",
      );
    }
    const key = approvalKey(approval);
    if (seenIdentities.has(key)) {
      return invalidResult(
        "INVALID_APPROVAL_RECORD",
        "Local root approvals file contains duplicate approval identities.",
      );
    }
    seenIdentities.add(key);
    approvals.push(approval);
  }

  return {
    ok: true,
    schemaVersion: 1,
    approvals,
  };
}
