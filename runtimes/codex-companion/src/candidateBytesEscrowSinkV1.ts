import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open, lstat, mkdir, mkdtemp, realpath, rename, rm, readdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  assertCandidateBytesSnapshotV1Integrity,
  type CandidateBytesSnapshotV1,
} from "./candidateBytesSnapshotV1.js";
import { computePayloadDigest } from "@planloop/shared-contracts";

const DIGEST = /^[a-f0-9]{64}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const MAX_FILES = 2_048;
const MAX_PATCH_BYTES = 32 * 1024 * 1024;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_PENDING_SNAPSHOTS = 32;
const NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;

export interface CandidateBytesSinkReceiptV1 {
  readonly schemaVersion: 1;
  readonly candidateContentDigest: string;
  readonly contentAddressedReference: string;
  readonly storageClass: "LOCAL_PERSISTED";
}

export interface CandidateBytesSinkReadbackV1Input {
  readonly jobId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly writerEpoch: number;
  readonly writerFencingToken: number;
  readonly baselineCommit: string;
  readonly changedPathsDigest: string;
  readonly candidateContentDigest: string;
}

interface CandidateBytesSinkManifestV1 {
  readonly schemaVersion: 1;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly writerEpoch: number;
  readonly writerFencingToken: number;
  readonly baselineCommit: string;
  readonly candidateContentDigest: string;
  readonly binaryPatchByteLength: number;
  readonly files: readonly { readonly path: string; readonly byteLength: number; readonly storageName: string }[];
}

function fail(code: string): never {
  throw new Error(`CANDIDATE_BYTES_ESCROW_${code}`);
}

function bindingKey(snapshot: Pick<CandidateBytesSnapshotV1,
  "jobId" | "executionRunId" | "writerLeaseId" | "writerEpoch" | "writerFencingToken">): string {
  return createHash("sha256").update(JSON.stringify([
    snapshot.jobId.toLowerCase(),
    snapshot.executionRunId.toLowerCase(),
    snapshot.writerLeaseId,
    snapshot.writerEpoch,
    snapshot.writerFencingToken,
  ]), "utf8").digest("hex");
}

function assertSnapshot(snapshot: CandidateBytesSnapshotV1): void {
  if (!snapshot || snapshot.schemaVersion !== 1
    || !IDENTIFIER.test(snapshot.jobId)
    || !IDENTIFIER.test(snapshot.executionRunId)
    || !IDENTIFIER.test(snapshot.writerLeaseId)
    || !Number.isSafeInteger(snapshot.writerEpoch) || snapshot.writerEpoch < 1
    || !Number.isSafeInteger(snapshot.writerFencingToken) || snapshot.writerFencingToken < 1
    || !DIGEST.test(snapshot.candidateContentDigest)
    || snapshot.binaryPatch.byteLength === 0
    || snapshot.binaryPatch.byteLength > MAX_PATCH_BYTES
    || snapshot.files.length === 0
    || snapshot.files.length > MAX_FILES) {
    fail("SNAPSHOT_INVALID");
  }
  if (snapshot.changedPaths.length !== snapshot.files.length) fail("SNAPSHOT_INVALID");
  const seenPaths = new Set<string>();
  let totalFileBytes = 0;
  for (let index = 0; index < snapshot.files.length; index += 1) {
    const file = snapshot.files[index];
    if (!file || typeof file.path !== "string" || file.path.length === 0
      || snapshot.changedPaths[index] !== file.path
      || file.bytes.byteLength > MAX_FILE_BYTES - totalFileBytes) fail("SNAPSHOT_INVALID");
    assertSafePath(file.path);
    if (seenPaths.has(file.path)) fail("SNAPSHOT_INVALID");
    seenPaths.add(file.path);
    totalFileBytes += file.bytes.byteLength;
  }
  try {
    assertCandidateBytesSnapshotV1Integrity(snapshot);
  } catch {
    fail("CONTENT_IDENTITY_INVALID");
  }
}

function assertSafePath(path: string): void {
  if (path.length === 0 || path !== path.normalize("NFC") || path !== path.trim()
    || Buffer.byteLength(path, "utf8") > 512 || path.startsWith("/") || path.includes("\\")
    || path.includes("\0") || path === ".git" || path.startsWith(".git/")
    || path.split("/").some(part => part.length === 0 || part === "." || part === "..")) fail("MANIFEST_INVALID");
}

async function assertPrivateDirectory(path: string): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    fail("ROOT_UNAVAILABLE");
  }
  if (info.isSymbolicLink() || !info.isDirectory()
    || info.uid !== process.getuid?.()
    || (info.mode & 0o077) !== 0) fail("ROOT_INSECURE");
  let canonical: string;
  try {
    canonical = await realpath(path);
  } catch {
    fail("ROOT_UNAVAILABLE");
  }
  if (canonical !== path) fail("ROOT_INSECURE");
}

async function writePrivateFile(path: string, bytes: Uint8Array): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
  } catch {
    fail("WRITE_FAILED");
  } finally {
    try {
      await handle?.close();
    } catch {
      fail("WRITE_FAILED");
    }
  }
}

async function syncDirectory(path: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0));
    await handle.sync();
  } catch {
    fail("COMMIT_SYNC_FAILED");
  } finally {
    try {
      await handle?.close();
    } catch {
      fail("COMMIT_SYNC_FAILED");
    }
  }
}

/**
 * Desktop-owned local snapshot sink. The candidate-content digest remains the
 * only byte identity; this store adds a job/run/lease-bound locator and makes
 * no claim of external durability.
 */
export class CandidateBytesEscrowSinkV1 {
  private readonly root: string;

  constructor(rootPath: string) {
    if (typeof rootPath !== "string" || !isAbsolute(rootPath) || rootPath.includes("\0")) {
      fail("ROOT_INVALID");
    }
    this.root = resolve(rootPath);
    if (this.root !== rootPath) fail("ROOT_INVALID");
  }

  async persist(snapshot: CandidateBytesSnapshotV1): Promise<CandidateBytesSinkReceiptV1> {
    assertSnapshot(snapshot);
    await assertPrivateDirectory(this.root);

    const digestDirectory = join(this.root, snapshot.candidateContentDigest);
    try {
      await mkdir(digestDirectory, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") fail("STORE_UNAVAILABLE");
    }
    await assertPrivateDirectory(digestDirectory);

    const bindingDirectoryName = bindingKey(snapshot);
    const destination = join(digestDirectory, bindingDirectoryName);
    try {
      await lstat(destination);
      await this.assertExisting(snapshot, destination);
      return this.receipt(snapshot.candidateContentDigest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (await this.pendingSnapshotCount() >= MAX_PENDING_SNAPSHOTS) fail("PENDING_LIMIT_REACHED");

    const staging = await mkdtemp(join(digestDirectory, ".candidate-bytes-v1-"));
    try {
      const files: CandidateBytesSinkManifestV1["files"][number][] = [];
      await writePrivateFile(join(staging, "binary-patch.bin"), snapshot.binaryPatch);
      for (let index = 0; index < snapshot.files.length; index += 1) {
        const file = snapshot.files[index]!;
        const storageName = `file-${String(index).padStart(4, "0")}.bin`;
        await writePrivateFile(join(staging, storageName), file.bytes);
        files.push({ path: file.path, byteLength: file.bytes.byteLength, storageName });
      }
      const manifest: CandidateBytesSinkManifestV1 = {
        schemaVersion: 1,
        jobId: snapshot.jobId.toLowerCase(),
        executionRunId: snapshot.executionRunId.toLowerCase(),
        writerLeaseId: snapshot.writerLeaseId,
        writerEpoch: snapshot.writerEpoch,
        writerFencingToken: snapshot.writerFencingToken,
        baselineCommit: snapshot.baselineCommit,
        candidateContentDigest: snapshot.candidateContentDigest,
        binaryPatchByteLength: snapshot.binaryPatch.byteLength,
        files,
      };
      const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
      if (manifestBytes.byteLength > MAX_MANIFEST_BYTES) fail("MANIFEST_LIMIT_EXCEEDED");
      await writePrivateFile(join(staging, "manifest.json"), manifestBytes);
      await syncDirectory(staging);
      try {
        await rename(staging, destination);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "ENOTEMPTY") fail("COMMIT_FAILED");
        await this.assertExisting(snapshot, destination);
        await rm(staging, { recursive: true, force: true });
      }
      await syncDirectory(digestDirectory);
      await syncDirectory(this.root);
      await this.assertExisting(snapshot, destination);
      return this.receipt(snapshot.candidateContentDigest);
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof Error && error.message.startsWith("CANDIDATE_BYTES_ESCROW_")) throw error;
      fail("PERSIST_FAILED");
    }
  }

  /** Rehydrates one exact retained context for a later acceptance consumer. */
  async read(input: CandidateBytesSinkReadbackV1Input): Promise<CandidateBytesSnapshotV1> {
    if (!input || !IDENTIFIER.test(input.jobId) || !IDENTIFIER.test(input.executionRunId)
      || !IDENTIFIER.test(input.writerLeaseId)
      || !Number.isSafeInteger(input.writerEpoch) || input.writerEpoch < 1
      || !Number.isSafeInteger(input.writerFencingToken) || input.writerFencingToken < 1
      || !HEAD.test(input.baselineCommit)
      || !DIGEST.test(input.changedPathsDigest)
      || !DIGEST.test(input.candidateContentDigest)) fail("READBACK_BINDING_INVALID");
    await assertPrivateDirectory(this.root);
    const digestDirectory = join(this.root, input.candidateContentDigest);
    await assertPrivateDirectory(digestDirectory);
    const expectedBinding = {
      jobId: input.jobId,
      executionRunId: input.executionRunId,
      writerLeaseId: input.writerLeaseId,
      writerEpoch: input.writerEpoch,
      writerFencingToken: input.writerFencingToken,
    };
    const directory = join(digestDirectory, bindingKey(expectedBinding));
    await assertPrivateDirectory(directory);
    let binaryPatch: Uint8Array | undefined;
    const files: CandidateBytesSnapshotV1["files"][number][] = [];
    try {
      const manifestBytes = await this.readPrivateFile(join(directory, "manifest.json"), MAX_MANIFEST_BYTES);
      let manifest: CandidateBytesSinkManifestV1;
      try {
        manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as CandidateBytesSinkManifestV1;
      } catch {
        fail("MANIFEST_INVALID");
      }
      const manifestKeys = ["schemaVersion", "jobId", "executionRunId", "writerLeaseId", "writerEpoch",
        "writerFencingToken", "baselineCommit", "candidateContentDigest", "binaryPatchByteLength", "files"];
      if (!manifest || typeof manifest !== "object"
        || Object.keys(manifest).sort().join("\0") !== [...manifestKeys].sort().join("\0")
        || manifest.schemaVersion !== 1
        || typeof manifest.jobId !== "string" || manifest.jobId.toLowerCase() !== input.jobId.toLowerCase()
        || typeof manifest.executionRunId !== "string" || manifest.executionRunId.toLowerCase() !== input.executionRunId.toLowerCase()
        || manifest.writerLeaseId !== input.writerLeaseId
        || manifest.writerEpoch !== input.writerEpoch
        || manifest.writerFencingToken !== input.writerFencingToken
        || typeof manifest.baselineCommit !== "string" || !HEAD.test(manifest.baselineCommit)
        || manifest.baselineCommit.toLowerCase() !== input.baselineCommit.toLowerCase()
        || manifest.candidateContentDigest !== input.candidateContentDigest
        || !Number.isSafeInteger(manifest.binaryPatchByteLength)
        || manifest.binaryPatchByteLength < 1 || manifest.binaryPatchByteLength > MAX_PATCH_BYTES
        || !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > MAX_FILES) {
        fail("MANIFEST_BINDING_MISMATCH");
      }

      binaryPatch = await this.readPrivateFile(join(directory, "binary-patch.bin"), MAX_PATCH_BYTES);
      if (binaryPatch.byteLength !== manifest.binaryPatchByteLength) fail("MANIFEST_INVALID");
      let totalFileBytes = 0;
      for (let index = 0; index < manifest.files.length; index += 1) {
        const file = manifest.files[index];
        const expectedStorageName = `file-${String(index).padStart(4, "0")}.bin`;
        if (!file || typeof file !== "object"
          || Object.keys(file).sort().join("\0") !== ["path", "byteLength", "storageName"].sort().join("\0")
          || typeof file.path !== "string"
          || !Number.isSafeInteger(file.byteLength) || file.byteLength < 0
          || file.storageName !== expectedStorageName) fail("MANIFEST_INVALID");
        assertSafePath(file.path);
        if (files.some(existing => existing.path === file.path)) fail("MANIFEST_INVALID");
        if (file.byteLength > MAX_FILE_BYTES - totalFileBytes) fail("FILE_BYTES_LIMIT_EXCEEDED");
        const bytes = await this.readPrivateFile(join(directory, expectedStorageName), MAX_FILE_BYTES);
        if (bytes.byteLength !== file.byteLength) fail("MANIFEST_INVALID");
        totalFileBytes += bytes.byteLength;
        files.push(Object.freeze({ path: file.path, bytes }));
      }
      const changedPaths = Object.freeze(files.map(file => file.path));
      if (computePayloadDigest({ changedPaths: [...changedPaths].sort() }) !== input.changedPathsDigest) {
        fail("CHANGED_PATHS_MISMATCH");
      }
      const snapshot: CandidateBytesSnapshotV1 = Object.freeze({
        schemaVersion: 1,
        jobId: input.jobId,
        executionRunId: input.executionRunId,
        writerLeaseId: input.writerLeaseId,
        writerEpoch: input.writerEpoch,
        writerFencingToken: input.writerFencingToken,
        baselineCommit: manifest.baselineCommit,
        changedPaths,
        binaryPatch,
        files: Object.freeze(files),
        candidateContentDigest: input.candidateContentDigest,
      });
      assertCandidateBytesSnapshotV1Integrity(snapshot);
      return snapshot;
    } catch (error) {
      binaryPatch?.fill(0);
      for (const file of files) file.bytes.fill(0);
      if (error instanceof Error && error.message.startsWith("CANDIDATE_BYTES_ESCROW_")) throw error;
      fail("CONTENT_IDENTITY_MISMATCH");
    }
  }

  /** Inspect retained candidate identities for one Run without loading source bytes. */
  async hasRetainedCandidateForRun(jobId: string, executionRunId: string): Promise<boolean> {
    await assertPrivateDirectory(this.root);
    let entryCount = 0;
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!DIGEST.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) fail("DIRECTORY_INVALID");
      const digestDirectory = join(this.root, entry.name);
      await assertPrivateDirectory(digestDirectory);
      for (const binding of await readdir(digestDirectory, { withFileTypes: true })) {
        // An unfinished staging directory leaves the inventory incomplete.
        if (!DIGEST.test(binding.name) || !binding.isDirectory() || binding.isSymbolicLink()
          || ++entryCount > MAX_PENDING_SNAPSHOTS) fail("INVENTORY_UNPROVEN");
        const directory = join(digestDirectory, binding.name);
        await assertPrivateDirectory(directory);
        const manifest: CandidateBytesSinkManifestV1 = JSON.parse(
          Buffer.from(await this.readPrivateFile(join(directory, "manifest.json"), MAX_MANIFEST_BYTES)).toString("utf8"),
        );
        if (!manifest || manifest.schemaVersion !== 1
          || typeof manifest.jobId !== "string" || !IDENTIFIER.test(manifest.jobId)
          || typeof manifest.executionRunId !== "string" || !IDENTIFIER.test(manifest.executionRunId)
          || typeof manifest.writerLeaseId !== "string" || !IDENTIFIER.test(manifest.writerLeaseId)
          || !Number.isSafeInteger(manifest.writerEpoch) || manifest.writerEpoch < 1
          || !Number.isSafeInteger(manifest.writerFencingToken) || manifest.writerFencingToken < 1
          || manifest.candidateContentDigest !== entry.name || bindingKey(manifest) !== binding.name) {
          fail("MANIFEST_INVALID");
        }
        if (manifest.executionRunId.toLowerCase() === executionRunId.toLowerCase()
          || manifest.jobId.toLowerCase() === jobId.toLowerCase()) return true;
      }
    }
    return false;
  }

  private async assertExisting(snapshot: CandidateBytesSnapshotV1, directory: string): Promise<void> {
    await assertPrivateDirectory(directory);
    const manifestPath = join(directory, "manifest.json");
    let manifestStat;
    try {
      manifestStat = await lstat(manifestPath);
    } catch {
      fail("EXISTING_OBJECT_INVALID");
    }
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()
      || manifestStat.uid !== process.getuid?.()
      || (manifestStat.mode & 0o077) !== 0
      || manifestStat.size > MAX_MANIFEST_BYTES) fail("EXISTING_OBJECT_INVALID");
    let manifest: CandidateBytesSinkManifestV1;
    try {
      const file = await open(manifestPath, fsConstants.O_RDONLY | NOFOLLOW);
      try {
        const data = await file.readFile();
        manifest = JSON.parse(data.toString("utf8")) as CandidateBytesSinkManifestV1;
      } finally {
        await file.close();
      }
    } catch {
      fail("EXISTING_OBJECT_INVALID");
    }
    if (manifest.schemaVersion !== 1
      || typeof manifest.jobId !== "string" || manifest.jobId.toLowerCase() !== snapshot.jobId.toLowerCase()
      || typeof manifest.executionRunId !== "string" || manifest.executionRunId.toLowerCase() !== snapshot.executionRunId.toLowerCase()
      || manifest.writerLeaseId !== snapshot.writerLeaseId
      || manifest.writerEpoch !== snapshot.writerEpoch
      || manifest.writerFencingToken !== snapshot.writerFencingToken
      || manifest.baselineCommit !== snapshot.baselineCommit
      || manifest.candidateContentDigest !== snapshot.candidateContentDigest
      || manifest.binaryPatchByteLength !== snapshot.binaryPatch.byteLength
      || !Array.isArray(manifest.files)
      || manifest.files.length !== snapshot.files.length) fail("BINDING_CONFLICT");
    for (let index = 0; index < snapshot.files.length; index += 1) {
      const stored = manifest.files[index];
      const current = snapshot.files[index]!;
      if (!stored || stored.path !== current.path
        || stored.byteLength !== current.bytes.byteLength
        || stored.storageName !== `file-${String(index).padStart(4, "0")}.bin`) fail("BINDING_CONFLICT");
    }
    // Reusing an existing locator requires byte-for-byte equality, not digest
    // equality alone; it also detects local tampering or a conflicting writer.
    const patch = await this.readPrivateFile(join(directory, "binary-patch.bin"), MAX_PATCH_BYTES);
    const patchMatches = Buffer.from(patch).equals(Buffer.from(snapshot.binaryPatch));
    patch.fill(0);
    if (!patchMatches) fail("CONTENT_CONFLICT");
    for (let index = 0; index < snapshot.files.length; index += 1) {
      const stored = manifest.files[index]!;
      const bytes = await this.readPrivateFile(join(directory, stored.storageName), MAX_FILE_BYTES);
      const fileMatches = Buffer.from(bytes).equals(Buffer.from(snapshot.files[index]!.bytes));
      bytes.fill(0);
      if (!fileMatches) fail("CONTENT_CONFLICT");
    }
  }

  private async pendingSnapshotCount(): Promise<number> {
    let digestEntries;
    try {
      digestEntries = await readdir(this.root, { withFileTypes: true });
    } catch {
      fail("ROOT_UNAVAILABLE");
    }
    let count = 0;
    for (const digestEntry of digestEntries) {
      if (!DIGEST.test(digestEntry.name)) continue;
      if (digestEntry.isSymbolicLink() || !digestEntry.isDirectory()) fail("STORE_INSECURE");
      const digestPath = join(this.root, digestEntry.name);
      await assertPrivateDirectory(digestPath);
      let bindingEntries;
      try {
        bindingEntries = await readdir(digestPath, { withFileTypes: true });
      } catch {
        fail("STORE_UNAVAILABLE");
      }
      for (const bindingEntry of bindingEntries) {
        if (!DIGEST.test(bindingEntry.name)) continue;
        if (bindingEntry.isSymbolicLink() || !bindingEntry.isDirectory()) fail("STORE_INSECURE");
        await assertPrivateDirectory(join(digestPath, bindingEntry.name));
        count += 1;
        if (count >= MAX_PENDING_SNAPSHOTS) return count;
      }
    }
    return count;
  }

  private async readPrivateFile(path: string, maxBytes: number): Promise<Uint8Array> {
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    let bytes: Uint8Array | undefined;
    try {
      const beforePath = await lstat(path);
      if (beforePath.isSymbolicLink() || !beforePath.isFile()
        || beforePath.uid !== process.getuid?.()
        || (beforePath.mode & 0o077) !== 0
        || beforePath.size > maxBytes) fail("EXISTING_OBJECT_INVALID");
      handle = await open(path, fsConstants.O_RDONLY | NOFOLLOW);
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.size > BigInt(maxBytes)
        || before.dev !== BigInt(beforePath.dev) || before.ino !== BigInt(beforePath.ino)) fail("EXISTING_OBJECT_INVALID");
      bytes = new Uint8Array(await handle.readFile());
      const after = await handle.stat({ bigint: true });
      const afterPath = await lstat(path);
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs
        || after.dev !== before.dev || after.ino !== before.ino
        || afterPath.isSymbolicLink() || !afterPath.isFile()
        || BigInt(afterPath.dev) !== before.dev || BigInt(afterPath.ino) !== before.ino
        || BigInt(bytes.byteLength) !== before.size) fail("EXISTING_OBJECT_CHANGED");
      await handle.close();
      handle = undefined;
      return bytes;
    } catch (error) {
      bytes?.fill(0);
      if (error instanceof Error && error.message.startsWith("CANDIDATE_BYTES_ESCROW_")) throw error;
      return fail("EXISTING_OBJECT_INVALID");
    } finally {
      try {
        await handle?.close();
      } catch {
        fail("EXISTING_OBJECT_INVALID");
      }
    }
  }

  private receipt(digest: string): CandidateBytesSinkReceiptV1 {
    return Object.freeze({
      schemaVersion: 1,
      candidateContentDigest: digest,
      contentAddressedReference: `candidate-content-v1:${digest}`,
      storageClass: "LOCAL_PERSISTED",
    });
  }
}
