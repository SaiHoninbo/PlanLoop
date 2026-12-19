import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { ExecutionRunRecoveryRecordV1 } from "./executionRunRecoveryStore.js";

const execFile = promisify(nodeExecFile);
const DIGEST = /^[a-f0-9]{64}$/u;
const MAX_PROCESS_TABLE_BYTES = 4 * 1024 * 1024;
const PROCESS_START_UNVERIFIED = "PROCESS_START_UNVERIFIED";
const HOST_BOOT_UNVERIFIED = "HOST_BOOT_UNVERIFIED";

export interface LocalExecutorProcessIdentityV1 {
  readonly schemaVersion: 1;
  readonly pid: number;
  readonly processGroupId: number;
  readonly leaderStartTime: string;
  readonly hostBootId: string;
  readonly workspacePathDigest: string;
  readonly identityDigest: string;
  readonly observedAt: string;
}

export interface LocalProcessInstanceIdentityV1 {
  readonly pid: number;
  readonly leaderStartTime: string;
  readonly hostBootId: string;
}

export type LocalProcessInstanceStateV1 = "ALIVE" | "ABSENT" | "PID_REUSED" | "UNKNOWN";

export type LocalProcessGroupRecoveryState = "SAFE_TO_RESUME" | "WRITER_STILL_ACTIVE" | "NOT_PROVEN";
export type LocalProcessGroupSignalResultV1 = "SIGNALED" | "ALREADY_STOPPED" | "NOT_PROVEN";

interface ProcessGroupMemberV1 {
  readonly pid: number;
  readonly processGroupId: number;
  readonly startedAt: string;
}

function fail(code: string): never { throw new Error(`LOCAL_PROCESS_RECOVERY_${code}`); }

function digest(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }

function identityDigest(value: Omit<LocalExecutorProcessIdentityV1, "identityDigest">): string {
  return digest(JSON.stringify([
    value.schemaVersion, value.pid, value.processGroupId, value.leaderStartTime,
    value.hostBootId, value.workspacePathDigest, value.observedAt,
  ]));
}

export function validateLocalExecutorProcessIdentityV1(value: unknown): asserts value is LocalExecutorProcessIdentityV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("IDENTITY_INVALID");
  const identity = value as Record<string, unknown>;
  const keys = ["schemaVersion", "pid", "processGroupId", "leaderStartTime", "hostBootId", "workspacePathDigest", "identityDigest", "observedAt"];
  if (Object.keys(identity).sort().join("|") !== keys.sort().join("|")) fail("IDENTITY_FIELDS_INVALID");
  if (identity.schemaVersion !== 1 || !Number.isSafeInteger(identity.pid) || (identity.pid as number) < 1
    || !Number.isSafeInteger(identity.processGroupId) || (identity.processGroupId as number) < 1
    || identity.pid !== identity.processGroupId
    || typeof identity.leaderStartTime !== "string" || identity.leaderStartTime.trim() === ""
    || typeof identity.hostBootId !== "string" || identity.hostBootId.trim() === ""
    || typeof identity.observedAt !== "string" || !Number.isFinite(Date.parse(identity.observedAt))) fail("IDENTITY_INVALID");
  for (const key of ["workspacePathDigest", "identityDigest"] as const) {
    if (typeof identity[key] !== "string" || !DIGEST.test(identity[key])) fail(`${key.toUpperCase()}_INVALID`);
  }
  const { identityDigest: _digest, ...payload } = identity as unknown as LocalExecutorProcessIdentityV1;
  if (identityDigest(payload) !== _digest) fail("IDENTITY_DIGEST_MISMATCH");
}

export function hasExactLocalExecutorProcessIdentityV1(value: unknown): value is LocalExecutorProcessIdentityV1 {
  try { validateLocalExecutorProcessIdentityV1(value); }
  catch { return false; }
  const identity = value as LocalExecutorProcessIdentityV1;
  return identity.leaderStartTime !== PROCESS_START_UNVERIFIED && identity.hostBootId !== HOST_BOOT_UNVERIFIED;
}

async function hostBootId(): Promise<string> {
  if (process.platform === "darwin") {
    const { stdout } = await execFile("/usr/sbin/sysctl", ["-n", "kern.boottime"], { encoding: "utf8", timeout: 2_000, maxBuffer: 8_192 });
    const value = stdout.trim();
    if (!value) fail("HOST_BOOT_READBACK_INVALID");
    return digest(value);
  }
  if (process.platform === "linux") {
    const value = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
    if (!value) fail("HOST_BOOT_READBACK_INVALID");
    return digest(value);
  }
  fail("HOST_PLATFORM_UNSUPPORTED");
}

async function processLeaderStartTime(pid: number): Promise<string | null> {
  let stdout: string;
  try {
    ({ stdout } = await execFile("/bin/ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", timeout: 2_000, maxBuffer: 8_192 }));
  } catch (error) {
    if (String((error as NodeJS.ErrnoException).code) === "1") return null;
    throw error;
  }
  const value = stdout.trim();
  return value || null;
}

function localProcessPresence(pid: number): "ALIVE" | "ABSENT" | "UNKNOWN" {
  try {
    process.kill(pid, 0);
    return "ALIVE";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? "ABSENT" : "UNKNOWN";
  }
}

export async function readLocalProcessInstanceIdentityV1(pid: number): Promise<LocalProcessInstanceIdentityV1 | null> {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  let leaderStartTime: string | null = null;
  try { leaderStartTime = await processLeaderStartTime(pid); } catch { /* use the weaker presence-only fallback below */ }
  if (!leaderStartTime) {
    const presence = localProcessPresence(pid);
    if (presence === "ABSENT") return null;
    if (presence === "UNKNOWN") throw new Error("LOCAL_PROCESS_START_READBACK_NOT_PROVEN");
    leaderStartTime = PROCESS_START_UNVERIFIED;
  }
  let bootId: string;
  try { bootId = await hostBootId(); } catch {
    const presence = localProcessPresence(pid);
    if (presence === "ABSENT") return null;
    if (presence === "UNKNOWN") throw new Error("LOCAL_PROCESS_BOOT_READBACK_NOT_PROVEN");
    bootId = HOST_BOOT_UNVERIFIED;
  }
  return { pid, leaderStartTime, hostBootId: bootId };
}

export async function inspectLocalProcessInstanceV1(saved: LocalProcessInstanceIdentityV1): Promise<LocalProcessInstanceStateV1> {
  if (!Number.isSafeInteger(saved.pid) || saved.pid < 1 || !saved.leaderStartTime || !saved.hostBootId) return "UNKNOWN";
  if (saved.leaderStartTime === PROCESS_START_UNVERIFIED || saved.hostBootId === HOST_BOOT_UNVERIFIED) {
    return localProcessPresence(saved.pid);
  }
  try {
    const current = await readLocalProcessInstanceIdentityV1(saved.pid);
    if (!current) return "ABSENT";
    if (current.leaderStartTime === PROCESS_START_UNVERIFIED || current.hostBootId === HOST_BOOT_UNVERIFIED) {
      return localProcessPresence(saved.pid);
    }
    if (current.hostBootId !== saved.hostBootId) return "PID_REUSED";
    if (current.leaderStartTime !== saved.leaderStartTime) return "PID_REUSED";
    return "ALIVE";
  } catch {
    return localProcessPresence(saved.pid) === "ABSENT" ? "ABSENT" : "UNKNOWN";
  }
}

/** Local OS identity for the dedicated Codex process group. This is locator/fencing metadata, not Cloud authority. */
export async function readLocalExecutorProcessIdentityV1(input: {
  readonly pid: number;
  readonly processGroupId: number;
  readonly workspacePath: string;
  readonly observedAt?: Date;
}): Promise<LocalExecutorProcessIdentityV1> {
  if (process.platform !== "darwin" && process.platform !== "linux") fail("HOST_PLATFORM_UNSUPPORTED");
  if (!Number.isSafeInteger(input.pid) || input.pid < 1
    || !Number.isSafeInteger(input.processGroupId) || input.processGroupId !== input.pid
    || typeof input.workspacePath !== "string" || !input.workspacePath.startsWith("/")) fail("PROCESS_BINDING_INVALID");
  const processIdentity = await readLocalProcessInstanceIdentityV1(input.pid);
  if (!processIdentity) fail("PROCESS_START_READBACK_MISSING");
  const payload = {
    schemaVersion: 1 as const,
    pid: input.pid,
    processGroupId: input.processGroupId,
    leaderStartTime: processIdentity.leaderStartTime,
    hostBootId: processIdentity.hostBootId,
    workspacePathDigest: digest(input.workspacePath),
    observedAt: (input.observedAt ?? new Date()).toISOString(),
  };
  const result = { ...payload, identityDigest: identityDigest(payload) };
  validateLocalExecutorProcessIdentityV1(result);
  return result;
}

async function processGroupMembers(processGroupId: number): Promise<ProcessGroupMemberV1[]> {
  const { stdout } = await execFile("/bin/ps", ["-axo", "pid=,pgid=,lstart="], {
    encoding: "utf8", timeout: 5_000, maxBuffer: MAX_PROCESS_TABLE_BYTES,
  });
  const members: ProcessGroupMemberV1[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/u.exec(line);
    if (!match || Number(match[2]) !== processGroupId) continue;
    members.push({ pid: Number(match[1]), processGroupId: Number(match[2]), startedAt: match[3]!.trim() });
  }
  return members;
}

/** A signal-0 group probe can prove absence when process-table inspection is
 * unavailable; every present or ambiguous group remains fail-closed. */
function processGroupDefinitelyAbsent(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Signal only while the exact saved process-group leader is still present. */
export async function signalLocalExecutorProcessGroupV1(
  identity: LocalExecutorProcessIdentityV1,
  signal: NodeJS.Signals,
): Promise<LocalProcessGroupSignalResultV1> {
  try {
    validateLocalExecutorProcessIdentityV1(identity);
    if (identity.processGroupId !== identity.pid || await hostBootId() !== identity.hostBootId) return "NOT_PROVEN";
    const members = await processGroupMembers(identity.processGroupId);
    if (members.length === 0) return "ALREADY_STOPPED";
    const originalLeader = members.find(member => member.pid === identity.pid && member.startedAt === identity.leaderStartTime);
    if (!originalLeader) return "NOT_PROVEN";
    try {
      process.kill(-identity.processGroupId, signal);
      return "SIGNALED";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return "ALREADY_STOPPED";
      return "NOT_PROVEN";
    }
  } catch {
    return "NOT_PROVEN";
  }
}

/** Rechecks the exact dedicated process group saved for the Run. If detailed
 * process/boot readback is unavailable, only signal-0 ESRCH for that group can
 * prove absence; any present or ambiguous group denies automatic recovery. */
export async function verifyLocalExecutorProcessGroupStoppedV1(
  identity: LocalExecutorProcessIdentityV1,
): Promise<LocalProcessGroupRecoveryState> {
  try {
    validateLocalExecutorProcessIdentityV1(identity);
    let currentBootId: string;
    try {
      currentBootId = await hostBootId();
    } catch {
      return processGroupDefinitelyAbsent(identity.processGroupId) ? "SAFE_TO_RESUME" : "NOT_PROVEN";
    }
    let members: ProcessGroupMemberV1[];
    try {
      members = await processGroupMembers(identity.processGroupId);
    } catch {
      return processGroupDefinitelyAbsent(identity.processGroupId) ? "SAFE_TO_RESUME" : "NOT_PROVEN";
    }
    if (members.length === 0) return "SAFE_TO_RESUME";
    if (currentBootId !== identity.hostBootId) return "NOT_PROVEN";
    if (members.some(member => member.pid === identity.pid && member.startedAt === identity.leaderStartTime)) return "WRITER_STILL_ACTIVE";
    // A reused PGID or any remaining process with no exact saved leader is
    // not proof of termination; do not guess which process owns the scope.
    return "NOT_PROVEN";
  } catch {
    return "NOT_PROVEN";
  }
}

export async function verifyLocalWriterProcessGroupStoppedV1(
  record: ExecutionRunRecoveryRecordV1,
): Promise<LocalProcessGroupRecoveryState> {
  const identity = record.localProcess;
  if (!identity || identity.workspacePathDigest !== record.workspace.workspacePathDigest) return "NOT_PROVEN";
  return verifyLocalExecutorProcessGroupStoppedV1(identity);
}
