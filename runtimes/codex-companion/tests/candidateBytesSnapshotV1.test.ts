import assert from "node:assert/strict";
import test from "node:test";
import { execFile as nodeExecFile } from "node:child_process";
import { mkdtemp, mkdir, open, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  candidateContentIdentityV1Digest,
  computePayloadDigest,
} from "@planloop/shared-contracts";
import {
  assertCandidateBytesSnapshotV1Integrity,
  captureCandidateBytesSnapshotV1,
  type CandidateBytesSnapshotV1,
} from "../src/candidateBytesSnapshotV1.js";
import {
  GitIsolatedWorkspaceProvider,
  ManagedExecutionWorkspaceLifecycle,
  type IsolatedWorkspaceProvider,
  type ManagedExecutionAuthorityPort,
  type ManagedExecutionRunBinding,
} from "../src/index.js";
import { CandidateBytesEscrowSinkV1 } from "../src/candidateBytesEscrowSinkV1.js";

const execFile = promisify(nodeExecFile);
const JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REPOSITORY_BINDING_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LEASE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RUN_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

async function assertSinkReadback(root: string, snapshot: CandidateBytesSnapshotV1): Promise<void> {
  const storeRoot = join(root, "candidate-bytes-store");
  await mkdir(storeRoot, { mode: 0o700 });
  const canonicalStoreRoot = await realpath(storeRoot);
  const receipt = await new CandidateBytesEscrowSinkV1(canonicalStoreRoot).persist(snapshot);
  assert.equal(receipt.candidateContentDigest, snapshot.candidateContentDigest);
  assert.equal(receipt.storageClass, "LOCAL_PERSISTED");
  const restored = await new CandidateBytesEscrowSinkV1(canonicalStoreRoot).read({
    jobId: snapshot.jobId,
    executionRunId: snapshot.executionRunId,
    writerLeaseId: snapshot.writerLeaseId,
    writerEpoch: snapshot.writerEpoch,
    writerFencingToken: snapshot.writerFencingToken,
    baselineCommit: snapshot.baselineCommit,
    changedPathsDigest: computePayloadDigest({ changedPaths: [...snapshot.changedPaths].sort() }),
    candidateContentDigest: snapshot.candidateContentDigest,
  });
  assert.equal(restored.candidateContentDigest, snapshot.candidateContentDigest);
  assert.deepEqual([...restored.binaryPatch], [...snapshot.binaryPatch]);
  assert.deepEqual(restored.files.map(file => [file.path, [...file.bytes]]), snapshot.files.map(file => [file.path, [...file.bytes]]));
}

async function git(repositoryPath: string, ...args: string[]): Promise<string> {
  const result = await execFile("git", ["-C", repositoryPath, ...args], { encoding: "utf8" });
  return String(result.stdout).trim();
}

async function gitBytes(...args: string[]): Promise<Uint8Array> {
  const result = await execFile("git", args, { encoding: "buffer" });
  return new Uint8Array(result.stdout as Buffer);
}

async function createRepositoryFixture(): Promise<{
  root: string;
  workspace: string;
  baselineCommit: string;
  cleanup: () => Promise<void>;
}> {
  const root = await mkdtemp(join(tmpdir(), "planloop-candidate-snapshot-"));
  const workspace = join(root, "isolated-worktree");
  await mkdir(join(root, "canonical", "src"), { recursive: true });
  const canonical = join(root, "canonical");
  await git(canonical, "init", "-q");
  await git(canonical, "config", "user.name", "Candidate Snapshot Test");
  await git(canonical, "config", "user.email", "candidate-snapshot@example.invalid");
  await writeFile(join(canonical, "src", "feature.txt"), "baseline\n");
  await git(canonical, "add", "src/feature.txt");
  await git(canonical, "commit", "-m", "baseline");
  const baselineCommit = await git(canonical, "rev-parse", "HEAD");
  await git(canonical, "worktree", "add", "--detach", workspace, baselineCommit);
  return {
    root,
    workspace,
    baselineCommit,
    cleanup: async () => rm(root, { recursive: true, force: true }),
  };
}

function binding(baselineCommit: string, overrides: Partial<ManagedExecutionRunBinding> = {}): ManagedExecutionRunBinding {
  return {
    engineeringExecutionJobId: JOB_ID,
    goalVersionId: "goal-version-candidate-v1",
    repositoryBindingId: REPOSITORY_BINDING_ID,
    expectedBranch: "main",
    execution: {
      goalVersionId: "goal-version-candidate-v1",
      repositoryBindingId: REPOSITORY_BINDING_ID,
      executionRunId: RUN_ID,
      expectedHead: baselineCommit,
      leaseId: LEASE_ID,
      epoch: 7,
      fencingToken: 11,
    },
    writerLeaseScope: {
      executionRunId: RUN_ID,
      leaseId: LEASE_ID,
      repositoryBindingId: REPOSITORY_BINDING_ID,
      expectedHead: baselineCommit,
      scopeDigest: "e".repeat(64),
      allowedRelativePaths: ["src", "docs", "empty.bin"],
    },
    ...overrides,
  };
}

function authority(): ManagedExecutionAuthorityPort {
  return {
    async read(execution, workspace, expectedBranch) {
      return {
        binding: {
          goalVersionId: execution.goalVersionId,
          repositoryBindingId: execution.repositoryBindingId,
          canonicalPath: workspace.canonicalPath,
          worktreePath: workspace.path,
          branch: expectedBranch,
          head: execution.expectedHead,
          worktreeIdentity: "PROVEN",
        },
        repository: { head: execution.expectedHead, changedPaths: [] },
        custody: {
          writerAuthority: "ACTIVE",
          lease: {
            status: "ACTIVE",
            leaseId: execution.leaseId,
            epoch: execution.epoch,
            fencingToken: execution.fencingToken,
          },
        },
      };
    },
  };
}

test("snapshot identity binds exact job/run/lease and uses the shared candidate-content contract", async () => {
  const fixture = await createRepositoryFixture();
  try {
    await writeFile(join(fixture.workspace, "src", "feature.txt"), "candidate\n");
    await mkdir(join(fixture.workspace, "docs"));
    await writeFile(join(fixture.workspace, "docs", "多語🙂.md"), Buffer.from([0x00, 0x41, 0xff]));
    await writeFile(join(fixture.workspace, "empty.bin"), Buffer.alloc(0));
    const changedPaths = ["docs/多語🙂.md", "empty.bin", "src/feature.txt"];
    const runBinding = binding(fixture.baselineCommit);
    const snapshot = await captureCandidateBytesSnapshotV1({
      repositoryPath: fixture.workspace,
      canonicalRepositoryPath: join(fixture.root, "canonical"),
      binding: runBinding as ManagedExecutionRunBinding & { writerLeaseScope: NonNullable<ManagedExecutionRunBinding["writerLeaseScope"]> },
      changedPaths,
    });

    assert.deepEqual({
      jobId: snapshot.jobId,
      executionRunId: snapshot.executionRunId,
      writerLeaseId: snapshot.writerLeaseId,
      writerEpoch: snapshot.writerEpoch,
      writerFencingToken: snapshot.writerFencingToken,
      baselineCommit: snapshot.baselineCommit,
      changedPaths: [...snapshot.changedPaths],
    }, {
      jobId: JOB_ID,
      executionRunId: RUN_ID,
      writerLeaseId: LEASE_ID,
      writerEpoch: 7,
      writerFencingToken: 11,
      baselineCommit: fixture.baselineCommit,
      changedPaths,
    });
    assert.deepEqual(snapshot.files.map(file => file.path), changedPaths);
    assert.deepEqual([...snapshot.files[0].bytes], [0x00, 0x41, 0xff]);
    assert.equal(snapshot.files[1].bytes.byteLength, 0);
    assert.equal(Buffer.from(snapshot.files[2].bytes).toString("utf8"), "candidate\n");
    assert.equal(snapshot.binaryPatch.byteLength > 0, true);
    const expectedPatch = await gitBytes(
      "-c", "core.fsmonitor=false",
      "-c", "diff.external=",
      "-C", fixture.workspace,
      "diff", "--binary", "--no-ext-diff", fixture.baselineCommit, "--", ...changedPaths,
    );
    assert.deepEqual([...snapshot.binaryPatch], [...expectedPatch]);
    assert.equal(snapshot.candidateContentDigest, candidateContentIdentityV1Digest({
      baselineCommit: fixture.baselineCommit,
      binaryPatch: snapshot.binaryPatch,
      files: snapshot.files,
    }));
    assertCandidateBytesSnapshotV1Integrity(snapshot);
    assert.equal("durableEscrowProven" in snapshot, false);
    await assertSinkReadback(fixture.root, snapshot);
  } finally {
    await fixture.cleanup();
  }
});

test("snapshot capture represents Git-proven deletion and rename old paths as empty bytes", async () => {
  const deletedFixture = await createRepositoryFixture();
  try {
    const base = {
      repositoryPath: deletedFixture.workspace,
      canonicalRepositoryPath: join(deletedFixture.root, "canonical"),
      binding: binding(deletedFixture.baselineCommit) as ManagedExecutionRunBinding & { writerLeaseScope: NonNullable<ManagedExecutionRunBinding["writerLeaseScope"]> },
    };
    await writeFile(join(deletedFixture.workspace, "src", "feature.txt"), Buffer.alloc(0));
    const zeroByteFile = await captureCandidateBytesSnapshotV1({ ...base, changedPaths: ["src/feature.txt"] });
    assert.deepEqual([...zeroByteFile.files[0].bytes], []);

    await rm(join(deletedFixture.workspace, "src", "feature.txt"));
    const deleted = await captureCandidateBytesSnapshotV1({ ...base, changedPaths: ["src/feature.txt"] });
    assert.deepEqual([...deleted.files[0].bytes], []);
    assert.ok(deleted.binaryPatch.byteLength > 0, "Git deletion patch remains part of the candidate identity");
    assert.notEqual(deleted.candidateContentDigest, zeroByteFile.candidateContentDigest, "Git patch bytes distinguish deletion from an existing zero-byte file");
    assertCandidateBytesSnapshotV1Integrity(deleted);
    await assertSinkReadback(deletedFixture.root, deleted);
  } finally {
    await deletedFixture.cleanup();
  }

  const renamedFixture = await createRepositoryFixture();
  try {
    const base = {
      repositoryPath: renamedFixture.workspace,
      canonicalRepositoryPath: join(renamedFixture.root, "canonical"),
      binding: binding(renamedFixture.baselineCommit) as ManagedExecutionRunBinding & { writerLeaseScope: NonNullable<ManagedExecutionRunBinding["writerLeaseScope"]> },
    };
    await rename(
      join(renamedFixture.workspace, "src", "feature.txt"),
      join(renamedFixture.workspace, "src", "renamed.txt"),
    );
    const renamed = await captureCandidateBytesSnapshotV1({
      ...base,
      changedPaths: ["src/feature.txt", "src/renamed.txt"],
    });
    assert.deepEqual(renamed.files.map(file => [file.path, [...file.bytes]]), [
      ["src/feature.txt", []],
      ["src/renamed.txt", [...Buffer.from("baseline\n")]],
    ]);
    assert.ok(renamed.binaryPatch.byteLength > 0, "Git rename/deletion patch remains part of the candidate identity");
    assertCandidateBytesSnapshotV1Integrity(renamed);
    await assertSinkReadback(renamedFixture.root, renamed);
  } finally {
    await renamedFixture.cleanup();
  }
});

test("snapshot capture rejects unexpected missing, symlinked, escaped, and out-of-scope changed paths", async () => {
  const fixture = await createRepositoryFixture();
  try {
    const base = {
      repositoryPath: fixture.workspace,
      canonicalRepositoryPath: join(fixture.root, "canonical"),
      binding: binding(fixture.baselineCommit) as ManagedExecutionRunBinding & { writerLeaseScope: NonNullable<ManagedExecutionRunBinding["writerLeaseScope"]> },
    };
    await assert.rejects(() => captureCandidateBytesSnapshotV1({ ...base, changedPaths: ["../outside"] }), /CANDIDATE_BYTES_SNAPSHOT_PATH_INVALID/);
    await assert.rejects(() => captureCandidateBytesSnapshotV1({ ...base, changedPaths: ["other/file.txt"] }), /CANDIDATE_BYTES_SNAPSHOT_PATH_OUTSIDE_WRITER_LEASE/);
    await assert.rejects(() => captureCandidateBytesSnapshotV1({ ...base, changedPaths: ["src/deleted.txt"] }), /CANDIDATE_BYTES_SNAPSHOT_SOURCE_MISSING/);
    await assert.rejects(() => captureCandidateBytesSnapshotV1({ ...base, changedPaths: ["src"] }), /CANDIDATE_BYTES_SNAPSHOT_SOURCE_SYMLINK_OR_TYPE_INVALID/);

    const outside = join(fixture.root, "outside.txt");
    await writeFile(outside, "outside\n");
    await symlink(outside, join(fixture.workspace, "src", "linked.txt"));
    await assert.rejects(() => captureCandidateBytesSnapshotV1({ ...base, changedPaths: ["src/linked.txt"] }), /CANDIDATE_BYTES_SNAPSHOT_SOURCE_SYMLINK_OR_TYPE_INVALID/);
  } finally {
    await fixture.cleanup();
  }
});

test("snapshot capture fails closed when candidate bytes change during the read", async () => {
  const fixture = await createRepositoryFixture();
  const candidatePath = join(fixture.workspace, "src", "feature.txt");
  let fileHandle: Awaited<ReturnType<typeof open>> | undefined;
  let writeFailure: unknown;
  let nextByte = 1;
  let mutationTimer: NodeJS.Timeout | undefined;
  try {
    const largeBinaryCandidate = Buffer.alloc(28 * 1024 * 1024);
    largeBinaryCandidate[0] = 0;
    largeBinaryCandidate[largeBinaryCandidate.byteLength - 1] = 0xff;
    await writeFile(candidatePath, largeBinaryCandidate);
    fileHandle = await open(candidatePath, "r+");
    const byte = Buffer.alloc(1);
    mutationTimer = setInterval(() => {
      byte[0] = nextByte;
      nextByte ^= 1;
      void fileHandle?.write(byte, 0, 1, 0).catch(error => { writeFailure = error; });
    }, 1);

    await assert.rejects(() => captureCandidateBytesSnapshotV1({
      repositoryPath: fixture.workspace,
      canonicalRepositoryPath: join(fixture.root, "canonical"),
      binding: binding(fixture.baselineCommit) as ManagedExecutionRunBinding & { writerLeaseScope: NonNullable<ManagedExecutionRunBinding["writerLeaseScope"]> },
      changedPaths: ["src/feature.txt"],
    }), /CANDIDATE_BYTES_SNAPSHOT_SOURCE_CHANGED_DURING_READ/);
    assert.equal(writeFailure, undefined);
  } finally {
    if (mutationTimer) clearInterval(mutationTimer);
    await fileHandle?.close();
    await fixture.cleanup();
  }
});

test("managed lifecycle invokes the snapshot consumer after terminal scope validation and before release callback", async () => {
  const fixture = await createRepositoryFixture();
  try {
    await mkdir(join(fixture.root, "worktrees"));
    const realProvider = new GitIsolatedWorkspaceProvider(join(fixture.root, "canonical"), join(fixture.root, "worktrees"));
    let activePath: string | undefined;
    let disposed = false;
    const provider: IsolatedWorkspaceProvider = {
      async create(head) {
        const workspace = await realProvider.create(head);
        activePath = workspace.path;
        return workspace;
      },
      async readHead(path) { return realProvider.readHead(path); },
      async readChangedPaths(path) { return realProvider.readChangedPaths(path); },
      async readChangedPathSnapshots(path) { return realProvider.readChangedPathSnapshots(path); },
      async dispose(workspace) { disposed = true; await realProvider.dispose(workspace); },
    };
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider, authority: authority() });
    const sequence: string[] = [];
    let snapshotSeen: CandidateBytesSnapshotV1 | undefined;
    let snapshotBytesWereAvailableDuringCallback = false;
    const result = await lifecycle.run(
      binding(fixture.baselineCommit),
      async context => {
        await writeFile(join(context.repositoryPath, "src", "feature.txt"), "candidate\n");
        return "terminal";
      },
      () => { sequence.push("verified-terminal-callback"); },
      snapshot => {
        sequence.push("candidate-snapshot");
        snapshotSeen = snapshot;
        snapshotBytesWereAvailableDuringCallback = snapshot.binaryPatch.byteLength > 0
          && Buffer.from(snapshot.files[0].bytes).equals(Buffer.from("candidate\n"));
        assert.equal(lifecycle.activeWorkspace?.path, activePath);
      },
    );

    assert.equal(result, "terminal");
    assert.deepEqual(sequence, ["candidate-snapshot", "verified-terminal-callback"]);
    assert.equal(snapshotBytesWereAvailableDuringCallback, true);
    assert.equal(snapshotSeen?.jobId, JOB_ID);
    assert.equal(snapshotSeen?.changedPaths[0], "src/feature.txt");
    assert.ok(snapshotSeen?.binaryPatch.every(byte => byte === 0), "raw patch bytes are cleared after the bounded consumer returns");
    assert.ok(snapshotSeen?.files.every(file => file.bytes.every(byte => byte === 0)), "raw file bytes are cleared after the bounded consumer returns");
    assert.equal(disposed, false, "a dirty candidate workspace must remain available for explicit custody handoff");
  } finally {
    await fixture.cleanup();
  }
});

test("snapshot requested without an authoritative job ID fails closed before terminal release", async () => {
  const fixture = await createRepositoryFixture();
  try {
    await mkdir(join(fixture.root, "worktrees"));
    const realProvider = new GitIsolatedWorkspaceProvider(join(fixture.root, "canonical"), join(fixture.root, "worktrees"));
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: realProvider, authority: authority() });
    let releaseCallbackCalled = false;
    await assert.rejects(() => lifecycle.run(
      binding(fixture.baselineCommit, {
        engineeringExecutionJobId: undefined,
        // This lifecycle observes a named Goal branch before snapshot capture.
        // Use the production V2 workspace shape so the test reaches the
        // missing-job admission it is intended to verify.
        expectedBranch: "planloop/candidate-snapshot-missing-job",
        branchRef: "planloop/candidate-snapshot-missing-job",
      }),
      async context => {
        await writeFile(join(context.repositoryPath, "src", "feature.txt"), "candidate\n");
      },
      () => { releaseCallbackCalled = true; },
      () => undefined,
    ), /CANDIDATE_BYTES_SNAPSHOT_JOB_ID_REQUIRED/);
    assert.equal(releaseCallbackCalled, false);
    assert.ok(lifecycle.activeWorkspace === undefined);
  } finally {
    await fixture.cleanup();
  }
});
