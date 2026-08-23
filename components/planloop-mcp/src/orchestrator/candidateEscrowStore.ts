import { constants as fsConstants } from "node:fs";
import { promisify } from "node:util";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  acceptedCandidateEscrowDigest,
  sha256Hex,
  parseAcceptedCandidateEscrowManifest,
  type AcceptedCandidateEscrowBundle,
  type AcceptedCandidateEscrowManifest,
  verifyAcceptedCandidateEscrowBundle,
} from "@planloop/shared-contracts";

export const ACCEPTED_CANDIDATE_ESCROW_ROOT_MARKER = ".planloop-accepted-candidate-escrow-root" as const;
const ACCEPTED_CANDIDATE_ESCROW_ROOT_MARKER_BYTES = "PLANLOOP_ACCEPTED_CANDIDATE_ESCROW_ROOT_V1\n";
const NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const execFile = promisify(execFileCallback);

export interface PersistAcceptedCandidateEscrowInput {
  rootDir: string;
  bundle: AcceptedCandidateEscrowBundle;
  /** Read-only source worktree used to prove baseline/patch/source consistency. */
  baselineRepositoryRoot: string;
}

export interface PersistAcceptedCandidateEscrowResult {
  escrowDigest: string;
  directory: string;
  created: boolean;
}

export interface AcceptedCandidateEscrowStore {
  persist(input: PersistAcceptedCandidateEscrowInput): Promise<PersistAcceptedCandidateEscrowResult>;
  read(rootDir: string, escrowDigest: string): Promise<AcceptedCandidateEscrowBundle>;
}

function requireAbsoluteRoot(rootDir: string): string {
  if (!path.isAbsolute(rootDir)) throw new Error("CANDIDATE_ESCROW_ROOT_MUST_BE_ABSOLUTE");
  return path.resolve(rootDir);
}

function requireDigest(value: string): string {
  const digest = value.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("CANDIDATE_ESCROW_DIGEST_INVALID");
  return digest;
}

function within(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  const relative = path.relative(resolvedRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("CANDIDATE_ESCROW_PATH_ESCAPE");
  return resolved;
}

function acceptedCandidatesRoot(rootDir: string): string {
  return path.join(requireAbsoluteRoot(rootDir), "accepted-candidates");
}

function escrowDirectory(rootDir: string, digest: string): string {
  const root = acceptedCandidatesRoot(rootDir);
  return within(root, path.join(root, digest));
}

function sourceFilePath(directory: string, relativePath: string): string {
  return within(path.join(directory, "files"), path.join(directory, "files", ...relativePath.split("/")));
}

function evidencePath(directory: string, name: "reviewer" | "verifier" | "pm-acceptance"): string {
  return within(path.join(directory, "evidence"), path.join(directory, "evidence", `${name}.bin`));
}

function manifestJson(manifest: AcceptedCandidateEscrowManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function durableManifest(manifest: AcceptedCandidateEscrowManifest): AcceptedCandidateEscrowManifest {
  const { escrowDigest: _escrowDigest, ...unsigned } = manifest;
  const durable = { ...unsigned, durableEscrowProven: true };
  return { ...durable, escrowDigest: acceptedCandidateEscrowDigest(durable) };
}

async function assertDirectory(directory: string, errorCode: string): Promise<void> {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory()) throw new Error(errorCode);
}

async function assertDirectoryChain(base: string, target: string, errorCode: string): Promise<void> {
  const relative = path.relative(base, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("CANDIDATE_ESCROW_PATH_ESCAPE");
  let current = base;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(errorCode);
  }
}

async function assertEscrowRoot(rootDir: string): Promise<string> {
  const root = requireAbsoluteRoot(rootDir);
  await assertDirectory(root, "CANDIDATE_ESCROW_ROOT_INVALID");
  const marker = path.join(root, ACCEPTED_CANDIDATE_ESCROW_ROOT_MARKER);
  let markerBytes: Uint8Array;
  try {
    markerBytes = await readRegularFile(marker, "CANDIDATE_ESCROW_ROOT_MARKER_INVALID");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("CANDIDATE_ESCROW_ROOT_MARKER_INVALID");
    throw error;
  }
  if (new TextDecoder().decode(markerBytes) !== ACCEPTED_CANDIDATE_ESCROW_ROOT_MARKER_BYTES) throw new Error("CANDIDATE_ESCROW_ROOT_MARKER_INVALID");
  return root;
}

async function assertRegularFile(file: string, errorCode: string): Promise<void> {
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw new Error(errorCode);
}

async function ensureDirectory(directory: string): Promise<void> {
  try {
    await assertDirectory(directory, "CANDIDATE_ESCROW_DIRECTORY_INVALID");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await assertDirectory(directory, "CANDIDATE_ESCROW_DIRECTORY_INVALID");
  }
}

async function syncFile(file: string): Promise<void> {
  const handle = await fs.open(file, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await fs.open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeDurably(file: string, bytes: Uint8Array): Promise<void> {
  const handle = await fs.open(file, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NOFOLLOW, 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readRegularFile(file: string, errorCode: string): Promise<Uint8Array> {
  const handle = await fs.open(file, fsConstants.O_RDONLY | NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(errorCode);
    return new Uint8Array(await handle.readFile());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new Error(errorCode);
    throw error;
  } finally {
    await handle.close();
  }
}

async function repositoryFilePath(repositoryRoot: string, relativePath: string): Promise<string> {
  const root = path.resolve(repositoryRoot);
  const candidate = path.resolve(root, ...relativePath.split("/"));
  const relative = path.relative(root, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("CANDIDATE_ESCROW_BASELINE_PATH_ESCAPE");
  let current = root;
  for (const segment of relative.split(path.sep).slice(0, -1).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("CANDIDATE_ESCROW_BASELINE_SOURCE_SYMLINK_OR_TYPE_INVALID");
  }
  return candidate;
}

async function verifyBaselineConsistency(input: PersistAcceptedCandidateEscrowInput): Promise<void> {
  if (!path.isAbsolute(input.baselineRepositoryRoot)) throw new Error("CANDIDATE_ESCROW_BASELINE_ROOT_MUST_BE_ABSOLUTE");
  const repositoryRoot = await fs.realpath(path.resolve(input.baselineRepositoryRoot));
  const cleanGitEnv = { ...process.env };
  for (const key of Object.keys(cleanGitEnv)) if (key.startsWith("GIT_")) delete cleanGitEnv[key];
  const execOptions = { env: cleanGitEnv, windowsHide: true } as const;
  const { stdout: commitStdout } = await execFile("git", ["-c", "core.fsmonitor=false", "-c", "diff.external=", "-C", repositoryRoot, "rev-parse", "--verify", `${input.bundle.manifest.baselineCommit}^{commit}`], { ...execOptions, encoding: "utf8" });
  if (String(commitStdout).trim().toLowerCase() !== input.bundle.manifest.baselineCommit.toLowerCase()) {
    throw new Error("CANDIDATE_ESCROW_BASELINE_COMMIT_MISMATCH");
  }
  const paths = [...input.bundle.manifest.changedPaths].sort();
  const { stdout: patchStdout } = await execFile("git", ["-c", "core.fsmonitor=false", "-c", "diff.external=", "-C", repositoryRoot, "diff", "--binary", "--no-ext-diff", input.bundle.manifest.baselineCommit, "--", ...paths], { ...execOptions, encoding: "buffer", maxBuffer: 32 * 1024 * 1024 });
  const actualPatch = new Uint8Array(patchStdout as Buffer);
  if (sha256Hex(actualPatch) !== input.bundle.manifest.acceptedDiffSha256 || Buffer.compare(Buffer.from(actualPatch), Buffer.from(input.bundle.binaryPatch)) !== 0) {
    throw new Error("CANDIDATE_ESCROW_BASELINE_PATCH_MISMATCH");
  }
  for (const file of input.bundle.files) {
    const target = await repositoryFilePath(repositoryRoot, file.path);
    try {
      const actual = await readRegularFile(target, "CANDIDATE_ESCROW_BASELINE_SOURCE_SYMLINK_OR_TYPE_INVALID");
      if (Buffer.compare(Buffer.from(actual), Buffer.from(file.bytes)) !== 0) throw new Error("CANDIDATE_ESCROW_BASELINE_SOURCE_MISMATCH");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && file.bytes.byteLength === 0) continue;
      throw error;
    }
  }
}

async function readBundle(directory: string): Promise<AcceptedCandidateEscrowBundle> {
  await assertDirectory(directory, "CANDIDATE_ESCROW_DIRECTORY_INVALID");
  await assertDirectoryChain(directory, path.join(directory, "files"), "CANDIDATE_ESCROW_SOURCE_SYMLINK_OR_TYPE_INVALID");
  await assertDirectoryChain(directory, path.join(directory, "evidence"), "CANDIDATE_ESCROW_EVIDENCE_SYMLINK_OR_TYPE_INVALID");
  const parsed = parseAcceptedCandidateEscrowManifest(JSON.parse(new TextDecoder().decode(await readRegularFile(path.join(directory, "manifest.json"), "CANDIDATE_ESCROW_ARTIFACT_SYMLINK_OR_TYPE_INVALID"))));
  if (!parsed.durableEscrowProven) throw new Error("CANDIDATE_ESCROW_NOT_DURABLY_SEALED");
  const binaryPatch = await readRegularFile(path.join(directory, "diff.patch"), "CANDIDATE_ESCROW_ARTIFACT_SYMLINK_OR_TYPE_INVALID");
  const files = await Promise.all(parsed.files.map(async file => ({
    path: file.path,
    bytes: await (async () => {
      const target = sourceFilePath(directory, file.path);
      await assertDirectoryChain(path.join(directory, "files"), path.dirname(target), "CANDIDATE_ESCROW_SOURCE_SYMLINK_OR_TYPE_INVALID");
      return readRegularFile(target, "CANDIDATE_ESCROW_SOURCE_SYMLINK_OR_TYPE_INVALID");
    })(),
  })));
  const evidence = {
    reviewer: await readRegularFile(evidencePath(directory, "reviewer"), "CANDIDATE_ESCROW_EVIDENCE_SYMLINK_OR_TYPE_INVALID"),
    verifier: await readRegularFile(evidencePath(directory, "verifier"), "CANDIDATE_ESCROW_EVIDENCE_SYMLINK_OR_TYPE_INVALID"),
    pmAcceptance: await readRegularFile(evidencePath(directory, "pm-acceptance"), "CANDIDATE_ESCROW_EVIDENCE_SYMLINK_OR_TYPE_INVALID"),
  };
  const bundle: AcceptedCandidateEscrowBundle = { manifest: parsed, binaryPatch, files, evidence };
  verifyAcceptedCandidateEscrowBundle(bundle);
  return bundle;
}

async function readExistingIfPresent(directory: string, digest: string): Promise<PersistAcceptedCandidateEscrowResult | null> {
  try {
    const existing = await readBundle(directory);
    if (existing.manifest.escrowDigest !== digest) throw new Error("CANDIDATE_ESCROW_EXISTING_DIGEST_MISMATCH");
    return { escrowDigest: digest, directory, created: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export class FileAcceptedCandidateEscrowStore implements AcceptedCandidateEscrowStore {
  async persist(input: PersistAcceptedCandidateEscrowInput): Promise<PersistAcceptedCandidateEscrowResult> {
    const rootDir = await assertEscrowRoot(input.rootDir);
    const verification = verifyAcceptedCandidateEscrowBundle(input.bundle);
    if (input.bundle.manifest.durableEscrowProven) throw new Error("CANDIDATE_ESCROW_WRITER_CANNOT_ASSERT_DURABILITY");
    const sealed = { ...input.bundle, manifest: durableManifest(input.bundle.manifest) };
    const digest = requireDigest(sealed.manifest.escrowDigest);
    const acceptedRoot = acceptedCandidatesRoot(rootDir);
    await ensureDirectory(acceptedRoot);
    const destination = escrowDirectory(rootDir, digest);
    const existing = await readExistingIfPresent(destination, digest);
    if (existing) return existing;

    await verifyBaselineConsistency(input);
    const temporary = await fs.mkdtemp(path.join(acceptedRoot, ".tmp-"));
    await assertDirectory(temporary, "CANDIDATE_ESCROW_TEMP_DIRECTORY_INVALID");
    await fs.mkdir(path.join(temporary, "files"), { mode: 0o700 });
    await fs.mkdir(path.join(temporary, "evidence"), { mode: 0o700 });
    try {
      for (const file of sealed.files) {
        const target = sourceFilePath(temporary, file.path);
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await assertDirectoryChain(path.join(temporary, "files"), path.dirname(target), "CANDIDATE_ESCROW_SOURCE_SYMLINK_OR_TYPE_INVALID");
        await writeDurably(target, file.bytes);
        await syncDirectory(path.dirname(target));
      }
      await writeDurably(path.join(temporary, "diff.patch"), sealed.binaryPatch);
      await writeDurably(evidencePath(temporary, "reviewer"), sealed.evidence.reviewer);
      await writeDurably(evidencePath(temporary, "verifier"), sealed.evidence.verifier);
      await writeDurably(evidencePath(temporary, "pm-acceptance"), sealed.evidence.pmAcceptance);
      await syncDirectory(path.join(temporary, "files"));
      await syncDirectory(path.join(temporary, "evidence"));

      // The manifest is the final payload: it can claim durable custody only
      // after every source/evidence byte has been written and fsynced.
      await writeDurably(path.join(temporary, "manifest.json"), new TextEncoder().encode(manifestJson(sealed.manifest)));
      await syncDirectory(temporary);
      await fs.rename(temporary, destination);
      await syncDirectory(acceptedRoot);
    } catch (error) {
      try { await fs.rm(temporary, { recursive: true, force: true }); } catch { /* preserve original error */ }
      if ((error as NodeJS.ErrnoException).code === "EEXIST" || (error as NodeJS.ErrnoException).code === "ENOTEMPTY") {
        const raced = await readExistingIfPresent(destination, digest);
        if (raced) return raced;
      }
      throw error;
    }

    const persisted = await readBundle(destination);
    const persistedVerification = verifyAcceptedCandidateEscrowBundle(persisted);
    if (!persistedVerification.durableEscrowProven || persisted.manifest.escrowDigest !== digest || verification.acceptedDiffSha256 !== persistedVerification.acceptedDiffSha256) {
      throw new Error("CANDIDATE_ESCROW_POST_WRITE_DIGEST_MISMATCH");
    }
    return { escrowDigest: digest, directory: destination, created: true };
  }

  async read(rootDir: string, escrowDigest: string): Promise<AcceptedCandidateEscrowBundle> {
    return readBundle(escrowDirectory(await assertEscrowRoot(rootDir), requireDigest(escrowDigest)));
  }
}

export const acceptedCandidateEscrowStore = new FileAcceptedCandidateEscrowStore();
