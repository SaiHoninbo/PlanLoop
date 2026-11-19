import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  atomicWritePair,
  digest,
  inspectRootAuditConsistency,
  readRootAuditRecords,
  readRootAuditSummary,
} from "../scripts/mcp-root-materialization.mjs";
import { simulateRootRecovery } from "./helpers/rootRecoverySimulation.mjs";

const registeredCases = [];
function register(name, run) {
  registeredCases.push({ name, run });
  test(name, run);
}

export async function runRootAuditConsistencyTests() {
  const results = [];
  for (const { name, run } of registeredCases) {
    await run();
    results.push({ name, result: "PASS" });
  }
  return results;
}

const config0 = "config-before";
const config1 = "config-after-1";
const config2 = "config-after-2";
const metadata0 = "metadata-before";
const metadata1 = "metadata-after-1";
const metadata2 = "metadata-after-2";
const recoveryConfigText = "planloop=/Volumes/Home/CodexRepo/PlanLoop\n";

function auditRecord(id, {
  configBefore = config0,
  configAfter = config1,
  metadataBefore = metadata0,
  metadataAfter = metadata1,
} = {}) {
  return {
    schema_version: 1,
    event_id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    occurred_at: "2026-11-12T00:00:00.000Z",
    actor: "LOCAL_ROOT_MANAGER",
    action: "ROOT_ADD",
    result: "COMMIT_ATTEMPTED",
    alias: "planloop",
    previous_alias: null,
    root_type: "repository",
    root_path_digest: digest("/Volumes/Home/CodexRepo/PlanLoop"),
    root_identity_digest: digest("github.com/SaiHoninbo/PlanLoop"),
    filesystem_device: "905969668",
    filesystem_inode: "22552068",
    git_capability: "AVAILABLE",
    config_digest_before: digest(configBefore),
    config_digest_after: digest(configAfter),
    metadata_digest_before: digest(metadataBefore),
    metadata_digest_after: digest(metadataAfter),
  };
}

function recoveryIdentity(overrides = {}) {
  const identity = {
    root_type: "repository",
    canonical_path: "/Volumes/Home/CodexRepo/PlanLoop",
    filesystem_mount: "smb://nas.local/Home",
    filesystem_inode: "22552068",
    remote: "github.com/SaiHoninbo/PlanLoop",
    default_branch: "main",
    git_dir_digest: "c".repeat(64),
    git_common_dir_digest: "d".repeat(64),
    filesystem_device: "905969668",
    ...overrides,
  };
  identity.root_identity_digest = digest(JSON.stringify({
    canonical_path: identity.canonical_path,
    canonical_path_digest: digest(identity.canonical_path),
    root_type: identity.root_type,
    smb_source: `smb://${identity.filesystem_mount.match(/^smb:\/\/([^/@:]+)\/([^/]+)\/?$/iu)[1].toLowerCase()}/${identity.filesystem_mount.match(/^smb:\/\/([^/@:]+)\/([^/]+)\/?$/iu)[2]}`,
    filesystem_inode: identity.filesystem_inode,
    remote: identity.remote || null,
    git_dir_digest: identity.git_dir_digest,
    git_common_dir_digest: identity.git_common_dir_digest,
  }));
  return identity;
}

function recoverySidecarText(filesystemDevice = "905969675") {
  return `${JSON.stringify({
    schemaVersion: 1,
    targets: [{
      alias: "planloop",
      kind: "repository",
      status: "ACTIVE",
      canonical_path: "/Volumes/Home/CodexRepo/PlanLoop",
      canonical_path_digest: digest("/Volumes/Home/CodexRepo/PlanLoop"),
      identity: {
        remote: "github.com/SaiHoninbo/PlanLoop",
        default_branch: "main",
        filesystem_device: filesystemDevice,
        filesystem_inode: "22552068",
        filesystem_mount: "smb://nas.local/Home",
        git_dir_digest: "c".repeat(64),
        git_common_dir_digest: "d".repeat(64),
      },
    }],
  }, null, 2)}\n`;
}

register("a complete audit chain and current Config/Sidecar are VALID", () => {
  const records = [
    auditRecord(1),
    auditRecord(2, { configBefore: config1, configAfter: config2, metadataBefore: metadata1, metadataAfter: metadata2 }),
  ];
  const result = inspectRootAuditConsistency({ records, configText: config2, metadataText: metadata2 });
  assert.equal(result.state, "VALID");
  assert.equal(result.record_count, 2);
  assert.equal(result.transaction_group_count, 2);
});

register("multiple audit records with one digest transition form one transaction group", () => {
  const result = inspectRootAuditConsistency({
    records: [auditRecord(1), auditRecord(2)],
    configText: config1,
    metadataText: metadata1,
  });
  assert.equal(result.state, "VALID");
  assert.equal(result.record_count, 2);
  assert.equal(result.transaction_group_count, 1);
});

register("a broken Config handoff reports the first transaction gap", () => {
  const records = [
    auditRecord(1),
    auditRecord(2, { configBefore: "unexpected-config", configAfter: config2, metadataBefore: metadata1, metadataAfter: metadata2 }),
  ];
  const result = inspectRootAuditConsistency({ records, configText: config2, metadataText: metadata2 });
  assert.equal(result.state, "INCONSISTENT");
  assert.equal(result.reason, "AUDIT_TRANSACTION_CHAIN_GAP");
  assert.equal(result.first_failure.transaction_group, 2);
  assert.equal(result.first_failure.field, "config_digest");
});

register("Sidecar-only drift is detected", () => {
  const result = inspectRootAuditConsistency({
    records: [auditRecord(1)],
    configText: config1,
    metadataText: "metadata-drifted",
  });
  assert.equal(result.state, "INCONSISTENT");
  assert.equal(result.reason, "CURRENT_SIDECAR_DIGEST_MISMATCH");
  assert.equal(result.first_failure.field, "metadata_digest_current");
});

register("Config-only drift is detected", () => {
  const result = inspectRootAuditConsistency({
    records: [auditRecord(1)],
    configText: "config-drifted",
    metadataText: metadata1,
  });
  assert.equal(result.state, "INCONSISTENT");
  assert.equal(result.reason, "CURRENT_CONFIG_DIGEST_MISMATCH");
  assert.equal(result.first_failure.field, "config_digest_current");
});

register("missing or malformed Audit data is UNVERIFIABLE, never trusted", () => {
  assert.equal(inspectRootAuditConsistency({ records: [], configText: config1, metadataText: metadata1 }).state, "UNVERIFIABLE");
  assert.equal(inspectRootAuditConsistency({ records: [{}], configText: config1, metadataText: metadata1 }).state, "UNVERIFIABLE");
  assert.equal(inspectRootAuditConsistency({ records: [auditRecord(1)], configText: config1 }).state, "UNVERIFIABLE");
});

register("readRootAuditSummary preserves its legacy parse state and adds diagnostics", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "planloop-root-audit-"));
  try {
    const configPath = path.join(tempRoot, "mcp-roots.conf");
    const metadataPath = path.join(tempRoot, "mcp-project-targets.json");
    const configText = config1;
    const metadataText = metadata1;
    fs.writeFileSync(configPath, configText);
    fs.writeFileSync(metadataPath, metadataText);
    fs.writeFileSync(`${configPath}.audit.jsonl`, `${JSON.stringify(auditRecord(1))}\n`, { mode: 0o600 });
    const result = readRootAuditSummary(configPath, { metadataPath });
    assert.equal(result.state, "VALID");
    assert.equal(result.consistency.state, "VALID");
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

register("recovery transaction restores exact preimages after a publication failure", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "planloop-recovery-rollback-"));
  const originalRenameSync = fs.renameSync;
  try {
    const configPath = path.join(tempRoot, "mcp-roots.conf");
    const metadataPath = path.join(tempRoot, "mcp-project-targets.json");
    const currentMetadataText = recoverySidecarText();
    const auditText = `${JSON.stringify(auditRecord(1, { metadataAfter: currentMetadataText }))}\n`;
    const configBefore = config1;
    const metadataBefore = currentMetadataText;
    fs.writeFileSync(configPath, configBefore);
    fs.writeFileSync(metadataPath, metadataBefore);
    fs.writeFileSync(`${configPath}.audit.jsonl`, auditText, { mode: 0o600 });
    let failMetadataPublish = true;
    fs.renameSync = function simulatedRename(source, destination, ...args) {
      if (failMetadataPublish && destination === metadataPath && source.endsWith(".tmp")) {
        failMetadataPublish = false;
        throw new Error("SIMULATED_METADATA_PUBLISH_FAILURE");
      }
      return originalRenameSync.call(fs, source, destination, ...args);
    };
    assert.throws(() => atomicWritePair({
      configPath,
      metadataPath,
      configText: configBefore,
      metadataText: recoverySidecarText("905969668"),
      expectedConfigSha: digest(configBefore),
      expectedMetadataSha: digest(metadataBefore),
      auditEvents: [{
        action: "ROOT_IDENTITY_RECOVERY_BASELINE",
        alias: "planloop",
        root_type: "repository",
        root_path_digest: digest("/Volumes/Home/CodexRepo/PlanLoop"),
        root_identity_digest: digest("stable-root-identity"),
        filesystem_device: "905969668",
        filesystem_inode: "22552068",
        git_capability: "AVAILABLE",
      }],
    }), /SIMULATED_METADATA_PUBLISH_FAILURE/u);
    fs.renameSync = originalRenameSync;
    assert.equal(fs.readFileSync(configPath, "utf8"), configBefore);
    assert.equal(fs.readFileSync(metadataPath, "utf8"), metadataBefore);
    assert.equal(fs.readFileSync(`${configPath}.audit.jsonl`, "utf8"), auditText);
  } finally {
    fs.renameSync = originalRenameSync;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

register("recovery simulation preserves history and proposes only an append", () => {
  const currentMetadataText = recoverySidecarText();
  const records = [
    auditRecord(1, { configAfter: recoveryConfigText, metadataAfter: currentMetadataText }),
    auditRecord(2, { configBefore: "broken-handoff", configAfter: recoveryConfigText, metadataBefore: currentMetadataText, metadataAfter: currentMetadataText }),
  ];
  const auditText = `${records.map(record => JSON.stringify(record)).join("\n")}\n`;
  const observed = recoveryIdentity({ filesystem_device: "905969668" });
  const confirmed = recoveryIdentity({ filesystem_device: "905969675" });
  const result = simulateRootRecovery({
    alias: "planloop",
    configText: recoveryConfigText,
    metadataText: currentMetadataText,
    auditText,
    observedIdentity: observed,
    operatorConfirmedIdentity: confirmed,
    simulationConfirmation: { kind: "SIMULATION_FIXTURE", confirmed: true },
  });
  assert.equal(result.state, "READY_FOR_HUMAN_AUTHORIZATION");
  assert.equal(result.apply_allowed, false);
  assert.equal(result.audit_consistency_before.state, "INCONSISTENT");
  assert.equal(result.prior_history_restored, false);
  assert.equal(result.operation.preserves_existing_audit_bytes, true);
  assert.equal(result.proposed.configText, recoveryConfigText);
  assert.notEqual(result.proposed.metadataText, currentMetadataText);
  assert.equal(result.proposed.audit_event.action, "ROOT_IDENTITY_RECOVERY_BASELINE");
  assert.equal(result.proof.historical_discontinuity_preserved, true);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "planloop-recovery-transaction-"));
  try {
    const configPath = path.join(tempRoot, "mcp-roots.conf");
    const metadataPath = path.join(tempRoot, "mcp-project-targets.json");
    fs.writeFileSync(configPath, recoveryConfigText);
    fs.writeFileSync(metadataPath, currentMetadataText);
    fs.writeFileSync(`${configPath}.audit.jsonl`, auditText, { mode: 0o600 });
    atomicWritePair({
      configPath,
      metadataPath,
      configText: result.proposed.configText,
      metadataText: result.proposed.metadataText,
      expectedConfigSha: digest(recoveryConfigText),
      expectedMetadataSha: digest(currentMetadataText),
      auditEvents: [result.proposed.audit_event],
    });
    const resultingAuditText = fs.readFileSync(`${configPath}.audit.jsonl`, "utf8");
    const resultingMetadataText = fs.readFileSync(metadataPath, "utf8");
    const finalRecords = readRootAuditRecords(configPath);
    assert.equal(resultingAuditText.startsWith(auditText), true);
    assert.equal(finalRecords.length, records.length + 1);
    assert.equal(finalRecords.at(-1).action, "ROOT_IDENTITY_RECOVERY_BASELINE");
    assert.equal(finalRecords.at(-1).metadata_digest_before, digest(currentMetadataText));
    assert.equal(finalRecords.at(-1).metadata_digest_after, digest(resultingMetadataText));
    assert.equal(digest(recoveryConfigText), finalRecords.at(-1).config_digest_after);
    assert.equal(readRootAuditSummary(configPath, { metadataPath }).consistency.state, "INCONSISTENT");
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

register("recovery simulation refuses unconfirmed or mismatched identity", () => {
  const record = auditRecord(1);
  const auditText = `${JSON.stringify(record)}\n`;
  const base = {
    alias: "planloop",
    configText: recoveryConfigText,
    metadataText: recoverySidecarText(),
    auditText,
    observedIdentity: recoveryIdentity(),
    operatorConfirmedIdentity: recoveryIdentity(),
  };
  const unconfirmed = simulateRootRecovery(base);
  assert.equal(unconfirmed.state, "UNVERIFIABLE");
  assert.equal(unconfirmed.reason, "EXPLICIT_IDENTITY_CONFIRMATION_REQUIRED");
  assert.equal(unconfirmed.apply_allowed, false);
  const mismatch = simulateRootRecovery({
    ...base,
    operatorConfirmedIdentity: recoveryIdentity({ remote: "github.com/other/repo" }),
    simulationConfirmation: { kind: "SIMULATION_FIXTURE", confirmed: true },
  });
  assert.equal(mismatch.state, "INCONSISTENT");
  assert.equal(mismatch.first_failure.field, "remote");
  assert.equal(mismatch.apply_allowed, false);
});

register("recovery simulation refuses incomplete Git identity evidence", () => {
  const baseIdentity = recoveryIdentity();
  delete baseIdentity.git_common_dir_digest;
  const record = auditRecord(1);
  const result = simulateRootRecovery({
    alias: "planloop",
    configText: recoveryConfigText,
    metadataText: recoverySidecarText(),
    auditText: `${JSON.stringify(record)}\n`,
    observedIdentity: baseIdentity,
    operatorConfirmedIdentity: recoveryIdentity(),
    simulationConfirmation: { kind: "SIMULATION_FIXTURE", confirmed: true },
  });
  assert.equal(result.state, "UNVERIFIABLE");
  assert.ok(result.missing_observed_fields.includes("git_common_dir_digest"));
  assert.equal(result.apply_allowed, false);
});

register("recovery simulation recomputes and verifies the stable identity digest", () => {
  const observed = recoveryIdentity();
  const record = auditRecord(1);
  const result = simulateRootRecovery({
    alias: "planloop",
    configText: recoveryConfigText,
    metadataText: recoverySidecarText(),
    auditText: `${JSON.stringify(record)}\n`,
    observedIdentity: { ...observed, root_identity_digest: "f".repeat(64) },
    operatorConfirmedIdentity: observed,
    simulationConfirmation: { kind: "SIMULATION_FIXTURE", confirmed: true },
  });
  assert.equal(result.state, "INCONSISTENT");
  assert.equal(result.reason, "ROOT_IDENTITY_DIGEST_RECOMPUTE_MISMATCH");
  assert.equal(result.apply_allowed, false);
});

register("recovery simulation refuses Sidecar stable identity drift", () => {
  const record = auditRecord(1);
  const result = simulateRootRecovery({
    alias: "planloop",
    configText: recoveryConfigText,
    metadataText: recoverySidecarText().replace("nas.local", "other-nas.local"),
    auditText: `${JSON.stringify(record)}\n`,
    observedIdentity: recoveryIdentity(),
    operatorConfirmedIdentity: recoveryIdentity(),
    simulationConfirmation: { kind: "SIMULATION_FIXTURE", confirmed: true },
  });
  assert.equal(result.state, "INCONSISTENT");
  assert.equal(result.reason, "SIDECAR_STABLE_IDENTITY_MISMATCH");
  assert.equal(result.first_failure.field, "filesystem_mount");
  assert.equal(result.apply_allowed, false);
});
