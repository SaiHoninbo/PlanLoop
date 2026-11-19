import { digest, inspectRootAuditConsistency, parseConfig } from "../../scripts/mcp-root-materialization.mjs";
import path from "node:path";

const STABLE_IDENTITY_FIELDS = Object.freeze([
  "root_type",
  "canonical_path",
  "filesystem_mount",
  "filesystem_inode",
  "remote",
  "default_branch",
  "git_dir_digest",
  "git_common_dir_digest",
]);

function missingIdentityFields(identity) {
  return STABLE_IDENTITY_FIELDS.filter(field => typeof identity?.[field] !== "string" || identity[field].length === 0);
}

function stableRootIdentityDigest(identity) {
  const mount = identity.filesystem_mount.match(/^smb:\/\/([^/@:]+)\/([^/]+)\/?$/iu);
  if (!mount || /[\u0000-\u0020\u007f?#]/u.test(identity.filesystem_mount)) return undefined;
  const canonicalPath = path.resolve(identity.canonical_path);
  if (!path.isAbsolute(identity.canonical_path) || canonicalPath !== identity.canonical_path) return undefined;
  return digest(JSON.stringify({
    canonical_path: canonicalPath,
    canonical_path_digest: digest(canonicalPath),
    root_type: identity.root_type,
    smb_source: `smb://${mount[1].toLowerCase()}/${mount[2]}`,
    filesystem_inode: identity.filesystem_inode,
    remote: identity.remote || null,
    git_dir_digest: identity.git_dir_digest,
    git_common_dir_digest: identity.git_common_dir_digest,
  }));
}

/**
 * Simulate an append-only Root recovery proposal using strings and identity
 * observations only. This helper has no filesystem access and cannot apply a
 * Root Registry, Sidecar, or Audit change.
 */
export function simulateRootRecovery({
  alias,
  configText,
  metadataText,
  auditText,
  observedIdentity,
  operatorConfirmedIdentity,
  simulationConfirmation,
}) {
  if ([configText, metadataText, auditText].some(value => typeof value !== "string")) {
    return { state: "UNVERIFIABLE", reason: "SIMULATION_INPUT_TEXT_UNAVAILABLE", apply_allowed: false };
  }
  if (!auditText.endsWith("\n")) {
    return { state: "UNVERIFIABLE", reason: "AUDIT_MUST_END_WITH_NEWLINE", apply_allowed: false };
  }
  let records;
  try {
    const lines = auditText.trimEnd().split("\n");
    if (lines.length === 0 || lines.some(line => line.length === 0)) throw new Error("AUDIT_EMPTY_LINE");
    records = lines.map(line => JSON.parse(line));
  } catch {
    return { state: "UNVERIFIABLE", reason: "AUDIT_TEXT_INVALID", apply_allowed: false };
  }
  const auditConsistency = inspectRootAuditConsistency({ records, configText, metadataText });
  if (auditConsistency.state === "UNVERIFIABLE") {
    return { state: "UNVERIFIABLE", reason: "AUDIT_EVIDENCE_UNAVAILABLE", audit_consistency: auditConsistency, apply_allowed: false };
  }
  const missingObserved = missingIdentityFields(observedIdentity);
  const missingConfirmed = missingIdentityFields(operatorConfirmedIdentity);
  if (missingObserved.length || missingConfirmed.length) {
    return {
      state: "UNVERIFIABLE",
      reason: "STABLE_ROOT_IDENTITY_FIELDS_MISSING",
      missing_observed_fields: missingObserved,
      missing_confirmed_fields: missingConfirmed,
      audit_consistency: auditConsistency,
      apply_allowed: false,
    };
  }
  for (const field of STABLE_IDENTITY_FIELDS) {
    if (observedIdentity[field] !== operatorConfirmedIdentity[field]) {
      return {
        state: "INCONSISTENT",
        reason: "OPERATOR_CONFIRMED_IDENTITY_MISMATCH",
        first_failure: { field, observed: observedIdentity[field], confirmed: operatorConfirmedIdentity[field] },
        audit_consistency: auditConsistency,
        apply_allowed: false,
      };
    }
  }
  if (observedIdentity.root_type !== "repository") {
    return { state: "UNVERIFIABLE", reason: "RECOVERY_REQUIRES_REPOSITORY_ROOT", audit_consistency: auditConsistency, apply_allowed: false };
  }
  if (typeof observedIdentity.filesystem_device !== "string" || !/^[1-9][0-9]*$/u.test(observedIdentity.filesystem_device)) {
    return { state: "UNVERIFIABLE", reason: "OBSERVED_FILESYSTEM_DEVICE_UNAVAILABLE", audit_consistency: auditConsistency, apply_allowed: false };
  }
  if (!/^smb:\/\/[^/@\s?#]+\/[^/\s?#]+$/u.test(observedIdentity.filesystem_mount) ||
      !/^[1-9][0-9]*$/u.test(observedIdentity.filesystem_inode) ||
      !/^[a-f0-9]{64}$/iu.test(observedIdentity.git_dir_digest) ||
      !/^[a-f0-9]{64}$/iu.test(observedIdentity.git_common_dir_digest) ||
      !/^[a-f0-9]{64}$/iu.test(observedIdentity.root_identity_digest) ||
      !operatorConfirmedIdentity.canonical_path.startsWith("/")) {
    return { state: "UNVERIFIABLE", reason: "STABLE_ROOT_IDENTITY_FORMAT_INVALID", audit_consistency: auditConsistency, apply_allowed: false };
  }
  let configuredEntry;
  try { configuredEntry = parseConfig(configText).find(entry => entry.alias === alias); }
  catch { return { state: "UNVERIFIABLE", reason: "ROOT_CONFIG_INVALID", audit_consistency: auditConsistency, apply_allowed: false }; }
  if (!configuredEntry || configuredEntry.path !== operatorConfirmedIdentity.canonical_path) {
    return {
      state: "INCONSISTENT",
      reason: "ROOT_CONFIG_BINDING_MISMATCH",
      first_failure: { alias, configured_path: configuredEntry?.path ?? null, confirmed_canonical_path: operatorConfirmedIdentity.canonical_path },
      audit_consistency: auditConsistency,
      apply_allowed: false,
    };
  }
  const recomputedIdentityDigest = stableRootIdentityDigest(observedIdentity);
  const recomputedConfirmedDigest = stableRootIdentityDigest(operatorConfirmedIdentity);
  if (!recomputedIdentityDigest || observedIdentity.root_identity_digest !== recomputedIdentityDigest ||
      operatorConfirmedIdentity.root_identity_digest !== recomputedConfirmedDigest) {
    return {
      state: "INCONSISTENT",
      reason: "ROOT_IDENTITY_DIGEST_RECOMPUTE_MISMATCH",
      first_failure: {
        observed_expected: recomputedIdentityDigest ?? null,
        observed_actual: observedIdentity.root_identity_digest,
        confirmed_expected: recomputedConfirmedDigest ?? null,
        confirmed_actual: operatorConfirmedIdentity.root_identity_digest,
      },
      audit_consistency: auditConsistency,
      apply_allowed: false,
    };
  }
  if (simulationConfirmation?.kind !== "SIMULATION_FIXTURE" || simulationConfirmation.confirmed !== true) {
    return {
      state: "UNVERIFIABLE",
      reason: "EXPLICIT_IDENTITY_CONFIRMATION_REQUIRED",
      audit_consistency: auditConsistency,
      apply_allowed: false,
    };
  }

  let sidecar;
  try { sidecar = JSON.parse(metadataText); }
  catch { return { state: "UNVERIFIABLE", reason: "SIDECAR_JSON_INVALID", audit_consistency: auditConsistency, apply_allowed: false }; }
  if (!sidecar || typeof sidecar !== "object" || Array.isArray(sidecar) || !Array.isArray(sidecar.targets)) {
    return { state: "UNVERIFIABLE", reason: "SIDECAR_TARGETS_UNAVAILABLE", audit_consistency: auditConsistency, apply_allowed: false };
  }
  const targetIndex = sidecar.targets.findIndex(target => target?.alias === alias);
  if (!alias || targetIndex < 0) {
    return { state: "UNVERIFIABLE", reason: "SIDECAR_ROOT_ALIAS_UNAVAILABLE", audit_consistency: auditConsistency, apply_allowed: false };
  }
  const target = sidecar.targets[targetIndex];
  if (target.status !== "ACTIVE" || target.kind !== "repository" || target.canonical_path !== operatorConfirmedIdentity.canonical_path) {
    return {
      state: "INCONSISTENT",
      reason: "SIDECAR_ROOT_BINDING_MISMATCH",
      first_failure: { alias, status: target.status ?? null, kind: target.kind ?? null, canonical_path: target.canonical_path ?? null },
      audit_consistency: auditConsistency,
      apply_allowed: false,
    };
  }
  if (target.canonical_path_digest !== digest(operatorConfirmedIdentity.canonical_path)) {
    return {
      state: "INCONSISTENT",
      reason: "SIDECAR_CANONICAL_PATH_DIGEST_MISMATCH",
      first_failure: { alias, expected: digest(operatorConfirmedIdentity.canonical_path), actual: target.canonical_path_digest ?? null },
      audit_consistency: auditConsistency,
      apply_allowed: false,
    };
  }
  for (const field of ["filesystem_mount", "filesystem_inode", "remote", "default_branch", "git_dir_digest", "git_common_dir_digest"]) {
    if (target.identity?.[field] !== operatorConfirmedIdentity[field]) {
      return {
        state: "INCONSISTENT",
        reason: "SIDECAR_STABLE_IDENTITY_MISMATCH",
        first_failure: { alias, field, sidecar: target.identity?.[field] ?? null, confirmed: operatorConfirmedIdentity[field] },
        audit_consistency: auditConsistency,
        apply_allowed: false,
      };
    }
  }

  const nextSidecar = structuredClone(sidecar);
  const currentTarget = nextSidecar.targets[targetIndex];
  currentTarget.identity = {
    ...(currentTarget.identity || {}),
    filesystem_device: observedIdentity.filesystem_device,
    filesystem_inode: observedIdentity.filesystem_inode,
    filesystem_mount: observedIdentity.filesystem_mount,
    remote: observedIdentity.remote,
    default_branch: observedIdentity.default_branch,
    git_dir_digest: observedIdentity.git_dir_digest,
    git_common_dir_digest: observedIdentity.git_common_dir_digest,
  };
  const proposedMetadataText = `${JSON.stringify(nextSidecar, null, 2)}\n`;

  const original = {
    config_sha256: digest(configText),
    metadata_sha256: digest(metadataText),
    audit_sha256: digest(auditText),
  };
  const event = {
    action: "ROOT_IDENTITY_RECOVERY_BASELINE",
    alias,
    root_type: "repository",
    root_path_digest: digest(operatorConfirmedIdentity.canonical_path),
    root_identity_digest: operatorConfirmedIdentity.root_identity_digest,
    filesystem_device: observedIdentity.filesystem_device,
    filesystem_inode: observedIdentity.filesystem_inode,
    git_capability: "AVAILABLE",
  };
  return {
    state: "READY_FOR_HUMAN_AUTHORIZATION",
    simulation_only: true,
    apply_allowed: false,
    human_authorization_required: true,
    prior_history_restored: false,
    audit_consistency_before: auditConsistency,
    original,
    operation: {
      action: "APPEND_RECOVERY_BASELINE",
      preserves_existing_audit_bytes: true,
      changes_config: false,
      changes_metadata: true,
      appends_audit: true,
      requires_precommit_identity_recheck: true,
      atomicity: "WRITE_TEMP_THEN_ATOMIC_RENAME_WITH_EXACT_PREIMAGE_BACKUP",
      readback: "VERIFY_CONFIG_METADATA_AND_AUDIT_HASHES_AFTER_APPEND",
      failure_policy: "FAIL_CLOSED_AND_RESTORE_EXACT_PREIMAGE",
    },
    proposed: {
      configText,
      metadataText: proposedMetadataText,
      audit_event: event,
    },
    proof: {
      config_unchanged: digest(configText) === original.config_sha256,
      metadata_preimage_sha256_captured_before_proposed_update: original.metadata_sha256,
      audit_preimage_sha256_captured: original.audit_sha256,
      proposed_action_is_auditable: event.action === "ROOT_IDENTITY_RECOVERY_BASELINE",
      historical_discontinuity_preserved: auditConsistency.state === "INCONSISTENT",
    },
  };
}
