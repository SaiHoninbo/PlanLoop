import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  allocateStableAlias,
  discoverProjectTargets,
  loadProjectTargets,
  loadProjectTargetsState,
  MAX_PROJECT_TARGETS_BYTES,
  materializeApprovedTargets,
  canonicalPathDigest,
  aliasesNear,
  projectTargetToRoot,
} from "../src/projectDiscovery.js";

const execFileAsync = promisify(execFile);

function runDiscoveryCli(parent: string, configPath: string, metadataPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), "scripts/discover-mcp-projects.mjs"), parent, configPath, metadataPath], { cwd: process.cwd(), stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error(`discovery cli exited ${code}: ${stderr}`)));
    child.stdin.end("確認匯入\n");
  });
}

test("bounded discovery classifies repositories, evidence and unknown folders", async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-project-discovery-"));
  const repo = path.join(parent, "repo-one");
  const evidence = path.join(parent, "測試報告");
  const unknown = path.join(parent, "codex_2");
  const nestedRepo = path.join(unknown, "nested-repo");
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-discovery-outside-"));
  try {
    await fs.mkdir(repo);
    await fs.mkdir(evidence);
    await fs.mkdir(nestedRepo, { recursive: true });
    await execFileAsync("git", ["init", "-q", repo]);
    await execFileAsync("git", ["-C", repo, "remote", "add", "origin", "https://user:secret@example.invalid/repo.git?token=never"]);
    await fs.symlink(outside, path.join(parent, "escape"));
    const defaultDepth = await discoverProjectTargets(parent);
    assert.equal(defaultDepth.targets.some(target => target.display_name === "nested-repo"), false);
    const result = await discoverProjectTargets(parent, { depth: 2 });
    const byName = new Map(result.targets.map(target => [target.display_name, target]));
    assert.equal(byName.get("repo-one")?.kind, "repository");
    assert.equal(byName.get("測試報告")?.kind, "evidence");
    assert.equal(byName.get("codex_2")?.kind, "excluded");
    assert.equal(byName.get("nested-repo")?.kind, "excluded");
    assert.equal(byName.get("escape")?.reason, "SYMLINK_ESCAPE");
    assert.equal(byName.get("repo-one")?.identity?.remote, "https://example.invalid/repo.git");
    assert.equal(JSON.stringify(result).includes("secret"), false);

    const metadata = path.join(parent, "mcp-project-targets.json");
    const materialized = await materializeApprovedTargets(metadata, result, [byName.get("repo-one")!.canonical_path_digest]);
    assert.equal(materialized.find(target => target.display_name === "repo-one")?.status, "ACTIVE");
    assert.equal(materialized.find(target => target.display_name === "測試報告")?.status, "PENDING");
    assert.equal((await loadProjectTargets(metadata))?.parent_confirmations?.length, 1);
    assert.equal(materialized.find(target => target.display_name === "codex_2")?.status, "REJECTED");
    const evidenceDigest = byName.get("測試報告")!.canonical_path_digest;
    const withEvidence = await materializeApprovedTargets(metadata, result, [
      byName.get("repo-one")!.canonical_path_digest,
      evidenceDigest,
    ]);
    assert.equal(withEvidence.find(target => target.display_name === "測試報告")?.kind, "evidence");
    assert.equal(withEvidence.find(target => target.display_name === "測試報告")?.status, "ACTIVE");
    assert.ok(withEvidence.find(target => target.display_name === "測試報告")?.alias);
    assert.equal((await loadProjectTargets(metadata))?.schemaVersion, 1);
    assert.equal(JSON.stringify(await loadProjectTargets(metadata)).includes("secret"), false);
    t.diagnostic(`targets=${materialized.length}`);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("materialization fences same-path identity replacement and duplicate aliases", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-identity-coherence-"));
  try {
    const repository = path.join(parent, "repo");
    await fs.mkdir(repository);
    const pathDigest = canonicalPathDigest(repository);
    const base = {
      project_identity: `remote:${canonicalPathDigest("https://example.invalid/a.git")}`,
      display_name: "repo", selected_parent: parent, kind: "repository" as const,
      canonical_path: repository, canonical_path_digest: pathDigest, scan_depth: 1,
      scan_status: "SCANNED" as const, classification_basis: "git_top_level" as const,
      identity: { remote: "https://example.invalid/a.git", filesystem_device: "1", filesystem_inode: "1" },
      discovered_at: new Date().toISOString(),
    };
    const metadata = path.join(parent, "targets.json");
    const first = await materializeApprovedTargets(metadata, { parent, depth: 1, targets: [base], warnings: [] }, [pathDigest]);
    assert.equal(first[0]?.status, "ACTIVE");
    assert.ok(first[0]?.alias);
    const replacement = { ...base, project_identity: `remote:${canonicalPathDigest("https://example.invalid/b.git")}`, identity: { ...base.identity, remote: "https://example.invalid/b.git", filesystem_inode: "2" } };
    const second = await materializeApprovedTargets(metadata, { parent, depth: 1, targets: [replacement], warnings: [] }, [pathDigest]);
    assert.equal(second[0]?.status, "PENDING");
    assert.equal(second[0]?.reason, "IDENTITY_CONFLICT");
    assert.equal(second[0]?.alias, undefined);
    const invalidPath = path.join(parent, "duplicate.json");
    const other = path.join(parent, "other");
    const aliasA = { ...base, alias: "repo", status: "ACTIVE" as const };
    const aliasB = { ...base, canonical_path: other, canonical_path_digest: canonicalPathDigest(other), alias: "repo", status: "ACTIVE" as const };
    await fs.writeFile(invalidPath, `${JSON.stringify({ schemaVersion: 1, targets: [aliasA, aliasB] })}\n`);
    assert.equal((await loadProjectTargetsState(invalidPath)).state, "INVALID");
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("discovery persists parent confirmation before evidence children exist", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-parent-confirmation-"));
  try {
    const repo = path.join(parent, "repo");
    const config = path.join(parent, "mcp-roots.conf");
    const metadata = path.join(parent, "mcp-project-targets.json");
    await fs.mkdir(repo);
    await execFileAsync("git", ["init", "-q", repo]);
    await fs.writeFile(config, "# roots\n");
    await runDiscoveryCli(parent, config, metadata);
    const first = await loadProjectTargets(metadata);
    assert.equal(first?.parent_confirmations?.[0]?.generation, 1);
    await fs.mkdir(path.join(parent, "test-report"));
    await runDiscoveryCli(parent, config, metadata);
    const second = await loadProjectTargets(metadata);
    assert.equal(second?.targets.find(target => target.display_name === "test-report")?.status, "PENDING");
    assert.doesNotMatch(await fs.readFile(config, "utf8"), /test-report=/u);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("dangerous discovery boundaries fail closed and aliases hash deterministic collisions", async () => {
  await assert.rejects(() => discoverProjectTargets("/private"), /DISCOVERY_PARENT_DANGEROUS/);
  const one = allocateStableAlias("測試專案", "/tmp/project-one", ["project"]);
  const two = allocateStableAlias("project", "/tmp/project-one", ["project"]);
  assert.match(one, /^[a-z0-9][a-z0-9_-]{0,63}$/);
  assert.match(two, /^[a-z0-9][a-z0-9_-]{0,63}$/);
  assert.notEqual(one, "project");
  assert.equal(aliasesNear("iosandroi_app", "iosandroid_app"), true);
  assert.equal(aliasesNear("iosandroi_app", "completely_different"), false);
});

test("repository discovery exposes bounded module hints without creating targets", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-module-preview-"));
  try {
    const repository = path.join(parent, "crm");
    await fs.mkdir(path.join(repository, "frontend", "src"), { recursive: true });
    await fs.mkdir(path.join(repository, "integrations"), { recursive: true });
    await fs.writeFile(path.join(repository, "frontend", "package.json"), '{"name":"frontend"}\n');
    await execFileAsync("git", ["init", "-q", repository]);
    const result = await discoverProjectTargets(parent);
    assert.equal(result.targets.filter(target => target.kind === "repository").length, 1);
    const hints = result.module_hints ?? [];
    assert.deepEqual(hints.map(hint => hint.relative_path), ["frontend", "integrations"]);
    assert.equal(hints.every(hint => hint.repository_display_name === "crm"), true);
    assert.equal(JSON.stringify(result.targets).includes("module_hint"), false);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("discovery fences duplicate repository identities with transient common-dir and remote signals", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-identity-discovery-"));
  try {
    const one = path.join(parent, "one");
    const two = path.join(parent, "two");
    await fs.mkdir(one);
    await fs.mkdir(two);
    await execFileAsync("git", ["init", "-q", one]);
    await execFileAsync("git", ["init", "-q", two]);
    await execFileAsync("git", ["-C", one, "remote", "add", "origin", "https://example.invalid/logical.git"]);
    await execFileAsync("git", ["-C", two, "remote", "add", "origin", "https://example.invalid/logical.git/"]);
    const discovery = await discoverProjectTargets(parent);
    const repositories = discovery.targets.filter(target => target.kind === "repository");
    assert.equal(repositories.length, 2);
    assert.equal(repositories.filter(target => target.reason === "SAME_LOGICAL_REPO").length, 1);
    assert.equal(discovery.warnings.some(warning => warning.startsWith("SAME_LOGICAL_REPO:")), true);
    assert.equal(JSON.stringify(repositories).includes("gitCommonDir"), false);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("materialization approval does not bypass duplicate repository identity fences", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-identity-materialization-"));
  try {
    const one = path.join(parent, "one");
    const two = path.join(parent, "two");
    await fs.mkdir(one);
    await fs.mkdir(two);
    await execFileAsync("git", ["init", "-q", one]);
    await execFileAsync("git", ["init", "-q", two]);
    await execFileAsync("git", ["-C", one, "remote", "add", "origin", "https://example.invalid/materialize.git"]);
    await execFileAsync("git", ["-C", two, "remote", "add", "origin", "https://example.invalid/materialize.git/"]);
    const discovery = await discoverProjectTargets(parent);
    const repositories = discovery.targets.filter(target => target.kind === "repository");
    assert.equal(repositories.length, 2);
    const materialized = await materializeApprovedTargets(
      path.join(parent, "targets.json"),
      discovery,
      repositories.map(target => target.canonical_path_digest),
    );
    assert.equal(materialized.filter(target => target.kind === "repository" && target.status === "ACTIVE").length, 1);
    assert.equal(materialized.filter(target => target.kind === "repository" && target.status === "PENDING").length, 1);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("non-Git source manifests stay excluded until an explicit EVIDENCE or DIRECTORY choice", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-source-manifest-"));
  try {
    const laravel = path.join(parent, "foodiebro_admin-main");
    const flutter = path.join(parent, "foodiebro_order_do-main");
    const vite = path.join(parent, "foodiebro_order-main");
    const nuxt = path.join(parent, "pos-master");
    const packageOnly = path.join(parent, "package-only");
    const unknown = path.join(parent, "ordinary");
    await fs.mkdir(path.join(laravel, "app"), { recursive: true });
    await fs.writeFile(path.join(laravel, "composer.json"), '{"token":"do-not-export"}\n');
    await fs.writeFile(path.join(laravel, "artisan"), "#!/usr/bin/env php\n");
    await fs.mkdir(path.join(flutter, "lib"), { recursive: true });
    await fs.writeFile(path.join(flutter, "pubspec.yaml"), "name: exported\n");
    await fs.mkdir(path.join(vite, "src"), { recursive: true });
    await fs.writeFile(path.join(vite, "package.json"), '{"name":"vite-app","token":"do-not-export"}\n');
    await fs.writeFile(path.join(vite, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    await fs.mkdir(nuxt, { recursive: true });
    await fs.writeFile(path.join(nuxt, "package.json"), '{"name":"nuxt-app"}\n');
    await fs.writeFile(path.join(nuxt, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    await fs.writeFile(path.join(nuxt, "nuxt.config.ts"), "export default {}\n");
    await fs.mkdir(packageOnly, { recursive: true });
    await fs.writeFile(path.join(packageOnly, "package.json"), '{"name":"not-enough"}\n');
    await fs.mkdir(unknown);

    const result = await discoverProjectTargets(parent);
    const byName = new Map(result.targets.map(target => [target.display_name, target]));
    for (const name of ["foodiebro_admin-main", "foodiebro_order_do-main", "foodiebro_order-main", "pos-master"]) {
      assert.equal(byName.get(name)?.kind, "excluded");
      assert.equal(byName.get(name)?.status, "REJECTED");
      assert.equal(byName.get(name)?.classification_basis, "unknown");
      assert.equal(byName.get(name)?.identity?.remote, undefined);
      assert.equal(byName.get(name)?.identity?.default_branch, undefined);
      assert.match(byName.get(name)?.identity?.filesystem_device ?? "", /^[1-9][0-9]*$/u);
      assert.match(byName.get(name)?.identity?.filesystem_inode ?? "", /^[1-9][0-9]*$/u);
      assert.equal(byName.get(name)?.reason, "NON_GIT_SOURCE_MANIFEST");
    }
    assert.equal(byName.get("package-only")?.kind, "excluded");
    assert.equal(byName.get("ordinary")?.kind, "excluded");
    assert.equal(JSON.stringify(result).includes("do-not-export"), false);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("in-bound duplicate symlink retains one repository target", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-duplicate-symlink-"));
  try {
    const repository = path.join(parent, "repo");
    const alias = path.join(parent, "alias");
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-duplicate-outside-"));
    await fs.mkdir(repository);
    await execFileAsync("git", ["init", "-q", repository]);
    await fs.symlink(repository, alias);
    await fs.symlink(outside, path.join(parent, "escape"));
    const result = await discoverProjectTargets(parent);
    const repositories = result.targets.filter(target => target.kind === "repository");
    assert.equal(repositories.length, 1);
    assert.equal(repositories[0]?.classification_basis, "git_top_level");
    assert.equal(result.targets.find(target => target.display_name === "escape")?.reason, "SYMLINK_ESCAPE");
    await fs.rm(outside, { recursive: true, force: true });
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("project target loader distinguishes absent, valid and invalid sidecars", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-target-state-"));
  try {
    const missing = await loadProjectTargetsState(path.join(parent, "missing.json"));
    assert.equal(missing.state, "ABSENT");
    const malformedPath = path.join(parent, "malformed.json");
    await fs.writeFile(malformedPath, "not-json\n");
    assert.equal((await loadProjectTargetsState(malformedPath)).state, "INVALID");
    await assert.rejects(() => loadProjectTargets(malformedPath), /PROJECT_TARGETS_INVALID/);
    const validPath = path.join(parent, "valid.json");
    await fs.writeFile(validPath, '{"schemaVersion":1,"targets":[]}\n');
    const valid = await loadProjectTargetsState(validPath);
    assert.equal(valid.state, "VALID");
    assert.equal((await loadProjectTargets(validPath))?.targets.length, 0);

    const racePath = path.join(parent, "disappearing.json");
    const originalStat = fs.stat;
    const originalReadFile = fs.readFile;
    let statCompleted = false;
    const fsMock = fs as typeof fs & {
      stat: (...args: any[]) => Promise<any>;
      readFile: (...args: any[]) => Promise<any>;
    };
    await fs.writeFile(racePath, '{"schemaVersion":1,"targets":[]}\n');
    fsMock.stat = async (...args: any[]) => {
      const result = await originalStat(...args);
      if (args[0] === racePath) statCompleted = true;
      return result;
    };
    fsMock.readFile = async (...args: any[]) => {
      if (args[0] === racePath && statCompleted) {
        const error = new Error("simulated sidecar disappearance") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return originalReadFile(...args);
    };
    try {
      assert.equal((await loadProjectTargetsState(racePath)).state, "INVALID");
    } finally {
      fsMock.stat = originalStat;
      fsMock.readFile = originalReadFile;
    }

    const replacementPath = path.join(parent, "replaced.json");
    let replacementStatCalls = 0;
    await fs.writeFile(replacementPath, '{"schemaVersion":1,"targets":[]}\n');
    fsMock.stat = async (...args: any[]) => {
      const result = await originalStat(...args);
      if (args[0] === replacementPath && replacementStatCalls++ === 1) {
        return { ...result, ino: Number(result.ino) + 1 };
      }
      return result;
    };
    try {
      assert.equal((await loadProjectTargetsState(replacementPath)).state, "INVALID");
    } finally {
      fsMock.stat = originalStat;
      fsMock.readFile = originalReadFile;
    }

    const repo = path.join(parent, "repo");
    await fs.mkdir(repo);
    await execFileAsync("git", ["init", "-q", repo]);
    const repoCanonical = await fs.realpath(repo);
    const discovered = await discoverProjectTargets(parent);
    const discoveredTarget = discovered.targets.find(target => target.canonical_path === repoCanonical);
    assert.ok(discoveredTarget);
    const unknownTopLevel = path.join(parent, "unknown-top-level.json");
    await fs.writeFile(unknownTopLevel, `${JSON.stringify({ schemaVersion: 1, targets: [discoveredTarget], unexpected: true })}\n`);
    assert.equal((await loadProjectTargetsState(unknownTopLevel)).state, "INVALID");
    const identityMismatch = path.join(parent, "identity-mismatch.json");
    await fs.writeFile(identityMismatch, `${JSON.stringify({ schemaVersion: 1, targets: [{ ...discoveredTarget, project_identity: `path:${"f".repeat(64)}` }] })}\n`);
    assert.equal((await loadProjectTargetsState(identityMismatch)).state, "INVALID");
    const classificationTamper = path.join(parent, "classification-tamper.json");
    const evidenceTarget = {
      ...discoveredTarget,
      display_name: "測試報告",
      kind: "evidence" as const,
      status: "ACTIVE" as const,
      classification_basis: "evidence_signal" as const,
      alias: "test_report",
      project_identity: `path:${canonicalPathDigest(discoveredTarget.canonical_path)}`,
      identity: undefined,
    };
    const tampered = { ...evidenceTarget, kind: "repository" as const, classification_basis: "explicit_local_root" as const };
    await fs.writeFile(classificationTamper, `${JSON.stringify({ schemaVersion: 1, targets: [tampered] })}\n`);
    assert.equal((await loadProjectTargetsState(classificationTamper)).state, "INVALID");
    const oversized = path.join(parent, "oversized.json");
    await fs.writeFile(oversized, Buffer.alloc(MAX_PROJECT_TARGETS_BYTES + 1, 0x20));
    assert.equal((await loadProjectTargetsState(oversized)).state, "INVALID");
    const invalidMaterialization = path.join(parent, "invalid-materialization.json");
    await fs.writeFile(invalidMaterialization, "not-json\n");
    await assert.rejects(() => materializeApprovedTargets(invalidMaterialization, discovered, []), /PROJECT_TARGETS_INVALID/);
    assert.equal(await fs.readFile(invalidMaterialization, "utf8"), "not-json\n");
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("explicit DIRECTORY targets load as read roots and require explicit local-root identity", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-directory-target-"));
  try {
    const directory = path.join(parent, "engineering-evidence");
    await fs.mkdir(directory);
    const canonical = await fs.realpath(directory);
    const stat = await fs.stat(canonical, { bigint: true });
    const digest = canonicalPathDigest(canonical);
    const target = {
      project_identity: `path:${digest}`,
      display_name: "engineering-evidence",
      selected_parent: parent,
      alias: "engineering_evidence",
      kind: "directory" as const,
      status: "ACTIVE" as const,
      canonical_path: canonical,
      canonical_path_digest: digest,
      scan_depth: 1,
      scan_status: "SCANNED" as const,
      classification_basis: "explicit_local_root" as const,
      identity: { filesystem_device: stat.dev.toString(), filesystem_inode: stat.ino.toString() },
      reason: "EXPLICIT_DIRECTORY_ROOT",
      discovered_at: new Date().toISOString(),
    };
    const metadataPath = path.join(parent, "mcp-project-targets.json");
    await fs.writeFile(metadataPath, `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`);
    assert.equal((await loadProjectTargetsState(metadataPath)).state, "VALID");
    assert.deepEqual(projectTargetToRoot(target), {
      alias: "engineering_evidence",
      path: canonical,
      rootLabel: "ENGINEERING_EVIDENCE",
    });

    const invalidPath = path.join(parent, "invalid-directory-target.json");
    await fs.writeFile(invalidPath, `${JSON.stringify({ schemaVersion: 1, targets: [{ ...target, reason: "EVIDENCE_SIGNAL" }] })}\n`);
    assert.equal((await loadProjectTargetsState(invalidPath)).state, "INVALID");
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("materialization keeps active authority inert when an explicit root changes type", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-root-type-drift-"));
  try {
    const root = path.join(parent, "engineering-root");
    const metadataPath = path.join(parent, "mcp-project-targets.json");
    await fs.mkdir(root);
    const canonical = await fs.realpath(root);
    const initialStat = await fs.stat(canonical, { bigint: true });
    const digest = canonicalPathDigest(canonical);
    const directoryTarget = {
      project_identity: `path:${digest}`,
      display_name: "engineering-root",
      selected_parent: parent,
      alias: "engineering_root",
      kind: "directory" as const,
      status: "ACTIVE" as const,
      canonical_path: canonical,
      canonical_path_digest: digest,
      scan_depth: 1,
      scan_status: "SCANNED" as const,
      classification_basis: "explicit_local_root" as const,
      identity: { filesystem_device: initialStat.dev.toString(), filesystem_inode: initialStat.ino.toString() },
      reason: "EXPLICIT_DIRECTORY_ROOT",
      discovered_at: new Date().toISOString(),
    };
    await fs.writeFile(metadataPath, `${JSON.stringify({ schemaVersion: 1, targets: [directoryTarget] })}\n`);

    await execFileAsync("git", ["init", "-q", canonical]);
    const becameRepository = await discoverProjectTargets(parent, {
      existingRoots: [canonical],
      existingRootKinds: new Map([[canonical, "directory" as const]]),
    });
    const repositoryObservation = becameRepository.targets.find(target => target.canonical_path === canonical);
    assert.equal(repositoryObservation?.kind, "repository");
    const repositoryMaterialized = await materializeApprovedTargets(metadataPath, becameRepository, [digest]);
    const repositoryTarget = repositoryMaterialized.find(target => target.canonical_path === canonical);
    assert.equal(repositoryTarget?.status, "PENDING");
    assert.equal(repositoryTarget?.reason, "ROOT_TYPE_CHANGED");

    await fs.rm(path.join(canonical, ".git"), { recursive: true, force: true });
    const lostRepository = await discoverProjectTargets(parent, {
      existingRoots: [canonical],
      existingRootKinds: new Map([[canonical, "repository" as const]]),
    });
    const lostRepositoryObservation = lostRepository.targets.find(target => target.canonical_path === canonical);
    assert.equal(lostRepositoryObservation?.kind, "excluded");
    const rejectedMaterialized = await materializeApprovedTargets(metadataPath, lostRepository, [digest]);
    const rejectedTarget = rejectedMaterialized.find(target => target.canonical_path === canonical);
    assert.equal(rejectedTarget?.status, "REJECTED");
    assert.equal(rejectedTarget?.reason, "ROOT_TYPE_CHANGED");
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});
