import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  candidateContentIdentityV1Digest,
  computePayloadDigest,
} from "@planloop/shared-contracts";
import {
  CandidateBytesEscrowSinkV1,
  type CandidateBytesSinkReadbackV1Input,
} from "../src/candidateBytesEscrowSinkV1.js";
import type { CandidateBytesSnapshotV1 } from "../src/candidateBytesSnapshotV1.js";

const BASELINE = "a".repeat(40);
const JOB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LEASE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function snapshot(patchByte = 0x50): CandidateBytesSnapshotV1 {
  const binaryPatch = Uint8Array.of(0x50, patchByte, 0x0a);
  const files = [
    { path: "added.txt", bytes: Buffer.from("new\n") },
    { path: "deleted.txt", bytes: new Uint8Array(0) },
    { path: "empty.bin", bytes: new Uint8Array(0) },
    { path: "modified.txt", bytes: Buffer.from("changed\n") },
    { path: "renamed-from.txt", bytes: new Uint8Array(0) },
    { path: "renamed-to.txt", bytes: Buffer.from("renamed\n") },
  ];
  return {
    schemaVersion: 1,
    jobId: JOB,
    executionRunId: RUN,
    writerLeaseId: LEASE,
    writerEpoch: 7,
    writerFencingToken: 11,
    baselineCommit: BASELINE,
    changedPaths: files.map(file => file.path),
    binaryPatch,
    files,
    candidateContentDigest: candidateContentIdentityV1Digest({ baselineCommit: BASELINE, binaryPatch, files }),
  };
}

function readbackInput(value: CandidateBytesSnapshotV1): CandidateBytesSinkReadbackV1Input {
  return {
    jobId: value.jobId,
    executionRunId: value.executionRunId,
    writerLeaseId: value.writerLeaseId,
    writerEpoch: value.writerEpoch,
    writerFencingToken: value.writerFencingToken,
    baselineCommit: value.baselineCommit,
    changedPathsDigest: computePayloadDigest({ changedPaths: [...value.changedPaths].sort() }),
    candidateContentDigest: value.candidateContentDigest,
  };
}

async function makeStore(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "planloop-candidate-sink-v1-"));
  const root = await realpath(temporaryRoot);
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function storedObjectDirectory(root: string, digest: string): Promise<string> {
  const [binding] = await readdir(join(root, digest));
  assert.ok(binding);
  return join(root, digest, binding);
}

test("sink persists exact candidate bytes and a new instance rehydrates the same V1 identity", async () => {
  const store = await makeStore();
  const value = snapshot();
  try {
    const receipt = await new CandidateBytesEscrowSinkV1(store.root).persist(value);
    assert.deepEqual(receipt, {
      schemaVersion: 1,
      candidateContentDigest: value.candidateContentDigest,
      contentAddressedReference: `candidate-content-v1:${value.candidateContentDigest}`,
      storageClass: "LOCAL_PERSISTED",
    });

    const restored = await new CandidateBytesEscrowSinkV1(store.root).read(readbackInput(value));
    assert.equal(restored.candidateContentDigest, value.candidateContentDigest);
    assert.deepEqual([...restored.binaryPatch], [...value.binaryPatch]);
    assert.deepEqual(restored.files.map(file => [file.path, [...file.bytes]]), value.files.map(file => [file.path, [...file.bytes]]));
    assert.deepEqual(restored.changedPaths, value.changedPaths);
    assert.equal(receipt.storageClass, "LOCAL_PERSISTED");
  } finally {
    await store.cleanup();
  }
});

test("sink rejects manifest, patch, and file tampering", async t => {
  for (const target of ["manifest", "patch", "file"] as const) {
    await t.test(target, async () => {
      const store = await makeStore();
      const value = snapshot();
      try {
        await new CandidateBytesEscrowSinkV1(store.root).persist(value);
        const directory = await storedObjectDirectory(store.root, value.candidateContentDigest);
        if (target === "manifest") {
          const path = join(directory, "manifest.json");
          const manifest = JSON.parse(await readFile(path, "utf8")) as { baselineCommit: string };
          manifest.baselineCommit = "f".repeat(40);
          await writeFile(path, JSON.stringify(manifest));
        } else if (target === "patch") {
          const path = join(directory, "binary-patch.bin");
          const bytes = await readFile(path);
          bytes[0] = bytes[0]! ^ 0xff;
          await writeFile(path, bytes);
        } else {
          const path = join(directory, "file-0000.bin");
          const bytes = await readFile(path);
          bytes[0] = bytes[0]! ^ 0xff;
          await writeFile(path, bytes);
        }
        await assert.rejects(() => new CandidateBytesEscrowSinkV1(store.root).read(readbackInput(value)), /CANDIDATE_BYTES_ESCROW_/u);
      } finally {
        await store.cleanup();
      }
    });
  }
});

test("sink rejects every job/run/lease/fencing/baseline/path/digest mismatch", async () => {
  const store = await makeStore();
  const value = snapshot();
  try {
    await new CandidateBytesEscrowSinkV1(store.root).persist(value);
    const base = readbackInput(value);
    const mismatches: CandidateBytesSinkReadbackV1Input[] = [
      { ...base, jobId: "other-job" },
      { ...base, executionRunId: "other-run" },
      { ...base, writerLeaseId: "other-lease" },
      { ...base, writerEpoch: base.writerEpoch + 1 },
      { ...base, writerFencingToken: base.writerFencingToken + 1 },
      { ...base, baselineCommit: "f".repeat(40) },
      { ...base, changedPathsDigest: "f".repeat(64) },
      { ...base, candidateContentDigest: "f".repeat(64) },
    ];
    for (const input of mismatches) {
      await assert.rejects(() => new CandidateBytesEscrowSinkV1(store.root).read(input), /CANDIDATE_BYTES_ESCROW_/u);
    }
  } finally {
    await store.cleanup();
  }
});

test("sink fails closed at pending capacity without overwriting retained candidate bytes", async () => {
  const store = await makeStore();
  try {
    const sink = new CandidateBytesEscrowSinkV1(store.root);
    const values = Array.from({ length: 32 }, (_, index) => snapshot(index + 1));
    for (const value of values) await sink.persist(value);
    const fullCount = (await readdir(store.root)).filter(name => /^[a-f0-9]{64}$/u.test(name)).length;
    assert.equal(fullCount, 32);

    const rejected = snapshot(0xff);
    await assert.rejects(() => sink.persist(rejected), /CANDIDATE_BYTES_ESCROW_PENDING_LIMIT_REACHED/u);
    const restored = await new CandidateBytesEscrowSinkV1(store.root).read(readbackInput(values[0]!));
    assert.equal(restored.candidateContentDigest, values[0]!.candidateContentDigest);
    assert.deepEqual([...restored.binaryPatch], [...values[0]!.binaryPatch]);
  } finally {
    await store.cleanup();
  }
});
