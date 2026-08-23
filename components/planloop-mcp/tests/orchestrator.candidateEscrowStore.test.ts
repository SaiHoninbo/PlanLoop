import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { createAcceptedCandidateEscrowBundle, parseGoalLifecycleCloseoutRequest, sha256Hex } from "@planloop/shared-contracts";
import { ACCEPTED_CANDIDATE_ESCROW_ROOT_MARKER, FileAcceptedCandidateEscrowStore } from "../src/orchestrator/candidateEscrowStore.js";
import { CandidateEscrowCloseoutService } from "../src/orchestrator/candidateEscrowCloseoutService.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const execFile = promisify(execFileCallback);

async function withTempDir<T>(run: (directory: string) => Promise<T>): Promise<T> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-candidate-escrow-"));
  try {
    await fs.writeFile(path.join(directory, ACCEPTED_CANDIDATE_ESCROW_ROOT_MARKER), "PLANLOOP_ACCEPTED_CANDIDATE_ESCROW_ROOT_V1\n", { mode: 0o600 });
    return await run(directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function candidate(repositoryRoot: string) {
  const { stdout: baselineCommit } = await execFile("git", ["-C", repositoryRoot, "rev-parse", "HEAD"], { encoding: "utf8" });
  const { stdout: patch } = await execFile("git", ["-C", repositoryRoot, "diff", "--binary", "--no-ext-diff", "HEAD", "--", "src/example.ts"], { encoding: "buffer" });
  const binaryPatch = new Uint8Array(patch as Buffer);
  return createAcceptedCandidateEscrowBundle({
    acceptedDiffSha256: sha256Hex(binaryPatch),
    baselineCommit: String(baselineCommit).trim(),
    changedPaths: ["src/example.ts"],
    binaryPatch,
    files: [{ path: "src/example.ts", bytes: bytes("export const value = 1;\n") }],
    evidence: {
      reviewer: bytes("reviewer evidence"),
      verifier: bytes("verifier evidence"),
      pmAcceptance: bytes("PM acceptance evidence"),
    },
  });
}

async function createBaselineRepository(rootDir: string): Promise<string> {
  const repositoryRoot = path.join(rootDir, "source-repository");
  await fs.mkdir(path.join(repositoryRoot, "src"), { recursive: true });
  await execFile("git", ["-C", repositoryRoot, "init", "-q", "-b", "main"]);
  await execFile("git", ["-C", repositoryRoot, "config", "user.email", "test@example.invalid"]);
  await execFile("git", ["-C", repositoryRoot, "config", "user.name", "PlanLoop Test"]);
  await fs.writeFile(path.join(repositoryRoot, "src/example.ts"), "export const value = 0;\n");
  await execFile("git", ["-C", repositoryRoot, "add", "src/example.ts"]);
  await execFile("git", ["-C", repositoryRoot, "commit", "-q", "-m", "baseline"]);
  await fs.writeFile(path.join(repositoryRoot, "src/example.ts"), "export const value = 1;\n");
  return repositoryRoot;
}

test("FileAcceptedCandidateEscrowStore publishes only after durable seal and rehydrates all evidence", async () => {
  await withTempDir(async rootDir => {
    const store = new FileAcceptedCandidateEscrowStore();
    const repositoryRoot = await createBaselineRepository(rootDir);
    const bundle = await candidate(repositoryRoot);
    assert.equal(bundle.manifest.durableEscrowProven, false);
    const first = await store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle });
    assert.equal(first.created, true);
    const second = await store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle });
    assert.equal(second.created, false);
    assert.equal(second.escrowDigest, first.escrowDigest);
    const recovered = await store.read(rootDir, first.escrowDigest);
    assert.equal(recovered.manifest.durableEscrowProven, true);
    assert.deepEqual([...recovered.binaryPatch], [...bundle.binaryPatch]);
    assert.deepEqual([...recovered.files[0]!.bytes], [...bundle.files[0]!.bytes]);
    assert.deepEqual([...recovered.evidence.reviewer], [...bundle.evidence.reviewer]);
    assert.deepEqual([...recovered.evidence.verifier], [...bundle.evidence.verifier]);
    assert.deepEqual([...recovered.evidence.pmAcceptance], [...bundle.evidence.pmAcceptance]);
  });
});

test("FileAcceptedCandidateEscrowStore fails closed on manifest or source tampering", async () => {
  await withTempDir(async rootDir => {
    const store = new FileAcceptedCandidateEscrowStore();
    const repositoryRoot = await createBaselineRepository(rootDir);
    const result = await store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle: await candidate(repositoryRoot) });
    const manifest = path.join(result.directory, "manifest.json");
    const original = await fs.readFile(manifest, "utf8");
    await fs.writeFile(manifest, original.replace('"durableEscrowProven": true', '"durableEscrowProven": false'));
    await assert.rejects(() => store.read(rootDir, result.escrowDigest), /CANDIDATE_ESCROW_NOT_DURABLY_SEALED|escrowDigest_MISMATCH/);
  });
});

test("FileAcceptedCandidateEscrowStore rejects reads from an unmarked root", async () => {
  await withTempDir(async rootDir => {
    const store = new FileAcceptedCandidateEscrowStore();
    const repositoryRoot = await createBaselineRepository(rootDir);
    const result = await store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle: await candidate(repositoryRoot) });
    await fs.rm(path.join(rootDir, ACCEPTED_CANDIDATE_ESCROW_ROOT_MARKER));
    await assert.rejects(() => store.read(rootDir, result.escrowDigest), /CANDIDATE_ESCROW_ROOT_MARKER_INVALID/);
  });
});

test("lifecycle binding resolves and verifies the persisted escrow instead of accepting caller attestation", async () => {
  await withTempDir(async rootDir => {
    const store = new FileAcceptedCandidateEscrowStore();
    const repositoryRoot = await createBaselineRepository(rootDir);
    const persisted = await store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle: await candidate(repositoryRoot) });
    const recovered = await store.read(rootDir, persisted.escrowDigest);
    const closeout = parseGoalLifecycleCloseoutRequest({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      codexGoalId: "01a022e3-2fe9-79d2-a86e-3d4b624631c1",
      providerGoalId: "provider-goal",
      finalObservedProviderState: "BLOCKED",
      rewritten: false,
      planloopClosed: true,
      closeoutMode: "ADMINISTRATIVE_EXTERNAL_LIFECYCLE_RECOVERY",
      acceptedCandidateDiffSha256: recovered.manifest.acceptedDiffSha256,
      acceptedCandidateEscrowDigest: persisted.escrowDigest,
      candidateIdentityPreserved: true,
      candidateBytesPreserved: "VERIFIED",
      idempotencyKey: "closeout-once",
    });
    const bound = await new CandidateEscrowCloseoutService(store).bind({ escrowRootDir: rootDir, closeout });
    assert.deepEqual(bound, closeout);
  });
});

test("escrow durability rejects baseline drift and source-byte disagreement", async () => {
  await withTempDir(async rootDir => {
    const store = new FileAcceptedCandidateEscrowStore();
    const repositoryRoot = await createBaselineRepository(rootDir);
    const bundle = await candidate(repositoryRoot);
    await fs.writeFile(path.join(repositoryRoot, "src/example.ts"), "export const value = 2;\n");
    await assert.rejects(
      () => store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle }),
      /CANDIDATE_ESCROW_BASELINE_PATCH_MISMATCH/,
    );

    const freshRepositoryRoot = await createBaselineRepository(path.join(rootDir, "fresh"));
    const mutated = await candidate(freshRepositoryRoot);
    mutated.files[0]!.bytes[0] ^= 1;
    await assert.rejects(
      () => store.persist({ rootDir, baselineRepositoryRoot: freshRepositoryRoot, bundle: mutated }),
      /sourceFile_DIGEST_MISMATCH/,
    );
  });
});

test("concurrent persist calls converge on one content-addressed escrow", async () => {
  await withTempDir(async rootDir => {
    const store = new FileAcceptedCandidateEscrowStore();
    const repositoryRoot = await createBaselineRepository(rootDir);
    const bundle = await candidate(repositoryRoot);
    const results = await Promise.all([
      store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle }),
      store.persist({ rootDir, baselineRepositoryRoot: repositoryRoot, bundle }),
    ]);
    assert.equal(results[0]!.escrowDigest, results[1]!.escrowDigest);
    assert.equal(results.filter(result => result.created).length, 1);
    const recovered = await store.read(rootDir, results[0]!.escrowDigest);
    assert.equal(recovered.manifest.durableEscrowProven, true);
  });
});
