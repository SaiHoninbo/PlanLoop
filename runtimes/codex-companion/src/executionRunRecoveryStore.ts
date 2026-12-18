import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fsConstants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  parseExecutionOwnerV2CompanionInventoryEvidence,
  type GoalGitCustodyObservationV2CompanionInventory,
} from "@planloop/shared-contracts";
import type { ExecutorProcessIdentityV1 } from "./orphanDispositionEvidence.js";
import {
  inspectLocalProcessInstanceV1,
  readLocalProcessInstanceIdentityV1,
  validateLocalExecutorProcessIdentityV1,
  type LocalExecutorProcessIdentityV1,
} from "./localProcessRecoverySafety.js";

const SHA256 = /^[a-f0-9]{64}$/u;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const PHASES = ["WORKSPACE_READY", "PROCESS_STARTING", "THREAD_STARTING", "THREAD_BOUND", "TURN_STARTING", "TURN_ACTIVE", "TURN_INTERRUPTED", "TURN_FINISHED_AWAITING_CLOUD", "RECOVERY_APPROVED", "TERMINAL"] as const;
const DARWIN_O_EXLOCK = 0x20; // <sys/fcntl.h>: O_EXLOCK, omitted from node:fs.constants on Darwin.
const MUTATION_GATE_READY = "PLANLOOP_RUN_MUTATION_GATE_READY";

export type ExecutionRunRecoveryPhaseV1 = typeof PHASES[number];

/** Local-only locator for one exact Cloud-authorized Run. It grants no authority. */
export interface ExecutionRunRecoveryIdentityV1 {
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly repositoryId: string;
  readonly repositoryBindingId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly authorityRevision: number;
  readonly leaseId: string;
  readonly leaseEpoch: number;
  readonly fencingToken: number;
  readonly expectedHead: string;
  readonly scopeDigest: string;
  readonly allowedPathsDigest: string;
  readonly requestedPaths: readonly string[];
  readonly requestedPathsDigest: string;
}

export interface ExecutionRunRecoveryWorkspaceV1 {
  readonly canonicalRepositoryPath: string;
  readonly workspacePath: string;
  readonly branchRef: string;
  readonly baselineHead: string;
  readonly currentHead: string;
  readonly workspacePathDigest: string;
  readonly filesystemDeviceId: string;
  readonly filesystemInode: string;
  readonly baselineStatusDigest: string;
  readonly currentStatusDigest: string;
}

export interface ExecutionRunRecoveryPendingTerminalProofV1 {
  readonly threadId: string;
  readonly turnId: string;
  readonly status: "completed" | "interrupted" | "failed" | "cancelled";
  readonly testSummary: string | null;
  readonly buildSummary: string | null;
  readonly candidateContentDigest: string | null;
  readonly terminalEvidence: {
    readonly canonicalHead: string;
    readonly changedPaths: readonly string[];
    readonly workspaceObservation: {
      readonly branchRef: string | null;
      readonly worktreeStatusDigest: string | null;
      readonly worktreeState: "CLEAN" | "DIRTY";
      readonly indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
      readonly currentHead: string;
      readonly workspaceIdentity: { readonly pathDigest: string; readonly device: string; readonly inode: string } | null;
    };
    readonly companionInventory?: GoalGitCustodyObservationV2CompanionInventory;
    readonly companionInventoryStatus?: "PASS" | "PARTIAL" | "FAIL_CLOSED";
  };
}

export interface ExecutionRunRecoveryRecordV1 {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly phase: ExecutionRunRecoveryPhaseV1;
  readonly recoveryOriginPhase: ExecutionRunRecoveryPhaseV1 | null;
  readonly identity: ExecutionRunRecoveryIdentityV1;
  readonly workspace: ExecutionRunRecoveryWorkspaceV1;
  readonly threadId: string | null;
  readonly turnId: string | null;
  readonly process: ExecutorProcessIdentityV1 | null;
  readonly localProcess: LocalExecutorProcessIdentityV1 | null;
  /** Exact proof metadata saved before Cloud submission so a lost response can be replayed idempotently. */
  readonly pendingTerminalProof?: ExecutionRunRecoveryPendingTerminalProofV1 | null;
  readonly updatedAt: string;
  readonly recordDigest: string;
}

function fail(code: string): never { throw new Error(`EXECUTION_RUN_RECOVERY_${code}`); }

function exactKeys(value: Record<string, unknown>, expected: readonly string[], label: string): void {
  const actual = Object.keys(value).sort();
  const canonical = [...expected].sort();
  if (actual.length !== canonical.length || actual.some((key, index) => key !== canonical[index])) fail(`${label}_FIELDS_INVALID`);
}

function identifier(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) fail(`${label}_INVALID`);
}

function digest(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !SHA256.test(value)) fail(`${label}_INVALID`);
}

function timestamp(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail(`${label}_INVALID`);
}

function validateProcessIdentity(value: unknown): asserts value is ExecutorProcessIdentityV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("PROCESS_IDENTITY_INVALID");
  const processIdentity = value as Record<string, unknown>;
  exactKeys(processIdentity, ["contractVersion", "pid", "processGroupId", "processStartIdentityDigest", "processGroupIdentityDigest", "hostBootId", "supervisorId", "attestationDigest", "observedAt"], "PROCESS_IDENTITY");
  if (processIdentity.contractVersion !== 1
    || !Number.isSafeInteger(processIdentity.pid) || (processIdentity.pid as number) < 1
    || !Number.isSafeInteger(processIdentity.processGroupId) || (processIdentity.processGroupId as number) < 1) fail("PROCESS_IDENTITY_INVALID");
  digest(processIdentity.processStartIdentityDigest, "PROCESS_START_IDENTITY_DIGEST");
  digest(processIdentity.processGroupIdentityDigest, "PROCESS_GROUP_IDENTITY_DIGEST");
  digest(processIdentity.attestationDigest, "PROCESS_ATTESTATION_DIGEST");
  identifier(processIdentity.hostBootId, "HOST_BOOT_ID");
  identifier(processIdentity.supervisorId, "SUPERVISOR_ID");
  timestamp(processIdentity.observedAt, "PROCESS_OBSERVED_AT");
}

function validateRecoveryTerminalProof(value: unknown): asserts value is ExecutionRunRecoveryPendingTerminalProofV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("PENDING_TERMINAL_PROOF_INVALID");
  const proof = value as Record<string, unknown>;
  exactKeys(proof, ["threadId", "turnId", "status", "testSummary", "buildSummary", "candidateContentDigest", "terminalEvidence"], "PENDING_TERMINAL_PROOF");
  identifier(proof.threadId, "PENDING_TERMINAL_THREAD_ID");
  identifier(proof.turnId, "PENDING_TERMINAL_TURN_ID");
  if (!["completed", "interrupted", "failed", "cancelled"].includes(String(proof.status))) fail("PENDING_TERMINAL_STATUS_INVALID");
  for (const key of ["testSummary", "buildSummary"] as const) {
    if (proof[key] !== null && (typeof proof[key] !== "string" || proof[key].length < 1 || proof[key].length > 512)) fail(`PENDING_TERMINAL_${key.toUpperCase()}_INVALID`);
  }
  if (proof.candidateContentDigest !== null) digest(proof.candidateContentDigest, "PENDING_TERMINAL_CANDIDATE_DIGEST");

  const evidence = proof.terminalEvidence;
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) fail("PENDING_TERMINAL_EVIDENCE_INVALID");
  const terminalEvidence = evidence as Record<string, unknown>;
  const hasCompanionInventory = Object.prototype.hasOwnProperty.call(terminalEvidence, "companionInventory");
  const hasCompanionInventoryStatus = Object.prototype.hasOwnProperty.call(terminalEvidence, "companionInventoryStatus");
  if (hasCompanionInventory && !hasCompanionInventoryStatus) fail("PENDING_TERMINAL_COMPANION_INVENTORY_STATUS_MISSING");
  exactKeys(terminalEvidence, [
    "canonicalHead", "changedPaths", "workspaceObservation",
    ...(hasCompanionInventory ? ["companionInventory"] : []),
    ...(hasCompanionInventoryStatus ? ["companionInventoryStatus"] : []),
  ], "PENDING_TERMINAL_EVIDENCE");
  if (typeof terminalEvidence.canonicalHead !== "string" || !HEAD.test(terminalEvidence.canonicalHead)) fail("PENDING_TERMINAL_CANONICAL_HEAD_INVALID");
  if (!Array.isArray(terminalEvidence.changedPaths) || terminalEvidence.changedPaths.length > 256
    || terminalEvidence.changedPaths.some((item: unknown) => typeof item !== "string" || item.length < 1 || item.length > 512
      || item.startsWith("/") || item.includes("\\") || item.split("/").some((part: string) => !part || part === "." || part === ".."))
    || new Set(terminalEvidence.changedPaths).size !== terminalEvidence.changedPaths.length
    || JSON.stringify(terminalEvidence.changedPaths) !== JSON.stringify([...terminalEvidence.changedPaths].sort())) fail("PENDING_TERMINAL_CHANGED_PATHS_INVALID");

  const observation = terminalEvidence.workspaceObservation;
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) fail("PENDING_TERMINAL_WORKSPACE_OBSERVATION_INVALID");
  const workspaceObservation = observation as Record<string, unknown>;
  exactKeys(workspaceObservation, ["branchRef", "worktreeStatusDigest", "worktreeState", "indexState", "currentHead", "workspaceIdentity"], "PENDING_TERMINAL_WORKSPACE_OBSERVATION");
  if (workspaceObservation.branchRef !== null && (typeof workspaceObservation.branchRef !== "string"
    || !/^[A-Za-z0-9._/-]{1,255}$/u.test(workspaceObservation.branchRef))) fail("PENDING_TERMINAL_BRANCH_INVALID");
  if (workspaceObservation.worktreeStatusDigest !== null) digest(workspaceObservation.worktreeStatusDigest, "PENDING_TERMINAL_STATUS_DIGEST");
  if (workspaceObservation.worktreeState !== "CLEAN" && workspaceObservation.worktreeState !== "DIRTY") fail("PENDING_TERMINAL_WORKTREE_STATE_INVALID");
  if (!["EMPTY", "CONTAMINATED", "UNKNOWN"].includes(String(workspaceObservation.indexState))) fail("PENDING_TERMINAL_INDEX_STATE_INVALID");
  if (typeof workspaceObservation.currentHead !== "string" || !HEAD.test(workspaceObservation.currentHead)) fail("PENDING_TERMINAL_CURRENT_HEAD_INVALID");
  if (workspaceObservation.workspaceIdentity !== null) {
    const identity = workspaceObservation.workspaceIdentity;
    if (!identity || typeof identity !== "object" || Array.isArray(identity)) fail("PENDING_TERMINAL_WORKSPACE_IDENTITY_INVALID");
    const workspaceIdentity = identity as Record<string, unknown>;
    exactKeys(workspaceIdentity, ["pathDigest", "device", "inode"], "PENDING_TERMINAL_WORKSPACE_IDENTITY");
    digest(workspaceIdentity.pathDigest, "PENDING_TERMINAL_WORKSPACE_PATH_DIGEST");
    for (const key of ["device", "inode"] as const) {
      if (typeof workspaceIdentity[key] !== "string" || !/^\d{1,32}$/u.test(workspaceIdentity[key] as string)) fail(`PENDING_TERMINAL_WORKSPACE_${key.toUpperCase()}_INVALID`);
    }
  }
  if (hasCompanionInventoryStatus) {
    const status = terminalEvidence.companionInventoryStatus;
    if (status !== "PASS" && status !== "PARTIAL" && status !== "FAIL_CLOSED") fail("PENDING_TERMINAL_COMPANION_INVENTORY_STATUS_INVALID");
    if (hasCompanionInventory) {
      let inventory: GoalGitCustodyObservationV2CompanionInventory;
      try {
        inventory = parseExecutionOwnerV2CompanionInventoryEvidence(terminalEvidence.companionInventory);
      } catch {
        fail("PENDING_TERMINAL_COMPANION_INVENTORY_INVALID");
      }
      if (inventory.status !== status) fail("PENDING_TERMINAL_COMPANION_INVENTORY_STATUS_MISMATCH");
    } else if (status === "PASS") {
      fail("PENDING_TERMINAL_COMPANION_INVENTORY_MISSING");
    }
  }
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)]));
  }
  return value;
}

function digestRecord(value: Omit<ExecutionRunRecoveryRecordV1, "recordDigest">): string {
  return createHash("sha256").update(JSON.stringify(stable(value)), "utf8").digest("hex");
}

export function executionRunRecoveryRequestedPathsDigestV1(paths: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(stable({ requestedPaths: [...paths] })), "utf8").digest("hex");
}

async function ensurePrivateMutationGateFile(filePath: string): Promise<void> {
  try {
    const handle = await fs.open(filePath, "wx", 0o600);
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await fs.lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== 0
    || (info.mode & 0o077) !== 0 || (info.mode & 0o200) === 0) fail("MUTATION_GATE_FILE_INVALID");
}

async function acquireDarwinMutationGate(filePath: string): Promise<() => Promise<void>> {
  const deadline = Date.now() + 10_000;
  const flags = fsConstants.O_RDWR | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW | DARWIN_O_EXLOCK;
  while (Date.now() < deadline) {
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await fs.open(filePath, flags);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAGAIN" || code === "EWOULDBLOCK") {
        await new Promise(resolve => setTimeout(resolve, 20));
        continue;
      }
      throw error;
    }
    try {
      const [opened, current] = await Promise.all([handle.stat(), fs.lstat(filePath)]);
      if (!opened.isFile() || !current.isFile() || current.isSymbolicLink()
        || opened.dev !== current.dev || opened.ino !== current.ino
        || current.nlink !== 1 || current.size !== 0 || (current.mode & 0o077) !== 0) {
        fail("MUTATION_GATE_FILE_CHANGED");
      }
      return async () => { await handle!.close(); };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  return fail("MUTATION_GATE_TIMEOUT");
}

async function acquireLinuxMutationGate(filePath: string): Promise<() => Promise<void>> {
  const flockPath = ["/usr/bin/flock", "/bin/flock"].find(candidate => existsSync(candidate));
  if (!flockPath) return fail("MUTATION_GATE_UNAVAILABLE");
  const command = "printf 'PLANLOOP_RUN_MUTATION_GATE_READY\\n'; exec /bin/cat >/dev/null";
  const child = spawn(flockPath, ["-x", "-w", "10", filePath, "/bin/sh", "-c", command], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = new Promise<void>(resolve => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
  let stderr = "";
  child.stderr?.on("data", chunk => { if (stderr.length < 1_024) stderr += String(chunk); });
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let stdout = "";
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => finish(new Error("MUTATION_GATE_TIMEOUT")), 12_000);
      child.stdout?.on("data", chunk => {
        stdout = (stdout + String(chunk)).slice(-256);
        if (stdout.includes(`${MUTATION_GATE_READY}\n`)) finish();
      });
      child.once("error", error => finish(error));
      child.once("close", (code, signal) => finish(new Error(`MUTATION_GATE_HELPER_EXITED:${code ?? signal ?? "UNKNOWN"}:${stderr}`)));
    });
  } catch (error) {
    child.stdin?.end();
    child.kill("SIGTERM");
    await closed;
    return fail("MUTATION_GATE_UNAVAILABLE");
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    child.stdin?.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 5_000);
    await closed;
    clearTimeout(timer);
  };
}

async function acquireRunMutationGate(filePath: string): Promise<() => Promise<void>> {
  await ensurePrivateMutationGateFile(filePath);
  if (process.platform === "darwin") return acquireDarwinMutationGate(filePath);
  if (process.platform === "linux") return acquireLinuxMutationGate(filePath);
  return fail("MUTATION_GATE_PLATFORM_UNSUPPORTED");
}

export function validateExecutionRunRecoveryRecordV1(value: unknown): asserts value is ExecutionRunRecoveryRecordV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("RECORD_INVALID");
  const record = value as Record<string, unknown>;
  const recordKeys = ["schemaVersion", "revision", "phase", "recoveryOriginPhase", "identity", "workspace", "threadId", "turnId", "process", "localProcess", "updatedAt", "recordDigest"];
  exactKeys(record, Object.prototype.hasOwnProperty.call(record, "pendingTerminalProof") ? [...recordKeys, "pendingTerminalProof"] : recordKeys, "RECORD");
  if (record.schemaVersion !== 1 || !Number.isSafeInteger(record.revision) || (record.revision as number) < 1 || !PHASES.includes(record.phase as ExecutionRunRecoveryPhaseV1)
    || (record.recoveryOriginPhase !== null && !PHASES.includes(record.recoveryOriginPhase as ExecutionRunRecoveryPhaseV1))) fail("RECORD_INVALID");
  timestamp(record.updatedAt, "UPDATED_AT");
  digest(record.recordDigest, "RECORD_DIGEST");

  const identity = record.identity;
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) fail("IDENTITY_INVALID");
  const id = identity as Record<string, unknown>;
  exactKeys(id, ["goalId", "goalVersionId", "jobId", "executionRunId", "repositoryId", "repositoryBindingId", "deviceId", "sessionId", "authorityRevision", "leaseId", "leaseEpoch", "fencingToken", "expectedHead", "scopeDigest", "allowedPathsDigest", "requestedPaths", "requestedPathsDigest"], "IDENTITY");
  for (const key of ["goalId", "goalVersionId", "jobId", "executionRunId", "repositoryId", "repositoryBindingId", "deviceId", "sessionId", "leaseId"] as const) identifier(id[key], key.toUpperCase());
  for (const key of ["authorityRevision", "leaseEpoch", "fencingToken"] as const) {
    if (!Number.isSafeInteger(id[key]) || (id[key] as number) < 1) fail(`${key.toUpperCase()}_INVALID`);
  }
  if (typeof id.expectedHead !== "string" || !HEAD.test(id.expectedHead)) fail("EXPECTED_HEAD_INVALID");
  digest(id.scopeDigest, "SCOPE_DIGEST");
  digest(id.allowedPathsDigest, "ALLOWED_PATHS_DIGEST");
  if (!Array.isArray(id.requestedPaths) || id.requestedPaths.length === 0 || id.requestedPaths.length > 64
    || id.requestedPaths.some((item: unknown) => typeof item !== "string" || item.length === 0
      || item.startsWith("/") || item.includes("\\") || item.split("/").some((part: string) => !part || part === "." || part === ".."))
    || new Set(id.requestedPaths).size !== id.requestedPaths.length
    || JSON.stringify(id.requestedPaths) !== JSON.stringify([...id.requestedPaths].sort())) fail("REQUESTED_PATHS_INVALID");
  digest(id.requestedPathsDigest, "REQUESTED_PATHS_DIGEST");
  if (executionRunRecoveryRequestedPathsDigestV1(id.requestedPaths as string[]) !== id.requestedPathsDigest) fail("REQUESTED_PATHS_DIGEST_MISMATCH");

  const workspace = record.workspace;
  if (!workspace || typeof workspace !== "object" || Array.isArray(workspace)) fail("WORKSPACE_INVALID");
  const ws = workspace as Record<string, unknown>;
  exactKeys(ws, ["canonicalRepositoryPath", "workspacePath", "branchRef", "baselineHead", "currentHead", "workspacePathDigest", "filesystemDeviceId", "filesystemInode", "baselineStatusDigest", "currentStatusDigest"], "WORKSPACE");
  for (const key of ["canonicalRepositoryPath", "workspacePath", "branchRef", "filesystemDeviceId", "filesystemInode"] as const) {
    if (typeof ws[key] !== "string" || !(ws[key] as string).trim() || (ws[key] as string).includes("\0")) fail(`${key.toUpperCase()}_INVALID`);
  }
  if (!(ws.canonicalRepositoryPath as string).startsWith("/") || !(ws.workspacePath as string).startsWith("/") || path.resolve(ws.workspacePath as string) === path.resolve(ws.canonicalRepositoryPath as string)) fail("WORKSPACE_PATH_INVALID");
  if (typeof ws.baselineHead !== "string" || !HEAD.test(ws.baselineHead) || typeof ws.currentHead !== "string" || !HEAD.test(ws.currentHead)) fail("WORKSPACE_HEAD_INVALID");
  for (const key of ["workspacePathDigest", "baselineStatusDigest", "currentStatusDigest"] as const) digest(ws[key], key.toUpperCase());

  for (const key of ["threadId", "turnId"] as const) {
    if (record[key] !== null && (typeof record[key] !== "string" || !(record[key] as string).trim())) fail(`${key.toUpperCase()}_INVALID`);
  }
  if (record.process !== null) {
    validateProcessIdentity(record.process);
  }
  if (record.localProcess !== null) validateLocalExecutorProcessIdentityV1(record.localProcess);
  if (record.pendingTerminalProof !== undefined && record.pendingTerminalProof !== null) {
    validateRecoveryTerminalProof(record.pendingTerminalProof);
    const pending = record.pendingTerminalProof as ExecutionRunRecoveryPendingTerminalProofV1;
    if (pending.threadId !== record.threadId || pending.turnId !== record.turnId
      || !["TURN_FINISHED_AWAITING_CLOUD", "RECOVERY_APPROVED", "PROCESS_STARTING"].includes(String(record.phase))) {
      fail("PENDING_TERMINAL_BINDING_MISMATCH");
    }
  }
  if ((record.phase === "WORKSPACE_READY" && (record.threadId !== null || record.turnId !== null))
    || (record.turnId !== null && record.threadId === null)
    || ((record.phase === "THREAD_STARTING" || record.phase === "THREAD_BOUND" || record.phase === "TURN_STARTING" || record.phase === "TURN_ACTIVE"
      || record.phase === "TURN_FINISHED_AWAITING_CLOUD" || record.phase === "TURN_INTERRUPTED") && record.threadId === null)
    || ((record.phase === "TURN_ACTIVE" || record.phase === "TURN_FINISHED_AWAITING_CLOUD" || record.phase === "TURN_INTERRUPTED") && record.turnId === null)) fail("PHASE_BINDING_INVALID");

  const { recordDigest, ...payload } = record as unknown as ExecutionRunRecoveryRecordV1;
  if (digestRecord(payload) !== recordDigest) fail("RECORD_DIGEST_MISMATCH");
}

function sameIdentity(a: ExecutionRunRecoveryIdentityV1, b: ExecutionRunRecoveryIdentityV1): boolean {
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}

export function executionRunRecoveryIdentityMatchesV1(
  left: ExecutionRunRecoveryIdentityV1,
  right: ExecutionRunRecoveryIdentityV1,
): boolean {
  return sameIdentity(left, right);
}

function sameWorkspaceIdentity(a: ExecutionRunRecoveryWorkspaceV1, b: ExecutionRunRecoveryWorkspaceV1): boolean {
  const immutableKeys: readonly (keyof ExecutionRunRecoveryWorkspaceV1)[] = [
    "canonicalRepositoryPath", "workspacePath", "branchRef", "baselineHead",
    "workspacePathDigest", "filesystemDeviceId", "filesystemInode", "baselineStatusDigest",
  ];
  return immutableKeys.every(key => a[key] === b[key]);
}

function nextPhaseAllowed(previous: ExecutionRunRecoveryPhaseV1, next: ExecutionRunRecoveryPhaseV1): boolean {
  if (previous === "TERMINAL") return next === "TERMINAL";
  if (next === "TERMINAL") return true;
  const transitions: Record<ExecutionRunRecoveryPhaseV1, readonly ExecutionRunRecoveryPhaseV1[]> = {
    WORKSPACE_READY: ["WORKSPACE_READY", "PROCESS_STARTING", "THREAD_STARTING", "RECOVERY_APPROVED"],
    PROCESS_STARTING: ["PROCESS_STARTING", "THREAD_STARTING", "THREAD_BOUND", "TURN_ACTIVE", "TURN_INTERRUPTED", "TURN_FINISHED_AWAITING_CLOUD", "RECOVERY_APPROVED"],
    THREAD_STARTING: ["THREAD_STARTING", "TURN_STARTING", "THREAD_BOUND", "RECOVERY_APPROVED"],
    THREAD_BOUND: ["THREAD_BOUND", "TURN_STARTING", "RECOVERY_APPROVED", "TURN_INTERRUPTED", "TERMINAL"],
    TURN_STARTING: ["TURN_STARTING", "TURN_ACTIVE", "TURN_INTERRUPTED", "RECOVERY_APPROVED"],
    TURN_ACTIVE: ["TURN_ACTIVE", "RECOVERY_APPROVED", "TURN_FINISHED_AWAITING_CLOUD", "TURN_INTERRUPTED"],
    TURN_FINISHED_AWAITING_CLOUD: ["TURN_FINISHED_AWAITING_CLOUD", "RECOVERY_APPROVED", "TERMINAL"],
    TURN_INTERRUPTED: ["TURN_INTERRUPTED", "RECOVERY_APPROVED", "TURN_STARTING", "TURN_ACTIVE", "THREAD_BOUND", "TERMINAL"],
    RECOVERY_APPROVED: ["RECOVERY_APPROVED", "PROCESS_STARTING", "THREAD_STARTING", "THREAD_BOUND", "TURN_ACTIVE", "TURN_INTERRUPTED", "TURN_FINISHED_AWAITING_CLOUD"],
    TERMINAL: ["TERMINAL"],
  };
  return transitions[previous].includes(next);
}

/** Durable local identity only. Callers must still revalidate Cloud Lease and process fencing. */
export class FileExecutionRunRecoveryStoreV1 {
  private readonly directory: string;

  constructor(directory: string) {
    if (!path.isAbsolute(directory) || directory.includes("\0")) fail("DIRECTORY_INVALID");
    this.directory = directory;
  }

  private filePath(executionRunId: string): string {
    identifier(executionRunId, "EXECUTION_RUN_ID");
    const key = createHash("sha256").update(executionRunId, "utf8").digest("hex");
    return path.join(this.directory, `${key}.json`);
  }

  private runLockPath(executionRunId: string): string {
    const key = createHash("sha256").update(executionRunId, "utf8").digest("hex");
    return path.join(this.directory, `${key}.writer-lock`);
  }

  private mutationGatePath(executionRunId: string): string {
    const key = createHash("sha256").update(executionRunId, "utf8").digest("hex");
    return path.join(this.directory, `${key}.mutation-gate`);
  }

  private async ensurePrivateDirectory(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await fs.lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) fail("DIRECTORY_PERMISSIONS_INVALID");
  }

  /** The kernel gate serializes per-Run writer-lock and checkpoint-file mutations. */
  private async withMutationGate<T>(executionRunId: string, action: () => Promise<T>): Promise<T> {
    await this.ensurePrivateDirectory();
    const release = await acquireRunMutationGate(this.mutationGatePath(executionRunId));
    try { return await action(); } finally { await release(); }
  }

  /** Cross-process single-Run writer exclusion. Stale lock removal is permitted only after OS PID/start identity proves its owner exited. */
  async acquireWriterLock(executionRunId: string): Promise<() => Promise<void>> {
    identifier(executionRunId, "EXECUTION_RUN_ID");
    const ownerIdentity = await readLocalProcessInstanceIdentityV1(process.pid);
    if (!ownerIdentity) fail("WRITER_LOCK_OWNER_IDENTITY_NOT_PROVEN");
    const filePath = this.runLockPath(executionRunId);
    return this.withMutationGate(executionRunId, async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const nonce = createHash("sha256").update(`${process.pid}:${Date.now()}:${Math.random()}`, "utf8").digest("hex");
        const owner = { schemaVersion: 1, executionRunId, ...ownerIdentity, nonce };
        const temporaryPath = `${filePath}.${process.pid}.${nonce}.tmp`;
        const temporaryHandle = await fs.open(temporaryPath, "wx", 0o600);
        try {
          await temporaryHandle.writeFile(`${JSON.stringify(owner)}\n`, "utf8");
          await temporaryHandle.sync();
        } catch (error) {
          await fs.rm(temporaryPath, { force: true });
          throw error;
        } finally {
          await temporaryHandle.close();
        }
        let lockCreated = false;
        try {
          // A fully written file is linked into place atomically, with no
          // visible partial writer-lock record after a process crash.
          await fs.link(temporaryPath, filePath);
          lockCreated = true;
        } catch (error) {
          await fs.rm(temporaryPath, { force: true });
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
        const releaseOwnedWriterLock = async () => {
          const current = JSON.parse(await fs.readFile(filePath, "utf8")) as Record<string, unknown>;
          if (current.nonce !== nonce || current.executionRunId !== executionRunId || current.pid !== process.pid) fail("WRITER_LOCK_OWNER_CHANGED");
          await fs.rm(filePath);
        };
        if (lockCreated) {
          try {
            const directoryHandle = await fs.open(this.directory, "r");
            try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
          } catch (error) {
            const cleanupFailures: unknown[] = [];
            try { await releaseOwnedWriterLock(); } catch (cleanupError) { cleanupFailures.push(cleanupError); }
            try { await fs.rm(temporaryPath, { force: true }); } catch (cleanupError) { cleanupFailures.push(cleanupError); }
            if (cleanupFailures.length > 0) throw new AggregateError([error, ...cleanupFailures], "writer lock install failed and cleanup was incomplete");
            throw error;
          }
          await fs.rm(temporaryPath, { force: true });
          return async () => this.withMutationGate(executionRunId, releaseOwnedWriterLock);
        }

        try {
          const info = await fs.lstat(filePath);
          if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || info.size > 4_096) fail("WRITER_LOCK_INVALID");
          const prior = JSON.parse(await fs.readFile(filePath, "utf8")) as Record<string, unknown>;
          if (prior.schemaVersion !== 1 || prior.executionRunId !== executionRunId
            || !Number.isSafeInteger(prior.pid) || typeof prior.leaderStartTime !== "string" || typeof prior.hostBootId !== "string"
            || typeof prior.nonce !== "string") fail("WRITER_LOCK_INVALID");
          const state = await inspectLocalProcessInstanceV1({
            pid: prior.pid as number,
            leaderStartTime: prior.leaderStartTime,
            hostBootId: prior.hostBootId,
          });
          if (state === "ALIVE") fail("WRITER_LOCK_HELD_BY_LIVE_PROCESS");
          if (state === "UNKNOWN") fail("WRITER_LOCK_OWNER_LIVENESS_NOT_PROVEN");
          // The per-Run OS gate serializes every create, reclaim, and release.
          // Recheck the exact stale record before removing it; no contender
          // can replace it while this gate is held.
          const currentInfo = await fs.lstat(filePath);
          const current = JSON.parse(await fs.readFile(filePath, "utf8")) as Record<string, unknown>;
          if (currentInfo.dev !== info.dev || currentInfo.ino !== info.ino || current.nonce !== prior.nonce
            || current.pid !== prior.pid || current.executionRunId !== executionRunId) fail("WRITER_LOCK_CHANGED_DURING_RECLAIM");
          await fs.rm(filePath);
        } catch (error) {
          await fs.rm(temporaryPath, { force: true });
          throw error;
        }
      }
      return fail("WRITER_LOCK_ACQUIRE_RACE");
    });
  }

  async read(executionRunId: string): Promise<ExecutionRunRecoveryRecordV1 | null> {
    const filePath = this.filePath(executionRunId);
    try {
      const info = await fs.lstat(filePath);
      if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) fail("FILE_PERMISSIONS_INVALID");
      const value = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
      validateExecutionRunRecoveryRecordV1(value);
      if (value.identity.executionRunId !== executionRunId) fail("RUN_ID_MISMATCH");
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async write(input: Omit<ExecutionRunRecoveryRecordV1, "schemaVersion" | "recordDigest">): Promise<ExecutionRunRecoveryRecordV1> {
    return this.withMutationGate(input.identity.executionRunId, async () => {
      const filePath = this.filePath(input.identity.executionRunId);
      const previous = await this.read(input.identity.executionRunId);
      if (!Number.isSafeInteger(input.revision) || input.revision !== (previous?.revision ?? 0) + 1) fail("REVISION_CONFLICT");
      const discardingUnstartedThread = previous?.phase === "THREAD_STARTING"
        && input.phase === "RECOVERY_APPROVED"
        && input.recoveryOriginPhase === "THREAD_STARTING"
        && input.threadId === null
        && input.turnId === null;
      const previousPendingTerminalProof = previous?.pendingTerminalProof ?? null;
      const nextPendingTerminalProof = input.pendingTerminalProof ?? null;
      if (previous && (!sameIdentity(previous.identity, input.identity)
        || !sameWorkspaceIdentity(previous.workspace, input.workspace)
        || (previous.threadId !== null && previous.threadId !== input.threadId && !discardingUnstartedThread)
        || (previous.process !== null && input.process === null)
        || (previous.process !== null && input.process !== null
          && previous.process.processGroupIdentityDigest !== input.process.processGroupIdentityDigest
          && !["WORKSPACE_READY", "PROCESS_STARTING", "THREAD_STARTING", "THREAD_BOUND", "TURN_INTERRUPTED", "RECOVERY_APPROVED"].includes(previous.phase))
        || (previous.localProcess !== null && input.localProcess !== null
          && previous.localProcess.identityDigest !== input.localProcess.identityDigest
          && !["WORKSPACE_READY", "PROCESS_STARTING", "THREAD_STARTING", "THREAD_BOUND", "TURN_INTERRUPTED", "RECOVERY_APPROVED"].includes(previous.phase))
        || (previousPendingTerminalProof !== null && nextPendingTerminalProof !== null
          && JSON.stringify(stable(previousPendingTerminalProof)) !== JSON.stringify(stable(nextPendingTerminalProof)))
        || (previousPendingTerminalProof !== null && nextPendingTerminalProof === null && input.phase !== "TERMINAL")
        || (previousPendingTerminalProof === null && nextPendingTerminalProof !== null && input.phase !== "TURN_FINISHED_AWAITING_CLOUD")
        || !nextPhaseAllowed(previous.phase, input.phase))) fail("IMMUTABLE_BINDING_CONFLICT");
      const { recordDigest: _ignored, ...payload } = { schemaVersion: 1 as const, ...input } as Omit<ExecutionRunRecoveryRecordV1, "recordDigest"> & { recordDigest?: string };
      const record: ExecutionRunRecoveryRecordV1 = { ...payload, recordDigest: digestRecord(payload) };
      validateExecutionRunRecoveryRecordV1(record);
      const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      try {
        const handle = await fs.open(temporaryPath, "wx", 0o600);
        try {
          await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        await fs.rename(temporaryPath, filePath);
        const directoryHandle = await fs.open(this.directory, "r");
        try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
        return record;
      } catch (error) {
        await fs.rm(temporaryPath, { force: true });
        throw error;
      }
    });
  }

  async removeTerminal(executionRunId: string): Promise<void> {
    await this.withMutationGate(executionRunId, async () => {
      const record = await this.read(executionRunId);
      if (record && record.phase !== "TERMINAL") fail("ACTIVE_RECORD_CANNOT_BE_REMOVED");
      if (record) await fs.rm(this.filePath(executionRunId));
    });
  }
}
