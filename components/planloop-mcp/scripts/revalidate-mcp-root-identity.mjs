#!/usr/bin/env node

// One-root, explicit-confirmation repair for SMB mount device-number changes.
// This updates advisory Sidecar identity only; it does not add or broaden roots.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import {
  atomicWritePair,
  canonical,
  digest,
  inspectFilesystemIdentity,
  loadSidecar,
  metadataText,
  normalizeAlias,
  parseConfig,
  readRootAuditRecords,
  readRootAuditSummary,
} from "./mcp-root-materialization.mjs";
import {
  findSmbMountIdentity,
  normalizeSmbSource,
  stableSmbGitIdentityDigests,
  stableSmbRootIdentityDigest,
} from "./smb-root-identity.mjs";

export { normalizeSmbSource };

const fail = message => { throw new Error(message); };

export function resolveSmbMountIdentity(rootPath, mountOutput) {
  const mount = findSmbMountIdentity(rootPath, mountOutput);
  if (!mount) fail("Root is not on a mounted SMB filesystem; revalidation refused.");
  return mount;
}

function readMountTable() {
  try {
    return execFileSync("/sbin/mount", [], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      maxBuffer: 1024 * 1024,
    });
  } catch {
    fail("Could not read the macOS mount table; revalidation refused.");
  }
}

function readGitHead(rootPath) {
  try {
    const head = execFileSync("git", ["-C", rootPath, "-c", "core.fsmonitor=false", "rev-parse", "--verify", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
      maxBuffer: 64 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    }).trim();
    return /^[a-f0-9]{40,64}$/iu.test(head) ? head : undefined;
  } catch {
    return undefined;
  }
}

function inspectAgain(rootPath, target) {
  let inspected;
  try {
    if (!fs.statSync(rootPath).isDirectory()) fail("Root must be a directory.");
    inspected = inspectFilesystemIdentity(rootPath);
  } catch {
    fail("Could not read the Root filesystem/Git identity.");
  }
  const saved = target.identity || {};
  if (typeof saved.filesystem_device !== "string" || typeof saved.filesystem_inode !== "string") {
    fail("Sidecar lacks the previous Device/Inode identity; revalidation refused.");
  }
  if (inspected.stat.ino.toString() !== saved.filesystem_inode) fail("Inode changed; revalidation refused.");
  if (inspected.stat.dev.toString() === saved.filesystem_device) fail("Device ID already matches; no revalidation is needed.");

  if (target.kind === "repository") {
    if (!inspected.isRepository || !inspected.gitDir || !inspected.gitCommonDir || !saved.remote || inspected.identity.remote !== saved.remote) {
      fail("Git root, common directory/worktree, or remote differs from the saved identity.");
    }
    if (saved.default_branch && inspected.identity.default_branch !== saved.default_branch) {
      fail("Git branch differs from the saved identity.");
    }
    const head = readGitHead(rootPath);
    if (!head) fail("Git HEAD could not be verified.");
    return { inspected, head };
  }
  if (target.kind === "evidence" && !inspected.isRepository && saved.remote === undefined) {
    return { inspected, head: undefined };
  }
  fail("This operation only supports existing repository/evidence Roots.");
}

function legacyObservationDigest({ rootPath, target, smbSource, inspected }) {
  return digest(JSON.stringify({
    canonical_path: rootPath,
    canonical_path_digest: target.canonical_path_digest,
    root_type: target.kind,
    smb_source: smbSource,
    filesystem_inode: inspected.stat.ino.toString(),
    remote: inspected.identity.remote || null,
  }));
}

function stableObservationDigest({ rootPath, target, smbSource, inspected }) {
  return stableSmbRootIdentityDigest({
    canonicalPath: rootPath,
    canonicalPathDigest: target.canonical_path_digest,
    rootType: target.kind,
    smbSource,
    filesystemInode: inspected.stat.ino.toString(),
    remote: target.kind === "repository" ? inspected.identity.remote : undefined,
    gitDir: target.kind === "repository" ? inspected.gitDir : undefined,
    gitCommonDir: target.kind === "repository" ? inspected.gitCommonDir : undefined,
  });
}

function auditEvent(alias, target, rootPath, observation, inspected) {
  return {
    action: "ROOT_IDENTITY_REVALIDATE",
    alias,
    root_type: target.kind,
    root_path_digest: digest(rootPath),
    root_identity_digest: observation,
    filesystem_device: inspected.stat.dev.toString(),
    filesystem_inode: inspected.stat.ino.toString(),
    git_capability: target.kind === "repository" ? "AVAILABLE" : "NOT_APPLICABLE",
  };
}

export function revalidateRootIdentity({
  alias: aliasInput,
  configPath: configPathInput,
  metadataPath: metadataPathInput,
  confirmedSmbSource: confirmedSourceInput,
  mountOutputProvider = readMountTable,
}) {
  if (typeof mountOutputProvider !== "function") fail("Mount-table provider is unavailable.");
  const alias = normalizeAlias(aliasInput);
  if (!alias || alias !== aliasInput) fail("Alias is invalid or not normalized.");
  const configPath = path.resolve(configPathInput);
  const metadataPath = path.resolve(metadataPathInput || path.join(path.dirname(configPath), "mcp-project-targets.json"));
  const confirmedSource = normalizeSmbSource(confirmedSourceInput);
  let configText;
  let metadataRaw;
  try {
    configText = fs.readFileSync(configPath, "utf8");
    metadataRaw = fs.readFileSync(metadataPath, "utf8");
  } catch {
    fail("Root config or Sidecar is unavailable; revalidation refused.");
  }
  let entries;
  try { entries = parseConfig(configText); } catch { fail("Root config is invalid; revalidation refused."); }
  const sidecar = loadSidecar(metadataPath);
  if (sidecar.state !== "VALID") fail("Project target Sidecar is invalid; revalidation refused.");
  const entry = entries.find(candidate => candidate.alias === alias);
  const target = sidecar.targets.find(candidate => candidate.alias === alias);
  if (!entry || !target || target.status !== "ACTIVE") fail("An existing ACTIVE Root mapping/Sidecar target is required.");

  let rootPath;
  try { rootPath = canonical(entry.path); } catch { fail("Root path could not be canonicalized."); }
  if (rootPath !== target.canonical_path || digest(rootPath) !== target.canonical_path_digest) {
    fail("Canonical path differs from the existing Sidecar; revalidation refused.");
  }

  const getMount = () => resolveSmbMountIdentity(rootPath, mountOutputProvider());
  const mountBefore = getMount();
  if (confirmedSource !== mountBefore.identity) fail("Confirmed SMB server/share does not match the mounted source.");
  if (target.identity?.filesystem_mount && target.identity.filesystem_mount !== mountBefore.identity) {
    fail("Mounted SMB source differs from the previously bound source; separate Root reauthorization is required.");
  }
  const before = inspectAgain(rootPath, target);

  const auditSummary = readRootAuditSummary(configPath);
  if (auditSummary.state !== "VALID") fail("Root audit is absent or invalid; revalidation refused.");
  const auditPath = `${configPath}.audit.jsonl`;
  let auditRecords;
  try { auditRecords = readRootAuditRecords(configPath); } catch { fail("Root audit could not be read; revalidation refused."); }
  const previous = auditRecords.filter(record => record.alias === alias).at(-1);
  const saved = target.identity || {};
  const expectedPreviousIdentityDigest = ["ROOT_ADD", "ROOT_RENAME", "ROOT_DISCOVERY_MATERIALIZE"].includes(previous?.action)
    ? (saved.filesystem_mount
        ? stableObservationDigest({ rootPath, target, smbSource: saved.filesystem_mount, inspected: before.inspected })
        : (saved.remote ? digest(saved.remote) : null))
    : previous?.action === "ROOT_IDENTITY_REVALIDATE"
      ? (saved.filesystem_mount
          ? stableObservationDigest({ rootPath, target, smbSource: saved.filesystem_mount, inspected: before.inspected })
          : legacyObservationDigest({ rootPath, target, smbSource: mountBefore.identity, inspected: before.inspected }))
      : previous?.action === "ROOT_IDENTITY_REVALIDATE_ROLLBACK"
        ? (saved.filesystem_mount
          ? stableObservationDigest({ rootPath, target, smbSource: saved.filesystem_mount, inspected: before.inspected })
          : digest(JSON.stringify({
            canonical_path: rootPath,
            canonical_path_digest: target.canonical_path_digest,
            root_type: target.kind,
            filesystem_device: saved.filesystem_device,
            filesystem_inode: saved.filesystem_inode,
            remote: saved.remote || null,
          })))
        : undefined;
  if (!previous || !["ROOT_ADD", "ROOT_RENAME", "ROOT_DISCOVERY_MATERIALIZE", "ROOT_IDENTITY_REVALIDATE", "ROOT_IDENTITY_REVALIDATE_ROLLBACK"].includes(previous.action) ||
      previous.root_type !== target.kind || previous.root_path_digest !== digest(rootPath) ||
      previous.root_identity_digest !== expectedPreviousIdentityDigest ||
      previous.filesystem_device !== saved.filesystem_device || previous.filesystem_inode !== saved.filesystem_inode) {
    fail("Latest Root Manager audit does not match the saved identity; revalidation refused.");
  }

  // Re-read both the SMB source and filesystem identity immediately before
  // the transaction. Any observed change turns this into a safe refusal.
  const mountBeforeCommit = getMount();
  const beforeCommit = inspectAgain(rootPath, target);
  if (mountBeforeCommit.identity !== mountBefore.identity || mountBeforeCommit.mount_point !== mountBefore.mount_point ||
      beforeCommit.inspected.real !== before.inspected.real ||
      beforeCommit.inspected.stat.dev.toString() !== before.inspected.stat.dev.toString() ||
      beforeCommit.inspected.stat.ino.toString() !== before.inspected.stat.ino.toString() ||
      beforeCommit.inspected.identity.remote !== before.inspected.identity.remote ||
      beforeCommit.inspected.identity.default_branch !== before.inspected.identity.default_branch ||
      beforeCommit.inspected.gitDir !== before.inspected.gitDir ||
      beforeCommit.inspected.gitCommonDir !== before.inspected.gitCommonDir || beforeCommit.head !== before.head) {
    fail("Root or SMB identity changed during revalidation; no Sidecar update was attempted.");
  }

  const newDevice = beforeCommit.inspected.stat.dev.toString();
  const newInode = beforeCommit.inspected.stat.ino.toString();
  const stableGitIdentity = target.kind === "repository"
    ? stableSmbGitIdentityDigests({ gitDir: beforeCommit.inspected.gitDir, gitCommonDir: beforeCommit.inspected.gitCommonDir })
    : {};
  const nextTargets = sidecar.targets.map(item => item.alias === alias
    ? { ...item, identity: { ...item.identity, filesystem_device: newDevice, filesystem_mount: mountBefore.identity, ...stableGitIdentity } }
    : item);
  const event = auditEvent(alias, target, rootPath,
    stableObservationDigest({ rootPath, target, smbSource: mountBefore.identity, inspected: beforeCommit.inspected }),
    beforeCommit.inspected);

  try {
    atomicWritePair({
      configPath,
      metadataPath,
      configText,
      metadataText: metadataText(nextTargets, sidecar.parent_confirmations || []),
      expectedConfigSha: digest(configText),
      expectedMetadataSha: digest(metadataRaw),
      auditEvents: [event],
    });
  } catch (error) {
    fail(`Root identity transaction failed closed: ${error instanceof Error ? error.message : "UNKNOWN"}`);
  }

  const rollbackToPreviousIdentity = reason => {
    let currentMetadata;
    try { currentMetadata = fs.readFileSync(metadataPath, "utf8"); }
    catch { fail(`Post-commit validation failed (${reason}); Sidecar readback is unavailable, and automatic rollback could not start.`); }
    const rollbackIdentityDigest = saved.filesystem_mount
      ? stableObservationDigest({ rootPath, target, smbSource: saved.filesystem_mount, inspected: before.inspected })
      : digest(JSON.stringify({
        canonical_path: rootPath,
        canonical_path_digest: target.canonical_path_digest,
        root_type: target.kind,
        filesystem_device: saved.filesystem_device,
        filesystem_inode: saved.filesystem_inode,
        remote: saved.remote || null,
      }));
    try {
      atomicWritePair({
        configPath,
        metadataPath,
        configText,
        metadataText: metadataRaw,
        expectedConfigSha: digest(configText),
        expectedMetadataSha: digest(currentMetadata),
        auditEvents: [{
          action: "ROOT_IDENTITY_REVALIDATE_ROLLBACK",
          alias,
          root_type: target.kind,
          root_path_digest: digest(rootPath),
          root_identity_digest: rollbackIdentityDigest,
          filesystem_device: saved.filesystem_device,
          filesystem_inode: saved.filesystem_inode,
          git_capability: target.kind === "repository" ? "AVAILABLE" : "NOT_APPLICABLE",
        }],
      });
      const restored = loadSidecar(metadataPath);
      const summary = readRootAuditSummary(configPath);
      const latest = readRootAuditRecords(configPath).filter(record => record.alias === alias).at(-1);
      if (restored.state !== "VALID" || !isDeepStrictEqual(restored.targets, sidecar.targets) ||
          summary.state !== "VALID" || latest?.action !== "ROOT_IDENTITY_REVALIDATE_ROLLBACK" ||
          latest?.filesystem_device !== saved.filesystem_device || latest?.filesystem_inode !== saved.filesystem_inode) {
        fail(`Post-commit validation failed (${reason}); rollback readback failed. Preserve backups and keep the Root blocked.`);
      }
    } catch (error) {
      fail(`Post-commit validation failed (${reason}); automatic rollback failed: ${error instanceof Error ? error.message : "UNKNOWN"}. Preserve backups and keep the Root blocked.`);
    }
    fail(`Root or SMB identity changed after the write; the previous Sidecar identity was restored and recorded (${reason}).`);
  };

  let mountAfter;
  let inspectedAfter;
  let headAfter;
  try {
    mountAfter = getMount();
    inspectedAfter = inspectFilesystemIdentity(rootPath);
    if (!fs.statSync(rootPath).isDirectory()) fail("Root is no longer a directory.");
    if (target.kind === "repository") {
      headAfter = readGitHead(rootPath);
      if (!headAfter) fail("Git HEAD is no longer verifiable.");
    }
  } catch (error) {
    rollbackToPreviousIdentity(error instanceof Error ? error.message : "post-commit observation failed");
  }
  if (mountAfter.identity !== mountBefore.identity || mountAfter.mount_point !== mountBefore.mount_point ||
      inspectedAfter.real !== rootPath || inspectedAfter.stat.dev.toString() !== newDevice ||
      inspectedAfter.stat.ino.toString() !== newInode || inspectedAfter.identity.remote !== beforeCommit.inspected.identity.remote ||
      inspectedAfter.identity.default_branch !== beforeCommit.inspected.identity.default_branch ||
      inspectedAfter.gitDir !== beforeCommit.inspected.gitDir ||
      inspectedAfter.gitCommonDir !== beforeCommit.inspected.gitCommonDir || headAfter !== beforeCommit.head) {
    rollbackToPreviousIdentity("post-commit SMB/filesystem/Git observation changed");
  }

  let readback;
  let auditAfter;
  let latestAudit;
  try {
    readback = loadSidecar(metadataPath);
    auditAfter = readRootAuditSummary(configPath);
    latestAudit = readRootAuditRecords(configPath).filter(record => record.alias === alias).at(-1);
  } catch (error) {
    rollbackToPreviousIdentity(error instanceof Error ? error.message : "readback failed");
  }
  const expectedTarget = { ...target, identity: { ...target.identity, filesystem_device: newDevice, filesystem_mount: mountBefore.identity, ...stableGitIdentity } };
  const expectedTargets = sidecar.targets.map(item => item.alias === alias ? expectedTarget : item);
  let readbackConfig;
  try { readbackConfig = fs.readFileSync(configPath, "utf8"); }
  catch { rollbackToPreviousIdentity("config readback failed"); }
  if (readback.state !== "VALID" || !isDeepStrictEqual(readback.targets, expectedTargets) ||
      readbackConfig !== configText || auditAfter.state !== "VALID" || auditAfter.count !== auditSummary.count + 1 ||
      latestAudit?.action !== "ROOT_IDENTITY_REVALIDATE" || latestAudit?.result !== "COMMIT_ATTEMPTED" ||
      latestAudit?.alias !== alias || latestAudit?.filesystem_device !== newDevice || latestAudit?.filesystem_inode !== newInode) {
    rollbackToPreviousIdentity("Root identity/Sidecar/audit readback failed");
  }

  return {
    result: "PASS",
    alias,
    canonical_path: rootPath,
    root_type: target.kind,
    smb_source: mountBefore.identity,
    smb_source_bound: true,
    previous_device: saved.filesystem_device,
    current_device: newDevice,
    inode_unchanged: saved.filesystem_inode === newInode,
    git_remote_match: target.kind === "repository" ? saved.remote === beforeCommit.inspected.identity.remote : null,
    git_branch: beforeCommit.inspected.identity.default_branch || null,
    git_head: beforeCommit.head || null,
    audit_action: latestAudit.action,
    audit_result: latestAudit.result,
    audit_count: auditAfter.count,
    sidecar_readback: readback.state,
  };
}
