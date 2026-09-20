import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPmReadbackPack,
  classifyPmReadbackMode,
  PM_READBACK_ALGORITHM,
  validatePmReadbackPack,
} from "../src/orchestrator/pmReadbackPack.js";

const now = new Date("2026-09-05T00:00:00.000Z");
const input = {
  observedAt: "2026-09-05T00:00:00.000Z",
  generatedAt: "2026-09-05T00:00:01.000Z",
  repository: {
    rootLabel: "PLANLOOP",
    remote: "https://github.com/SaiHoninbo/PlanLoop.git?secret=removed",
    branch: "main",
    head: "bea69e509fa722b4df737efef6bb3c74855fcab0",
    originAlignment: "EQUAL",
    dirtyDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    changedPaths: ["src/index.ts", "README.md", "src/index.ts", "../escape"],
    completeness: "PARTIAL",
    headStability: "STABLE",
    statusComplete: true,
  },
  mcp: {
    runtimeIdentity: "readonly-filesystem-mcp@0.1.0:127.0.0.1:8787/mcp",
    startIdentity: "readonly-filesystem-mcp/0.1.0",
    descriptorFingerprint: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    humanMetadataFingerprint: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    rootSetDigest: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    classifiedTargetSetDigest: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    activeAliases: ["crm", "planloop", "crm"],
    diagnosisCodes: ["TOOL_SURFACE_READY", "PROJECT_TARGETS_VALID"],
  },
  verification: { tests: 369, failures: 0, note: "safe evidence" },
  sourceEvidence: [
    { path: "README.md", content: "A bounded readback. See /Users/boss/private-not-output." },
    { path: ".env", content: "TOKEN=do-not-export" },
    { path: "/Users/boss/secret.txt", content: "secret" },
  ],
  provenance: {
    source: "LOCAL_ARTIFACT_EVIDENCE",
    rootPathDigest: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    repositoryIdentityDigest: "9999999999999999999999999999999999999999999999999999999999999999",
  },
};

test("PM readback pack is bounded, evidence-only, and deterministic", () => {
  const first = buildPmReadbackPack(input, now);
  const second = buildPmReadbackPack({ ...input, generatedAt: "2026-09-05T00:30:00.000Z" }, now);
  assert.equal(first.algorithm, PM_READBACK_ALGORITHM);
  assert.equal(first.authority, "EVIDENCE_ONLY");
  assert.equal(first.classification, "DEGRADED_EVIDENCE_READBACK");
  assert.equal(first.content_digest, second.content_digest);
  assert.equal(validatePmReadbackPack(first, now).ok, true);
  assert.deepEqual(first.repository.changed_paths, ["README.md", "src/index.ts"]);
  assert.deepEqual(first.mcp.active_aliases, ["crm", "planloop"]);
  assert.equal(first.mcp.runtime_selection.formal.classification, "NOT_PROVEN");
  assert.equal(first.mcp.runtime_selection.legacyDiagnostic.classification, "LEGACY_DIAGNOSTIC");
  assert.equal(first.mcp.runtime_selection.fallbackAllowed, false);
  assert.equal(first.source_readback.length, 1);
  assert.doesNotMatch(JSON.stringify(first), /\/Users\/boss|TOKEN=|do-not-export/);
  assert.match(first.source_readback[0]?.preview ?? "", /PATH_REDACTED/);
});

test("PM readback mode distinguishes full, degraded, and blind states", () => {
  const completeRepository = {
    completeness: "COMPLETE" as const,
    head_stability: "STABLE" as const,
    status_complete: true,
    branch: "main",
    head: "bea69e509fa722b4df737efef6bb3c74855fcab0",
  };
  assert.equal(classifyPmReadbackMode({ directRepositoryRead: true, repository: completeRepository }), "FULL_REPO_READBACK");
  const pack = buildPmReadbackPack(input, now);
  assert.equal(classifyPmReadbackMode({ pack, now }), "DEGRADED_EVIDENCE_READBACK");
  assert.equal(classifyPmReadbackMode({}), "BLIND");
});

test("PM readback keeps formal 8888 authority separate from legacy 8787", () => {
  const pack = buildPmReadbackPack({
    ...input,
    mcp: {
      ...input.mcp,
      runtimeIdentity: "readonly-filesystem-mcp@0.1.0:127.0.0.1:8888/mcp",
      formalRuntime: {
        port: 8888,
        present: true,
        health: "PASS",
        managedRuntime: true,
        pluginAuthMode: "human_bearer",
        oauthIssuer: "https://login.planloop.example",
        managedAuthority: "PROVEN",
        bindingCoherent: true,
      },
      legacyDiagnosticRuntime: { port: 8787, present: false, health: "NOT_PROVEN" },
    },
  }, now);
  assert.equal(pack.mcp.runtime_selection.formal.classification, "FORMAL_DESKTOP_PLUGIN");
  assert.equal(pack.mcp.runtime_selection.legacyDiagnostic.classification, "LEGACY_DIAGNOSTIC");
  assert.equal(pack.mcp.runtime_selection.fallbackAllowed, false);
});

test("PM readback pack rejects tampering and never treats stale evidence as full", () => {
  const stale = buildPmReadbackPack({ ...input, observedAt: "2026-08-01T00:00:00.000Z", directRepositoryRead: true }, now);
  assert.equal(stale.freshness.state, "STALE");
  assert.equal(stale.classification, "DEGRADED_EVIDENCE_READBACK");
  assert.equal(validatePmReadbackPack(stale, now).ok, true);
  assert.equal(validatePmReadbackPack({ ...stale, content_digest: "0".repeat(64) }, now).ok, false);
  const future = buildPmReadbackPack({ ...input, observedAt: "2026-09-06T00:00:00.000Z" }, now);
  assert.equal(future.freshness.state, "NOT_OBSERVABLE");
  assert.equal(validatePmReadbackPack(future, now).ok, true);
});

test("PM readback pack omits local file remotes to prevent absolute-path leakage", () => {
  const pack = buildPmReadbackPack({
    ...input,
    repository: { ...input.repository, remote: "file:///Users/boss/SecretProject" },
  }, now);
  assert.equal(pack.repository.remote, undefined);
  assert.doesNotMatch(JSON.stringify(pack), /file:\/\/\/Users\/boss\/SecretProject/);
});

test("PM readback pack omits sensitive metadata strings", () => {
  const pack = buildPmReadbackPack({
    ...input,
    repository: { ...input.repository, rootLabel: "/tmp/Secret", branch: "Bearer abc" },
    mcp: { ...input.mcp, runtimeIdentity: "C:\\Users\\boss\\secret", startIdentity: "token=abc" },
  }, now);
  const serialized = JSON.stringify(pack);
  assert.equal(pack.repository.root_label, undefined);
  assert.equal(pack.repository.branch, undefined);
  assert.equal(pack.mcp.runtime_identity, undefined);
  assert.equal(pack.mcp.start_identity, undefined);
  assert.doesNotMatch(serialized, /\/tmp\/Secret|C:\\Users\\boss\\secret|Bearer abc|token=abc/);

  const localUriPack = buildPmReadbackPack({
    ...input,
    repository: { ...input.repository, rootLabel: "file:///tmp/Secret" },
    mcp: { ...input.mcp, runtimeIdentity: "/Volumes/SecretRuntime" },
  }, now);
  assert.equal(localUriPack.repository.root_label, undefined);
  assert.equal(localUriPack.mcp.runtime_identity, undefined);
  assert.doesNotMatch(JSON.stringify(localUriPack), /file:\/\/\/tmp\/Secret|\/Volumes\/SecretRuntime/);
});

test("PM readback validator rejects a stale full classification even with a valid digest", () => {
  const full = buildPmReadbackPack({
    ...input,
    directRepositoryRead: true,
    repository: { ...input.repository, completeness: "COMPLETE" },
    observedAt: "2026-09-05T00:00:00.000Z",
  }, now);
  assert.equal(full.classification, "FULL_REPO_READBACK");
  const staleFull = buildPmReadbackPack({
    ...input,
    directRepositoryRead: true,
    repository: { ...input.repository, completeness: "COMPLETE" },
    observedAt: "2026-08-01T00:00:00.000Z",
  }, new Date("2026-08-01T00:00:00.000Z"));
  assert.equal(staleFull.classification, "FULL_REPO_READBACK");
  // The digest is valid as generated, but validation occurs later and must
  // reject the stale FULL label instead of trusting the classification.
  assert.equal(validatePmReadbackPack(staleFull, now).ok, false);
  assert.equal(validatePmReadbackPack(full, now).ok, true);
});

test("PM readback pack carries VCLT as a derived, evidence-only projection", () => {
  const pack = buildPmReadbackPack({
    ...input,
    vclt: {
      goalStartedAt: "2026-09-05T00:00:00.000Z",
      observations: [
        { observationId: "admission-end", idempotencyKey: "admission-end", stage: "ADMISSION_CONTEXT", phase: "END", at: "2026-09-05T00:03:00.000Z", source: "CLOUD_AUDIT_EVENT", provenance: "PROVEN" },
        { observationId: "verifier-start", idempotencyKey: "verifier-start", stage: "INDEPENDENT_VERIFICATION", phase: "START", at: "2026-09-05T00:03:00.000Z", source: "CLOUD_AUDIT_EVENT", provenance: "PROVEN" },
        { observationId: "verifier-end", idempotencyKey: "verifier-end", stage: "INDEPENDENT_VERIFICATION", phase: "END", at: "2026-09-05T00:08:00.000Z", source: "CLOUD_AUDIT_EVENT", provenance: "PROVEN", outcome: "PASS" },
        { observationId: "pm-start", idempotencyKey: "pm-start", stage: "PM_ACCEPTANCE", phase: "START", at: "2026-09-05T00:08:00.000Z", source: "CLOUD_AUDIT_EVENT", provenance: "PROVEN" },
        { observationId: "pm-end", idempotencyKey: "pm-end", stage: "PM_ACCEPTANCE", phase: "END", at: "2026-09-05T00:09:00.000Z", source: "CLOUD_AUDIT_EVENT", provenance: "PROVEN" },
      ],
    },
  }, now);
  assert.equal(pack.vclt?.totalMs, 9 * 60_000);
  assert.equal(pack.vclt?.totalClassification, "DERIVED");
  assert.equal(pack.authority, "EVIDENCE_ONLY");
  assert.equal(validatePmReadbackPack(pack, now).ok, true);
  assert.equal(validatePmReadbackPack({ ...pack, vclt: { ...pack.vclt!, readbackDigest: "0".repeat(64) } }, now).ok, false);
});
