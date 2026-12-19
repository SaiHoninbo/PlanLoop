import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type PathRole = "CURRENT" | "SOURCE" | "DESTINATION";
export type PrimaryOutcome = "SUCCESS" | "NONZERO_EXIT" | "SPAWN_FAILED" | "TIMED_OUT" | "STDOUT_LIMIT_EXCEEDED" | "STDERR_LIMIT_EXCEEDED" | "TERMINATED_BY_SIGNAL";
export type CommandSemanticOutcome = "RESOLVED" | "UNRESOLVED" | "INVALID_OUTPUT" | "COMMAND_FAILED" | "COMMAND_TIMED_OUT" | "OUTPUT_LIMIT_EXCEEDED";

export interface StatusPathRecord {
  kind: "STATUS";
  indexStatus: string;
  worktreeStatus: string;
  pathBytes: Buffer;
  sourcePathBytes?: Buffer;
}

export interface DiffPathRecord {
  kind: "DIFF";
  status: "A" | "D" | "M" | "T" | "U" | "X" | "C" | "R";
  score?: number;
  pathBytes?: Buffer;
  sourcePathBytes?: Buffer;
  destinationPathBytes?: Buffer;
}

export interface CommandProjection {
  primaryOutcome: PrimaryOutcome;
  semanticOutcome: CommandSemanticOutcome;
  elapsedMs: number;
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number | null;
  terminationSignal: NodeJS.Signals | null;
  stdoutLimitExceeded: boolean;
  stderrLimitExceeded: boolean;
  timeoutTriggered: boolean;
  semanticOutputUsable: boolean;
}

export interface GitCommandComponentOutcome {
  phase: string;
  primaryOutcome: PrimaryOutcome;
  semanticOutcome: CommandSemanticOutcome;
  elapsedMs: number;
  timeoutTriggered: boolean;
  terminationSignal: NodeJS.Signals | null;
  semanticOutputUsable: boolean;
}

export type GitSnapshotPhaseName =
  | "git_worktree_check"
  | "git_top_level"
  | "branch"
  | "head_before"
  | "comparison_ref_before"
  | "head_after"
  | "comparison_ref_after"
  | "commit_relationship";

export type ReadonlyGitSourcePhaseName = GitSnapshotPhaseName | "source_status" | "source_index_paths";

export type GitSnapshotPhaseTiming = GitCommandComponentOutcome & { phase: GitSnapshotPhaseName };

export type RecordsProjection<T> = CommandProjection & {
  records: T[] | null;
  source: "GIT_STATUS" | "GIT_STATUS_AND_LS_FILES" | "STATUS_DERIVED" | "GIT_DIFF";
  componentOutcomes?: GitCommandComponentOutcome[];
};

export interface ReadonlyGitSnapshot {
  rootPath: string;
  comparisonRef: string;
  branch: CommandProjection;
  headBefore: CommandProjection;
  comparisonBefore: CommandProjection;
  status: RecordsProjection<StatusPathRecord>;
  unstagedDiff: RecordsProjection<DiffPathRecord>;
  stagedDiff: RecordsProjection<DiffPathRecord>;
  headAfter: CommandProjection;
  comparisonAfter: CommandProjection;
  relationship?: CommandProjection | null;
  completeness: "COMPLETE" | "PARTIAL";
  untrackedStatusGranularity: "FILE_LEVEL" | "DIRECTORY_ROLLUP" | "UNAVAILABLE";
  cleanliness: "CLEAN" | "DIRTY" | "UNKNOWN";
  headStability: "STABLE" | "CHANGED" | "UNKNOWN";
  comparisonRefStability: "STABLE" | "CHANGED" | "UNKNOWN";
  alignment: "EQUAL" | "DIFFERENT" | "UNKNOWN";
  observationId?: string;
  observedAt?: string;
  observationElapsedMs?: number;
  gitPhaseTimings?: GitSnapshotPhaseTiming[];
  observationSource?: "LOCAL_READONLY_GIT";
  observationCoherence?: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
  statusDigest?: string | null;
  localVsComparisonRef?: "ALIGNED" | "AHEAD" | "BEHIND" | "DIVERGED" | "NOT_PROVEN";
  worktreeIdentity?: { status: "PROVEN" | "PARTIAL" | "NOT_PROVEN"; pathDigest: string | null; device: string | null; inode: string | null; locationRevision?: number | null };
}

export class GitObservationPhaseError extends Error {
  constructor(readonly phase: GitSnapshotPhaseName, readonly result: CommandProjection, readonly observationElapsedMs?: number) {
    super(`${phase} did not produce a complete Git result.`);
    this.name = "GitObservationPhaseError";
  }
}

/**
 * A small repository observation used by decision-grade file reads.  This is
 * deliberately narrower than ReadonlyGitSnapshot: it anchors a read to the
 * observed worktree/HEAD/tracked-status without claiming an immutable
 * filesystem snapshot or source-revision identity. The target file's bytes
 * are independently protected by the same-descriptor read and digest.
 */
export interface ReadObservationAnchors {
  /** Timestamp when this observation attempt begins, not when its Git probes complete. */
  readonly observedAt: string;
  readonly scope: "FILE_AFTER_READ" | "BATCH_AFTER_READ";
  readonly headAnchor: string | null;
  readonly statusDigest: string | null;
  readonly statusDigestScope: "TRACKED_ONLY" | "UNAVAILABLE";
  readonly observationId: string | null;
  readonly observationCoherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
  readonly gitProbeStatus: "COMPLETE" | "TIMED_OUT" | "FAILED" | "NOT_A_REPOSITORY" | "NOT_REQUESTED";
  readonly worktreeIdentity: {
    readonly status: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
    readonly pathDigest: string | null;
    readonly device: string | null;
    readonly inode: string | null;
  };
}

function invalid(): never { throw new Error("INVALID_OUTPUT"); }

function gitPhaseOutcome<P extends string>(phase: P, result: CommandProjection): GitCommandComponentOutcome & { phase: P } {
  return {
    phase,
    primaryOutcome: result.primaryOutcome,
    semanticOutcome: result.semanticOutcome,
    elapsedMs: result.elapsedMs,
    timeoutTriggered: result.timeoutTriggered,
    terminationSignal: result.terminationSignal,
    semanticOutputUsable: result.semanticOutputUsable,
  };
}

function splitNul(buffer: Buffer): Buffer[] {
  if (buffer.length === 0) return [];
  if (buffer.at(-1) !== 0) invalid();
  const fields: Buffer[] = [];
  let start = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] === 0) {
      fields.push(buffer.subarray(start, index));
      start = index + 1;
    }
  }
  return fields;
}

const VALID_STATUS_PAIRS = new Set([
  "  ", " M", " T", " D", " R", " C", "M ", "MM", "MT", "MD", "T ", "TM", "TT", "TD",
  "A ", "AM", "AT", "AD", "D ", "R ", "RM", "RT", "RD", "C ", "CM", "CT", "CD",
  "DD", "AU", "UD", "UA", "DU", "AA", "UU", "??", "!!",
]);

export function parsePorcelainStatusV1Z(stdout: Buffer): StatusPathRecord[] {
  const fields = splitNul(stdout);
  const records: StatusPathRecord[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const first = fields[index];
    if (!first || first.length < 4 || first[2] !== 0x20) invalid();
    const pair = first.subarray(0, 2).toString("ascii");
    if (!VALID_STATUS_PAIRS.has(pair) || pair === "!!") invalid();
    const pathBytes = first.subarray(3);
    if (pathBytes.length === 0) invalid();
    if (pair.includes("R") || pair.includes("C")) {
      const sourcePathBytes = fields[++index];
      if (!sourcePathBytes?.length) invalid();
      records.push({ kind: "STATUS", indexStatus: pair[0]!, worktreeStatus: pair[1]!, pathBytes, sourcePathBytes });
    } else {
      records.push({ kind: "STATUS", indexStatus: pair[0]!, worktreeStatus: pair[1]!, pathBytes });
    }
  }
  return records;
}

export function parseUntrackedPathsV1Z(stdout: Buffer): StatusPathRecord[] {
  return splitNul(stdout).map(pathBytes => {
    if (pathBytes.length === 0) invalid();
    return { kind: "STATUS", indexStatus: "?", worktreeStatus: "?", pathBytes };
  });
}

export function parseNameStatusZ(stdout: Buffer): DiffPathRecord[] {
  const fields = splitNul(stdout);
  const records: DiffPathRecord[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const token = fields[index]!.toString("ascii");
    const match = /^([ADMTUX]|M(?:[0-9]{1,3})?|[CR][0-9]{1,3})$/.exec(token);
    if (!match) invalid();
    const status = token[0] as DiffPathRecord["status"];
    const suffix = token.slice(1);
    const score = suffix === "" ? undefined : Number(suffix);
    if (score !== undefined && (!Number.isInteger(score) || score < 0 || score > 100)) invalid();
    const firstPath = fields[++index];
    if (!firstPath?.length) invalid();
    if (status === "C" || status === "R") {
      if (score === undefined) invalid();
      const destinationPathBytes = fields[++index];
      if (!destinationPathBytes?.length) invalid();
      records.push({ kind: "DIFF", status, score, sourcePathBytes: firstPath, destinationPathBytes });
    } else {
      records.push({ kind: "DIFF", status, score, pathBytes: firstPath });
    }
  }
  return records;
}

function deriveDiffRecordsFromStatus(
  records: StatusPathRecord[] | null,
  side: "indexStatus" | "worktreeStatus",
): DiffPathRecord[] | null {
  if (records === null) return null;
  const changes: DiffPathRecord[] = [];
  for (const record of records) {
    const status = record[side];
    if (status === " " || status === "?") continue;
    if (!("ADMTUXCR".includes(status))) return null;
    const diffStatus = status as DiffPathRecord["status"];
    if (diffStatus === "R" || diffStatus === "C") {
      if (!record.sourcePathBytes) return null;
      changes.push({ kind: "DIFF", status: diffStatus, sourcePathBytes: record.sourcePathBytes, destinationPathBytes: record.pathBytes });
    } else {
      changes.push({ kind: "DIFF", status: diffStatus, pathBytes: record.pathBytes });
    }
  }
  return changes;
}

const CONFLICT_STATUS_PAIRS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

function statusNeedsExactDiff(records: StatusPathRecord[] | null, side: "indexStatus" | "worktreeStatus"): boolean {
  return records?.some(record =>
    record[side] === "R" || record[side] === "C" || record[side] === "U" ||
    CONFLICT_STATUS_PAIRS.has(`${record.indexStatus}${record.worktreeStatus}`),
  ) ?? false;
}

function containsUntrackedDirectoryRollup(records: StatusPathRecord[] | null): boolean {
  return records?.some(record =>
    record.indexStatus === "?" && record.worktreeStatus === "?" && record.pathBytes.at(-1) === 0x2f,
  ) ?? false;
}

export function statusDerivedDiff(
  status: RecordsProjection<StatusPathRecord>,
  side: "indexStatus" | "worktreeStatus",
): RecordsProjection<DiffPathRecord> {
  const records = deriveDiffRecordsFromStatus(status.records, side);
  const semanticOutcome = status.records === null
    ? status.semanticOutcome
    : records === null
      ? "INVALID_OUTPUT"
      : status.semanticOutcome;
  return {
    ...status,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    records,
    source: "STATUS_DERIVED",
    semanticOutcome,
    semanticOutputUsable: records !== null && status.semanticOutputUsable,
  };
}

export const REMOVED_GIT_ENVIRONMENT_NAMES = [
  "GIT_CONFIG", "GIT_REPLACE_REF_BASE", "GIT_NO_REPLACE_OBJECTS", "GIT_OPTIONAL_LOCKS", "GIT_NO_LAZY_FETCH",
  "GIT_TERMINAL_PROMPT", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_IMPLICIT_WORK_TREE",
  "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_PREFIX", "GIT_INDEX_FILE", "GIT_INDEX_VERSION",
  "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_QUARANTINE_PATH", "GIT_SHALLOW_FILE", "GIT_GRAFT_FILE",
  "GIT_NAMESPACE", "GIT_EXEC_PATH", "GIT_EXTERNAL_DIFF", "GIT_EXTERNAL_DIFF_TRUST_EXIT_CODE", "GIT_DIFF_OPTS",
  "GIT_PAGER", "GIT_PAGER_IN_USE", "PAGER", "GIT_EDITOR", "GIT_SEQUENCE_EDITOR", "EDITOR", "VISUAL",
  "GIT_ASKPASS", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT",
  "GIT_PROXY_COMMAND", "GIT_ATTR_SOURCE", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS",
  "GIT_ICASE_PATHSPECS", "GIT_REF_PARANOIA",
  "PLANLOOP_MCP_DESKTOP_ANCHOR_BRIDGE_TOKEN",
] as const;
const REMOVED_ENV = new Set<string>(REMOVED_GIT_ENVIRONMENT_NAMES);
const REMOVED_PREFIXES = ["GIT_CONFIG_", "GIT_TRACE", "DYLD_", "LD_"] as const;

export function sanitizedEnvironment(parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(parent)) {
    if (!REMOVED_ENV.has(key) && !REMOVED_PREFIXES.some(prefix => key.startsWith(prefix))) env[key] = value;
  }
  env.PATH = (env.PATH ?? "").split(path.delimiter).filter(entry => entry !== "" && entry !== "." && path.isAbsolute(entry)).join(path.delimiter);
  env.GIT_TERMINAL_PROMPT = "0";
  // `git status` is used as an observation only; do not let Git refresh the
  // caller's index or write optional locks while collecting a snapshot.
  env.GIT_OPTIONAL_LOCKS = "0";
  env.LC_ALL = "C";
  return env;
}

function readUInt(buffer: Buffer, offset: number, size: 2 | 4 | 8, littleEndian: boolean): number | null {
  if (offset < 0 || offset + size > buffer.length) return null;
  if (size === 2) return littleEndian ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset);
  if (size === 4) return littleEndian ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset);
  const value = littleEndian ? buffer.readBigUInt64LE(offset) : buffer.readBigUInt64BE(offset);
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

function isMachOExecute(buffer: Buffer): boolean {
  if (buffer.length < 16) return false;
  const magic = buffer.readUInt32BE(0);
  const thin = new Map<number, { little: boolean }>([[0xfeedface,{little:false}],[0xcefaedfe,{little:true}],[0xfeedfacf,{little:false}],[0xcffaedfe,{little:true}]]);
  const profile = thin.get(magic);
  if (profile) return readUInt(buffer, 12, 4, profile.little) === 2;
  const universal = magic === 0xcafebabe || magic === 0xbebafeca || magic === 0xcafebabf || magic === 0xbfbafeca;
  if (!universal) return false;
  const little = magic === 0xbebafeca || magic === 0xbfbafeca;
  const is64 = magic === 0xcafebabf || magic === 0xbfbafeca;
  const count = readUInt(buffer, 4, 4, little);
  if (count === null || count < 1 || count > 64) return false;
  const entrySize = is64 ? 32 : 20;
  for (let index = 0; index < count; index += 1) {
    const base = 8 + index * entrySize;
    const offset = readUInt(buffer, base + 8, is64 ? 8 : 4, little);
    const size = readUInt(buffer, base + (is64 ? 16 : 12), is64 ? 8 : 4, little);
    if (offset !== null && size !== null && size >= 16 && offset + 16 <= buffer.length && isMachOExecute(buffer.subarray(offset, Math.min(buffer.length, offset + 32)))) return true;
  }
  return false;
}

function isElfExecutable(buffer: Buffer): boolean {
  if (buffer.length < 52 || !buffer.subarray(0, 4).equals(Buffer.from([0x7f,0x45,0x4c,0x46]))) return false;
  const elfClass = buffer[4];
  const endian = buffer[5];
  if ((elfClass !== 1 && elfClass !== 2) || (endian !== 1 && endian !== 2)) return false;
  const little = endian === 1;
  const type = readUInt(buffer, 16, 2, little);
  const entry = readUInt(buffer, elfClass === 2 ? 24 : 24, elfClass === 2 ? 8 : 4, little);
  if (type === 2) return true;
  if (type !== 3 || entry === null || entry === 0) return false;
  const phoff = readUInt(buffer, elfClass === 2 ? 32 : 28, elfClass === 2 ? 8 : 4, little);
  const phentsize = readUInt(buffer, elfClass === 2 ? 54 : 42, 2, little);
  const phnum = readUInt(buffer, elfClass === 2 ? 56 : 44, 2, little);
  if (phoff === null || phentsize === null || phnum === null || phentsize < (elfClass === 2 ? 56 : 32) || phnum > 4096 || phoff + phentsize * phnum > buffer.length) return false;
  for (let index = 0; index < phnum; index += 1) if (readUInt(buffer, phoff + index * phentsize, 4, little) === 3) return true;
  return false;
}

export function acceptsNativeGitBinaryHeader(buffer: Buffer, platform: NodeJS.Platform = process.platform): boolean {
  if (buffer.subarray(0, 2).toString("ascii") === "#!") return false;
  return platform === "darwin" ? isMachOExecute(buffer) : platform === "linux" ? isElfExecutable(buffer) : false;
}

export async function validateGitExecutable(candidate: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  let canonical: string;
  try { canonical = await fs.realpath(candidate); } catch { throw new Error("GIT_EXECUTABLE_ACCEPTANCE_FAILED:CANONICALIZATION_FAILED"); }
  const stat = await fs.stat(canonical).catch(() => null);
  if (!stat?.isFile()) throw new Error("GIT_EXECUTABLE_ACCEPTANCE_FAILED:TARGET_NOT_REGULAR_FILE");
  try { await fs.access(canonical, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK); } catch { throw new Error("GIT_EXECUTABLE_ACCEPTANCE_FAILED:TARGET_NOT_EXECUTABLE"); }
  const handle = await fs.open(canonical, "r").catch(() => null);
  if (!handle) throw new Error("GIT_EXECUTABLE_ACCEPTANCE_FAILED:HEADER_READ_FAILED");
  try {
    const buffer = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (!acceptsNativeGitBinaryHeader(buffer.subarray(0, bytesRead), platform)) throw new Error("GIT_EXECUTABLE_ACCEPTANCE_FAILED:UNSUPPORTED_OR_INVALID_BINARY_FORMAT");
  } finally { await handle.close(); }
  return canonical;
}

export const CAPABILITY_PROBE_CONTRACT_VERSION = "readonly-git-envelope-v2";
const probeSuccessCache = new Set<string>();
export function clearCapabilityProbeCacheForTests(): void { probeSuccessCache.clear(); }

export interface ProcessBudget { timeoutMs: number; stdoutBytes: number; stderrBytes: number; killGraceMs: number; }
export const SCALAR_BUDGET: ProcessBudget = { timeoutMs: 5_000, stdoutBytes: 8 * 1024, stderrBytes: 64 * 1024, killGraceMs: 500 };
export const PATH_SET_BUDGET: ProcessBudget = { timeoutMs: 15_000, stdoutBytes: 1024 * 1024, stderrBytes: 64 * 1024, killGraceMs: 500 };
export const DEFAULT_GIT_STATUS_TIMEOUT_MS = 45_000;
export const MIN_GIT_STATUS_TIMEOUT_MS = 5_000;
export const MAX_GIT_STATUS_TIMEOUT_MS = 60_000;

/** Read once at startup; invalid values fall back and valid values are bounded. */
export function resolveGitStatusTimeoutMs(value: string | undefined): number {
  const normalized = value?.trim();
  if (!normalized || !/^[0-9]+$/u.test(normalized)) return DEFAULT_GIT_STATUS_TIMEOUT_MS;
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) return DEFAULT_GIT_STATUS_TIMEOUT_MS;
  return Math.min(MAX_GIT_STATUS_TIMEOUT_MS, Math.max(MIN_GIT_STATUS_TIMEOUT_MS, parsed));
}

/** Used only by explicit full snapshots; ordinary read anchors keep their 1s budget. */
export const GIT_STATUS_BUDGET: ProcessBudget = {
  ...PATH_SET_BUDGET,
  timeoutMs: resolveGitStatusTimeoutMs(process.env.MCP_GIT_STATUS_TIMEOUT_MS),
};
// File reads need an honest status signal, but an expensive full status scan
// must not stall an otherwise-authorized content read for the full snapshot
// budget. Explicit repo_git_snapshot_get retains PATH_SET_BUDGET and exposes
// the complete/partial state for callers that request a full Git snapshot.
export const READ_ANCHOR_STATUS_BUDGET: ProcessBudget = { timeoutMs: 1_000, stdoutBytes: 1024 * 1024, stderrBytes: 64 * 1024, killGraceMs: 500 };
export const FIXED_GIT_PREFIX = ["--no-pager", "--no-optional-locks", "--no-lazy-fetch", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"] as const;

type SpawnGit = (executable: string, argv: readonly string[], options: { env: NodeJS.ProcessEnv }) => ChildProcess;
const productionSpawn: SpawnGit = (executable, argv, options) => spawn(executable, [...argv], { env: options.env, stdio: ["ignore", "pipe", "pipe"] });

export async function runBoundedProcess(input: { executable: string; argv: readonly string[]; env: NodeJS.ProcessEnv; budget: ProcessBudget; spawnProcess?: SpawnGit }): Promise<CommandProjection> {
  const startedAt = performance.now();
  const elapsedMs = (): number => Math.max(0, Math.round(performance.now() - startedAt));
  return new Promise(resolve => {
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), terminal: PrimaryOutcome | null = null;
    let stdoutLimitExceeded = false, stderrLimitExceeded = false, timeoutTriggered = false, settled = false;
    let terminationScheduled = false;
    const latch = (outcome: PrimaryOutcome): void => { terminal ??= outcome; };
    let child: ChildProcess;
    try { child = (input.spawnProcess ?? productionSpawn)(input.executable, input.argv, { env: input.env }); }
    catch { resolve({ primaryOutcome:"SPAWN_FAILED", semanticOutcome:"COMMAND_FAILED", elapsedMs:elapsedMs(), stdout, stderr, exitCode:null, terminationSignal:null, stdoutLimitExceeded:false, stderrLimitExceeded:false, timeoutTriggered:false, semanticOutputUsable:false }); return; }
    let killTimer: NodeJS.Timeout | null = null;
    let stopTimer: NodeJS.Timeout | null = null;
    let timer: NodeJS.Timeout;
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (stopTimer) clearTimeout(stopTimer);
      const primaryOutcome = terminal ?? (signal ? "TERMINATED_BY_SIGNAL" : code === 0 ? "SUCCESS" : "NONZERO_EXIT");
      const semanticOutputUsable = primaryOutcome === "SUCCESS" && !stdoutLimitExceeded && !stderrLimitExceeded && !timeoutTriggered;
      const semanticOutcome: CommandSemanticOutcome = stdoutLimitExceeded || stderrLimitExceeded ? "OUTPUT_LIMIT_EXCEEDED" : timeoutTriggered ? "COMMAND_TIMED_OUT" : primaryOutcome === "SUCCESS" ? "RESOLVED" : "COMMAND_FAILED";
      resolve({ primaryOutcome, semanticOutcome, elapsedMs: elapsedMs(), stdout, stderr, exitCode: code, terminationSignal: signal, stdoutLimitExceeded, stderrLimitExceeded, timeoutTriggered, semanticOutputUsable });
    };
    const forceStop = (): void => {
      if (settled) return;
      try { child.kill("SIGKILL"); } catch { /* process already exited */ }
      // Descendants may retain the pipe after the direct child exits. Do not
      // wait indefinitely for its close event or use the partial output.
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      child.unref?.();
      finish(null, null);
    };
    const stop = (): void => { try { if (!child.killed) child.kill("SIGTERM"); } catch { /* process already exited */ } };
    const scheduleStop = (): void => {
      if (terminationScheduled) return;
      terminationScheduled=true;
      stopTimer = setTimeout(() => {
        stop();
        killTimer ??= setTimeout(forceStop, input.budget.killGraceMs);
        killTimer.unref();
      }, 10).unref();
    };
    timer = setTimeout(() => { timeoutTriggered = true; latch("TIMED_OUT"); stop(); killTimer ??= setTimeout(forceStop, input.budget.killGraceMs); killTimer.unref(); }, input.budget.timeoutMs);
    const append = (stream: "stdout" | "stderr", chunk: Buffer): void => {
      if (stream === "stdout") {
        const prior = stdout.length;
        stdout = Buffer.concat([stdout, chunk.subarray(0, Math.max(0, input.budget.stdoutBytes - prior))]);
        if (prior + chunk.length > input.budget.stdoutBytes) { stdoutLimitExceeded = true; latch("STDOUT_LIMIT_EXCEEDED"); scheduleStop(); }
      } else {
        const prior = stderr.length; stderr = Buffer.concat([stderr, chunk.subarray(0, Math.max(0, input.budget.stderrBytes - prior))]);
        if (prior + chunk.length > input.budget.stderrBytes) { stderrLimitExceeded = true; latch("STDERR_LIMIT_EXCEEDED"); scheduleStop(); }
      }
    };
    child.stdout?.on("data", chunk => append("stdout", Buffer.from(chunk)));
    child.stderr?.on("data", chunk => append("stderr", Buffer.from(chunk)));
    child.once("error", () => latch("SPAWN_FAILED"));
    child.once("close", finish);
  });
}

let resolvedGitExecutable: Promise<string> | null = null;
export function resetGitResolutionForTests(): void { resolvedGitExecutable = null; }
async function resolveGitExecutable(env: NodeJS.ProcessEnv): Promise<string> {
  if (!resolvedGitExecutable) resolvedGitExecutable = (async () => {
    for (const entry of (env.PATH ?? "").split(path.delimiter)) {
      if (!path.isAbsolute(entry)) continue;
      try { return await validateGitExecutable(path.join(entry, "git")); } catch { /* continue */ }
    }
    throw new Error("GIT_EXECUTABLE_RESOLUTION_FAILED");
  })();
  return resolvedGitExecutable;
}

export async function ensureGitCapability(input: { executable:string; env:NodeJS.ProcessEnv; version?:string; run?:typeof runBoundedProcess; stableProbeDirectory?:string }): Promise<void> {
  const key = `${input.version ?? CAPABILITY_PROBE_CONTRACT_VERSION}\0${input.executable}`;
  if (probeSuccessCache.has(key)) return;
  const result = await (input.run ?? runBoundedProcess)({ executable:input.executable, argv:[...FIXED_GIT_PREFIX,"-C",input.stableProbeDirectory ?? path.dirname(input.executable),"--version"], env:input.env, budget:SCALAR_BUDGET });
  if (!result.semanticOutputUsable || !/^git version [^\0\r\n]+\n?$/.test(result.stdout.toString("utf8")) || result.stdout.toString("utf8").includes("�")) throw new Error("GIT_CAPABILITY_PROBE_FAILED");
  probeSuccessCache.add(key);
}

async function runGit(rootPath: string, args: readonly string[], budget: ProcessBudget): Promise<CommandProjection> {
  const env = sanitizedEnvironment();
  const executable = await resolveGitExecutable(env);
  await ensureGitCapability({executable,env});
  return runBoundedProcess({ executable, argv:[...FIXED_GIT_PREFIX,"-C",rootPath,...args], env, budget });
}

/** Read one bounded scalar through the same hardened Git execution lane used
 * by the readonly observation snapshot. */
export async function readReadonlyGitValue(input: {
  rootPath: string;
  args: readonly string[];
  budget?: ProcessBudget;
}): Promise<string | null> {
  const result = await runGit(input.rootPath, input.args, input.budget ?? SCALAR_BUDGET);
  return validScalar(result);
}

/**
 * Read bounded Git anchors for a source-read observation. The target file is
 * protected independently by descriptor identity and its complete-byte hash.
 * `includeGitStatus:false` is a content-only observation and never implies a
 * clean worktree. Batch observations use tracked status only; the explicit
 * full snapshot tool remains responsible for tracked plus untracked coverage.
 */
type ReadObservationOptions = { runGit?: typeof runGit; includeGitStatus?: boolean; coalesce?: boolean };
const readAnchorFlights = new Map<string, Promise<ReadObservationAnchors>>();

async function observeReadAnchorsAtCanonicalRoot(
  canonicalRoot: string,
  scope: ReadObservationAnchors["scope"],
  run: typeof runGit,
  includeGitStatus: boolean,
): Promise<ReadObservationAnchors> {
  const observedAt = new Date().toISOString();
  let worktreeIdentity: ReadObservationAnchors["worktreeIdentity"] = {
    status: "NOT_PROVEN", pathDigest: null, device: null, inode: null,
  };
  try {
    const stat = await fs.stat(canonicalRoot, { bigint: true });
    if (!stat.isDirectory()) throw new Error("ROOT_NOT_DIRECTORY");
    worktreeIdentity = {
      status: "PROVEN",
      pathDigest: createHash("sha256").update(canonicalRoot, "utf8").digest("hex"),
      device: String(stat.dev),
      inode: String(stat.ino),
    };
  } catch {
    return {
      observedAt, scope, headAnchor: null, statusDigest: null, statusDigestScope: "UNAVAILABLE",
      observationId: null, observationCoherence: "NOT_PROVEN", gitProbeStatus: "FAILED", worktreeIdentity,
    };
  }

  const unavailable = (
    gitProbeStatus: ReadObservationAnchors["gitProbeStatus"],
    observationCoherence: ReadObservationAnchors["observationCoherence"] = "NOT_PROVEN",
  ): ReadObservationAnchors => ({
    observedAt, scope, headAnchor: null, statusDigest: null, statusDigestScope: "UNAVAILABLE",
    observationId: null, observationCoherence, gitProbeStatus, worktreeIdentity,
  });
  if (!includeGitStatus) return unavailable("NOT_REQUESTED", "PARTIAL");
  // This is only a conservative preflight, not an authority decision.
  try {
    await fs.lstat(path.join(canonicalRoot, ".git"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return unavailable("NOT_A_REPOSITORY", "PARTIAL");
    return unavailable("FAILED", "PARTIAL");
  }

  try {
    // Keep the HEAD bracket sequential so a moving ref cannot look coherent.
    const headBefore = await run(canonicalRoot, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], SCALAR_BUDGET);
    const status = await run(canonicalRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=no"], READ_ANCHOR_STATUS_BUDGET);
    const headAfter = await run(canonicalRoot, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], SCALAR_BUDGET);
    const headBeforeValue = validScalar(headBefore);
    const headAfterValue = validScalar(headAfter);
    const statusDigest = status.semanticOutputUsable ? genesisInheritedStatusDigest(status.stdout) : null;
    const statusDigestScope = statusDigest ? "TRACKED_ONLY" as const : "UNAVAILABLE" as const;
    const gitProbeStatus: ReadObservationAnchors["gitProbeStatus"] =
      [headBefore, status, headAfter].some(result => result.timeoutTriggered || result.primaryOutcome === "TIMED_OUT")
        ? "TIMED_OUT"
        : [headBefore, status, headAfter].every(result => result.semanticOutputUsable)
          ? "COMPLETE"
          : "FAILED";
    const coherent = headBeforeValue !== null && headAfterValue !== null && headBeforeValue === headAfterValue && statusDigest !== null;
    const observationId = coherent
      ? createHash("sha256")
        .update(canonicalRoot, "utf8").update("\0").update(scope, "utf8").update("\0")
        .update(headBeforeValue, "utf8").update("\0").update(statusDigestScope, "utf8").update("\0")
        .update(status.stdout).update("\0").update(observedAt, "utf8").update("\0")
        .update(randomUUID(), "utf8").digest("hex")
      : null;
    return {
      observedAt, scope, headAnchor: headBeforeValue, statusDigest, statusDigestScope, observationId,
      observationCoherence: coherent ? "COHERENT" : "PARTIAL", gitProbeStatus, worktreeIdentity,
    };
  } catch {
    return unavailable("FAILED", "PARTIAL");
  }
}

export async function observeReadAnchors(
  rootPath: string,
  scopeOrOptions?: ReadObservationAnchors["scope"] | ReadObservationOptions,
): Promise<ReadObservationAnchors> {
  const options = typeof scopeOrOptions === "object" && scopeOrOptions !== null ? scopeOrOptions : {};
  const scope = typeof scopeOrOptions === "string" ? scopeOrOptions : "FILE_AFTER_READ";
  const run = options.runGit ?? runGit;
  let canonicalRoot: string;
  try { canonicalRoot = await fs.realpath(rootPath); } catch {
    return {
      observedAt: new Date().toISOString(), scope, headAnchor: null, statusDigest: null,
      statusDigestScope: "UNAVAILABLE", observationId: null, observationCoherence: "NOT_PROVEN",
      gitProbeStatus: "FAILED", worktreeIdentity: { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null },
    };
  }

  // Single-flight applies only to the implicit legacy call. Explicit FILE or
  // BATCH reads receive independent observation IDs; no result is reused
  // across tool calls or batches.
  const shouldCoalesce = options.coalesce ?? (scopeOrOptions === undefined && options.runGit === undefined);
  const includeGitStatus = options.includeGitStatus !== false;
  if (!shouldCoalesce) return observeReadAnchorsAtCanonicalRoot(canonicalRoot, scope, run, includeGitStatus);
  const flightKey = `${canonicalRoot}\0${scope}\0${includeGitStatus ? "git" : "content"}`;
  const active = readAnchorFlights.get(flightKey);
  if (active) return active;
  const pending = observeReadAnchorsAtCanonicalRoot(canonicalRoot, scope, run, includeGitStatus);
  readAnchorFlights.set(flightKey, pending);
  try { return await pending; }
  finally { if (readAnchorFlights.get(flightKey) === pending) readAnchorFlights.delete(flightKey); }
}

async function desktopStatusProbeIsSafe(root: string): Promise<boolean> {
  // Git status can invoke clean filters or inspect submodules. A Desktop
  // anchor request grants neither external execution nor recursion.
  const filters = await runGit(root, ["config", "--includes", "--null", "--name-only", "--get-regexp", "^filter\\."], SCALAR_BUDGET);
  const noFilters = filters.primaryOutcome === "NONZERO_EXIT" && filters.exitCode === 1 && filters.stdout.length === 0
    && filters.stderr.length === 0 && !filters.timeoutTriggered && !filters.stdoutLimitExceeded && !filters.stderrLimitExceeded;
  if (!noFilters && !filters.semanticOutputUsable) return false;
  const index = await runGit(root, ["ls-files", "--stage", "-z"], PATH_SET_BUDGET);
  if (!index.semanticOutputUsable) return false;
  const paths: string[] = [];
  for (const record of splitNul(index.stdout)) {
    const text = record.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(record)) return false;
    const match = /^(?:100644|100755|120000) (?:[a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/su.exec(text);
    if (!match) return false;
    paths.push(match[1]!);
  }
  if (noFilters || paths.length === 0) return true;

  // Global Git LFS configuration is common even in repositories that do not
  // use it. Inspect attributes without executing filters. Bound argument size
  // and reject incomplete responses or any path with a filter attribute.
  const batches: string[][] = [];
  let batch: string[] = [], bytes = 0;
  for (const file of paths) {
    const size = Buffer.byteLength(file, "utf8") + 1;
    if (size > 16 * 1024) return false;
    if (bytes + size > 16 * 1024 && batch.length > 0) {
      batches.push(batch); batch = []; bytes = 0;
    }
    batch.push(file); bytes += size;
  }
  if (batch.length) batches.push(batch);
  if (batches.length > 64) return false;
  for (let offset = 0; offset < batches.length; offset += 4) {
    const group = batches.slice(offset, offset + 4);
    const results = await Promise.all(group.map(files => runGit(root, ["check-attr", "-z", "filter", "--", ...files], PATH_SET_BUDGET)));
    for (let index = 0; index < results.length; index += 1) {
      const result = results[index]!, files = group[index]!;
      if (!result.semanticOutputUsable) return false;
      const values = splitNul(result.stdout);
      if (values.length !== files.length * 3) return false;
      for (let n = 0; n < files.length; n += 1) {
        if (values[n * 3]!.toString("utf8") !== files[n]
          || values[n * 3 + 1]!.toString("utf8") !== "filter"
          || !["unspecified", "unset"].includes(values[n * 3 + 2]!.toString("utf8"))) return false;
      }
    }
  }
  return true;
}

/** Desktop's bounded root observation excludes configured Git filters. */
export async function observeDesktopRootReadAnchors(root: string): Promise<ReadObservationAnchors | null> {
  try {
    if (await fs.realpath(root) !== root || !await desktopStatusProbeIsSafe(root)) return null;
    return await observeReadAnchors(root);
  } catch {
    return null;
  }
}

export async function observeRegisteredWriterReadAnchors(input: {
  readonly repositoryRoot: string;
  readonly writerIdentity: { readonly pathDigest: string; readonly device: string; readonly inode: string };
  readonly expectedHead: string;
}): Promise<ReadObservationAnchors | null> {
  const { repositoryRoot, writerIdentity, expectedHead } = input;
  if (!/^[a-f0-9]{64}$/u.test(writerIdentity.pathDigest)
    || !/^\d{1,32}$/u.test(writerIdentity.device) || !/^\d{1,32}$/u.test(writerIdentity.inode)
    || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(expectedHead)) return null;
  try {
    const root = await fs.realpath(repositoryRoot);
    if (root !== repositoryRoot) return null;
    const findWriter = async (): Promise<string[] | null> => {
      const listed = await runGit(root, ["worktree", "list", "--porcelain", "-z"], PATH_SET_BUDGET);
      if (!listed.semanticOutputUsable || !Buffer.from(listed.stdout.toString("utf8"), "utf8").equals(listed.stdout)) return null;
      const text = listed.stdout.toString("utf8");
      if (!text.endsWith("\0\0")) return null;
      const entries = text.slice(0, -2).split("\0\0").map(entry => entry.split("\0"));
      const matches = entries.filter(fields => {
        const entry = fields[0];
        if (!entry?.startsWith("worktree ")) return false;
        const candidate = entry.slice("worktree ".length);
        return path.isAbsolute(candidate) && path.resolve(candidate) === candidate
          && createHash("sha256").update(candidate, "utf8").digest("hex") === writerIdentity.pathDigest;
      });
      return matches.length === 1 ? matches[0]! : null;
    };
    const fields = await findWriter();
    if (!fields) return null;
    const candidate = path.resolve(fields[0]!.slice("worktree ".length));
    if (candidate === root || fields.some(field => field === "bare" || field.startsWith("prunable") || field.startsWith("locked"))
      || fields.filter(field => field.startsWith("HEAD ")).length !== 1
      || fields.find(field => field.startsWith("HEAD ")) !== `HEAD ${expectedHead}`) return null;
    const canonical = await fs.realpath(candidate);
    if (canonical !== candidate) return null;
    const stat = await fs.stat(canonical, { bigint: true });
    if (!stat.isDirectory() || String(stat.dev) !== writerIdentity.device || String(stat.ino) !== writerIdentity.inode) return null;
    const commonDir = async (rootPath: string): Promise<string | null> => {
      const value = validScalar(await runGit(rootPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"], SCALAR_BUDGET));
      return value && path.isAbsolute(value) ? await fs.realpath(value) : null;
    };
    const repositoryCommon = await commonDir(root);
    if (!repositoryCommon || await commonDir(canonical) !== repositoryCommon) return null;
    if (!await desktopStatusProbeIsSafe(canonical)) return null;
    const anchors = await observeReadAnchors(canonical);
    const after = await fs.stat(canonical, { bigint: true });
    const finalFields = await findWriter();
    if (!finalFields || JSON.stringify(finalFields) !== JSON.stringify(fields)
      || await fs.realpath(canonical) !== canonical || after.dev !== stat.dev || after.ino !== stat.ino
      || await commonDir(canonical) !== repositoryCommon || await commonDir(root) !== repositoryCommon
      || anchors.observationCoherence !== "COHERENT" || anchors.gitProbeStatus !== "COMPLETE"
      || anchors.headAnchor !== expectedHead || anchors.worktreeIdentity.status !== "PROVEN"
      || anchors.worktreeIdentity.pathDigest !== writerIdentity.pathDigest
      || anchors.worktreeIdentity.device !== writerIdentity.device
      || anchors.worktreeIdentity.inode !== writerIdentity.inode) return null;
    return anchors;
  } catch {
    return null;
  }
}

export interface ReadonlyGitSourceScopeRecord {
  readonly path: string;
  readonly tracked: boolean;
  readonly indexStatus: string | null;
  readonly worktreeStatus: string | null;
}

/**
 * Observe Git identity and status only for an explicit bounded source-file
 * set. This is useful when a parent worktree has unrelated untracked
 * directory rollups on a network share: the observer proves the requested
 * source files without claiming the entire worktree status is complete.
 */
export interface ReadonlyGitSourceScopeSnapshot {
  readonly rootPath: string;
  readonly sourcePaths: readonly string[];
  readonly branch: string | null;
  readonly head: string | null;
  readonly sourceRecords: readonly ReadonlyGitSourceScopeRecord[];
  readonly observedSourcePaths: readonly string[];
  readonly completeness: "COMPLETE" | "PARTIAL";
  readonly observationCoherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
  readonly statusDigest: string | null;
  readonly statusDigestScope: "EXACT_SOURCE_PATH_SET" | "UNAVAILABLE";
  readonly worktreeIdentity: ReadObservationAnchors["worktreeIdentity"];
  readonly observationId: string | null;
  readonly observedAt: string;
  readonly observationElapsedMs: number;
  readonly gitPhaseTimings: Array<GitCommandComponentOutcome & { phase: ReadonlyGitSourcePhaseName }>;
}

function parseLsFilesStagePaths(stdout: Buffer): { paths: Set<string>; stages: Map<string, Set<string>> } | null {
  const paths = new Set<string>();
  const stages = new Map<string, Set<string>>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (const field of splitNul(stdout)) {
      const tab = field.indexOf(0x09);
      if (tab <= 0 || tab === field.length - 1) return null;
      const metadata = field.subarray(0, tab).toString("ascii").split(" ");
      if (metadata.length !== 3 || !/^[0-7]{6}$/u.test(metadata[0] ?? "") || !/^[a-f0-9]+$/iu.test(metadata[1] ?? "") || !/^[0-3]$/u.test(metadata[2] ?? "")) return null;
      const sourcePath = decoder.decode(field.subarray(tab + 1));
      const stageSet = stages.get(sourcePath) ?? new Set<string>();
      stageSet.add(metadata[2]!);
      stages.set(sourcePath, stageSet);
      if (metadata[2] === "0") paths.add(sourcePath);
    }
  } catch {
    return null;
  }
  return { paths, stages };
}

export async function observeReadonlyGitSourceScope(input: {
  rootPath: string;
  sourcePaths: readonly string[];
}): Promise<ReadonlyGitSourceScopeSnapshot> {
  const observationStartedAt = performance.now();
  const observedAt = new Date().toISOString();
  let rootPath: string;
  let worktreeIdentity: ReadObservationAnchors["worktreeIdentity"] = { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null };
  try {
    rootPath = await fs.realpath(input.rootPath);
    const stat = await fs.stat(rootPath, { bigint: true });
    if (!stat.isDirectory()) throw new Error("ROOT_NOT_DIRECTORY");
    worktreeIdentity = {
      status: "PROVEN",
      pathDigest: createHash("sha256").update(rootPath, "utf8").digest("hex"),
      device: String(stat.dev),
      inode: String(stat.ino),
    };
  } catch {
    return {
      rootPath: input.rootPath,
      sourcePaths: [],
      branch: null,
      head: null,
      sourceRecords: [],
      observedSourcePaths: [],
      completeness: "PARTIAL",
      observationCoherence: "NOT_PROVEN",
      statusDigest: null,
      statusDigestScope: "UNAVAILABLE",
      worktreeIdentity,
      observationId: null,
      observedAt,
      observationElapsedMs: Math.round(performance.now() - observationStartedAt),
      gitPhaseTimings: [],
    };
  }

  const sourcePaths = [...new Set(input.sourcePaths)];
  const validPaths = sourcePaths.length > 0 && sourcePaths.length <= 20 && sourcePaths.every(sourcePath => {
    const normalized = sourcePath.replaceAll("\\", "/");
    return normalized === sourcePath
      && !path.posix.isAbsolute(normalized)
      && normalized !== "."
      && !normalized.split("/").some(segment => segment === "" || segment === "." || segment === "..")
      && !/[\u0000\r\n]/u.test(normalized);
  });
  if (!validPaths) {
    return {
      rootPath,
      sourcePaths,
      branch: null,
      head: null,
      sourceRecords: [],
      observedSourcePaths: [],
      completeness: "PARTIAL",
      observationCoherence: "NOT_PROVEN",
      statusDigest: null,
      statusDigestScope: "UNAVAILABLE",
      worktreeIdentity,
      observationId: null,
      observedAt,
      observationElapsedMs: Math.round(performance.now() - observationStartedAt),
      gitPhaseTimings: [],
    };
  }

  const literalPathspecs = sourcePaths.map(sourcePath => `:(literal)${sourcePath}`);
  const [inside, top, branch, headBefore, status, indexPaths, headAfter] = await Promise.all([
    runGit(rootPath, ["rev-parse", "--is-inside-work-tree"], SCALAR_BUDGET),
    runGit(rootPath, ["rev-parse", "--show-toplevel"], SCALAR_BUDGET),
    runGit(rootPath, ["branch", "--show-current"], SCALAR_BUDGET),
    runGit(rootPath, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], SCALAR_BUDGET),
    runGit(rootPath, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...literalPathspecs], PATH_SET_BUDGET),
    runGit(rootPath, ["ls-files", "--stage", "-z", "--", ...literalPathspecs], PATH_SET_BUDGET),
    runGit(rootPath, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], SCALAR_BUDGET),
  ]);
  const rootTop = validScalar(top);
  const branchValue = validScalar(branch);
  const headBeforeValue = validScalar(headBefore);
  const headAfterValue = validScalar(headAfter);
  let canonicalTop: string | null = null;
  if (rootTop) canonicalTop = await fs.realpath(rootTop).catch(() => null);
  const statusRecords = status.semanticOutputUsable ? parsePorcelainStatusV1Z(status.stdout) : null;
  const indexRecords = indexPaths.semanticOutputUsable ? parseLsFilesStagePaths(indexPaths.stdout) : null;
  const statusByPath = new Map<string, StatusPathRecord>();
  if (statusRecords) {
    for (const record of statusRecords) {
      try {
        statusByPath.set(new TextDecoder("utf-8", { fatal: true }).decode(record.pathBytes), record);
      } catch {
        // An undecodable requested path cannot be safely bound.
      }
    }
  }
  const sourceRecords: ReadonlyGitSourceScopeRecord[] = sourcePaths.map(sourcePath => {
    const tracked = indexRecords?.paths.has(sourcePath) === true;
    const record = statusByPath.get(sourcePath);
    const isUntracked = record?.indexStatus === "?" && record.worktreeStatus === "?";
    return {
      path: sourcePath,
      tracked: tracked || isUntracked,
      indexStatus: record?.indexStatus ?? (tracked ? " " : null),
      worktreeStatus: record?.worktreeStatus ?? (tracked ? " " : null),
    };
  });
  const observedSourcePaths = sourceRecords.filter(record => record.tracked || record.indexStatus !== null || record.worktreeStatus !== null).map(record => record.path);
  const allSourcesObserved = sourcePaths.every(sourcePath => observedSourcePaths.includes(sourcePath));
  const complete = validScalar(inside) === "true"
    && canonicalTop === rootPath
    && branchValue !== null
    && headBeforeValue !== null
    && headAfterValue === headBeforeValue
    && status.semanticOutcome === "RESOLVED"
    && status.semanticOutputUsable
    && indexPaths.semanticOutcome === "RESOLVED"
    && indexPaths.semanticOutputUsable
    && indexRecords !== null
    && allSourcesObserved;
  const statusDigest = status.semanticOutputUsable
    ? createHash("sha256").update("readonly-git-source-scope-v1\0").update(rootPath).update("\0").update(sourcePaths.slice().sort().join("\0")).update("\0").update(status.stdout).digest("hex")
    : null;
  const coherent = complete && statusDigest !== null && worktreeIdentity.status === "PROVEN";
  const observationId = coherent
    ? createHash("sha256")
      .update(rootPath).update("\0").update(branchValue).update("\0")
      .update(headBeforeValue).update("\0").update(statusDigest).update("\0")
      .update(observedAt).update("\0").update(randomUUID()).digest("hex")
    : null;
  return {
    rootPath,
    sourcePaths,
    branch: branchValue,
    head: headBeforeValue,
    sourceRecords,
    observedSourcePaths,
    completeness: complete ? "COMPLETE" : "PARTIAL",
    observationCoherence: coherent ? "COHERENT" : complete ? "PARTIAL" : "NOT_PROVEN",
    statusDigest,
    statusDigestScope: statusDigest ? "EXACT_SOURCE_PATH_SET" : "UNAVAILABLE",
    worktreeIdentity,
    observationId,
    observedAt,
    observationElapsedMs: Math.round(performance.now() - observationStartedAt),
    gitPhaseTimings: [
      gitPhaseOutcome("git_worktree_check", inside),
      gitPhaseOutcome("git_top_level", top),
      gitPhaseOutcome("branch", branch),
      gitPhaseOutcome("head_before", headBefore),
      gitPhaseOutcome("head_after", headAfter),
      gitPhaseOutcome("source_status", status),
      gitPhaseOutcome("source_index_paths", indexPaths),
    ],
  };
}

/** Freeze the Genesis inherited-status claim at the raw-byte boundary. */
export function genesisInheritedStatusDigest(rawPorcelainBytes: Uint8Array): string {
  return createHash("sha256").update(rawPorcelainBytes).digest("hex");
}

function validScalar(result: CommandProjection): string | null {
  if (!result.semanticOutputUsable) return null;
  const text = result.stdout.toString("utf8");
  if (text.includes("�") || text.includes("\0")) return null;
  const trimmed = text.trim(); return trimmed === "" ? null : trimmed;
}
function stability(before: CommandProjection, after: CommandProjection): "STABLE" | "CHANGED" | "UNKNOWN" { const a=validScalar(before), b=validScalar(after); return a===null||b===null?"UNKNOWN":a===b?"STABLE":"CHANGED"; }
function localVsComparison(result: CommandProjection): ReadonlyGitSnapshot["localVsComparisonRef"] {
  const value = validScalar(result);
  if (!value) return "NOT_PROVEN";
  const match = /^(\d+)\s+(\d+)$/.exec(value);
  if (!match) return "NOT_PROVEN";
  const localOnly = Number(match[1]);
  const comparisonOnly = Number(match[2]);
  if (!Number.isSafeInteger(localOnly) || !Number.isSafeInteger(comparisonOnly)) return "NOT_PROVEN";
  if (localOnly === 0 && comparisonOnly === 0) return "ALIGNED";
  if (localOnly > 0 && comparisonOnly === 0) return "AHEAD";
  if (localOnly === 0 && comparisonOnly > 0) return "BEHIND";
  if (localOnly > 0 && comparisonOnly > 0) return "DIVERGED";
  return "NOT_PROVEN";
}
function comparisonResult(result: CommandProjection): CommandProjection {
  if (result.primaryOutcome === "NONZERO_EXIT") return { ...result, semanticOutcome:"UNRESOLVED", semanticOutputUsable:false };
  if (result.semanticOutputUsable && validScalar(result) === null) return { ...result, semanticOutcome:"INVALID_OUTPUT", semanticOutputUsable:false };
  return result;
}
function parseRecords<T>(
  result: CommandProjection,
  parser: (bytes: Buffer) => T[],
  source: RecordsProjection<T>["source"] = "GIT_DIFF",
): RecordsProjection<T> {
  if (!result.semanticOutputUsable) return { ...result, records: null, source };
  try { return { ...result, records: parser(result.stdout), source }; }
  catch { return { ...result, semanticOutcome: "INVALID_OUTPUT", semanticOutputUsable: false, records: null, source }; }
}

function combineStatusComponents(trackedResult: CommandProjection, untrackedResult: CommandProjection): RecordsProjection<StatusPathRecord> {
  const tracked = parseRecords(trackedResult, parsePorcelainStatusV1Z, "GIT_STATUS");
  let untrackedRecords: StatusPathRecord[] | null = null;
  let untrackedParseFailed = false;
  if (untrackedResult.semanticOutputUsable) {
    try { untrackedRecords = parseUntrackedPathsV1Z(untrackedResult.stdout); }
    catch { untrackedParseFailed = true; }
  }
  const semanticOutputUsable = tracked.semanticOutputUsable && tracked.records !== null &&
    untrackedResult.semanticOutputUsable && !untrackedParseFailed && untrackedRecords !== null;
  const failedComponent = !tracked.semanticOutputUsable || tracked.records === null ? tracked : untrackedResult;
  const semanticOutcome = semanticOutputUsable
    ? "RESOLVED"
    : untrackedParseFailed
      ? "INVALID_OUTPUT"
      : !tracked.semanticOutputUsable || tracked.records === null
        ? tracked.semanticOutcome
        : untrackedResult.semanticOutcome;
  const combinedEvidence = Buffer.concat([
    Buffer.from("PLANLOOP_GIT_STATUS_COMPONENTS_V1\0TRACKED\0", "utf8"),
    trackedResult.stdout,
    Buffer.from("\0UNTRACKED\0", "utf8"),
    untrackedResult.stdout,
  ]);
  const records = semanticOutputUsable
    ? [...tracked.records!, ...untrackedRecords!].sort((left, right) => {
      const byPath = Buffer.compare(left.pathBytes, right.pathBytes);
      if (byPath !== 0) return byPath;
      const leftStatus = `${left.indexStatus}${left.worktreeStatus}`;
      const rightStatus = `${right.indexStatus}${right.worktreeStatus}`;
      return leftStatus < rightStatus ? -1 : leftStatus > rightStatus ? 1 : 0;
    })
    : null;
  const componentOutcomes = [
    gitPhaseOutcome("tracked_status", tracked),
    gitPhaseOutcome("untracked_paths", {
      ...untrackedResult,
      semanticOutcome: untrackedParseFailed ? "INVALID_OUTPUT" : untrackedResult.semanticOutcome,
      semanticOutputUsable: untrackedResult.semanticOutputUsable && !untrackedParseFailed,
    }),
  ];
  return {
    primaryOutcome: semanticOutputUsable ? "SUCCESS" : failedComponent.primaryOutcome,
    semanticOutcome,
    elapsedMs: Math.max(trackedResult.elapsedMs, untrackedResult.elapsedMs),
    stdout: combinedEvidence,
    stderr: Buffer.concat([trackedResult.stderr, untrackedResult.stderr]),
    exitCode: semanticOutputUsable ? 0 : failedComponent.exitCode,
    terminationSignal: failedComponent.terminationSignal,
    stdoutLimitExceeded: trackedResult.stdoutLimitExceeded || untrackedResult.stdoutLimitExceeded,
    stderrLimitExceeded: trackedResult.stderrLimitExceeded || untrackedResult.stderrLimitExceeded,
    timeoutTriggered: trackedResult.timeoutTriggered || untrackedResult.timeoutTriggered,
    semanticOutputUsable,
    records,
    source: "GIT_STATUS_AND_LS_FILES",
    componentOutcomes,
  };
}

export async function observeReadonlyGit(input: { rootPath: string; comparisonRef: string }): Promise<ReadonlyGitSnapshot> {
  if (!input.comparisonRef?.trim()) throw new Error("COMPARISON_REF_REQUIRED");
  const observationStartedAt = performance.now();
  let rootPath: string;
  try { rootPath = await fs.realpath(input.rootPath); } catch { throw new Error("REQUESTED_ROOT_REALPATH_FAILED"); }
  const stat = await fs.stat(rootPath).catch(() => null); if (!stat?.isDirectory()) throw new Error("REQUESTED_ROOT_NOT_DIRECTORY");
  const worktreeIdentity = {
    status: "PROVEN" as const,
    pathDigest: createHash("sha256").update(rootPath).digest("hex"),
    device: typeof stat.dev === "number" || typeof stat.dev === "bigint" ? String(stat.dev) : null,
    inode: typeof stat.ino === "number" || typeof stat.ino === "bigint" ? String(stat.ino) : null,
    locationRevision: null,
  };
  const worktree = await runGit(rootPath,["rev-parse","--is-inside-work-tree"],SCALAR_BUDGET);
  const worktreeText = validScalar(worktree);
  if (worktree.primaryOutcome === "NONZERO_EXIT") throw new Error("NOT_GIT_REPOSITORY");
  if (worktree.primaryOutcome !== "SUCCESS" || !worktree.semanticOutputUsable) throw new GitObservationPhaseError("git_worktree_check", worktree, Math.round(performance.now() - observationStartedAt));
  if (worktreeText === null) throw new GitObservationPhaseError("git_worktree_check", { ...worktree, semanticOutcome: "INVALID_OUTPUT", semanticOutputUsable: false }, Math.round(performance.now() - observationStartedAt));
  if (worktreeText === "false") throw new Error("NOT_GIT_WORKTREE");
  if (worktreeText !== "true") throw new GitObservationPhaseError("git_worktree_check", { ...worktree, semanticOutcome: "INVALID_OUTPUT", semanticOutputUsable: false }, Math.round(performance.now() - observationStartedAt));
  const top = await runGit(rootPath,["rev-parse","--show-toplevel"],SCALAR_BUDGET); const topText=validScalar(top);
  if (!topText) throw new GitObservationPhaseError("git_top_level", top.semanticOutputUsable ? { ...top, semanticOutcome: "INVALID_OUTPUT", semanticOutputUsable: false } : top, Math.round(performance.now() - observationStartedAt));
  let canonicalTop: string; try { canonicalTop=await fs.realpath(topText); } catch { throw new Error("GIT_TOP_LEVEL_REALPATH_FAILED"); }
  if (canonicalTop !== rootPath) throw new Error("REQUESTED_ROOT_NOT_GIT_TOP_LEVEL");
  const comparisonRefIsHead = input.comparisonRef === "HEAD";
  const refArgs=["rev-parse","--verify","--end-of-options",`${input.comparisonRef}^{commit}`] as const;
const [branch,headBefore,comparisonBeforeRaw,trackedStatusBase,untrackedBase]=await Promise.all([
    runGit(rootPath,["branch","--show-current"],SCALAR_BUDGET),runGit(rootPath,["rev-parse","--verify","--end-of-options","HEAD^{commit}"],SCALAR_BUDGET),
    comparisonRefIsHead ? Promise.resolve(null) : runGit(rootPath,refArgs,SCALAR_BUDGET),
    runGit(rootPath,["status","--porcelain=v1","-z","--untracked-files=no"],PATH_SET_BUDGET),
    runGit(rootPath,["ls-files","--others","--exclude-standard","--directory","--no-empty-directory","-z"],PATH_SET_BUDGET),
  ]);
  const status=combineStatusComponents(trackedStatusBase,untrackedBase);
  const stagedNeedsExactDiff=statusNeedsExactDiff(status.records,"indexStatus");
  const unstagedNeedsExactDiff=statusNeedsExactDiff(status.records,"worktreeStatus");
  const [unstagedBase,stagedBase]=await Promise.all([
    unstagedNeedsExactDiff?runGit(rootPath,["diff","--no-ext-diff","--no-textconv","--no-color","--name-status","-z"],PATH_SET_BUDGET):Promise.resolve(null),
    stagedNeedsExactDiff?runGit(rootPath,["diff","--cached","--no-ext-diff","--no-textconv","--no-color","--name-status","-z"],PATH_SET_BUDGET):Promise.resolve(null),
  ]);
  const unstagedDiff=unstagedNeedsExactDiff&&unstagedBase
    ?parseRecords(unstagedBase,parseNameStatusZ,"GIT_DIFF")
    :statusDerivedDiff(status,"worktreeStatus");
  const stagedDiff=stagedNeedsExactDiff&&stagedBase
    ?parseRecords(stagedBase,parseNameStatusZ,"GIT_DIFF")
    :statusDerivedDiff(status,"indexStatus");
  const [headAfter,comparisonAfterRaw,relationship]=await Promise.all([
    runGit(rootPath,["rev-parse","--verify","--end-of-options","HEAD^{commit}"],SCALAR_BUDGET),
    comparisonRefIsHead ? Promise.resolve(null) : runGit(rootPath,refArgs,SCALAR_BUDGET),
    comparisonRefIsHead ? Promise.resolve(null) : runGit(rootPath,["rev-list","--left-right","--count","--end-of-options",`HEAD...${input.comparisonRef}`],SCALAR_BUDGET),
  ]);
  const comparisonBefore=comparisonResult(comparisonBeforeRaw ?? headBefore), comparisonAfter=comparisonResult(comparisonAfterRaw ?? headAfter);
  const observationComplete=[status,unstagedDiff,stagedDiff].every(item=>item.records!==null);
  const untrackedStatusGranularity=status.records===null?"UNAVAILABLE" as const:containsUntrackedDirectoryRollup(status.records)?"DIRECTORY_ROLLUP" as const:"FILE_LEVEL" as const;
  const anchorsComplete=[headBefore,headAfter,comparisonBefore,comparisonAfter].every(item=>item.semanticOutcome==="RESOLVED"&&validScalar(item)!==null);
  const branchComplete=branch.semanticOutcome==="RESOLVED"&&branch.semanticOutputUsable;
  const relationshipComplete=relationship===null||relationship.semanticOutcome==="RESOLVED"&&relationship.semanticOutputUsable;
  const complete=observationComplete&&anchorsComplete&&branchComplete&&relationshipComplete&&untrackedStatusGranularity==="FILE_LEVEL";
  const dirty=observationComplete&&[status,unstagedDiff,stagedDiff].some(item=>item.records!.length>0);
  const head=validScalar(headBefore), comparison=validScalar(comparisonBefore);
  const observedAt = new Date().toISOString();
  // This versioned composite is built from tracked porcelain plus Git's
  // exclude-standard untracked-path list, which may contain directory rollups.
  const statusDigest = status.semanticOutputUsable
    ? createHash("sha256").update(status.stdout).digest("hex")
    : null;
  const observationCoherence = complete && stability(headBefore, headAfter) === "STABLE" && stability(comparisonBefore, comparisonAfter) === "STABLE"
    ? "COHERENT" as const
    : complete ? "PARTIAL" as const : "NOT_PROVEN" as const;
  const observationId = createHash("sha256")
    .update(rootPath).update("\0").update(input.comparisonRef).update("\0")
    .update(headBefore.stdout).update("\0").update(comparisonBefore.stdout).update("\0")
    .update(status.stdout).update("\0")
    .update(unstagedDiff.source).update("\0").update(unstagedBase?.stdout ?? Buffer.alloc(0)).update("\0")
    .update(stagedDiff.source).update("\0").update(stagedBase?.stdout ?? Buffer.alloc(0))
    .update("\0").update(headAfter.stdout).update("\0").update(comparisonAfter.stdout).update("\0").update(observedAt)
    .digest("hex");
  const localVsComparisonRef = comparisonRefIsHead ? "ALIGNED" as const : localVsComparison(relationship!);
  const gitPhaseTimings = [
    gitPhaseOutcome("git_worktree_check", worktree),
    gitPhaseOutcome("git_top_level", top),
    gitPhaseOutcome("branch", branch),
    gitPhaseOutcome("head_before", headBefore),
    ...(comparisonBeforeRaw ? [gitPhaseOutcome("comparison_ref_before", comparisonBeforeRaw)] : []),
    gitPhaseOutcome("head_after", headAfter),
    ...(comparisonAfterRaw ? [gitPhaseOutcome("comparison_ref_after", comparisonAfterRaw)] : []),
    ...(relationship ? [gitPhaseOutcome("commit_relationship", relationship)] : []),
  ];
  return { rootPath,comparisonRef:input.comparisonRef,branch,headBefore,comparisonBefore,status,unstagedDiff,stagedDiff,headAfter,comparisonAfter,
    relationship, completeness:complete?"COMPLETE":"PARTIAL",untrackedStatusGranularity,
    cleanliness:dirty&&anchorsComplete&&branchComplete&&relationshipComplete?"DIRTY":observationCoherence==="COHERENT"?"CLEAN":"UNKNOWN",
    headStability:stability(headBefore,headAfter),comparisonRefStability:stability(comparisonBefore,comparisonAfter),alignment:head&&comparison?head===comparison?"EQUAL":"DIFFERENT":"UNKNOWN",
    observationId, observedAt, observationElapsedMs:Math.round(performance.now() - observationStartedAt), gitPhaseTimings,
    observationSource:"LOCAL_READONLY_GIT", observationCoherence, statusDigest,
    localVsComparisonRef, worktreeIdentity };
}
