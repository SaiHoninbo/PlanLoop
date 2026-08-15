import fs from "node:fs/promises";
import path from "node:path";

export type DeviceRepoMappingStatus =
  | "ACTIVE"
  | "INACTIVE"
  | "PATH_MISSING"
  | "PERMISSION_DENIED"
  | "INVALID"
  | "UNKNOWN";

export interface DeviceRepoMappingRecord {
  deviceId: string;
  workspaceId: string;
  logicalRepoId: string;
  alias: string;
  absolutePath: string;
  status: DeviceRepoMappingStatus;
  updatedAt: string;
  canonicalRepoPathHash?: string;
  locationRevision?: number;
  registryRevision?: number;
  filesystemDeviceId?: string;
  filesystemInode?: string;
}

export interface DeviceRepoMappingsFileV1 {
  schemaVersion: 1;
  mappings: DeviceRepoMappingRecord[];
}

export interface SafeDeviceRepoMappingSummary {
  deviceId: string;
  workspaceId: string;
  logicalRepoId: string;
  alias: string;
  status: DeviceRepoMappingStatus;
  pathConfigured: boolean;
  updatedAt: string;
  schemaVersion: 1;
}

export interface SafeDeviceRepoMappingsOverview {
  configured: boolean;
  schemaVersion?: 1;
  totalMappings: number;
  activeMappings: number;
  issueMappings: number;
  mappings: SafeDeviceRepoMappingSummary[];
}

export type DeviceRepoMappingsErrorCode =
  | "FILE_NOT_FOUND"
  | "FILE_NOT_READABLE"
  | "MALFORMED_JSON"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "INVALID_MAPPING_RECORD";

export type DeviceRepoMappingsLoadResult =
  | {
      ok: true;
      schemaVersion: 1;
      mappings: DeviceRepoMappingRecord[];
      summaries: SafeDeviceRepoMappingSummary[];
    }
  | {
      ok: false;
      errorCode: DeviceRepoMappingsErrorCode;
      safeMessage: string;
    };

function invalidResult(
  errorCode: DeviceRepoMappingsErrorCode,
  safeMessage: string,
): Extract<DeviceRepoMappingsLoadResult, { ok: false }> {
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

function isControlFreeAbsolutePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && path.isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value);
}

function isSupportedStatus(value: unknown): value is DeviceRepoMappingStatus {
  return (
    value === "ACTIVE" ||
    value === "INACTIVE" ||
    value === "PATH_MISSING" ||
    value === "PERMISSION_DENIED" ||
    value === "INVALID" ||
    value === "UNKNOWN"
  );
}

export function normalizeCanonicalRepositoryAlias(input: string): string {
  if (input !== input.trim() || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input)) {
    throw new Error("Invalid canonical repository alias.");
  }
  return input;
}

function hasDuplicateLogicalIdentity(records: DeviceRepoMappingRecord[]): boolean {
  const seen = new Set<string>();
  for (const record of records) {
    const key = `${record.deviceId}\u0000${record.workspaceId}\u0000${record.logicalRepoId}`;
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
  }

  return false;
}

async function hasDuplicateActiveFilesystemIdentity(
  records: DeviceRepoMappingRecord[],
): Promise<boolean> {
  const lexicalPaths = new Set<string>();
  const canonicalPaths = new Set<string>();
  const pathHashes = new Set<string>();
  const filesystemIdentities = new Set<string>();

  for (const record of records) {
    if (record.status !== "ACTIVE") continue;

    const lexicalPath = path.resolve(record.absolutePath);
    if (lexicalPaths.has(lexicalPath)) return true;
    lexicalPaths.add(lexicalPath);

    if (record.canonicalRepoPathHash) {
      if (pathHashes.has(record.canonicalRepoPathHash)) return true;
      pathHashes.add(record.canonicalRepoPathHash);
    }

    if (record.filesystemDeviceId && record.filesystemInode) {
      const filesystemIdentity = `${record.filesystemDeviceId}:${record.filesystemInode}`;
      if (filesystemIdentities.has(filesystemIdentity)) return true;
      filesystemIdentities.add(filesystemIdentity);
    }

    try {
      const canonicalPath = await fs.realpath(record.absolutePath);
      if (canonicalPaths.has(canonicalPath)) return true;
      canonicalPaths.add(canonicalPath);
    } catch {
      // Missing or unreadable paths retain their per-alias effective status.
    }
  }

  return false;
}

function parseRecord(raw: unknown): DeviceRepoMappingRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const candidate = raw as Record<string, unknown>;
  const allowedKeys = new Set([
    "deviceId", "workspaceId", "logicalRepoId", "alias", "absolutePath", "status", "updatedAt",
    "canonicalRepoPathHash", "locationRevision", "registryRevision", "filesystemDeviceId", "filesystemInode",
  ]);
  if (Object.keys(candidate).some(key => !allowedKeys.has(key))) {
    return null;
  }
  if (
    !isAuthorityIdentifier(candidate.deviceId) ||
    !isAuthorityIdentifier(candidate.workspaceId) ||
    !isAuthorityIdentifier(candidate.logicalRepoId) ||
    !isNonEmptyString(candidate.alias) ||
    !isControlFreeAbsolutePath(candidate.absolutePath) ||
    !isSupportedStatus(candidate.status) ||
    !isNonEmptyString(candidate.updatedAt)
  ) {
    return null;
  }

  let alias: string;
  try {
    alias = normalizeCanonicalRepositoryAlias(candidate.alias);
  } catch {
    return null;
  }

  if (Number.isNaN(Date.parse(candidate.updatedAt))) {
    return null;
  }

  if (candidate.canonicalRepoPathHash !== undefined &&
      (typeof candidate.canonicalRepoPathHash !== "string" || !/^[a-f0-9]{64}$/.test(candidate.canonicalRepoPathHash))) {
    return null;
  }
  const locationRevision = candidate.locationRevision === undefined
    ? undefined
    : typeof candidate.locationRevision === "number" &&
        Number.isInteger(candidate.locationRevision) &&
        candidate.locationRevision >= 1
      ? candidate.locationRevision
      : null;
  const registryRevision = candidate.registryRevision === undefined
    ? undefined
    : typeof candidate.registryRevision === "number" &&
        Number.isInteger(candidate.registryRevision) &&
        candidate.registryRevision >= 1
      ? candidate.registryRevision
      : null;
  if (locationRevision === null || registryRevision === null) {
    return null;
  }
  const filesystemDeviceId = candidate.filesystemDeviceId === undefined
    ? undefined
    : typeof candidate.filesystemDeviceId === "string" && /^[1-9][0-9]*$/.test(candidate.filesystemDeviceId)
      ? candidate.filesystemDeviceId
      : null;
  const filesystemInode = candidate.filesystemInode === undefined
    ? undefined
    : typeof candidate.filesystemInode === "string" && /^[1-9][0-9]*$/.test(candidate.filesystemInode)
      ? candidate.filesystemInode
      : null;
  if (filesystemDeviceId === null || filesystemInode === null) {
    return null;
  }
  if ((filesystemDeviceId === undefined) !== (filesystemInode === undefined)) {
    return null;
  }

  return {
    deviceId: candidate.deviceId.trim(),
    workspaceId: candidate.workspaceId.trim(),
    logicalRepoId: candidate.logicalRepoId.trim(),
    alias,
    absolutePath: candidate.absolutePath,
    status: candidate.status,
    updatedAt: candidate.updatedAt,
    ...(candidate.canonicalRepoPathHash === undefined ? {} : { canonicalRepoPathHash: candidate.canonicalRepoPathHash }),
    ...(locationRevision === undefined ? {} : { locationRevision }),
    ...(registryRevision === undefined ? {} : { registryRevision }),
    ...(filesystemDeviceId === undefined ? {} : { filesystemDeviceId }),
    ...(filesystemInode === undefined ? {} : { filesystemInode }),
  };
}

async function toSafeSummary(
  record: DeviceRepoMappingRecord,
): Promise<SafeDeviceRepoMappingSummary> {
  let effectiveStatus = record.status;

  try {
    await fs.stat(record.absolutePath);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      effectiveStatus = "PATH_MISSING";
    } else if (errno.code === "EACCES" || errno.code === "EPERM") {
      effectiveStatus = "PERMISSION_DENIED";
    }
  }

  if (effectiveStatus !== "PATH_MISSING" && effectiveStatus !== "PERMISSION_DENIED") {
    try {
      await fs.access(record.absolutePath, fs.constants.R_OK);
    } catch (error) {
      const errno = error as NodeJS.ErrnoException;
      if (errno.code === "EACCES" || errno.code === "EPERM") {
        effectiveStatus = "PERMISSION_DENIED";
      }
    }
  }

  return {
    deviceId: record.deviceId,
    workspaceId: record.workspaceId,
    logicalRepoId: record.logicalRepoId,
    alias: record.alias,
    status: effectiveStatus,
    pathConfigured: true,
    updatedAt: record.updatedAt,
    schemaVersion: 1,
  };
}

export async function loadDeviceRepoMappings(
  filePath: string,
): Promise<DeviceRepoMappingsLoadResult> {
  let rawContent: string;

  try {
    rawContent = await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return invalidResult(
        "FILE_NOT_FOUND",
        "Device repo mappings file was not found.",
      );
    }

    return invalidResult(
      "FILE_NOT_READABLE",
      "Device repo mappings file could not be read.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return invalidResult(
      "MALFORMED_JSON",
      "Device repo mappings file contains malformed JSON.",
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return invalidResult(
      "INVALID_MAPPING_RECORD",
      "Device repo mappings file must contain an object payload.",
    );
  }

  const candidate = parsed as Record<string, unknown>;
  if (Object.keys(candidate).some(key => key !== "schemaVersion" && key !== "mappings")) {
    return invalidResult(
      "INVALID_MAPPING_RECORD",
      "Device repo mappings file contains unsupported fields.",
    );
  }
  if (candidate.schemaVersion !== 1) {
    return invalidResult(
      "UNSUPPORTED_SCHEMA_VERSION",
      "Device repo mappings schema version is not supported.",
    );
  }

  if (!Array.isArray(candidate.mappings)) {
    return invalidResult(
      "INVALID_MAPPING_RECORD",
      "Device repo mappings file must contain a mappings array.",
    );
  }

  const mappings: DeviceRepoMappingRecord[] = [];
  for (const rawRecord of candidate.mappings) {
    const parsedRecord = parseRecord(rawRecord);
    if (!parsedRecord) {
      return invalidResult(
        "INVALID_MAPPING_RECORD",
        "Device repo mappings file contains an invalid mapping record.",
      );
    }
    mappings.push(parsedRecord);
  }

  const aliases = new Set<string>();
  for (const record of mappings) {
    if (aliases.has(record.alias)) {
      return invalidResult(
        "INVALID_MAPPING_RECORD",
        "Device repo mappings file contains duplicate aliases.",
      );
    }
    aliases.add(record.alias);
  }

  if (hasDuplicateLogicalIdentity(mappings)) {
    return invalidResult(
      "INVALID_MAPPING_RECORD",
      "Device repo mappings file contains duplicate logical mapping identities.",
    );
  }

  if (await hasDuplicateActiveFilesystemIdentity(mappings)) {
    return invalidResult(
      "INVALID_MAPPING_RECORD",
      "Device repo mappings file contains duplicate active filesystem identities.",
    );
  }

  const summaries = await Promise.all(mappings.map(async record => await toSafeSummary(record)));

  return {
    ok: true,
    schemaVersion: 1,
    mappings,
    summaries,
  };
}

export async function buildSafeDeviceRepoMappingsOverview(
  filePath: string | undefined,
): Promise<SafeDeviceRepoMappingsOverview> {
  if (!filePath) {
    return {
      configured: false,
      totalMappings: 0,
      activeMappings: 0,
      issueMappings: 0,
      mappings: [],
    };
  }

  const loaded = await loadDeviceRepoMappings(filePath);
  if (!loaded.ok) {
    throw new Error(`Device repo mappings load failed (${loaded.errorCode}): ${loaded.safeMessage}`);
  }

  const activeMappings = loaded.summaries.filter(summary => summary.status === "ACTIVE").length;
  const issueMappings = loaded.summaries.filter(
    summary => summary.status !== "ACTIVE" && summary.status !== "INACTIVE" && summary.status !== "UNKNOWN",
  ).length;

  return {
    configured: true,
    schemaVersion: loaded.schemaVersion,
    totalMappings: loaded.summaries.length,
    activeMappings,
    issueMappings,
    mappings: loaded.summaries,
  };
}

export async function validateConfiguredDeviceRepoMappings(
  filePath: string | undefined,
): Promise<void> {
  if (!filePath) {
    return;
  }

  const loaded = await loadDeviceRepoMappings(filePath);
  if (!loaded.ok) {
    throw new Error(`Device repo mappings load failed (${loaded.errorCode}): ${loaded.safeMessage}`);
  }
}
