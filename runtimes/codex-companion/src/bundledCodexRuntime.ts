import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const CODEX_RUNTIME_RELATIVE_PATH = "codex/bin/codex" as const;
export const CODEX_RUNTIME_VERSION = "0.157.1" as const;
export const CODEX_RUNTIME_SOURCE_RELEASE_URL = "https://github.com/openai/codex/releases/download/rust-v0.157.1/codex-aarch64-apple-darwin.tar.gz" as const;
const MANIFEST_NAME = "runtime-manifest.json";
const MAX_MANIFEST_BYTES = 1_048_576;
const SHA256 = /^[a-f0-9]{64}$/u;
const CODEX_RUNTIME_HELPERS = ["codex-code-mode-host", "codex-responses-api-proxy"] as const;

export type BundledCodexRuntimeErrorCode =
  | "CODEX_RUNTIME_DIRECTORY_INVALID"
  | "CODEX_RUNTIME_MANIFEST_MISSING"
  | "CODEX_RUNTIME_MANIFEST_INVALID"
  | "CODEX_RUNTIME_NOT_INCLUDED"
  | "CODEX_RUNTIME_PROVENANCE_INVALID"
  | "CODEX_RUNTIME_BINARY_MISSING"
  | "CODEX_RUNTIME_BINARY_UNSAFE"
  | "CODEX_RUNTIME_BINARY_DIGEST_MISMATCH";

export class BundledCodexRuntimeError extends Error {
  constructor(readonly code: BundledCodexRuntimeErrorCode) {
    super(code);
    this.name = "BundledCodexRuntimeError";
  }
}

export interface VerifiedBundledCodexRuntime {
  readonly binaryPath: string;
  readonly version: string;
  readonly artifactSHA256: string;
  readonly sourceReleaseURL: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function fail(code: BundledCodexRuntimeErrorCode): never {
  throw new BundledCodexRuntimeError(code);
}

function fileSHA256(path: string): string {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return fail("CODEX_RUNTIME_BINARY_UNSAFE");
  }
  try {
    if (!fstatSync(descriptor).isFile()) return fail("CODEX_RUNTIME_BINARY_UNSAFE");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let count = 0;
    while ((count = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
    return hash.digest("hex");
  } finally {
    closeSync(descriptor);
  }
}

function noSymlinkPath(runtimeRoot: string, candidate: string): boolean {
  try {
    const rootPath = resolve(runtimeRoot);
    if (realpathSync(rootPath) !== rootPath) return false;
    const expected = resolve(candidate);
    const rel = relative(rootPath, expected);
    if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return false;
    const segments = rel.split(sep);
    let cursor = rootPath;
    for (const [index, segment] of segments.entries()) {
      cursor = join(cursor, segment);
      const stat = lstatSync(cursor);
      if (stat.isSymbolicLink()) return false;
      if (index < segments.length - 1 && !stat.isDirectory()) return false;
      if (index === segments.length - 1 && !stat.isFile()) return false;
    }
    return realpathSync(expected) === expected;
  } catch {
    return false;
  }
}

/**
 * Resolves only the canonical PlanLoop-managed Codex location. It never uses
 * PATH, shell lookup, or caller-selected executable paths. The manifest pins
 * version, source release URL, and digests for the executable and its helpers.
 * The packager verifies the upstream publisher's signature.
 */
export function resolveVerifiedBundledCodexRuntime(runtimeDirectory: string): VerifiedBundledCodexRuntime {
  if (typeof runtimeDirectory !== "string" || runtimeDirectory.trim() !== runtimeDirectory || !isAbsolute(runtimeDirectory)) {
    return fail("CODEX_RUNTIME_DIRECTORY_INVALID");
  }
  const root = resolve(runtimeDirectory);
  try {
    const rootStat = lstatSync(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || realpathSync(root) !== root) return fail("CODEX_RUNTIME_DIRECTORY_INVALID");
  } catch {
    return fail("CODEX_RUNTIME_DIRECTORY_INVALID");
  }

  const manifestPath = join(root, MANIFEST_NAME);
  let manifest: unknown;
  try {
    const stat = lstatSync(manifestPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 2 || stat.size > MAX_MANIFEST_BYTES) return fail("CODEX_RUNTIME_MANIFEST_INVALID");
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof BundledCodexRuntimeError) throw error;
    return fail("CODEX_RUNTIME_MANIFEST_MISSING");
  }
  if (!record(manifest) || manifest.manifest_version !== 1) return fail("CODEX_RUNTIME_MANIFEST_INVALID");
  const codex = manifest.codex_runtime;
  if (!record(codex)) return fail("CODEX_RUNTIME_MANIFEST_INVALID");
  if (codex.status === "NOT_INCLUDED" && exactKeys(codex, ["status"])) return fail("CODEX_RUNTIME_NOT_INCLUDED");
  if (!exactKeys(codex, ["status", "relative_path", "version", "source_release_url", "artifact_sha256", "helper_sha256"])
    || codex.status !== "INCLUDED"
    || codex.relative_path !== CODEX_RUNTIME_RELATIVE_PATH
    || codex.version !== CODEX_RUNTIME_VERSION
    || typeof codex.artifact_sha256 !== "string" || !SHA256.test(codex.artifact_sha256)
    || codex.source_release_url !== CODEX_RUNTIME_SOURCE_RELEASE_URL) {
    return fail("CODEX_RUNTIME_PROVENANCE_INVALID");
  }
  let sourceURL: URL;
  try { sourceURL = new URL(codex.source_release_url); } catch { return fail("CODEX_RUNTIME_PROVENANCE_INVALID"); }
  if (sourceURL.protocol !== "https:" || !sourceURL.hostname || sourceURL.username || sourceURL.password) {
    return fail("CODEX_RUNTIME_PROVENANCE_INVALID");
  }

  const helpers = codex.helper_sha256;
  if (!record(helpers) || !exactKeys(helpers, CODEX_RUNTIME_HELPERS)) {
    return fail("CODEX_RUNTIME_PROVENANCE_INVALID");
  }
  const binaryPath = join(root, CODEX_RUNTIME_RELATIVE_PATH);
  verifyRuntimeExecutable(root, binaryPath, codex.artifact_sha256);
  for (const helper of CODEX_RUNTIME_HELPERS) {
    const digest = helpers[helper];
    if (typeof digest !== "string" || !SHA256.test(digest)) return fail("CODEX_RUNTIME_PROVENANCE_INVALID");
    verifyRuntimeExecutable(root, join(root, "codex", "bin", helper), digest);
  }
  return {
    binaryPath,
    version: codex.version,
    artifactSHA256: codex.artifact_sha256,
    sourceReleaseURL: sourceURL.toString(),
  };
}

function verifyRuntimeExecutable(root: string, path: string, digest: string): void {
  if (!noSymlinkPath(root, path)) return fail("CODEX_RUNTIME_BINARY_MISSING");
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return fail("CODEX_RUNTIME_BINARY_UNSAFE");
  }
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o111) === 0) {
    return fail("CODEX_RUNTIME_BINARY_UNSAFE");
  }
  if (fileSHA256(path) !== digest) return fail("CODEX_RUNTIME_BINARY_DIGEST_MISMATCH");
}
