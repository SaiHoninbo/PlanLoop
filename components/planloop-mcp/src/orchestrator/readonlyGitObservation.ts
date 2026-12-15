import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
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
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number | null;
  terminationSignal: NodeJS.Signals | null;
  stdoutLimitExceeded: boolean;
  stderrLimitExceeded: boolean;
  timeoutTriggered: boolean;
  semanticOutputUsable: boolean;
}

export interface ReadonlyGitSnapshot {
  rootPath: string;
  comparisonRef: string;
  branch: CommandProjection;
  headBefore: CommandProjection;
  comparisonBefore: CommandProjection;
  status: CommandProjection & { records: StatusPathRecord[] | null };
  unstagedDiff: CommandProjection & { records: DiffPathRecord[] | null };
  stagedDiff: CommandProjection & { records: DiffPathRecord[] | null };
  headAfter: CommandProjection;
  comparisonAfter: CommandProjection;
  completeness: "COMPLETE" | "PARTIAL";
  cleanliness: "CLEAN" | "DIRTY" | "UNKNOWN";
  headStability: "STABLE" | "CHANGED" | "UNKNOWN";
  comparisonRefStability: "STABLE" | "CHANGED" | "UNKNOWN";
  alignment: "EQUAL" | "DIFFERENT" | "UNKNOWN";
  observationId?: string;
  observedAt?: string;
  observationSource?: "LOCAL_READONLY_GIT";
  observationCoherence?: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
  statusDigest?: string | null;
  localVsComparisonRef?: "ALIGNED" | "AHEAD" | "BEHIND" | "DIVERGED" | "NOT_PROVEN";
  worktreeIdentity?: { status: "PROVEN" | "PARTIAL" | "NOT_PROVEN"; pathDigest: string | null; device: string | null; inode: string | null; locationRevision?: number | null };
}

/**
 * A small repository observation used by decision-grade file reads.  This is
 * deliberately narrower than ReadonlyGitSnapshot: it anchors a read to the
 * observed worktree/HEAD/status without claiming an immutable filesystem
 * snapshot or source-revision identity.
 */
export interface ReadObservationAnchors {
  readonly observedAt: string;
  readonly headAnchor: string | null;
  readonly statusDigest: string | null;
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
  return new Promise(resolve => {
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), terminal: PrimaryOutcome | null = null;
    let stdoutLimitExceeded = false, stderrLimitExceeded = false, timeoutTriggered = false, settled = false;
    let terminationScheduled = false;
    const latch = (outcome: PrimaryOutcome): void => { terminal ??= outcome; };
    let child: ChildProcess;
    try { child = (input.spawnProcess ?? productionSpawn)(input.executable, input.argv, { env: input.env }); }
    catch { resolve({ primaryOutcome:"SPAWN_FAILED", semanticOutcome:"COMMAND_FAILED", stdout, stderr, exitCode:null, terminationSignal:null, stdoutLimitExceeded:false, stderrLimitExceeded:false, timeoutTriggered:false, semanticOutputUsable:false }); return; }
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
      resolve({ primaryOutcome, semanticOutcome, stdout, stderr, exitCode: code, terminationSignal: signal, stdoutLimitExceeded, stderrLimitExceeded, timeoutTriggered, semanticOutputUsable });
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
 * Read only the bounded Git anchors needed to describe a source-read
 * observation.  The status bytes are hashed exactly as returned by Git; the
 * digest is an observation anchor, not a content revision.
 */
async function observeReadAnchorsAtCanonicalRoot(
  canonicalRoot: string,
  run: typeof runGit,
  includeGitStatus = true,
): Promise<ReadObservationAnchors> {
  const observedAt = new Date().toISOString();
  let worktreeIdentity: ReadObservationAnchors["worktreeIdentity"] = {
    status: "NOT_PROVEN",
    pathDigest: null,
    device: null,
    inode: null,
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
    return { observedAt, headAnchor: null, statusDigest: null, observationId: null, observationCoherence: "NOT_PROVEN", gitProbeStatus: "FAILED", worktreeIdentity };
  }

  // Content reads can request byte/path identity without launching Git.
  // Keep the omitted HEAD/status anchors explicit and partial; this is never
  // a clean-state claim or an authority decision.
  if (!includeGitStatus) {
    return {
      observedAt,
      headAnchor: null,
      statusDigest: null,
      observationId: null,
      observationCoherence: "PARTIAL",
      gitProbeStatus: "NOT_REQUESTED",
      worktreeIdentity,
    };
  }

  // Avoid spawning Git for ordinary non-repository roots.  A linked
  // worktree still has a `.git` entry (usually a file), so this remains a
  // conservative preflight rather than an authority decision.
  try {
    await fs.lstat(path.join(canonicalRoot, ".git"));
  } catch {
    return { observedAt, headAnchor: null, statusDigest: null, observationId: null, observationCoherence: "NOT_PROVEN", gitProbeStatus: "NOT_A_REPOSITORY", worktreeIdentity };
  }

  try {
    const headBefore = await run(canonicalRoot, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], SCALAR_BUDGET);
    const status = await run(canonicalRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], READ_ANCHOR_STATUS_BUDGET);
    const headAfter = await run(canonicalRoot, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], SCALAR_BUDGET);
    const headBeforeValue = validScalar(headBefore);
    const headAfterValue = validScalar(headAfter);
    const statusDigest = status.semanticOutputUsable ? genesisInheritedStatusDigest(status.stdout) : null;
    const coherent = headBeforeValue !== null && headAfterValue !== null && headBeforeValue === headAfterValue && statusDigest !== null;
    const gitProbeStatus: ReadObservationAnchors["gitProbeStatus"] =
      [headBefore, status, headAfter].some(result => result.timeoutTriggered || result.primaryOutcome === "TIMED_OUT")
        ? "TIMED_OUT"
        : [headBefore, status, headAfter].every(result => result.semanticOutputUsable)
          ? "COMPLETE"
          : "FAILED";
    const observationId = coherent
      ? createHash("sha256")
        .update(canonicalRoot, "utf8")
        .update("\0")
        .update(headBeforeValue, "utf8")
        .update("\0")
        .update(status.stdout)
        .update("\0")
        .update(observedAt, "utf8")
        .digest("hex")
      : null;
    return {
      observedAt,
      headAnchor: coherent ? headBeforeValue : headBeforeValue,
      statusDigest,
      observationId,
      observationCoherence: coherent ? "COHERENT" : "PARTIAL",
      gitProbeStatus,
      worktreeIdentity,
    };
  } catch {
    return { observedAt, headAnchor: null, statusDigest: null, observationId: null, observationCoherence: "PARTIAL", gitProbeStatus: "FAILED", worktreeIdentity };
  }
}

const readAnchorFlights = new Map<string, Promise<ReadObservationAnchors>>();

/**
 * Coalesce overlapping reads of one canonical worktree into one live Git
 * observation. This is in-flight deduplication only: no status or HEAD result
 * is cached after completion, so a later request always rechecks current
 * identity and dirty state.
 */
export async function observeReadAnchors(
  rootPath: string,
  options: { runGit?: typeof runGit; includeGitStatus?: boolean } = {},
): Promise<ReadObservationAnchors> {
  const run = options.runGit ?? runGit;
  const includeGitStatus = options.includeGitStatus !== false;
  let canonicalRoot: string;
  try {
    canonicalRoot = await fs.realpath(rootPath);
  } catch {
    return {
      observedAt: new Date().toISOString(),
      headAnchor: null,
      statusDigest: null,
      observationId: null,
      observationCoherence: "NOT_PROVEN",
      gitProbeStatus: "FAILED",
      worktreeIdentity: { status: "NOT_PROVEN", pathDigest: null, device: null, inode: null },
    };
  }

  // Custom runners are used by deterministic tests; keep their calls isolated.
  if (options.runGit) return observeReadAnchorsAtCanonicalRoot(canonicalRoot, run, includeGitStatus);
  const flightKey = `${canonicalRoot}\0${includeGitStatus ? "git" : "content"}`;
  const active = readAnchorFlights.get(flightKey);
  if (active) return active;
  const pending = observeReadAnchorsAtCanonicalRoot(canonicalRoot, run, includeGitStatus);
  readAnchorFlights.set(flightKey, pending);
  try {
    return await pending;
  } finally {
    if (readAnchorFlights.get(flightKey) === pending) readAnchorFlights.delete(flightKey);
  }
}

/**
 * Observe only the registered worktree identified by Desktop's active lease.
 * The caller supplies an identity, never a filesystem path. Git supplies the
 * paths, and only the matching entry is resolved or inspected.
 */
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
function parseRecords<T>(result: CommandProjection, parser: (bytes: Buffer) => T[]): CommandProjection & { records: T[] | null } {
  if (!result.semanticOutputUsable) return { ...result, records:null };
  try { return { ...result, records:parser(result.stdout) }; }
  catch { return { ...result, semanticOutcome:"INVALID_OUTPUT", semanticOutputUsable:false, records:null }; }
}

export async function observeReadonlyGit(input: { rootPath: string; comparisonRef: string }): Promise<ReadonlyGitSnapshot> {
  if (!input.comparisonRef?.trim()) throw new Error("COMPARISON_REF_REQUIRED");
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
  if (worktree.primaryOutcome !== "SUCCESS") throw new Error("GIT_WORKTREE_CHECK_FAILED");
  if (worktreeText !== "true") throw new Error(worktreeText === "false" ? "NOT_GIT_WORKTREE" : "GIT_WORKTREE_CHECK_INVALID_OUTPUT");
  const top = await runGit(rootPath,["rev-parse","--show-toplevel"],SCALAR_BUDGET); const topText=validScalar(top);
  if (!topText) throw new Error("GIT_TOP_LEVEL_UNAVAILABLE");
  let canonicalTop: string; try { canonicalTop=await fs.realpath(topText); } catch { throw new Error("GIT_TOP_LEVEL_REALPATH_FAILED"); }
  if (canonicalTop !== rootPath) throw new Error("REQUESTED_ROOT_NOT_GIT_TOP_LEVEL");
  const refArgs=["rev-parse","--verify","--end-of-options",`${input.comparisonRef}^{commit}`] as const;
  const [branch,headBefore,comparisonBeforeRaw,statusBase,unstagedBase,stagedBase]=await Promise.all([
    runGit(rootPath,["branch","--show-current"],SCALAR_BUDGET),runGit(rootPath,["rev-parse","--verify","--end-of-options","HEAD^{commit}"],SCALAR_BUDGET),runGit(rootPath,refArgs,SCALAR_BUDGET),
    runGit(rootPath,["status","--porcelain=v1","-z","--untracked-files=all"],GIT_STATUS_BUDGET),runGit(rootPath,["diff","--no-ext-diff","--no-textconv","--no-color","--name-status","-z"],PATH_SET_BUDGET),runGit(rootPath,["diff","--cached","--no-ext-diff","--no-textconv","--no-color","--name-status","-z"],PATH_SET_BUDGET),
  ]);
  const [headAfter,comparisonAfterRaw,relationship]=await Promise.all([
    runGit(rootPath,["rev-parse","--verify","--end-of-options","HEAD^{commit}"],SCALAR_BUDGET),
    runGit(rootPath,refArgs,SCALAR_BUDGET),
    runGit(rootPath,["rev-list","--left-right","--count","--end-of-options",`HEAD...${input.comparisonRef}`],SCALAR_BUDGET),
  ]);
  const comparisonBefore=comparisonResult(comparisonBeforeRaw), comparisonAfter=comparisonResult(comparisonAfterRaw);
  const status=parseRecords(statusBase,parsePorcelainStatusV1Z), unstagedDiff=parseRecords(unstagedBase,parseNameStatusZ), stagedDiff=parseRecords(stagedBase,parseNameStatusZ);
  const observationComplete=[status,unstagedDiff,stagedDiff].every(item=>item.records!==null);
  const anchorsComplete=[headBefore,headAfter,comparisonBefore,comparisonAfter].every(item=>item.semanticOutcome==="RESOLVED"&&validScalar(item)!==null);
  const branchComplete=branch.semanticOutcome==="RESOLVED"&&branch.semanticOutputUsable;
  const complete=observationComplete&&anchorsComplete&&branchComplete;
  const dirty=observationComplete&&[status,unstagedDiff,stagedDiff].some(item=>item.records!.length>0);
  const head=validScalar(headBefore), comparison=validScalar(comparisonBefore);
  const observedAt = new Date().toISOString();
  const statusDigest = statusBase.semanticOutputUsable ? genesisInheritedStatusDigest(statusBase.stdout) : null;
  const observationCoherence = complete && stability(headBefore, headAfter) === "STABLE" && stability(comparisonBefore, comparisonAfter) === "STABLE"
    ? "COHERENT" as const
    : complete ? "PARTIAL" as const : "NOT_PROVEN" as const;
  const observationId = createHash("sha256")
    .update(rootPath).update("\0").update(input.comparisonRef).update("\0")
    .update(headBefore.stdout).update("\0").update(comparisonBefore.stdout).update("\0")
    .update(statusBase.stdout).update("\0").update(unstagedBase.stdout).update("\0").update(stagedBase.stdout)
    .update("\0").update(headAfter.stdout).update("\0").update(comparisonAfter.stdout).update("\0").update(observedAt)
    .digest("hex");
  return { rootPath,comparisonRef:input.comparisonRef,branch,headBefore,comparisonBefore,status,unstagedDiff,stagedDiff,headAfter,comparisonAfter,
    completeness:complete?"COMPLETE":"PARTIAL",cleanliness:observationComplete?(dirty?"DIRTY":anchorsComplete?"CLEAN":"UNKNOWN"):"UNKNOWN",
    headStability:stability(headBefore,headAfter),comparisonRefStability:stability(comparisonBefore,comparisonAfter),alignment:head&&comparison?head===comparison?"EQUAL":"DIFFERENT":"UNKNOWN",
    observationId, observedAt, observationSource:"LOCAL_READONLY_GIT", observationCoherence, statusDigest,
    localVsComparisonRef: localVsComparison(relationship), worktreeIdentity };
}
