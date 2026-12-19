#!/usr/bin/env node

// Validate every currently materialized Repository and Evidence Root before
// the local server or its Tunnel may start. Repository mappings are projected
// separately; Evidence Roots participate in this gate but never enter the
// generic repository tool surface. Git HEAD is a mutable snapshot observation,
// not part of the persisted Root identity contract; snapshot tools observe it
// separately so transient HEAD latency cannot take every authorized file read offline.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonical,
  currentSystemDataVolumeIdentity,
  digest,
  inspectFilesystemIdentity,
  loadSidecar,
  parseConfig,
  privateDirectoryIdentityDigest,
  readRootAuditRecords,
  readRootAuditSummary,
} from "../mcp-root-materialization.mjs";
import { project } from "../runtime-root-projection.mjs";
import { currentSmbMountIdentity, stableSmbGitIdentityDigests, stableSmbRootIdentityDigest } from "../smb-root-identity.mjs";

const ROOT_DIR = process.env.PLANLOOP_8787_RUNTIME_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CONFIG_PATH = process.env.MCP_ROOTS_FILE || path.join(ROOT_DIR, "mcp-roots.conf");
const SIDECAR_PATH = process.env.MCP_PROJECT_TARGETS_FILE || path.join(path.dirname(CONFIG_PATH), "mcp-project-targets.json");
const AUDIT_PATH = `${CONFIG_PATH}.audit.jsonl`;
const SUPPORTED_ROOT_AUDIT_ACTIONS = new Set([
  "ROOT_ADD",
  "ROOT_RENAME",
  "ROOT_IDENTITY_REVALIDATE",
  "ROOT_IDENTITY_REVALIDATE_ROLLBACK",
  "ROOT_DISCOVERY_MATERIALIZE",
  "ROOT_DIRECTORY_IDENTITY_REFRESH",
]);

function failure(reason, alias, details = {}) {
  return { ok: false, reason, ...(alias ? { alias } : {}), ...details };
}

const TRANSIENT_PROBE_ERROR_CODES = new Set(["EAGAIN", "EIO", "EMFILE", "ENFILE", "ESTALE"]);

function filesystemProbeDiagnostic(error, operation, startedAt) {
  const errorCode = typeof error?.code === "string" && /^[A-Z0-9_]+$/u.test(error.code) ? error.code : null;
  const signal = typeof error?.signal === "string" && /^SIG[A-Z0-9]+$/u.test(error.signal) ? error.signal : null;
  const exitCode = Number.isInteger(error?.status) ? error.status : null;
  const timedOut = errorCode === "ETIMEDOUT";
  const retryable = timedOut || TRANSIENT_PROBE_ERROR_CODES.has(errorCode);
  return {
    operation,
    category: timedOut ? "TIMEOUT" : retryable ? "TRANSIENT_IO" : "PROBE_ERROR",
    retryable,
    elapsed_ms: Math.max(0, Math.round(Number(process.hrtime.bigint() - startedAt) / 1_000_000)),
    timeout_ms: operation === "SMB_MOUNT_TABLE" ? 5_000 : null,
    exit_code: exitCode,
    signal,
    error_code: errorCode,
  };
}

function legacyRevalidationDigest(rootPath, target, smbSource) {
  return digest(JSON.stringify({
    canonical_path: rootPath,
    canonical_path_digest: target.canonical_path_digest,
    root_type: target.kind,
    smb_source: smbSource,
    filesystem_inode: target.identity.filesystem_inode,
    remote: target.identity.remote || null,
  }));
}

function stableIdentityFor(rootPath, target, mount, inspected) {
  try {
    return stableSmbRootIdentityDigest({
      canonicalPath: rootPath,
      canonicalPathDigest: target.canonical_path_digest,
      rootType: target.kind,
      smbSource: mount.identity,
      filesystemInode: inspected.stat.ino.toString(),
      remote: target.kind === "repository" ? inspected.identity.remote : undefined,
      gitDir: target.kind === "repository" ? inspected.gitDir : undefined,
      gitCommonDir: target.kind === "repository" ? inspected.gitCommonDir : undefined,
    });
  } catch {
    return undefined;
  }
}

export function checkApprovedRoots({
  configPath = CONFIG_PATH,
  sidecarPath = SIDECAR_PATH,
  mountIdentityProvider = currentSmbMountIdentity,
  systemDataVolumeIdentityProvider = currentSystemDataVolumeIdentity,
} = {}) {
  let entries;
  let sidecar;
  let projected;
  let auditSummary;
  let auditRecords;
  try {
    entries = parseConfig(fs.readFileSync(configPath, "utf8"));
    sidecar = loadSidecar(sidecarPath);
    if (sidecar.state !== "VALID") return failure("SIDECAR_INVALID");
    projected = project({ configPath, sidecarPath, kind: "all" });
    if (projected.sidecar_state !== "VALID") return failure("SIDECAR_INVALID");
    auditSummary = readRootAuditSummary(configPath);
    if (auditSummary.state !== "VALID") return failure("AUDIT_INVALID");
    auditRecords = readRootAuditRecords(configPath);
  } catch {
    return failure("REGISTRY_UNAVAILABLE_OR_INVALID");
  }

  const roots = projected.activated;
  if (roots.length === 0) return failure("NO_APPROVED_ROOTS");
  const configByAlias = new Map(entries.map(entry => [entry.alias, entry]));
  const targetByAlias = new Map(sidecar.targets.map(target => [target.alias, target]));
  const projectedAliases = new Set(roots.map(root => root.alias));
  for (const entry of entries) {
    const target = targetByAlias.get(entry.alias);
    if (!target || target.status === "ACTIVE") continue;
    let configuredReal;
    try { configuredReal = canonical(entry.path); } catch { continue; }
    if (configuredReal === target.canonical_path) return failure("ROOT_REGISTRY_TARGET_NOT_ACTIVE", entry.alias);
  }
  for (const target of sidecar.targets) {
    if (target.status !== "ACTIVE" || !target.alias) continue;
    const entry = configByAlias.get(target.alias);
    if (!entry) continue; // Sidecar metadata without a config binding is inert.
    let configuredReal;
    try { configuredReal = canonical(entry.path); }
    catch { continue; } // Missing approved roots are excluded from the effective set.
    if (configuredReal !== target.canonical_path || digest(configuredReal) !== target.canonical_path_digest) {
      return failure("ROOT_REGISTRY_PROJECTION_MISMATCH", target.alias);
    }
    if (!projectedAliases.has(target.alias)) {
      const exclusion = projected.excluded.find(item => item.alias === target.alias);
      if (exclusion?.reason === "UNSAFE_ROOT" || exclusion?.reason === "ALIAS_PATH_MISMATCH" || exclusion?.reason === "TARGET_KIND_NOT_RUNTIME") {
        return failure("ACTIVE_ROOT_EXCLUDED_BY_PROJECTION", target.alias);
      }
    }
  }
  const checkedRoots = [];
  const repositoryMappings = [];
  const directoryReadRoots = [];

  for (const root of roots) {
    const { alias, path: projectedPath, kind } = root;
    const entry = configByAlias.get(alias);
    const target = targetByAlias.get(alias);
    if (!entry || !target || target.status !== "ACTIVE" || target.kind !== kind) return failure("ROOT_REGISTRY_BINDING_MISMATCH", alias);

    let real;
    let beforeStat;
    const rootStatStartedAt = process.hrtime.bigint();
    try {
      real = canonical(entry.path);
      beforeStat = fs.statSync(real, { bigint: true });
    } catch (error) {
      return failure("ROOT_STAT_UNAVAILABLE", alias, { transient_probe: filesystemProbeDiagnostic(error, "ROOT_STAT", rootStatStartedAt) });
    }
    if (real !== projectedPath || real !== target.canonical_path || digest(real) !== target.canonical_path_digest) {
      return failure("CANONICAL_PATH_MISMATCH", alias);
    }
    if (!beforeStat.isDirectory()) return failure("ROOT_NOT_DIRECTORY", alias);

    const savedIdentity = target.identity || {};
    if (typeof savedIdentity.filesystem_device !== "string" || typeof savedIdentity.filesystem_inode !== "string") {
      return failure("SAVED_FILESYSTEM_IDENTITY_MISSING", alias);
    }
    let smbMount;
    const mountProbeStartedAt = process.hrtime.bigint();
    try { smbMount = mountIdentityProvider(real); }
    catch (error) {
      return failure("SMB_MOUNT_OBSERVATION_UNAVAILABLE", alias, { transient_probe: filesystemProbeDiagnostic(error, "SMB_MOUNT_TABLE", mountProbeStartedAt) });
    }
    const stableSmbBinding = typeof savedIdentity.filesystem_mount === "string";
    const explicitPrivateDirectoryScope = kind === "directory" && alias === "private" && real === "/private" &&
      target.classification_basis === "explicit_directory_scope" && target.reason === "EXPLICIT_DIRECTORY_SCOPE";
    if (explicitPrivateDirectoryScope) {
      if (smbMount || stableSmbBinding) return failure("PRIVATE_DIRECTORY_VOLUME_MISMATCH", alias);
      if (!savedIdentity.filesystem_volume_uuid) return failure("PRIVATE_VOLUME_BINDING_REQUIRED", alias);
      if (beforeStat.ino.toString() !== savedIdentity.filesystem_inode) return failure("FILESYSTEM_INODE_MISMATCH", alias);
      // st_dev identifies the live mount. The saved UUID identifies the volume across boots.
      let systemDataIdentity;
      try { systemDataIdentity = systemDataVolumeIdentityProvider(); }
      catch { return failure("SYSTEM_DATA_VOLUME_IDENTITY_UNAVAILABLE", alias); }
      if (!systemDataIdentity) return failure("SYSTEM_DATA_VOLUME_IDENTITY_UNAVAILABLE", alias);
      if (beforeStat.dev.toString() !== systemDataIdentity.filesystem_device) return failure("PRIVATE_DIRECTORY_VOLUME_MISMATCH", alias);
      if (savedIdentity.filesystem_volume_uuid !== systemDataIdentity.filesystem_volume_uuid) {
        return failure("PRIVATE_VOLUME_UUID_MISMATCH", alias);
      }
    } else if (stableSmbBinding) {
      if (!smbMount) return failure("SMB_SOURCE_BINDING_REQUIRED", alias);
      if (smbMount.identity !== savedIdentity.filesystem_mount) return failure("SMB_SOURCE_MISMATCH", alias);
      if (beforeStat.ino.toString() !== savedIdentity.filesystem_inode) return failure("FILESYSTEM_INODE_MISMATCH", alias);
    } else {
      if (smbMount) return failure("SMB_SOURCE_BINDING_REQUIRED", alias);
      if (beforeStat.dev.toString() !== savedIdentity.filesystem_device || beforeStat.ino.toString() !== savedIdentity.filesystem_inode) {
        return failure("DEVICE_INODE_MISMATCH", alias);
      }
    }

    let inspected;
    let afterStat;
    let smbMountAfter;
    const identityProbeStartedAt = process.hrtime.bigint();
    try {
      if (kind === "directory") {
        // Parent read scopes rely on the authorized filesystem/mount identity.
        // Never spawn Git while validating a directory scope.
        afterStat = fs.statSync(real, { bigint: true });
        inspected = {
          real,
          stat: afterStat,
          isRepository: false,
          identity: { filesystem_device: afterStat.dev.toString(), filesystem_inode: afterStat.ino.toString() },
        };
      } else {
        inspected = inspectFilesystemIdentity(real);
        afterStat = fs.statSync(real, { bigint: true });
      }
      smbMountAfter = mountIdentityProvider(real);
    } catch (error) {
      return failure("IDENTITY_INSPECTION_UNAVAILABLE", alias, { transient_probe: filesystemProbeDiagnostic(error, "IDENTITY_INSPECTION", identityProbeStartedAt) });
    }
    if ((smbMount?.identity || null) !== (smbMountAfter?.identity || null) ||
        (smbMount?.mount_point || null) !== (smbMountAfter?.mount_point || null)) {
      return failure("SMB_SOURCE_CHANGED_DURING_CHECK", alias);
    }
    if (stableSmbBinding && kind === "repository") {
      let gitIdentity;
      try { gitIdentity = stableSmbGitIdentityDigests({ gitDir: inspected.gitDir, gitCommonDir: inspected.gitCommonDir }); }
      catch { return failure("GIT_WORKTREE_IDENTITY_UNAVAILABLE", alias); }
      if (gitIdentity.git_dir_digest !== savedIdentity.git_dir_digest || gitIdentity.git_common_dir_digest !== savedIdentity.git_common_dir_digest) {
        return failure("GIT_WORKTREE_IDENTITY_MISMATCH", alias);
      }
    }
    if (beforeStat.dev.toString() !== afterStat.dev.toString() || beforeStat.ino.toString() !== afterStat.ino.toString() ||
        inspected.stat.dev.toString() !== afterStat.dev.toString() || inspected.stat.ino.toString() !== afterStat.ino.toString()) {
      return failure("IDENTITY_CHANGED_DURING_CHECK", alias);
    }

    const latestAudit = auditRecords.filter(record => record.alias === alias).at(-1);
    if (!latestAudit || !SUPPORTED_ROOT_AUDIT_ACTIONS.has(latestAudit.action) || latestAudit.actor !== "LOCAL_ROOT_MANAGER" ||
        latestAudit.result !== "COMMIT_ATTEMPTED" || latestAudit.root_type !== kind || latestAudit.root_path_digest !== digest(real) ||
        latestAudit.filesystem_device !== savedIdentity.filesystem_device || latestAudit.filesystem_inode !== savedIdentity.filesystem_inode) {
      return failure("ROOT_MANAGER_AUDIT_BINDING_MISMATCH", alias);
    }
    if ((latestAudit.filesystem_volume_uuid ?? undefined) !== savedIdentity.filesystem_volume_uuid) {
      return failure("ROOT_MANAGER_AUDIT_VOLUME_BINDING_MISMATCH", alias);
    }

    if (stableSmbBinding) {
      const currentIdentityDigest = stableIdentityFor(real, target, smbMount, inspected);
      if (!currentIdentityDigest || latestAudit.root_identity_digest !== currentIdentityDigest) {
        return failure("ROOT_STABLE_IDENTITY_AUDIT_MISMATCH", alias);
      }
    } else if (explicitPrivateDirectoryScope) {
      if (latestAudit.action !== "ROOT_ADD" && latestAudit.action !== "ROOT_DIRECTORY_IDENTITY_REFRESH") {
        return failure("ROOT_PRIVATE_VOLUME_AUDIT_ACTION_MISMATCH", alias);
      }
      if (latestAudit.root_identity_digest !== privateDirectoryIdentityDigest(target)) {
        return failure("ROOT_PRIVATE_VOLUME_AUDIT_MISMATCH", alias);
      }
    } else {
      let expectedAuditDigest;
      if (["ROOT_ADD", "ROOT_RENAME", "ROOT_DISCOVERY_MATERIALIZE"].includes(latestAudit.action)) {
        expectedAuditDigest = savedIdentity.remote ? digest(savedIdentity.remote) : null;
      } else if (latestAudit.action === "ROOT_IDENTITY_REVALIDATE" && smbMount) {
        expectedAuditDigest = legacyRevalidationDigest(real, target, smbMount.identity);
      } else if (latestAudit.action === "ROOT_IDENTITY_REVALIDATE_ROLLBACK") {
        expectedAuditDigest = digest(JSON.stringify({
          canonical_path: real,
          canonical_path_digest: target.canonical_path_digest,
          root_type: target.kind,
          filesystem_device: savedIdentity.filesystem_device,
          filesystem_inode: savedIdentity.filesystem_inode,
          remote: savedIdentity.remote || null,
        }));
      }
      if (latestAudit.root_identity_digest !== expectedAuditDigest) return failure("ROOT_MANAGER_AUDIT_IDENTITY_MISMATCH", alias);
    }

    if (kind === "repository") {
      if (!inspected.isRepository || !inspected.gitCommonDir || inspected.identity.remote !== savedIdentity.remote) {
        return failure("GIT_REMOTE_IDENTITY_MISMATCH", alias);
      }
      // The current checkout branch and HEAD describe mutable repository
      // state. Root authorization remains bound to the canonical path, SMB
      // source, inode, Git remote/worktree identity, Sidecar, and audit.
      // Snapshot tooling observes branch, HEAD, and working-tree state.
      if (latestAudit.git_capability !== "AVAILABLE") return failure("AUDIT_GIT_CAPABILITY_MISMATCH", alias);
      repositoryMappings.push({ alias, path: real });
    } else if (kind === "evidence") {
      if (inspected.isRepository || savedIdentity.remote !== undefined || latestAudit.git_capability !== "NOT_APPLICABLE") {
        return failure("EVIDENCE_TYPE_MISMATCH", alias);
      }
    } else if (kind === "directory") {
      if (savedIdentity.remote !== undefined || latestAudit.git_capability !== "NOT_APPLICABLE") {
        return failure("DIRECTORY_SCOPE_TYPE_MISMATCH", alias);
      }
      directoryReadRoots.push({ alias, path: real });
    } else {
      return failure("UNSUPPORTED_ROOT_KIND", alias);
    }

    checkedRoots.push({
      alias,
      kind,
      device: afterStat.dev.toString(),
      inode: afterStat.ino.toString(),
      ...(smbMount ? { filesystem_mount: smbMount.identity } : {}),
    });
  }

  if (repositoryMappings.length === 0 && directoryReadRoots.length === 0) return failure("NO_REPOSITORY_ROOT_MAPPINGS");

  return {
    ok: true,
    root_count: checkedRoots.length,
    repository_count: repositoryMappings.length,
    evidence_count: checkedRoots.filter(root => root.kind === "evidence").length,
    directory_count: directoryReadRoots.length,
    roots: checkedRoots,
    repository_mappings: repositoryMappings,
    directory_read_roots: directoryReadRoots,
    runtime_roots: checkedRoots.map(root => ({ alias: root.alias, path: configByAlias.get(root.alias).path })),
    excluded_count: projected.excluded.length,
  };
}

function parseFormat(argv) {
  const index = argv.indexOf("--format");
  const value = index >= 0 ? argv[index + 1] : "summary";
  if (argv.some((argument, position) => argument !== "--format" && position !== index + 1) ||
      !["summary", "json", "repository-mappings", "runtime-roots"].includes(value)) {
    throw new Error("usage: check-roots.mjs [--format summary|json|repository-mappings|runtime-roots]");
  }
  return value;
}

const invokedDirectly = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (invokedDirectly) {
  let format;
  let result;
  try {
    format = parseFormat(process.argv.slice(2));
    result = checkApprovedRoots();
  } catch (error) {
    result = failure(error instanceof Error ? error.message : "ROOT_CHECK_FAILED");
    format = "summary";
  }

  if (!result.ok) {
    const diagnostic = result.git_head_probe;
    const probeDiagnostic = diagnostic || result.transient_probe;
    const probeLabel = diagnostic ? "git_head" : "root_probe";
    const probeDetails = probeDiagnostic
      ? ` ${probeLabel}_category=${probeDiagnostic.category} ${probeLabel}_retryable=${probeDiagnostic.retryable} ${probeLabel}_elapsed_ms=${probeDiagnostic.elapsed_ms} ${probeLabel}_timeout_ms=${probeDiagnostic.timeout_ms ?? "none"} ${probeLabel}_exit_code=${probeDiagnostic.exit_code ?? "none"} ${probeLabel}_signal=${probeDiagnostic.signal ?? "none"}${probeDiagnostic.error_code ? ` ${probeLabel}_error_code=${probeDiagnostic.error_code}` : ""}`
      : "";
    const message = `ROOT_GATE=WAIT reason=${result.reason}${result.alias ? ` alias=${result.alias}` : ""}${probeDetails}`;
    if (format === "json") process.stdout.write(`${JSON.stringify({ result: "WAIT", ...result })}\n`);
    else process.stderr.write(`${message}\n`);
    process.exit(2);
  }

  if (format === "json") {
    process.stdout.write(`${JSON.stringify({ result: "PASS", ...result })}\n`);
  } else if (format === "repository-mappings") {
    process.stdout.write(result.repository_mappings.map(item => `${item.alias}=${item.path}`).join("\n") + "\n");
  } else if (format === "runtime-roots") {
    process.stdout.write(result.runtime_roots.map(item => `${item.alias}=${item.path}`).join("\n") + "\n");
  } else {
    process.stdout.write(`ROOT_GATE=PASS roots=${result.root_count} repositories=${result.repository_count} evidence=${result.evidence_count} directories=${result.directory_count} excluded=${result.excluded_count}\n`);
  }
}
