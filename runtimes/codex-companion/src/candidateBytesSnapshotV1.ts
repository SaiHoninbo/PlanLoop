import { constants as fsConstants } from "node:fs";
import { execFile as nodeExecFile } from "node:child_process";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  candidateContentIdentityV1Digest,
  isRelativePathWithinAllowedPath,
} from "@planloop/shared-contracts";
import type { ManagedExecutionRunBinding, ManagedExecutionWriterLeaseScope } from "./managedExecutionWorkspace.js";

const execFile = promisify(nodeExecFile);
const MAX_CANDIDATE_PATHS = 2_048;
const MAX_BINARY_PATCH_BYTES = 32 * 1024 * 1024;
const MAX_CANDIDATE_FILE_BYTES = 32 * 1024 * 1024;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;

export interface CandidateBytesSnapshotFileV1 {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * In-memory candidate bytes captured from one verified managed workspace.
 * This is not a durability claim and must not be written into terminal context.
 */
export interface CandidateBytesSnapshotV1 {
  readonly schemaVersion: 1;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly writerEpoch: number;
  readonly writerFencingToken: number;
  readonly baselineCommit: string;
  readonly changedPaths: readonly string[];
  readonly binaryPatch: Uint8Array;
  readonly files: readonly CandidateBytesSnapshotFileV1[];
  readonly candidateContentDigest: string;
}

export interface CaptureCandidateBytesSnapshotV1Input {
  readonly repositoryPath: string;
  readonly canonicalRepositoryPath: string;
  readonly binding: ManagedExecutionRunBinding & { writerLeaseScope: ManagedExecutionWriterLeaseScope };
  /** Exact changed-path set already validated by the managed workspace lifecycle. */
  readonly changedPaths: readonly string[];
}

function fail(code: string): never {
  throw new Error(`CANDIDATE_BYTES_SNAPSHOT_${code}`);
}

function assertSafeCandidatePath(value: string): void {
  if (typeof value !== "string"
    || value.length === 0
    || value !== value.normalize("NFC")
    || value !== value.trim()
    || Buffer.byteLength(value, "utf8") > 512
    || value.startsWith("/")
    || value.includes("\\")
    || value.includes("\0")
    || value.startsWith('"')
    || value.endsWith('"')
    || value.split("/").some(part => part.length === 0 || part === "." || part === "..")
    || value === ".git"
    || value.startsWith(".git/")) {
    fail("PATH_INVALID");
  }
}

function assertBinding(input: CaptureCandidateBytesSnapshotV1Input): void {
  const { binding } = input;
  const scope = binding.writerLeaseScope;
  const execution = binding.execution;
  if (!binding.engineeringExecutionJobId || !IDENTIFIER.test(binding.engineeringExecutionJobId)) fail("JOB_ID_REQUIRED");
  if (!scope || scope.executionRunId !== execution.executionRunId
    || scope.leaseId !== execution.leaseId
    || scope.repositoryBindingId !== binding.repositoryBindingId
    || scope.expectedHead !== execution.expectedHead) fail("WRITER_LEASE_BINDING_MISMATCH");
  if (!HEAD.test(execution.expectedHead) || input.binding.execution.expectedHead !== scope.expectedHead) fail("BASELINE_COMMIT_INVALID");
  if (!Number.isSafeInteger(execution.epoch) || execution.epoch < 1
    || !Number.isSafeInteger(execution.fencingToken) || execution.fencingToken < 1) fail("FENCING_IDENTITY_INVALID");
  if (!IDENTIFIER.test(execution.executionRunId) || !IDENTIFIER.test(execution.leaseId)) fail("LEASE_IDENTITY_INVALID");
  if (!Array.isArray(scope.allowedRelativePaths) || scope.allowedRelativePaths.length === 0 || scope.allowedRelativePaths.length > MAX_CANDIDATE_PATHS) {
    fail("WRITER_SCOPE_INVALID");
  }
  if (!Array.isArray(input.changedPaths) || input.changedPaths.length === 0 || input.changedPaths.length > MAX_CANDIDATE_PATHS) {
    fail("CHANGED_PATHS_OUT_OF_RANGE");
  }
  if (new Set(input.changedPaths).size !== input.changedPaths.length) fail("CHANGED_PATHS_NOT_UNIQUE");
  for (const path of input.changedPaths) {
    assertSafeCandidatePath(path);
    if (!scope.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed))) fail("PATH_OUTSIDE_WRITER_LEASE");
  }
}

function cleanGitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  return env;
}

function assertWithinRoot(root: string, candidate: string): void {
  const rel = relative(root, candidate);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) fail("PATH_ESCAPE");
}

async function assertDirectoryChain(root: string, directory: string): Promise<void> {
  assertWithinRoot(root, directory);
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) fail("WORKSPACE_ROOT_INVALID");
  const rel = relative(root, directory);
  let current = root;
  for (const segment of rel.split(sep).filter(Boolean)) {
    current = join(current, segment);
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail("SOURCE_SYMLINK_OR_TYPE_INVALID");
  }
}

function isMissingPathError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function throwCandidateReadFailure(error: unknown): never {
  if (error instanceof Error && error.message.startsWith("CANDIDATE_BYTES_SNAPSHOT_")) throw error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ELOOP") throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_SYMLINK_OR_TYPE_INVALID");
  if (code === "ENOENT") throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_CHANGED_DURING_READ");
  throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_READ_FAILED");
}

async function readRegularCandidateFile(
  root: string,
  path: string,
  remainingBytes: number,
  gitVerifiedDeletion: boolean,
): Promise<Uint8Array> {
  assertSafeCandidatePath(path);
  const candidate = resolve(root, ...path.split("/"));
  assertWithinRoot(root, candidate);
  const parent = dirname(candidate);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let pathStat: Awaited<ReturnType<typeof lstat>>;

  // Only an absent path reported as a deletion by Git may be represented by
  // empty bytes. Validate the workspace root separately so a missing or
  // replaced workspace cannot be mistaken for a deleted candidate file.
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) fail("WORKSPACE_ROOT_INVALID");
  try {
    await assertDirectoryChain(root, parent);
    pathStat = await lstat(candidate);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CANDIDATE_BYTES_SNAPSHOT_")) throw error;
    if (isMissingPathError(error)) {
      if (gitVerifiedDeletion) {
        let currentRootStat: Awaited<ReturnType<typeof lstat>>;
        try {
          currentRootStat = await lstat(root);
        } catch {
          throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_READ_FAILED");
        }
        if (currentRootStat.isSymbolicLink() || !currentRootStat.isDirectory()) fail("WORKSPACE_ROOT_INVALID");
        return new Uint8Array(0);
      }
      throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_MISSING");
    }
    throwCandidateReadFailure(error);
  }

  try {
    if (pathStat.isSymbolicLink() || !pathStat.isFile()) fail("SOURCE_SYMLINK_OR_TYPE_INVALID");
    if (pathStat.size > remainingBytes) fail("FILE_BYTES_LIMIT_EXCEEDED");

    handle = await open(candidate, fsConstants.O_RDONLY | NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()
      || before.dev !== BigInt(pathStat.dev)
      || before.ino !== BigInt(pathStat.ino)
      || before.size > BigInt(remainingBytes)) fail("SOURCE_SYMLINK_OR_TYPE_INVALID");

    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, remainingBytes - total + 1));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > remainingBytes) fail("FILE_BYTES_LIMIT_EXCEEDED");
      chunks.push(buffer.subarray(0, bytesRead));
    }
    const bytes = new Uint8Array(Buffer.concat(chunks, total));
    const after = await handle.stat({ bigint: true });
    const currentPathStat = await lstat(candidate);
    if (currentPathStat.isSymbolicLink()
      || !currentPathStat.isFile()
      || after.dev !== before.dev
      || after.ino !== before.ino
      || after.size !== before.size
      || after.mtimeNs !== before.mtimeNs
      || after.ctimeNs !== before.ctimeNs
      || BigInt(bytes.byteLength) !== before.size
      || BigInt(currentPathStat.dev) !== before.dev
      || BigInt(currentPathStat.ino) !== before.ino) fail("SOURCE_CHANGED_DURING_READ");

    const realRoot = await realpath(root);
    const realCandidate = await realpath(candidate);
    assertWithinRoot(realRoot, realCandidate);
    await assertDirectoryChain(root, parent);
    return bytes;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CANDIDATE_BYTES_SNAPSHOT_")) throw error;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ELOOP") throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_SYMLINK_OR_TYPE_INVALID");
    if (code === "ENOENT") throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_CHANGED_DURING_READ");
    throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_READ_FAILED");
  } finally {
    try {
      await handle?.close();
    } catch {
      throw new Error("CANDIDATE_BYTES_SNAPSHOT_SOURCE_CLOSE_FAILED");
    }
  }
}

export function assertCandidateBytesSnapshotV1Integrity(snapshot: CandidateBytesSnapshotV1): void {
  if (!snapshot || snapshot.schemaVersion !== 1) fail("SCHEMA_INVALID");
  const digest = candidateContentIdentityV1Digest({
    baselineCommit: snapshot.baselineCommit,
    binaryPatch: snapshot.binaryPatch,
    files: snapshot.files,
  });
  if (digest !== snapshot.candidateContentDigest) fail("CONTENT_DIGEST_MISMATCH");
}

/** Zeroes raw candidate bytes once their bounded in-memory consumer returns. */
export function clearCandidateBytesSnapshotV1(snapshot: CandidateBytesSnapshotV1): void {
  snapshot.binaryPatch.fill(0);
  for (const file of snapshot.files) file.bytes.fill(0);
}

function parseGitDeletedPaths(stdout: Buffer, changedPaths: readonly string[]): Set<string> {
  if (stdout.byteLength === 0) return new Set();
  if (stdout[stdout.byteLength - 1] !== 0) fail("DELETION_EVIDENCE_INVALID");

  const allowed = new Set(changedPaths);
  const deleted = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = 0;
  while (offset < stdout.byteLength) {
    const end = stdout.indexOf(0, offset);
    if (end < 0 || end === offset) fail("DELETION_EVIDENCE_INVALID");
    let path: string;
    try {
      path = decoder.decode(stdout.subarray(offset, end));
    } catch {
      fail("DELETION_EVIDENCE_INVALID");
    }
    if (!allowed.has(path) || deleted.has(path)) fail("DELETION_EVIDENCE_INVALID");
    deleted.add(path);
    offset = end + 1;
  }
  return deleted;
}

/** Captures exact bytes only after the caller has established terminal lease scope. */
export async function captureCandidateBytesSnapshotV1(
  input: CaptureCandidateBytesSnapshotV1Input,
): Promise<CandidateBytesSnapshotV1> {
  try {
    assertBinding(input);
    const repositoryPath = resolve(input.repositoryPath);
    const canonicalRepositoryPath = resolve(input.canonicalRepositoryPath);
    if (repositoryPath === canonicalRepositoryPath) fail("ISOLATED_WORKSPACE_REQUIRED");

    const env = cleanGitEnvironment();
    const gitBaseArgs = ["-c", "core.fsmonitor=false", "-c", "diff.external=", "-C", repositoryPath];
    const { stdout: commitStdout } = await execFile("git", [
      ...gitBaseArgs,
      "rev-parse",
      "--verify",
      `${input.binding.execution.expectedHead}^{commit}`,
    ], { env, windowsHide: true, encoding: "utf8" });
    if (String(commitStdout).trim().toLowerCase() !== input.binding.execution.expectedHead.toLowerCase()) {
      fail("BASELINE_COMMIT_MISMATCH");
    }

    // Disable rename detection for this evidence-only query. A rename is
    // represented as deletion of its old path plus addition of its new path,
    // which is exactly the old-path fact needed by the snapshot reader.
    const { stdout: deletedPathsStdout } = await execFile("git", [
      ...gitBaseArgs,
      "diff",
      "--no-ext-diff",
      "--no-renames",
      "--name-only",
      "--diff-filter=D",
      "-z",
      input.binding.execution.expectedHead,
      "--",
      ...input.changedPaths,
    ], { env, windowsHide: true, encoding: "buffer", maxBuffer: 2 * 1024 * 1024 });
    const gitVerifiedDeletions = parseGitDeletedPaths(deletedPathsStdout as Buffer, input.changedPaths);

    // This intentionally mirrors FileAcceptedCandidateEscrowStore's Git diff semantics.
    const { stdout: patchStdout } = await execFile("git", [
      ...gitBaseArgs,
      "diff",
      "--binary",
      "--no-ext-diff",
      input.binding.execution.expectedHead,
      "--",
      ...input.changedPaths,
    ], { env, windowsHide: true, encoding: "buffer", maxBuffer: MAX_BINARY_PATCH_BYTES });
    const binaryPatch = new Uint8Array(patchStdout as Buffer);
    if (binaryPatch.byteLength > MAX_BINARY_PATCH_BYTES) fail("PATCH_BYTES_LIMIT_EXCEEDED");

    let totalFileBytes = 0;
    const files: CandidateBytesSnapshotFileV1[] = [];
    for (const path of input.changedPaths) {
      const bytes = await readRegularCandidateFile(
        repositoryPath,
        path,
        MAX_CANDIDATE_FILE_BYTES - totalFileBytes,
        gitVerifiedDeletions.has(path),
      );
      totalFileBytes += bytes.byteLength;
      files.push(Object.freeze({ path, bytes }));
    }

    const immutableFiles = Object.freeze(files);
    const changedPaths = Object.freeze([...input.changedPaths]);
    const frozenPatch = new Uint8Array(binaryPatch);
    const candidateContentDigest = candidateContentIdentityV1Digest({
      baselineCommit: input.binding.execution.expectedHead,
      binaryPatch: frozenPatch,
      files: immutableFiles,
    });
    const snapshot: CandidateBytesSnapshotV1 = Object.freeze({
      schemaVersion: 1,
      jobId: input.binding.engineeringExecutionJobId!,
      executionRunId: input.binding.execution.executionRunId,
      writerLeaseId: input.binding.execution.leaseId,
      writerEpoch: input.binding.execution.epoch,
      writerFencingToken: input.binding.execution.fencingToken,
      baselineCommit: input.binding.execution.expectedHead,
      changedPaths,
      binaryPatch: frozenPatch,
      files: immutableFiles,
      candidateContentDigest,
    });
    assertCandidateBytesSnapshotV1Integrity(snapshot);
    return snapshot;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CANDIDATE_BYTES_SNAPSHOT_")) throw error;
    fail("CAPTURE_FAILED");
  }
}
