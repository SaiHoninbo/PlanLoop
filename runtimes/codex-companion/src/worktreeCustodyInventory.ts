import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(nodeExecFile);

/**
 * Repository-wide readonly worktree custody inventory.
 *
 * This module deliberately has no cleanup or Git mutation method.  It
 * enumerates every worktree owned by one repository, snapshots bounded status
 * output, and classifies the result using explicit custody bindings supplied
 * by the authoritative caller.  A path, branch name, or directory name never
 * creates ownership by itself.
 */

export const WORKTREE_CUSTODY_INVENTORY_CONTRACT_VERSION = 1 as const;
export const WORKTREE_INVENTORY_MAX_OUTPUT_BYTES = 512 * 1024;
export const WORKTREE_INVENTORY_MAX_WORKTREES = 256;
export const WORKTREE_INVENTORY_MAX_CHANGED_PATHS = 20_000;

export type WorktreeInventoryCompleteness = "COMPLETE" | "PARTIAL";
export type WorktreeInventoryStatus = "PASS" | "PARTIAL" | "FAIL_CLOSED";
export type WorktreeOwnerClass = "CURRENT_GOAL" | "OTHER_ACTIVE_GOAL" | "UNKNOWN_OWNER";
export type WorktreeBindingStatus = "MATCHED" | "MISMATCH" | "AMBIGUOUS" | "NOT_PROVEN";
export type WorktreeCleanliness = "CLEAN" | "DIRTY" | "UNKNOWN";
export type WorktreeOverlapClass = "NONE" | "PATH_OVERLAP" | "BRANCH_OVERLAP" | "UNKNOWN";
export type WorktreeRetirementSafety = "ELIGIBLE" | "BLOCKED_DIRTY" | "BLOCKED_CUSTODY" | "BLOCKED_UNKNOWN" | "NOT_APPLICABLE";
export type WorktreeDisposition = "PRESERVE_CONTINUE" | "PRESERVE_ISOLATE" | "RECOVERY_CANDIDATE" | "RETIREMENT_ELIGIBLE" | "RETIREMENT_BLOCKED";
export type WorktreeWriterCustody = "ACTIVE" | "RELEASED" | "FENCED" | "SUPERSEDED" | "UNPROVEN";
export type WorktreeGoalState = "ACTIVE" | "CLOSED" | "UNKNOWN";
export type WorktreeLifecycleIdentityState = "ATTACHED" | "DETACHED" | "NOT_PROVEN";

export interface WorktreeLifecycleIdentity {
  readonly state: WorktreeLifecycleIdentityState;
  readonly proven: boolean;
  readonly branchRef: string | null;
  readonly head: string | null;
  readonly worktreePathDigest: string;
  readonly reason: "ATTACHED_IDENTITY_PROVEN" | "DETACHED_IDENTITY_PROVEN" | "BRANCH_MISSING" | "DETACHED_FLAG_MISMATCH" | "HEAD_MISSING" | "WORKTREE_PATH_DIGEST_MISSING" | "EXPECTED_HEAD_MISMATCH" | "WORKTREE_OBSERVATION_INCOMPLETE";
}

export interface WorktreeInventoryCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly truncated: boolean;
}

export interface WorktreeInventoryCommandRunner {
  (args: readonly string[], cwd: string, maxOutputBytes?: number): Promise<WorktreeInventoryCommandResult>;
}

export interface WorktreeCustodyBinding {
  /** Exact worktree path supplied by an authoritative custody reader. */
  readonly worktreePath: string;
  readonly owner: WorktreeOwnerClass;
  readonly goalId?: string | null;
  readonly goalState: WorktreeGoalState;
  readonly writerCustody: WorktreeWriterCustody;
  readonly expectedBranchRef?: string | null;
  readonly expectedHead?: string | null;
}

export interface WorktreeInventoryRequest {
  readonly repositoryPath: string;
  readonly bindings?: readonly WorktreeCustodyBinding[];
  readonly now?: () => Date;
}

export interface WorktreeStatusRecord {
  readonly indexStatus: string;
  readonly worktreeStatus: string;
  readonly path: string;
  readonly sourcePath?: string;
}

export interface ParsedWorktreeRecord {
  readonly path: string;
  readonly head: string | null;
  readonly branchRef: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
  readonly metadataErrors: readonly string[];
}

export interface WorktreeInventoryItem {
  readonly path: string;
  /** Digest of the canonical worktree path; this is identity evidence, not authority. */
  readonly worktreePathDigest: string;
  readonly head: string | null;
  readonly branchRef: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
  readonly statusCompleteness: WorktreeInventoryCompleteness;
  readonly cleanliness: WorktreeCleanliness;
  readonly stagedPaths: readonly string[];
  readonly unstagedPaths: readonly string[];
  readonly untrackedPaths: readonly string[];
  readonly changedPaths: readonly string[];
  readonly changedPathDigest: string | null;
  readonly statusError: string | null;
  readonly owner: WorktreeOwnerClass;
  readonly bindingStatus: WorktreeBindingStatus;
  readonly goalId: string | null;
  readonly goalState: WorktreeGoalState;
  readonly writerCustody: WorktreeWriterCustody;
  readonly overlap: WorktreeOverlapClass;
  readonly retirement: WorktreeRetirementSafety;
  readonly disposition: WorktreeDisposition;
}

export interface WorktreeCustodyInventory {
  readonly contractVersion: typeof WORKTREE_CUSTODY_INVENTORY_CONTRACT_VERSION;
  readonly repositoryPath: string;
  readonly observedAt: string;
  readonly status: WorktreeInventoryStatus;
  readonly completeness: WorktreeInventoryCompleteness;
  readonly worktrees: readonly WorktreeInventoryItem[];
  readonly errors: readonly string[];
  readonly destructiveActionAttempted: false;
}

const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const STATUS_PAIR = /^[ MADRCUTX?]{2}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u;

function fail(message: string): never {
  throw new Error(`WORKTREE_CUSTODY_INVENTORY_FAIL_CLOSED: ${message}`);
}

function defaultRunner(): WorktreeInventoryCommandRunner {
  return async (args, cwd, maxOutputBytes = WORKTREE_INVENTORY_MAX_OUTPUT_BYTES) => {
    try {
      const result = await execFile("git", [...args], { cwd, maxBuffer: maxOutputBytes, encoding: "utf8" });
      return { stdout: String(result.stdout), stderr: String(result.stderr), exitCode: 0, truncated: false };
    } catch (error) {
      const value = error as NodeJS.ErrnoException & { stdout?: string | Buffer; stderr?: string | Buffer; code?: string | number };
      const stdout = value.stdout === undefined ? "" : String(value.stdout);
      const stderr = value.stderr === undefined ? "" : String(value.stderr);
      const diagnostic = stderr || (typeof value.message === "string" ? value.message : "");
      return {
        stdout,
        stderr: diagnostic,
        exitCode: typeof value.code === "number" ? value.code : null,
        truncated: value.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || Buffer.byteLength(stdout, "utf8") >= maxOutputBytes,
      };
    }
  };
}

function text(value: string, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\u0000")) fail(`${field} is invalid`);
  return value;
}

function parseWorktreeListPorcelainZ(stdout: string): ParsedWorktreeRecord[] {
  const fields = stdout.split("\u0000");
  const records: ParsedWorktreeRecord[] = [];
  let current: { path: string; head: string | null; branchRef: string | null; detached: boolean; bare: boolean; locked: boolean; prunable: boolean; metadataErrors: string[] } | null = null;
  const finish = (): void => {
    if (!current) return;
    if (!current.head) current.metadataErrors.push("HEAD_MISSING");
    if (current.head && !COMMIT.test(current.head)) current.metadataErrors.push("HEAD_INVALID");
    records.push({ ...current, metadataErrors: [...current.metadataErrors] });
    current = null;
  };
  for (const field of fields) {
    if (field === "") {
      finish();
      continue;
    }
    const separator = field.indexOf(" ");
    const key = separator < 0 ? field : field.slice(0, separator);
    const value = separator < 0 ? "" : field.slice(separator + 1);
    if (key === "worktree") {
      finish();
      current = { path: text(value, "worktree.path"), head: null, branchRef: null, detached: false, bare: false, locked: false, prunable: false, metadataErrors: [] };
      continue;
    }
    if (!current) {
      fail(`worktree metadata precedes worktree record (${key})`);
    }
    if (key === "HEAD") current.head = text(value, "worktree.HEAD");
    else if (key === "branch") current.branchRef = text(value, "worktree.branch");
    else if (key === "detached") current.detached = true;
    else if (key === "bare") current.bare = true;
    else if (key === "locked") current.locked = true;
    else if (key === "prunable") current.prunable = true;
    else current.metadataErrors.push(`UNKNOWN_FIELD_${key}`);
  }
  finish();
  if (records.length === 0) fail("worktree list is empty or malformed");
  if (records.length > WORKTREE_INVENTORY_MAX_WORKTREES) fail("worktree count exceeds the bounded inventory limit");
  return records;
}

function parseStatusPorcelainV1Z(stdout: string): WorktreeStatusRecord[] {
  const fields = stdout.split("\u0000");
  const records: WorktreeStatusRecord[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (field === "") continue;
    if (field.length < 4 || field[2] !== " ") fail("status record is malformed");
    const pair = field.slice(0, 2);
    if (!STATUS_PAIR.test(pair) || pair === "!!") fail("status pair is unsupported");
    const path = text(field.slice(3), "status.path");
    if (pair.includes("R") || pair.includes("C")) {
      const sourcePath = text(fields[++index] ?? "", "status.sourcePath");
      records.push({ indexStatus: pair[0]!, worktreeStatus: pair[1]!, path, sourcePath });
    } else {
      records.push({ indexStatus: pair[0]!, worktreeStatus: pair[1]!, path });
    }
  }
  if (records.length > WORKTREE_INVENTORY_MAX_CHANGED_PATHS) fail("changed path count exceeds the bounded inventory limit");
  return records;
}

function digestStatus(records: readonly WorktreeStatusRecord[]): string {
  const canonical = [...records]
    .sort((left, right) => `${left.indexStatus}${left.worktreeStatus}\u0000${left.path}`.localeCompare(`${right.indexStatus}${right.worktreeStatus}\u0000${right.path}`))
    .map(record => `${record.indexStatus}${record.worktreeStatus}\u0000${record.path}\u0000${record.sourcePath ?? ""}\u0000`)
    .join("");
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** Stable path identity used to correlate a worktree without granting custody. */
export function worktreePathIdentityDigest(path: string): string {
  const canonicalPath = resolve(text(path, "worktree.path"));
  return createHash("sha256").update(`WORKTREE_PATH\u0000${canonicalPath}`, "utf8").digest("hex");
}

/**
 * Delta 0 lifecycle projection. A null branch is valid only when Git explicitly
 * reports a detached worktree. Goal canonical branch authority is intentionally
 * not part of this projection.
 */
export function evaluateWorktreeLifecycleIdentity(item: Pick<WorktreeInventoryItem, "branchRef" | "detached" | "head" | "worktreePathDigest" | "statusCompleteness" | "cleanliness">, expectedHead: string | null = null): WorktreeLifecycleIdentity {
  const base = { branchRef: item.branchRef, head: item.head, worktreePathDigest: item.worktreePathDigest };
  if (item.statusCompleteness !== "COMPLETE" || item.cleanliness === "UNKNOWN") return { ...base, state: "NOT_PROVEN", proven: false, reason: "WORKTREE_OBSERVATION_INCOMPLETE" };
  if (!item.head) return { ...base, state: "NOT_PROVEN", proven: false, reason: "HEAD_MISSING" };
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(item.head)) return { ...base, state: "NOT_PROVEN", proven: false, reason: "HEAD_MISSING" };
  if (!/^[a-f0-9]{64}$/iu.test(item.worktreePathDigest)) return { ...base, state: "NOT_PROVEN", proven: false, reason: "WORKTREE_PATH_DIGEST_MISSING" };
  if (expectedHead !== null && expectedHead.toLowerCase() !== item.head.toLowerCase()) return { ...base, state: "NOT_PROVEN", proven: false, reason: "EXPECTED_HEAD_MISMATCH" };
  if (item.branchRef === null && !item.detached) return { ...base, state: "NOT_PROVEN", proven: false, reason: "BRANCH_MISSING" };
  if (item.branchRef !== null && item.detached) return { ...base, state: "NOT_PROVEN", proven: false, reason: "DETACHED_FLAG_MISMATCH" };
  return item.branchRef === null
    ? { ...base, state: "DETACHED", proven: true, reason: "DETACHED_IDENTITY_PROVEN" }
    : { ...base, state: "ATTACHED", proven: true, reason: "ATTACHED_IDENTITY_PROVEN" };
}

function normalizeBindingPath(path: string): string {
  return resolve(text(path, "binding.worktreePath"));
}

function normalizeExpectedHead(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const normalized = text(value, "binding.expectedHead").toLowerCase();
  if (!COMMIT.test(normalized)) fail("binding.expectedHead is not a commit");
  return normalized;
}

function normalizeExpectedBranch(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const normalized = text(value, "binding.expectedBranchRef");
  if (!IDENTIFIER.test(normalized)) fail("binding.expectedBranchRef is invalid");
  return normalized;
}

function bindingFor(path: string, bindings: readonly WorktreeCustodyBinding[]): { binding: WorktreeCustodyBinding | null; status: WorktreeBindingStatus } {
  const matches = bindings.filter(binding => normalizeBindingPath(binding.worktreePath) === path);
  if (matches.length > 1) return { binding: null, status: "AMBIGUOUS" };
  if (matches.length === 0) return { binding: null, status: "NOT_PROVEN" };
  return { binding: matches[0]!, status: "MATCHED" };
}

function changedPathSet(item: WorktreeInventoryItem): Set<string> {
  return new Set(item.changedPaths);
}

function overlapFor(index: number, items: readonly WorktreeInventoryItem[]): WorktreeOverlapClass {
  const item = items[index]!;
  if (item.statusCompleteness !== "COMPLETE") return "UNKNOWN";
  for (let otherIndex = 0; otherIndex < items.length; otherIndex += 1) {
    if (otherIndex === index) continue;
    const other = items[otherIndex]!;
    if (other.statusCompleteness !== "COMPLETE") return "UNKNOWN";
    if (item.branchRef && other.branchRef && item.branchRef === other.branchRef) return "BRANCH_OVERLAP";
    const otherPaths = changedPathSet(other);
    if ([...changedPathSet(item)].some(path => otherPaths.has(path))) return "PATH_OVERLAP";
  }
  return "NONE";
}

function classifyRetirement(item: WorktreeInventoryItem): WorktreeRetirementSafety {
  if (item.owner === "CURRENT_GOAL" || item.owner === "OTHER_ACTIVE_GOAL") return "NOT_APPLICABLE";
  if (item.cleanliness === "UNKNOWN" || item.bindingStatus !== "MATCHED") return "BLOCKED_UNKNOWN";
  if (item.cleanliness === "DIRTY") return "BLOCKED_DIRTY";
  if (item.locked) return "BLOCKED_CUSTODY";
  if (item.goalState !== "CLOSED" || !["RELEASED", "FENCED", "SUPERSEDED"].includes(item.writerCustody) || item.overlap !== "NONE") return "BLOCKED_CUSTODY";
  return "ELIGIBLE";
}

function disposition(item: WorktreeInventoryItem): WorktreeDisposition {
  if (item.retirement === "ELIGIBLE") return "RETIREMENT_ELIGIBLE";
  if (item.owner === "CURRENT_GOAL") return "PRESERVE_CONTINUE";
  if (item.owner === "OTHER_ACTIVE_GOAL") return "PRESERVE_ISOLATE";
  if (item.owner === "UNKNOWN_OWNER" && item.cleanliness === "DIRTY") return "RECOVERY_CANDIDATE";
  return "RETIREMENT_BLOCKED";
}

function finalizeItems(items: WorktreeInventoryItem[]): WorktreeInventoryItem[] {
  return items.map((item, index) => {
    const overlap = overlapFor(index, items);
    const withOverlap = { ...item, overlap };
    const retirement = classifyRetirement(withOverlap);
    return { ...withOverlap, retirement, disposition: disposition({ ...withOverlap, retirement }) };
  });
}

export function parseWorktreeListPorcelainZForInventory(stdout: string): readonly ParsedWorktreeRecord[] {
  return parseWorktreeListPorcelainZ(stdout);
}

export function parseStatusPorcelainV1ZForInventory(stdout: string): readonly WorktreeStatusRecord[] {
  return parseStatusPorcelainV1Z(stdout);
}

export class RepositoryWorktreeCustodyInventory {
  constructor(private readonly run: WorktreeInventoryCommandRunner = defaultRunner()) {}

  async inspect(input: WorktreeInventoryRequest): Promise<WorktreeCustodyInventory> {
    const repositoryPath = resolve(text(input.repositoryPath, "repositoryPath"));
    const observedAt = (input.now ?? (() => new Date()))().toISOString();
    const list = await this.run(["worktree", "list", "--porcelain", "-z"], repositoryPath, WORKTREE_INVENTORY_MAX_OUTPUT_BYTES);
    if (list.truncated) {
      return { contractVersion: 1, repositoryPath, observedAt, status: "PARTIAL", completeness: "PARTIAL", worktrees: [], errors: ["WORKTREE_LIST_OUTPUT_TRUNCATED"], destructiveActionAttempted: false };
    }
    if (list.exitCode !== 0) {
      return { contractVersion: 1, repositoryPath, observedAt, status: "FAIL_CLOSED", completeness: "PARTIAL", worktrees: [], errors: [`WORKTREE_LIST_FAILED:${list.stderr.slice(0, 512)}`], destructiveActionAttempted: false };
    }
    let records: readonly ParsedWorktreeRecord[];
    try {
      records = parseWorktreeListPorcelainZ(list.stdout);
    } catch (error) {
      return { contractVersion: 1, repositoryPath, observedAt, status: "FAIL_CLOSED", completeness: "PARTIAL", worktrees: [], errors: [error instanceof Error ? error.message : "WORKTREE_LIST_INVALID"], destructiveActionAttempted: false };
    }
    const bindings = input.bindings ?? [];
    const normalizedWorktreePaths = new Set<string>();
    for (const record of records) {
      const path = resolve(record.path);
      if (normalizedWorktreePaths.has(path)) {
        return {
          contractVersion: 1,
          repositoryPath,
          observedAt,
          status: "FAIL_CLOSED",
          completeness: "PARTIAL",
          worktrees: [],
          errors: [`DUPLICATE_WORKTREE_PATH:${path}`],
          destructiveActionAttempted: false,
        };
      }
      normalizedWorktreePaths.add(path);
    }
    const normalizedBindingPaths = new Set<string>();
    for (const binding of bindings) {
      const path = normalizeBindingPath(binding.worktreePath);
      if (normalizedBindingPaths.has(path)) fail("duplicate custody binding path");
      normalizedBindingPaths.add(path);
      if (!["CURRENT_GOAL", "OTHER_ACTIVE_GOAL", "UNKNOWN_OWNER"].includes(binding.owner)) fail("binding owner is invalid");
      if (!["ACTIVE", "CLOSED", "UNKNOWN"].includes(binding.goalState)) fail("binding goal state is invalid");
      if (!["ACTIVE", "RELEASED", "FENCED", "SUPERSEDED", "UNPROVEN"].includes(binding.writerCustody)) fail("binding writer custody is invalid");
      normalizeExpectedHead(binding.expectedHead);
      normalizeExpectedBranch(binding.expectedBranchRef);
    }
    const errors: string[] = [];
    const rawItems: WorktreeInventoryItem[] = [];
    for (const record of records) {
      const path = resolve(record.path);
      const lookup = bindingFor(path, bindings);
      let statusCompleteness: WorktreeInventoryCompleteness = "COMPLETE";
      let cleanliness: WorktreeCleanliness = "CLEAN";
      let stagedPaths: string[] = [];
      let unstagedPaths: string[] = [];
      let untrackedPaths: string[] = [];
      let changedPaths: string[] = [];
      let changedPathDigest: string | null = null;
      let statusError: string | null = null;
      const status = await this.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"], path, WORKTREE_INVENTORY_MAX_OUTPUT_BYTES);
      if (status.truncated) {
        statusCompleteness = "PARTIAL";
        cleanliness = "UNKNOWN";
        statusError = "STATUS_OUTPUT_TRUNCATED";
      } else if (status.exitCode !== 0) {
        statusCompleteness = "PARTIAL";
        cleanliness = "UNKNOWN";
        statusError = `STATUS_FAILED:${status.stderr.slice(0, 512)}`;
      } else {
        try {
          const records = parseStatusPorcelainV1Z(status.stdout);
          stagedPaths = records.filter(item => item.indexStatus !== " " && item.indexStatus !== "?").map(item => item.path).sort();
          unstagedPaths = records.filter(item => item.worktreeStatus !== " " && item.worktreeStatus !== "?").map(item => item.path).sort();
          untrackedPaths = records.filter(item => item.indexStatus === "?" && item.worktreeStatus === "?").map(item => item.path).sort();
          changedPaths = [...new Set(records.flatMap(item => [item.path, ...(item.sourcePath ? [item.sourcePath] : [])]))].sort();
          changedPathDigest = digestStatus(records);
          cleanliness = records.length === 0 ? "CLEAN" : "DIRTY";
        } catch (error) {
          statusCompleteness = "PARTIAL";
          cleanliness = "UNKNOWN";
          statusError = error instanceof Error ? error.message : "STATUS_INVALID";
        }
      }
      if (record.metadataErrors.length > 0) {
        statusCompleteness = "PARTIAL";
        cleanliness = "UNKNOWN";
        statusError = "WORKTREE_METADATA_INVALID";
      }
      if (statusError) errors.push(`${path}:${statusError}`);
      let owner: WorktreeOwnerClass = lookup.binding?.owner ?? "UNKNOWN_OWNER";
      let bindingStatus: WorktreeBindingStatus = lookup.status;
      let goalId = lookup.binding?.goalId ?? null;
      let goalState = lookup.binding?.goalState ?? "UNKNOWN";
      let writerCustody = lookup.binding?.writerCustody ?? "UNPROVEN";
      if (record.metadataErrors.length > 0) {
        for (const metadataError of record.metadataErrors) errors.push(`${path}:${metadataError}`);
        bindingStatus = "NOT_PROVEN";
        owner = "UNKNOWN_OWNER";
        goalId = null;
        goalState = "UNKNOWN";
        writerCustody = "UNPROVEN";
      }
      if (record.metadataErrors.length === 0 && lookup.binding && lookup.status === "MATCHED") {
        const branchMatches = normalizeExpectedBranch(lookup.binding.expectedBranchRef) === null || normalizeExpectedBranch(lookup.binding.expectedBranchRef) === record.branchRef;
        const headMatches = normalizeExpectedHead(lookup.binding.expectedHead) === null || normalizeExpectedHead(lookup.binding.expectedHead) === record.head?.toLowerCase();
        if (!branchMatches || !headMatches || record.prunable) {
          bindingStatus = "MISMATCH";
          owner = "UNKNOWN_OWNER";
          goalId = null;
          goalState = "UNKNOWN";
          writerCustody = "UNPROVEN";
        }
      }
      rawItems.push({ path, worktreePathDigest: worktreePathIdentityDigest(path), head: record.head, branchRef: record.branchRef, detached: record.detached, bare: record.bare, locked: record.locked, prunable: record.prunable, statusCompleteness, cleanliness, stagedPaths, unstagedPaths, untrackedPaths, changedPaths, changedPathDigest, statusError, owner, bindingStatus, goalId, goalState, writerCustody, overlap: "NONE", retirement: "NOT_APPLICABLE", disposition: "RETIREMENT_BLOCKED" });
    }
    const worktrees = finalizeItems(rawItems);
    const completeness: WorktreeInventoryCompleteness = worktrees.every(item => item.statusCompleteness === "COMPLETE") ? "COMPLETE" : "PARTIAL";
    return { contractVersion: 1, repositoryPath, observedAt, status: completeness === "COMPLETE" ? "PASS" : "PARTIAL", completeness, worktrees, errors, destructiveActionAttempted: false };
  }
}

export const createRepositoryWorktreeCustodyInventory = (run?: WorktreeInventoryCommandRunner): RepositoryWorktreeCustodyInventory => new RepositoryWorktreeCustodyInventory(run);
