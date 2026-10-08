import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";

export const EXECUTION_COMMAND_OBSERVATION_LIMIT_V1 = 64;

/** An app-server command completion receipt, not a test report or authority. */
export interface ExecutionCommandObservationV1 {
  readonly itemId: string;
  readonly commandDigest: string;
  readonly commandRepresentation: "SHELL_TEXT" | "ARGV";
  readonly commandCategory: "TEST_LIKE" | "BUILD_LIKE" | "OTHER";
  readonly completionStatus: "completed" | "failed" | "declined";
  readonly exitCode: number | null;
  readonly exitDisposition: "EXIT_ZERO" | "EXIT_NONZERO" | "NOT_PROVEN";
  /** Local receipt time; never a fabricated process start/end time. */
  readonly observedAt: string;
}

export interface ExecutionCommandObservationBatchV1 {
  readonly contractVersion: 1;
  readonly source: "CODEX_APP_SERVER_ITEM_COMPLETED";
  readonly goalVersionId: string;
  readonly repositoryBindingId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly writerEpoch: number;
  readonly writerFencingToken: number;
  readonly executionBindingDigest: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly observations: readonly ExecutionCommandObservationV1[];
  readonly discardedCount: number;
  readonly truncated: boolean;
  /** Command spelling/exit status do not establish runner or tested bytes. */
  readonly testEvidenceDisposition: "NOT_PROVEN";
  readonly contentDigest: string;
}

const SHA256 = /^[a-f0-9]{64}$/u;
const OBSERVATION_KEYS = ["itemId", "commandDigest", "commandRepresentation", "commandCategory", "completionStatus", "exitCode", "exitDisposition", "observedAt"];
const BATCH_KEYS = ["contractVersion", "source", "goalVersionId", "repositoryBindingId", "executionRunId", "writerLeaseId", "writerEpoch", "writerFencingToken", "executionBindingDigest", "threadId", "turnId", "observations", "discardedCount", "truncated", "testEvidenceDisposition", "contentDigest"];

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("command observation object is invalid");
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some(key => !keys.includes(key))) throw new Error("command observation fields are invalid");
  return result;
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !value || value !== value.trim() || Buffer.byteLength(value, "utf8") > 512 || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error("command observation identity is invalid");
  return value;
}

function digest(value: unknown): string {
  if (typeof value !== "string" || !SHA256.test(value)) throw new Error("command observation digest is invalid");
  return value;
}

function counter(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error("command observation counter is invalid");
  return value as number;
}

function exitDisposition(status: unknown, exit: number | null): ExecutionCommandObservationV1["exitDisposition"] {
  if (status === "completed" && exit === 0) return "EXIT_ZERO";
  if ((status === "completed" || status === "failed") && exit !== null && exit !== 0) return "EXIT_NONZERO";
  return "NOT_PROVEN";
}

export function parseExecutionCommandObservationV1(value: unknown): ExecutionCommandObservationV1 {
  const root = record(value, OBSERVATION_KEYS);
  if (!["SHELL_TEXT", "ARGV"].includes(root.commandRepresentation as string)
    || !["TEST_LIKE", "BUILD_LIKE", "OTHER"].includes(root.commandCategory as string)
    || !["completed", "failed", "declined"].includes(root.completionStatus as string)) throw new Error("command observation classification is invalid");
  if (root.exitCode !== null && (!Number.isSafeInteger(root.exitCode) || (root.exitCode as number) < -2_147_483_648 || (root.exitCode as number) > 2_147_483_647)) throw new Error("command observation exit code is invalid");
  const observedAt = identifier(root.observedAt);
  if (!Number.isFinite(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt) throw new Error("command observation time is invalid");
  const expected = exitDisposition(root.completionStatus, root.exitCode as number | null);
  if (root.exitDisposition !== expected) throw new Error("command observation disposition is inconsistent");
  return Object.freeze({ itemId: identifier(root.itemId), commandDigest: digest(root.commandDigest),
    commandRepresentation: root.commandRepresentation as ExecutionCommandObservationV1["commandRepresentation"],
    commandCategory: root.commandCategory as ExecutionCommandObservationV1["commandCategory"],
    completionStatus: root.completionStatus as ExecutionCommandObservationV1["completionStatus"],
    exitCode: root.exitCode as number | null, exitDisposition: expected, observedAt });
}

/** Only a spelling hint. In particular, shell wrappers/pipelines are OTHER.
 * Even an exact direct runner name cannot prove script behavior or coverage. */
function commandCategory(command: string | readonly string[]): ExecutionCommandObservationV1["commandCategory"] {
  const text = typeof command === "string" ? command : command.join(" ");
  if (!/^[A-Za-z0-9_./:=+@% -]+$/u.test(text)) return "OTHER";
  if (/^(?:swift test|cargo test|go test|pytest|vitest|jest|mocha|playwright test|(?:npm|pnpm|yarn|bun) (?:run )?test(?::[\w-]+)?)(?: |$)/u.test(text)) return "TEST_LIKE";
  if (/^(?:swift build|cargo build|go build|tsc|vite build|next build|(?:npm|pnpm|yarn|bun) (?:run )?build)(?: |$)/u.test(text)) return "BUILD_LIKE";
  return "OTHER";
}

/** Hash the exact representation. Never filter malformed argv, normalize
 * shell whitespace, retain stdout or infer a proof obligation/source path. */
export function observeCommandExecutionCompletionV1(itemValue: unknown, observedAt: string): ExecutionCommandObservationV1 {
  if (!itemValue || typeof itemValue !== "object" || Array.isArray(itemValue)) throw new Error("command completion item is invalid");
  const item = itemValue as Record<string, unknown>;
  if (item.type !== "commandExecution") throw new Error("command completion type is invalid");
  const command = item.command;
  if (typeof command === "string") {
    if (!command || Buffer.byteLength(command, "utf8") > 8192) throw new Error("command representation is invalid");
  } else if (!Array.isArray(command) || command.length === 0 || command.length > 128
    || command.some(part => typeof part !== "string") || typeof command[0] !== "string" || !command[0]
    || Buffer.byteLength(canonicalJson(command), "utf8") > 8192) throw new Error("command representation is invalid");
  const representation = typeof command === "string" ? "SHELL_TEXT" : "ARGV";
  const exit = item.exitCode === undefined || item.exitCode === null ? null : item.exitCode;
  return parseExecutionCommandObservationV1({ itemId: item.id,
    commandDigest: createHash("sha256").update(canonicalJson({ contract: "PLANLOOP_COMMAND_REPRESENTATION_V1", representation, command })).digest("hex"),
    commandRepresentation: representation, commandCategory: commandCategory(command as string | readonly string[]),
    completionStatus: item.status, exitCode: exit, exitDisposition: exitDisposition(item.status, exit as number | null), observedAt });
}

/** A deterministic checksum is not a device signature or TEST authority. */
export function parseExecutionCommandObservationBatchV1(value: unknown): ExecutionCommandObservationBatchV1 {
  const root = record(value, BATCH_KEYS);
  if (root.contractVersion !== 1 || root.source !== "CODEX_APP_SERVER_ITEM_COMPLETED" || root.testEvidenceDisposition !== "NOT_PROVEN"
    || typeof root.truncated !== "boolean" || !Array.isArray(root.observations) || root.observations.length > EXECUTION_COMMAND_OBSERVATION_LIMIT_V1) throw new Error("command observation batch is invalid");
  const observations = root.observations.map(parseExecutionCommandObservationV1).sort((a, b) => Buffer.compare(Buffer.from(a.itemId), Buffer.from(b.itemId)));
  if (new Set(observations.map(o => o.itemId)).size !== observations.length) throw new Error("command observation items are not unique");
  const core = { contractVersion: 1 as const, source: "CODEX_APP_SERVER_ITEM_COMPLETED" as const,
    goalVersionId: identifier(root.goalVersionId), repositoryBindingId: identifier(root.repositoryBindingId), executionRunId: identifier(root.executionRunId),
    writerLeaseId: identifier(root.writerLeaseId), writerEpoch: counter(root.writerEpoch), writerFencingToken: counter(root.writerFencingToken),
    executionBindingDigest: digest(root.executionBindingDigest), threadId: identifier(root.threadId), turnId: identifier(root.turnId),
    observations: Object.freeze(observations), discardedCount: counter(root.discardedCount), truncated: root.truncated,
    testEvidenceDisposition: "NOT_PROVEN" as const };
  const contentDigest = createHash("sha256").update(canonicalJson(core)).digest("hex");
  if (digest(root.contentDigest) !== contentDigest) throw new Error("command observation batch digest mismatch");
  return Object.freeze({ ...core, contentDigest });
}

export function createExecutionCommandObservationBatchV1(input: Omit<ExecutionCommandObservationBatchV1, "contractVersion" | "source" | "testEvidenceDisposition" | "contentDigest">): ExecutionCommandObservationBatchV1 {
  const observations = [...input.observations].sort((a, b) => Buffer.compare(Buffer.from(a.itemId), Buffer.from(b.itemId)));
  const core = { ...input, observations, contractVersion: 1 as const, source: "CODEX_APP_SERVER_ITEM_COMPLETED" as const, testEvidenceDisposition: "NOT_PROVEN" as const };
  return parseExecutionCommandObservationBatchV1({ ...core, contentDigest: createHash("sha256").update(canonicalJson(core)).digest("hex") });
}
