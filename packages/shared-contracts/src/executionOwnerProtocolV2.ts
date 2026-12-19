import { createHash } from "node:crypto";
import {
  parseExecutionRequestAdmissionInput,
  type ExecutionRequestAdmissionInput,
} from "./executionRequestAdmission.js";
import {
  parseCandidateIntegrityRunEvidenceReadbackV1,
  type CandidateIntegrityRunEvidenceReadbackV1,
} from "./candidateIntegrityEvidenceV1.js";
import {
  parseCandidateVerifierGoalDagReevaluationReadbackV1,
  type CandidateVerifierGoalDagReevaluationReadbackV1,
} from "./goalContinuationDagReevaluationV1.js";
import {
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  parseGoalContinuationSuccessorLineageV1,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  type GoalContinuationSuccessorLineageV1,
} from "./goalContinuationSuccessorV1.js";
import {
  goalContinuationOrphanAuthorizationDigestV2,
  parseOrphanGoalContinuationLineageV2,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  type OrphanGoalContinuationLineageV2,
} from "./orphanGoalContinuationV2.js";
import { canonicalGoalVersionBytes, canonicalJson } from "./goalBinding.js";
import { parseGoalContractV2Payload } from "./goalContractV2.js";
import type {
  GoalGitCustodyObservationV2CompanionInventory,
  GoalGitCustodyObservationV2Worktree,
} from "./goalGitCustodyObservation.js";
import { ENGINEERING_CONTEXT_CLAIM_LEVELS, type EngineeringContextClaimCeiling } from "./engineeringContextMatrix.js";

/**
 * Secret-free local Desktop owner callback used by the Companion source
 * mutation runtime. This protocol is separate from, and does not change,
 * Owner Capability Protocol V1's material-authorization wire contract.
 */
export const EXECUTION_OWNER_PROTOCOL_V2 = 2 as const;

export const EXECUTION_OWNER_V2_OPERATIONS = [
  "execution.runtime-context.read",
  "execution.authority.read",
  "execution.candidate-integrity.readback",
  "execution.candidate-integrity.verify",
  "execution.pm-acceptance.readback",
  "execution.authority.terminal",
  "execution.authority.release",
] as const;
export type ExecutionOwnerV2Operation = typeof EXECUTION_OWNER_V2_OPERATIONS[number];

export const EXECUTION_OWNER_V2_REJECTIONS = [
  "INVALID_REQUEST",
  "UNSUPPORTED_VERSION",
  "UNSUPPORTED_OPERATION",
  "BINDING_MISMATCH",
  "ADMISSION_MISMATCH",
  "REQUEST_EXPIRED",
  "OWNER_NOT_READY",
  "AUTHORITY_STALE",
  "LEASE_NOT_ACTIVE",
  "TERMINAL_REJECTED",
  "RELEASE_REJECTED",
] as const;
export type ExecutionOwnerV2Rejection = typeof EXECUTION_OWNER_V2_REJECTIONS[number];

export interface ExecutionOwnerV2Identity {
  readonly bindingId: string;
  readonly admissionRequestId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly goalId: string;
  readonly authorityRevision: number;
  readonly executionRunId: string;
  readonly goalVersionId: string;
  readonly planVersionId: string;
  readonly repositoryBindingId: string;
  readonly leaseId: string;
  readonly scopeDigest: string;
  readonly expectedHead: string;
  readonly epoch: number;
  readonly fencingToken: number;
}

export interface ExecutionOwnerV2RequestBase {
  readonly protocolVersion: 2;
  readonly requestId: string;
  readonly operation: ExecutionOwnerV2Operation;
  readonly requestedAt: string;
  readonly requestExpiresAt: string;
  readonly identity: ExecutionOwnerV2Identity;
}

export interface ExecutionOwnerV2WorkspaceObservation {
  readonly branchRef: string | null;
  readonly worktreeStatusDigest: string | null;
  readonly worktreeState: "CLEAN" | "DIRTY";
  readonly indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
  readonly currentHead: string;
  readonly workspaceIdentity: { readonly pathDigest: string; readonly device: string; readonly inode: string } | null;
}

export type ExecutionOwnerV2Request =
  | (ExecutionOwnerV2RequestBase & { readonly operation: "execution.runtime-context.read"; readonly requestedPaths: readonly string[] })
  | (ExecutionOwnerV2RequestBase & { readonly operation: "execution.authority.read" })
  | (ExecutionOwnerV2RequestBase & { readonly operation: "execution.candidate-integrity.readback"; readonly jobId: string })
  | (ExecutionOwnerV2RequestBase & { readonly operation: "execution.candidate-integrity.verify"; readonly jobId: string })
  | (ExecutionOwnerV2RequestBase & { readonly operation: "execution.pm-acceptance.readback"; readonly jobId: string })
  | (ExecutionOwnerV2RequestBase & {
      readonly operation: "execution.authority.terminal";
      readonly terminalProof: ExecutionOwnerV2TerminalProof;
    })
  | (ExecutionOwnerV2RequestBase & {
      readonly operation: "execution.authority.release";
      readonly terminalProof: ExecutionOwnerV2TerminalProof;
    });

export interface ExecutionOwnerV2TerminalProof {
  readonly threadId: string;
  readonly turnId: string;
  readonly status: "completed" | "interrupted" | "failed" | "cancelled";
  readonly expectedLeaseDigest: string;
  readonly terminalProofDigest: string;
  readonly canonicalHead: string;
  readonly changedPathsDigest: string;
  readonly testSummary?: string | null;
  readonly buildSummary?: string | null;
  /** Exact candidate identity persisted by the local sink before terminal recording. */
  readonly candidateContentDigest?: string;
  /** Bounded metadata read from the exact isolated workspace before terminal recording. */
  readonly workspaceObservation?: ExecutionOwnerV2WorkspaceObservation;
  /** Sanitized Companion V2 inventory; paths and raw error text are never carried on this wire. */
  readonly companionInventory?: GoalGitCustodyObservationV2CompanionInventory;
  /** Explicitly records a failed, incomplete, or frame-omitted inventory. */
  readonly companionInventoryStatus?: "PASS" | "PARTIAL" | "FAIL_CLOSED";
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const REQUEST_KEYS = new Set(["protocolVersion", "requestId", "operation", "requestedAt", "requestExpiresAt", "identity", "requestedPaths", "terminalProof", "jobId"]);
const COMMON_REQUEST_KEYS = new Set(["protocolVersion", "requestId", "operation", "requestedAt", "requestExpiresAt", "identity"]);
const RUNTIME_CONTEXT_REQUEST_KEYS = new Set([...COMMON_REQUEST_KEYS, "requestedPaths"]);
const TERMINAL_REQUEST_KEYS = new Set([...COMMON_REQUEST_KEYS, "terminalProof"]);
const CANDIDATE_INTEGRITY_READBACK_REQUEST_KEYS = new Set(["protocolVersion", "requestId", "operation", "requestedAt", "requestExpiresAt", "identity", "jobId"]);
const PM_ACCEPTANCE_READBACK_REQUEST_KEYS = new Set(["protocolVersion", "requestId", "operation", "requestedAt", "requestExpiresAt", "identity", "jobId"]);
const IDENTITY_KEYS = new Set([
  "bindingId", "admissionRequestId", "workspaceId", "sessionId", "repositoryId", "goalId", "authorityRevision",
  "deviceId", "executionRunId", "goalVersionId", "planVersionId", "repositoryBindingId", "leaseId", "scopeDigest", "expectedHead", "epoch", "fencingToken",
]);
const TERMINAL_KEYS = new Set(["threadId", "turnId", "status", "expectedLeaseDigest", "terminalProofDigest", "canonicalHead", "changedPathsDigest", "testSummary", "buildSummary"]);
const TERMINAL_OPTIONAL_KEYS = new Set(["candidateContentDigest", "workspaceObservation", "companionInventory", "companionInventoryStatus"]);

const COMPANION_INVENTORY_ITEM_KEYS = new Set([
  "head", "branchRef", "detached", "bare", "locked", "prunable", "statusCompleteness", "cleanliness",
  "stagedPaths", "unstagedPaths", "untrackedPaths", "changedPaths", "changedPathDigest", "owner", "bindingStatus",
  "goalId", "goalState", "writerCustody", "overlap", "retirement", "canonicalPathDigest", "device", "inode",
  "rawStatusDigest", "identityStatus", "binding",
]);

function inventoryPathList(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 20_000) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const paths = value.map(item => {
    if (typeof item !== "string" || item.length === 0 || item.length > 512 || item.startsWith("/") || item.includes("\\")
      || item.split("/").some(part => part.length === 0 || part === "." || part === "..")) {
      throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    }
    return item;
  });
  if (new Set(paths).size !== paths.length) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return paths;
}

function parseCompanionInventoryBinding(value: unknown): NonNullable<GoalGitCustodyObservationV2Worktree["binding"]> {
  const root = record(value);
  exactKeys(root, new Set(["repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "writerLeaseId", "writerEpoch", "writerFencingToken", "authorityDigest"]));
  const nonNegativeInteger = (input: unknown): number => {
    if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return input;
  };
  const uuid = (input: unknown): string => {
    if (typeof input !== "string" || !UUID.test(input)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return input.toLowerCase();
  };
  return {
    repositoryBindingId: uuid(root.repositoryBindingId),
    goalId: uuid(root.goalId),
    goalVersionId: uuid(root.goalVersionId),
    custodyRevision: nonNegativeInteger(root.custodyRevision),
    writerLeaseId: identifier(root.writerLeaseId),
    writerEpoch: nonNegativeInteger(root.writerEpoch),
    writerFencingToken: nonNegativeInteger(root.writerFencingToken),
    authorityDigest: digest(root.authorityDigest),
  };
}

function parseCompanionInventoryWorktree(value: unknown): GoalGitCustodyObservationV2Worktree {
  const root = record(value);
  const expectedKeys = new Set([...COMPANION_INVENTORY_ITEM_KEYS].filter(key => key !== "binding"));
  const hasBinding = Object.prototype.hasOwnProperty.call(root, "binding");
  exactKeys(root, hasBinding ? COMPANION_INVENTORY_ITEM_KEYS : expectedKeys);
  const nullableCommit = (input: unknown): string | null => {
    if (input === null) return null;
    if (typeof input !== "string" || !HEAD.test(input)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return input.toLowerCase();
  };
  const nullableDigest = (input: unknown): string | null => input === null ? null : digest(input);
  const nullableBranch = (input: unknown): string | null => {
    if (input === null) return null;
    if (typeof input !== "string" || !/^[A-Za-z0-9._/-]{1,255}$/u.test(input) || input.includes("..")) {
      throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    }
    return input;
  };
  const deviceOrInode = (input: unknown): string => {
    if (typeof input !== "string" || !/^\d{1,32}$/u.test(input)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return input;
  };
  const enumValue = <T extends string>(input: unknown, choices: readonly T[]): T => {
    if (typeof input !== "string" || !choices.includes(input as T)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return input as T;
  };
  const boolean = (input: unknown): boolean => {
    if (typeof input !== "boolean") throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return input;
  };
  const nullableGoalId = root.goalId === null ? null : typeof root.goalId === "string" && UUID.test(root.goalId) ? root.goalId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })();
  const canonicalPathDigest = digest(root.canonicalPathDigest);
  const parsed: GoalGitCustodyObservationV2Worktree = {
    head: nullableCommit(root.head),
    branchRef: nullableBranch(root.branchRef),
    detached: boolean(root.detached),
    bare: boolean(root.bare),
    locked: boolean(root.locked),
    prunable: boolean(root.prunable),
    statusCompleteness: enumValue(root.statusCompleteness, ["COMPLETE", "PARTIAL"] as const),
    cleanliness: enumValue(root.cleanliness, ["CLEAN", "DIRTY", "UNKNOWN"] as const),
    stagedPaths: inventoryPathList(root.stagedPaths),
    unstagedPaths: inventoryPathList(root.unstagedPaths),
    untrackedPaths: inventoryPathList(root.untrackedPaths),
    changedPaths: inventoryPathList(root.changedPaths),
    changedPathDigest: nullableDigest(root.changedPathDigest),
    owner: enumValue(root.owner, ["CURRENT_GOAL", "OTHER_ACTIVE_GOAL", "UNKNOWN_OWNER"] as const),
    bindingStatus: enumValue(root.bindingStatus, ["MATCHED", "MISMATCH", "AMBIGUOUS", "NOT_PROVEN"] as const),
    goalId: nullableGoalId,
    goalState: enumValue(root.goalState, ["ACTIVE", "CLOSED", "UNKNOWN"] as const),
    writerCustody: enumValue(root.writerCustody, ["ACTIVE", "RELEASED", "FENCED", "SUPERSEDED", "UNPROVEN"] as const),
    overlap: enumValue(root.overlap, ["NONE", "PATH_OVERLAP", "BRANCH_OVERLAP", "UNKNOWN"] as const),
    retirement: enumValue(root.retirement, ["ELIGIBLE", "BLOCKED_DIRTY", "BLOCKED_CUSTODY", "BLOCKED_UNKNOWN", "NOT_APPLICABLE"] as const),
    canonicalPathDigest,
    device: deviceOrInode(root.device),
    inode: deviceOrInode(root.inode),
    rawStatusDigest: nullableDigest(root.rawStatusDigest),
    identityStatus: enumValue(root.identityStatus, ["PROVEN", "PARTIAL", "NOT_PROVEN"] as const),
    ...(hasBinding ? { binding: parseCompanionInventoryBinding(root.binding) } : {}),
  };
  if (parsed.identityStatus === "PROVEN" && (!parsed.canonicalPathDigest || !parsed.device || !parsed.inode)) {
    throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  }
  return parsed;
}

export function parseExecutionOwnerV2CompanionInventoryEvidence(value: unknown): GoalGitCustodyObservationV2CompanionInventory {
  const root = record(value);
  exactKeys(root, new Set(["contractVersion", "repositoryPathDigest", "observedAt", "status", "completeness", "worktrees"]));
  if (root.contractVersion !== 2) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  if (!Array.isArray(root.worktrees) || root.worktrees.length < 1 || root.worktrees.length > 2_048) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const status = root.status;
  const completeness = root.completeness;
  if (!["PASS", "PARTIAL", "FAIL_CLOSED"].includes(String(status))
    || !["COMPLETE", "PARTIAL"].includes(String(completeness))) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const worktrees = root.worktrees.map(parseCompanionInventoryWorktree).sort((left, right) =>
    left.canonicalPathDigest < right.canonicalPathDigest ? -1 : left.canonicalPathDigest > right.canonicalPathDigest ? 1 : 0,
  );
  if (new Set(worktrees.map(item => item.canonicalPathDigest)).size !== worktrees.length) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const inventory: GoalGitCustodyObservationV2CompanionInventory = {
    contractVersion: 2,
    repositoryPathDigest: digest(root.repositoryPathDigest),
    observedAt: timestamp(root.observedAt),
    status: status as GoalGitCustodyObservationV2CompanionInventory["status"],
    completeness: completeness as GoalGitCustodyObservationV2CompanionInventory["completeness"],
    worktrees,
  };
  const completeItems = inventory.worktrees.every(item => item.statusCompleteness === "COMPLETE"
    && item.identityStatus === "PROVEN" && item.rawStatusDigest !== null && item.changedPathDigest !== null);
  if (inventory.status === "PASS" && (inventory.completeness !== "COMPLETE" || !completeItems)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  if (inventory.completeness === "COMPLETE" && inventory.worktrees.some(item => item.statusCompleteness !== "COMPLETE")) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return inventory;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, expected: Set<string>): void {
  if (Object.keys(value).length !== expected.size || Object.keys(value).some(key => !expected.has(key))) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
}

function exactResponseKeys(value: Record<string, unknown>, expected: Set<string>): void {
  if (Object.keys(value).length !== expected.size || Object.keys(value).some(key => !expected.has(key))) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return value;
}

function timestamp(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) || !Number.isFinite(Date.parse(value)) || new Date(Date.parse(value)).toISOString() !== value) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return value;
}

function positive(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return value;
}

function uniqueIdentifierArray(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const identifiers = value.map(identifier);
  if (new Set(identifiers).size !== identifiers.length) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return identifiers;
}

function digest(value: unknown): string {
  if (typeof value !== "string" || !DIGEST.test(value)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  return value;
}

function workspaceObservation(value: unknown): ExecutionOwnerV2WorkspaceObservation {
  const root = record(value);
  exactKeys(root, new Set(["branchRef", "worktreeStatusDigest", "worktreeState", "indexState", "currentHead", "workspaceIdentity"]));
  const branchRef = root.branchRef === null
    ? null
    : typeof root.branchRef === "string" && /^[A-Za-z0-9._/-]{1,255}$/u.test(root.branchRef) && !root.branchRef.includes("..")
      ? root.branchRef
      : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })();
  const worktreeStatusDigest = root.worktreeStatusDigest === null ? null : digest(root.worktreeStatusDigest);
  if (root.worktreeState !== "CLEAN" && root.worktreeState !== "DIRTY") throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  if (root.indexState !== "EMPTY" && root.indexState !== "CONTAMINATED" && root.indexState !== "UNKNOWN") throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const currentHead = typeof root.currentHead === "string" && HEAD.test(root.currentHead) ? root.currentHead.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })();
  let isolatedWorkspaceIdentity: ExecutionOwnerV2WorkspaceObservation["workspaceIdentity"] = null;
  if (root.workspaceIdentity !== null) {
    const identity = record(root.workspaceIdentity);
    exactKeys(identity, new Set(["pathDigest", "device", "inode"]));
    if (typeof identity.device !== "string" || !/^\d{1,32}$/u.test(identity.device)
      || typeof identity.inode !== "string" || !/^\d{1,32}$/u.test(identity.inode)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    isolatedWorkspaceIdentity = { pathDigest: digest(identity.pathDigest), device: identity.device, inode: identity.inode };
  }
  return { branchRef, worktreeStatusDigest, worktreeState: root.worktreeState, indexState: root.indexState, currentHead, workspaceIdentity: isolatedWorkspaceIdentity };
}

function parsePmAcceptanceReadbackV1(
  input: unknown,
  expectedRequest: Extract<ExecutionOwnerV2Request, { operation: "execution.pm-acceptance.readback" }>,
): ExecutionOwnerV2PmAcceptanceReadbackV1 {
  try {
    const value = record(input);
    if (value.state === "ABSENT") {
      exactKeys(value, new Set(["state", "readbackAt"]));
      const readbackAt = timestamp(value.readbackAt);
      if (Date.parse(readbackAt) < Date.parse(expectedRequest.requestedAt)
        || Date.parse(readbackAt) > Date.parse(expectedRequest.requestExpiresAt)) throw new Error("readback window");
      return Object.freeze({ state: "ABSENT", readbackAt });
    }
    if (value.state !== "RECORDED") throw new Error("state");
    exactKeys(value, new Set(["state", "readbackAt", "acceptance"]));
    const readbackAt = timestamp(value.readbackAt);
    if (Date.parse(readbackAt) < Date.parse(expectedRequest.requestedAt)
      || Date.parse(readbackAt) > Date.parse(expectedRequest.requestExpiresAt)) throw new Error("readback window");
    const acceptance = record(value.acceptance);
    exactKeys(acceptance, new Set([
      "id", "organizationId", "workspaceId", "goalId", "jobId", "goalVersionId", "repositoryBindingId", "repositoryId", "deviceId",
      "executionRunId", "terminalProofDigest", "reviewedCandidate", "decision", "acceptedClaimCeiling", "decisionDigest", "auditEventId", "decidedAt",
      "verifierId", "verifierVersion", "evidenceDigest",
    ]));
    const uuidFields = ["id", "organizationId", "workspaceId", "goalId", "jobId", "goalVersionId", "repositoryBindingId", "repositoryId", "deviceId", "auditEventId"] as const;
    for (const key of uuidFields) {
      if (typeof acceptance[key] !== "string" || !UUID.test(acceptance[key] as string)) throw new Error(`identity ${key}`);
    }
    if (acceptance.workspaceId !== expectedRequest.identity.workspaceId
      || acceptance.goalId !== expectedRequest.identity.goalId
      || acceptance.jobId !== expectedRequest.jobId
      || acceptance.goalVersionId !== expectedRequest.identity.goalVersionId
      || acceptance.repositoryBindingId !== expectedRequest.identity.repositoryBindingId
      || acceptance.repositoryId !== expectedRequest.identity.repositoryId
      || acceptance.deviceId !== expectedRequest.identity.deviceId
      || acceptance.executionRunId !== expectedRequest.identity.executionRunId) throw new Error("identity binding");
    digest(acceptance.terminalProofDigest);
    digest(acceptance.decisionDigest);
    digest(acceptance.evidenceDigest);
    const decidedAt = timestamp(acceptance.decidedAt);
    const isAccepted = acceptance.decision === "ACCEPTED" || acceptance.decision === "ACCEPTED_WITH_DECLARED_LIMITS";
    if (!isAccepted && acceptance.decision !== "NOT_ACCEPTED") throw new Error("decision");
    const decision = acceptance.decision as ExecutionOwnerV2PmAcceptanceProjectionV1["decision"];
    const acceptedClaimCeiling = acceptance.acceptedClaimCeiling;
    if (isAccepted) {
      if (typeof acceptedClaimCeiling !== "string"
        || !(ENGINEERING_CONTEXT_CLAIM_LEVELS as readonly string[]).includes(acceptedClaimCeiling)) throw new Error("accepted claim ceiling");
    } else if (acceptedClaimCeiling !== null) {
      throw new Error("NOT_ACCEPTED cannot carry a claim ceiling");
    }
    const verifierId = identifier(acceptance.verifierId);
    const verifierVersion = identifier(acceptance.verifierVersion);

    const candidate = record(acceptance.reviewedCandidate);
    const candidateBaseKeys = ["custodyRevision", "baselineCommit", "diffSha256", "changedPathsDigest"];
    const hasEscrowDigest = Object.hasOwn(candidate, "escrowDigest");
    const hasCandidateDigest = Object.hasOwn(candidate, "candidateContentDigest");
    if (hasEscrowDigest === hasCandidateDigest) throw new Error("candidate identity");
    exactKeys(candidate, new Set([...candidateBaseKeys, hasEscrowDigest ? "escrowDigest" : "candidateContentDigest"]));
    const custodyRevision = positive(candidate.custodyRevision);
    if (typeof candidate.baselineCommit !== "string" || !HEAD.test(candidate.baselineCommit)) throw new Error("baseline commit");
    const diffSha256 = digest(candidate.diffSha256);
    const changedPathsDigest = digest(candidate.changedPathsDigest);
    const escrowDigest = hasEscrowDigest ? digest(candidate.escrowDigest) : undefined;
    const candidateContentDigest = hasCandidateDigest ? digest(candidate.candidateContentDigest) : undefined;

    return Object.freeze({
      state: "RECORDED",
      readbackAt,
      acceptance: Object.freeze({
        id: acceptance.id as string,
        organizationId: acceptance.organizationId as string,
        workspaceId: acceptance.workspaceId as string,
        goalId: acceptance.goalId as string,
        jobId: acceptance.jobId as string,
        goalVersionId: acceptance.goalVersionId as string,
        repositoryBindingId: acceptance.repositoryBindingId as string,
        repositoryId: acceptance.repositoryId as string,
        deviceId: acceptance.deviceId as string,
        executionRunId: identifier(acceptance.executionRunId),
        terminalProofDigest: acceptance.terminalProofDigest as string,
        reviewedCandidate: Object.freeze({
          custodyRevision,
          baselineCommit: (candidate.baselineCommit as string).toLowerCase(),
          ...(escrowDigest ? { escrowDigest } : {}),
          ...(candidateContentDigest ? { candidateContentDigest } : {}),
          diffSha256,
          changedPathsDigest,
        }),
        decision,
        acceptedClaimCeiling: acceptedClaimCeiling as EngineeringContextClaimCeiling | null,
        decisionDigest: acceptance.decisionDigest as string,
        auditEventId: acceptance.auditEventId as string,
        decidedAt,
        verifierId,
        verifierVersion,
        evidenceDigest: acceptance.evidenceDigest as string,
      }),
    });
  } catch {
    throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }
}

export function parseExecutionOwnerV2Request(input: unknown, now = Date.now()): ExecutionOwnerV2Request {
  const value = record(input);
  if (Object.keys(value).some(key => !REQUEST_KEYS.has(key))) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  if (value.protocolVersion !== 2) throw new Error("EXECUTION_OWNER_V2_UNSUPPORTED_VERSION");
  if (typeof value.operation !== "string" || !(EXECUTION_OWNER_V2_OPERATIONS as readonly string[]).includes(value.operation)) throw new Error("EXECUTION_OWNER_V2_UNSUPPORTED_OPERATION");
  if (typeof now !== "number" || !Number.isFinite(now)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const requestId = typeof value.requestId === "string" && UUID.test(value.requestId) ? value.requestId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })();
  const requestedAt = timestamp(value.requestedAt);
  const requestExpiresAt = timestamp(value.requestExpiresAt);
  const issued = Date.parse(requestedAt);
  const expires = Date.parse(requestExpiresAt);
  if (issued > now + 30_000 || expires <= now || expires <= issued || expires - issued > 30_000) throw new Error("EXECUTION_OWNER_V2_REQUEST_EXPIRED");

  const identityValue = record(value.identity);
  exactKeys(identityValue, IDENTITY_KEYS);
  const identity: ExecutionOwnerV2Identity = {
    bindingId: identifier(identityValue.bindingId),
    admissionRequestId: typeof identityValue.admissionRequestId === "string" && UUID.test(identityValue.admissionRequestId) ? identityValue.admissionRequestId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    workspaceId: typeof identityValue.workspaceId === "string" && UUID.test(identityValue.workspaceId) ? identityValue.workspaceId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    sessionId: typeof identityValue.sessionId === "string" && UUID.test(identityValue.sessionId) ? identityValue.sessionId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    deviceId: typeof identityValue.deviceId === "string" && UUID.test(identityValue.deviceId) ? identityValue.deviceId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    repositoryId: typeof identityValue.repositoryId === "string" && UUID.test(identityValue.repositoryId) ? identityValue.repositoryId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    goalId: typeof identityValue.goalId === "string" && UUID.test(identityValue.goalId) ? identityValue.goalId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    authorityRevision: positive(identityValue.authorityRevision),
    executionRunId: identifier(identityValue.executionRunId),
    goalVersionId: typeof identityValue.goalVersionId === "string" && UUID.test(identityValue.goalVersionId) ? identityValue.goalVersionId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    planVersionId: typeof identityValue.planVersionId === "string" && UUID.test(identityValue.planVersionId) ? identityValue.planVersionId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    repositoryBindingId: identifier(identityValue.repositoryBindingId),
    leaseId: identifier(identityValue.leaseId),
    scopeDigest: digest(identityValue.scopeDigest),
    expectedHead: typeof identityValue.expectedHead === "string" && HEAD.test(identityValue.expectedHead) ? identityValue.expectedHead.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })(),
    epoch: positive(identityValue.epoch),
    fencingToken: positive(identityValue.fencingToken),
  };

  if (value.operation === "execution.runtime-context.read") {
    exactKeys(value, RUNTIME_CONTEXT_REQUEST_KEYS);
    if (!Array.isArray(value.requestedPaths) || value.requestedPaths.length < 1 || value.requestedPaths.length > 64 || value.requestedPaths.some(path => typeof path !== "string" || path.length === 0 || path.length > 512)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return { protocolVersion: 2, requestId, operation: value.operation, requestedAt, requestExpiresAt, identity, requestedPaths: [...value.requestedPaths] as string[] };
  }
  if (value.operation === "execution.authority.read") {
    exactKeys(value, COMMON_REQUEST_KEYS);
    return { protocolVersion: 2, requestId, operation: value.operation, requestedAt, requestExpiresAt, identity };
  }
  if (value.operation === "execution.candidate-integrity.readback" || value.operation === "execution.candidate-integrity.verify") {
    exactKeys(value, CANDIDATE_INTEGRITY_READBACK_REQUEST_KEYS);
    const jobId = typeof value.jobId === "string" && UUID.test(value.jobId) ? value.jobId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })();
    return { protocolVersion: 2, requestId, operation: value.operation, requestedAt, requestExpiresAt, identity, jobId };
  }
  if (value.operation === "execution.pm-acceptance.readback") {
    exactKeys(value, PM_ACCEPTANCE_READBACK_REQUEST_KEYS);
    const jobId = typeof value.jobId === "string" && UUID.test(value.jobId) ? value.jobId.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })();
    return { protocolVersion: 2, requestId, operation: value.operation, requestedAt, requestExpiresAt, identity, jobId };
  }
  if (value.operation !== "execution.authority.terminal" && value.operation !== "execution.authority.release") throw new Error("EXECUTION_OWNER_V2_UNSUPPORTED_OPERATION");
  exactKeys(value, TERMINAL_REQUEST_KEYS);
  const proof = record(value.terminalProof);
  if (!(proof.status === "completed" || proof.status === "interrupted" || proof.status === "failed" || proof.status === "cancelled")) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const terminalStatus = proof.status as ExecutionOwnerV2TerminalProof["status"];
  const isRelease = value.operation === "execution.authority.release";
  const proofKeys = new Set(TERMINAL_KEYS);
  for (const key of TERMINAL_OPTIONAL_KEYS) if (Object.prototype.hasOwnProperty.call(proof, key)) proofKeys.add(key);
  if (Object.keys(proof).length !== proofKeys.size || Object.keys(proof).some(key => !proofKeys.has(key))) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const hasCandidateContentDigest = Object.prototype.hasOwnProperty.call(proof, "candidateContentDigest");
  const hasWorkspaceObservation = Object.prototype.hasOwnProperty.call(proof, "workspaceObservation");
  const hasCompanionInventory = Object.prototype.hasOwnProperty.call(proof, "companionInventory");
  const hasCompanionInventoryStatus = Object.prototype.hasOwnProperty.call(proof, "companionInventoryStatus");
  if (hasCompanionInventory && !hasCompanionInventoryStatus) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  exactKeys(proof, proofKeys);
  const canonicalHead = typeof proof.canonicalHead === "string" && HEAD.test(proof.canonicalHead) ? proof.canonicalHead.toLowerCase() : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })();
  const candidateContentDigest = hasCandidateContentDigest ? digest(proof.candidateContentDigest) : undefined;
  const summary = (key: "testSummary" | "buildSummary"): string | null | undefined => {
    if (!(key in proof)) return undefined;
    const value = proof[key];
    if (value === null) return null;
    if (typeof value !== "string" || value.length === 0 || value.length > 512) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
    return value;
  };
  const testSummary = summary("testSummary");
  const buildSummary = summary("buildSummary");
  const isolatedWorkspaceObservation = hasWorkspaceObservation ? workspaceObservation(proof.workspaceObservation) : undefined;
  if (isolatedWorkspaceObservation && isolatedWorkspaceObservation.currentHead !== canonicalHead) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const companionInventoryStatus: ExecutionOwnerV2TerminalProof["companionInventoryStatus"] = hasCompanionInventoryStatus
    ? proof.companionInventoryStatus === "PASS" || proof.companionInventoryStatus === "PARTIAL" || proof.companionInventoryStatus === "FAIL_CLOSED"
      ? proof.companionInventoryStatus as "PASS" | "PARTIAL" | "FAIL_CLOSED"
      : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST"); })()
    : undefined;
  const companionInventory = hasCompanionInventory ? parseExecutionOwnerV2CompanionInventoryEvidence(proof.companionInventory) : undefined;
  if ((companionInventoryStatus === "PASS" && !companionInventory)
    || (companionInventory && companionInventory.status !== companionInventoryStatus)) throw new Error("EXECUTION_OWNER_V2_INVALID_REQUEST");
  const terminalProofBase = {
    threadId: identifier(proof.threadId), turnId: identifier(proof.turnId), status: terminalStatus,
    expectedLeaseDigest: digest(proof.expectedLeaseDigest), terminalProofDigest: digest(proof.terminalProofDigest),
    canonicalHead, changedPathsDigest: digest(proof.changedPathsDigest),
    ...(testSummary !== undefined ? { testSummary } : {}),
    ...(buildSummary !== undefined ? { buildSummary } : {}),
    ...(candidateContentDigest ? { candidateContentDigest } : {}),
    ...(isolatedWorkspaceObservation ? { workspaceObservation: isolatedWorkspaceObservation } : {}),
    ...(companionInventoryStatus ? { companionInventoryStatus } : {}),
    ...(companionInventory ? { companionInventory } : {}),
  };
  if (isRelease) {
    return {
      protocolVersion: 2, requestId, operation: "execution.authority.release", requestedAt, requestExpiresAt, identity,
      terminalProof: terminalProofBase,
    };
  }
  return {
    protocolVersion: 2, requestId, operation: "execution.authority.terminal", requestedAt, requestExpiresAt, identity,
    terminalProof: terminalProofBase,
  };
}

export interface ExecutionOwnerV2SuccessResponse {
  readonly protocolVersion: 2;
  readonly requestId: string;
  readonly operation: ExecutionOwnerV2Operation;
  readonly result: "OK";
  readonly payload: Record<string, unknown>;
}

/** Read-only terminal-run lookup. ABSENT means no completed terminal context
 * is retained for this exact Job/Run; RECORDED carries the Cloud projections. */
export type ExecutionOwnerV2CandidateIntegrityReadbackV1 =
  | { readonly state: "ABSENT"; readonly readbackAt: string }
  | {
    readonly state?: "RECORDED";
    readonly candidateIntegrityRunEvidenceReadbackV1: CandidateIntegrityRunEvidenceReadbackV1;
    readonly postWriteGoalDagReevaluationV1: CandidateVerifierGoalDagReevaluationReadbackV1 | null;
  };

export interface ExecutionOwnerV2PmAcceptanceProjectionV1 {
  readonly id: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly goalId: string;
  readonly jobId: string;
  readonly goalVersionId: string;
  readonly repositoryBindingId: string;
  readonly repositoryId: string;
  readonly deviceId: string;
  readonly executionRunId: string;
  readonly terminalProofDigest: string;
  readonly reviewedCandidate: {
    readonly custodyRevision: number;
    readonly baselineCommit: string;
    readonly escrowDigest?: string;
    readonly candidateContentDigest?: string;
    readonly diffSha256: string;
    readonly changedPathsDigest: string;
  };
  readonly decision: "ACCEPTED" | "ACCEPTED_WITH_DECLARED_LIMITS" | "NOT_ACCEPTED";
  readonly acceptedClaimCeiling: EngineeringContextClaimCeiling | null;
  readonly decisionDigest: string;
  readonly auditEventId: string;
  readonly decidedAt: string;
  readonly verifierId: string;
  readonly verifierVersion: string;
  readonly evidenceDigest: string;
}

/** Read-only, secret-free PM decision for one exact completed Job/Run. */
export type ExecutionOwnerV2PmAcceptanceReadbackV1 =
  | { readonly state: "ABSENT"; readonly readbackAt: string }
  | { readonly state: "RECORDED"; readonly readbackAt: string; readonly acceptance: ExecutionOwnerV2PmAcceptanceProjectionV1 };

/** Strict Desktop projection returned for an owner-bound runtime-context read. */
export interface ExecutionOwnerV2TrustedIntentProjection {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly planVersionId: string;
  readonly repositoryBindingId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly scopeApprovalId: string;
  readonly scopeDigest: string;
  readonly expectedHead: string;
  readonly requestedPaths: readonly string[];
  readonly action: string;
  readonly operationClass: "SOURCE_MUTATION";
  readonly executionRequest: ExecutionRequestAdmissionInput;
  readonly continuationAuthority?: ExecutionOwnerV2ContinuationAuthorityV1;
}

export interface ExecutionOwnerV2ContinuationAuthorityV1 {
  readonly contractVersion: 1;
  readonly approvedByUserId: string;
  readonly approvedAt: string;
  readonly goalVersionId: string;
  readonly goalVersionDigest: string;
  readonly acceptanceCriteria: readonly { readonly criterionId: string; readonly required: boolean }[];
  readonly goalDagCompilerInput?: {
    readonly contractVersion: 1;
    readonly payloadDigest: string;
    readonly payloadBase64: string;
  };
  readonly successorLineageV1?: {
    readonly contractVersion: 1;
    readonly payloadDigest: string;
    readonly payloadBase64: string;
  };
  readonly orphanSuccessorLineageV2?: {
    readonly contractVersion: 1;
    readonly payloadDigest: string;
    readonly payloadBase64: string;
  };
}

/** The owner transports a digest-bound Cloud projection, not a new grant.
 * Validate its provenance fields here before making it available to the
 * Companion; the compiler and live admission perform their own checks. */
function parseContinuationAuthorityV1(
  input: unknown,
  identity: ExecutionOwnerV2Identity,
  projection: { organizationId: string; action: string; scopeApprovalId: string; requestedPaths: readonly string[] },
): ExecutionOwnerV2ContinuationAuthorityV1 {
  try {
    const value = record(input);
    const hasEnvelope = Object.prototype.hasOwnProperty.call(value, "goalDagCompilerInput");
    const hasSuccessorLineageEnvelope = Object.prototype.hasOwnProperty.call(value, "successorLineageV1");
    const hasOrphanSuccessorLineageEnvelope = Object.prototype.hasOwnProperty.call(value, "orphanSuccessorLineageV2");
    if (hasSuccessorLineageEnvelope && hasOrphanSuccessorLineageEnvelope) throw new Error("continuation authority cannot carry both successor lineages");
    exactKeys(value, new Set([
      "contractVersion", "approvedByUserId", "approvedAt", "goalVersionId", "goalVersionDigest", "acceptanceCriteria",
      ...(hasEnvelope ? ["goalDagCompilerInput"] : []),
      ...(hasSuccessorLineageEnvelope ? ["successorLineageV1"] : []),
      ...(hasOrphanSuccessorLineageEnvelope ? ["orphanSuccessorLineageV2"] : []),
    ]));
    if (value.contractVersion !== 1 || typeof value.approvedByUserId !== "string" || !UUID.test(value.approvedByUserId)
      || typeof value.goalVersionId !== "string" || value.goalVersionId !== identity.goalVersionId
      || typeof value.approvedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value.approvedAt)
      || !Number.isFinite(Date.parse(value.approvedAt)) || new Date(Date.parse(value.approvedAt)).toISOString() !== value.approvedAt
      || !Array.isArray(value.acceptanceCriteria) || value.acceptanceCriteria.length > 256) throw new Error("invalid continuation authority");
    const goalVersionDigest = digest(value.goalVersionDigest);
    const acceptanceCriteria = value.acceptanceCriteria.map(raw => {
      const criterion = record(raw);
      exactKeys(criterion, new Set(["criterionId", "required"]));
      if (typeof criterion.required !== "boolean") throw new Error("invalid continuation criterion");
      return { criterionId: identifier(criterion.criterionId), required: criterion.required };
    });
    if (new Set(acceptanceCriteria.map(criterion => criterion.criterionId)).size !== acceptanceCriteria.length) {
      throw new Error("duplicate continuation criterion");
    }

    let goalDagCompilerInput: ExecutionOwnerV2ContinuationAuthorityV1["goalDagCompilerInput"];
    let compilerSuccessorLineage: GoalContinuationSuccessorLineageV1 | undefined;
    let compilerOrphanSuccessorLineage: OrphanGoalContinuationLineageV2 | undefined;
    if (hasEnvelope) {
      const envelope = record(value.goalDagCompilerInput);
      exactKeys(envelope, new Set(["contractVersion", "payloadDigest", "payloadBase64"]));
      if (envelope.contractVersion !== 1 || typeof envelope.payloadBase64 !== "string"
        || envelope.payloadBase64.length > 1_398_104) throw new Error("invalid compiler envelope");
      const payloadDigest = digest(envelope.payloadDigest);
      const bytes = Buffer.from(envelope.payloadBase64, "base64");
      if (bytes.length === 0 || bytes.length > 1_048_576 || bytes.toString("base64") !== envelope.payloadBase64
        || createHash("sha256").update(bytes).digest("hex") !== payloadDigest) throw new Error("invalid compiler envelope");
      const text = bytes.toString("utf8");
      if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("invalid compiler UTF-8");
      const parsed: unknown = JSON.parse(text);
      if (canonicalJson(parsed) !== text) throw new Error("noncanonical compiler input");
      const compilerInput = record(parsed);
      const hasSuccessorLineage = Object.prototype.hasOwnProperty.call(compilerInput, "successorV1");
      const hasOrphanSuccessorLineage = Object.prototype.hasOwnProperty.call(compilerInput, "orphanSuccessorV2");
      if (hasSuccessorLineage && hasOrphanSuccessorLineage) throw new Error("compiler input cannot carry both successor lineages");
      exactKeys(compilerInput, new Set([
        "boundary", "goalVersion", "repositoryIdentity", "contractPayload", "coverageIdentity", "coverage",
        "claimBindings", "obligationEvidence", "repairableClaimIds", "authority", "sourceReadbackV1",
        ...(hasSuccessorLineage ? ["successorV1"] : []),
        ...(hasOrphanSuccessorLineage ? ["orphanSuccessorV2"] : []),
      ]));
      const goalVersion = record(compilerInput.goalVersion);
      const repository = record(compilerInput.repositoryIdentity);
      const coverage = record(compilerInput.coverageIdentity);
      const boundary = record(compilerInput.boundary);
      const boundaryGoal = record(boundary.goal);
      const boundaryIntent = record(boundary.intent);
      const boundaryRequest = record(boundary.request);
      const authority = record(compilerInput.authority);
      const readback = record(compilerInput.sourceReadbackV1);
      exactKeys(goalVersion, new Set(["goalId", "goalVersionId", "contractDigest", "contractSchemaVersion"]));
      exactKeys(repository, new Set(["repositoryId", "repositoryBindingId", "expectedHead"]));
      exactKeys(coverage, new Set(["goalVersionId", "goalVersionDigest", "semanticRevision"]));
      exactKeys(boundary, new Set(["contractVersion", "goal", "intent", "request", "executionClass", "reviewDepth", "deliverable", "sourceOfTruthPolicy", "scope", "mutationAllowed", "materialActionAllowed", "stopConditions", "executionAuthorized"]));
      exactKeys(boundaryGoal, new Set(["goalId", "goalVersionId", "goalVersionDigest", "contractSchemaVersion"]));
      exactKeys(boundaryIntent, new Set(["intentId", "revisionId", "revisionNumber", "state"]));
      exactKeys(boundaryRequest, new Set(["action", "source", "authorityKind", "authorityRef", "admissionDecision", "materialGate"]));
      exactKeys(authority, new Set(["valid", "authorityRevision", "sourceWriterId", "allowedScope", "allowedCapabilities", "materialOperation"]));
      exactKeys(readback, new Set(["contractVersion", "source", "observedAt", "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId", "goalVersionId", "goalVersionDigest", "repositoryBindingId", "executionJobId", "executionRunId", "writerLeaseId", "authorityRevision"]));
      const contract = parseGoalContractV2Payload(compilerInput.contractPayload);
      const actualGoalDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
      if (actualGoalDigest !== goalVersionDigest
        || canonicalJson(acceptanceCriteria) !== canonicalJson(contract.acceptanceClaims.map(claim => ({ criterionId: claim.claimId, required: claim.required })))
        || goalVersion.goalId !== identity.goalId || goalVersion.goalVersionId !== identity.goalVersionId
        || goalVersion.contractDigest !== goalVersionDigest || goalVersion.contractSchemaVersion !== 2
        || boundaryGoal.goalId !== identity.goalId || boundaryGoal.goalVersionId !== identity.goalVersionId
        || boundaryGoal.goalVersionDigest !== goalVersionDigest || boundaryGoal.contractSchemaVersion !== 2
        || typeof boundaryIntent.intentId !== "string" || !IDENTIFIER.test(boundaryIntent.intentId)
        || typeof boundaryIntent.revisionId !== "string" || !IDENTIFIER.test(boundaryIntent.revisionId)
        || !Number.isSafeInteger(boundaryIntent.revisionNumber) || Number(boundaryIntent.revisionNumber) < 1
        || boundaryIntent.state !== "INTENT_READY"
        || boundary.contractVersion !== 1 || boundary.executionAuthorized !== false
        || (boundary.executionClass !== "WRITER" && boundary.executionClass !== "REPAIR")
        || boundary.mutationAllowed !== true || boundary.materialActionAllowed !== false
        || boundaryRequest.action !== projection.action || boundaryRequest.source !== "USER"
        || boundaryRequest.authorityKind !== "USER_DELEGATION" || boundaryRequest.authorityRef !== projection.scopeApprovalId
        || boundaryRequest.admissionDecision !== "ADMITTED_TO_EXECUTION_LANE" || boundaryRequest.materialGate !== "NONE"
        || !Array.isArray(boundary.scope) || canonicalJson(boundary.scope) !== canonicalJson(projection.requestedPaths)
        || repository.repositoryId !== identity.repositoryId || repository.repositoryBindingId !== identity.repositoryBindingId
        || repository.expectedHead !== identity.expectedHead
        || coverage.goalVersionId !== identity.goalVersionId || coverage.goalVersionDigest !== goalVersionDigest
        || !Number.isSafeInteger(coverage.semanticRevision) || Number(coverage.semanticRevision) < 0
        || authority.valid !== true || authority.authorityRevision !== identity.authorityRevision
        || authority.sourceWriterId !== identity.leaseId || authority.materialOperation !== null
        || readback.contractVersion !== 1 || readback.source !== "CLOUD_GOAL_CLAIM_GRAPH"
        || readback.organizationId !== projection.organizationId || readback.workspaceId !== identity.workspaceId
        || readback.sessionId !== identity.sessionId || readback.deviceId !== identity.deviceId
        || readback.repositoryId !== identity.repositoryId || readback.goalId !== identity.goalId
        || readback.goalVersionId !== identity.goalVersionId || readback.goalVersionDigest !== goalVersionDigest
        || readback.repositoryBindingId !== identity.repositoryBindingId || readback.executionRunId !== identity.executionRunId
        || readback.writerLeaseId !== identity.leaseId || readback.authorityRevision !== identity.authorityRevision
        || typeof readback.executionJobId !== "string" || !IDENTIFIER.test(readback.executionJobId)
        || typeof readback.observedAt !== "string" || !Number.isFinite(Date.parse(readback.observedAt))) {
        throw new Error("compiler input identity mismatch");
      }
      if (boundary.executionClass === "REPAIR") {
        const allowedCapabilities = authority.allowedCapabilities;
        const repairableClaimIds = compilerInput.repairableClaimIds;
        const claimBindings = compilerInput.claimBindings;
        if (!Array.isArray(allowedCapabilities)
          || !allowedCapabilities.includes("LOCAL_SOURCE_WRITE")
          || !allowedCapabilities.includes("TEST_BUILD")
          || !allowedCapabilities.includes("AUTO_REPAIR")
          || !Array.isArray(repairableClaimIds) || repairableClaimIds.length === 0
          || !Array.isArray(claimBindings)) throw new Error("invalid repair authority projection");

        const persistedClaimIds = new Set<string>();
        const persistedIdByContractClaimId = new Map<string, string>();
        const applicableContractClaimIds = new Set(contract.acceptanceClaims
          .filter(claim => claim.applicability === "APPLICABLE")
          .map(claim => claim.claimId));
        for (const bindingValue of claimBindings) {
          const binding = record(bindingValue);
          exactKeys(binding, new Set(["contractClaimId", "persistedClaimId"]));
          const contractClaimId = identifier(binding.contractClaimId);
          const persistedClaimId = identifier(binding.persistedClaimId);
          if (!applicableContractClaimIds.has(contractClaimId)
            || persistedIdByContractClaimId.has(contractClaimId)
            || persistedClaimIds.has(persistedClaimId)) throw new Error("invalid repair claim binding");
          persistedIdByContractClaimId.set(contractClaimId, persistedClaimId);
          persistedClaimIds.add(persistedClaimId);
        }
        if (persistedIdByContractClaimId.size !== applicableContractClaimIds.size
          || [...applicableContractClaimIds].some(claimId => !persistedIdByContractClaimId.has(claimId))) {
          throw new Error("repair claim bindings do not exactly cover applicable claims");
        }
        const repairableIds = repairableClaimIds.map(identifier);
        if (new Set(repairableIds).size !== repairableIds.length
          || repairableIds.some(claimId => !persistedClaimIds.has(claimId))) {
          throw new Error("repair targets are not bound to persisted claims");
        }

        const coverageProjection = record(compilerInput.coverage);
        exactKeys(coverageProjection, new Set([
          "coverageNumerator", "coverageDenominator", "coverageRatio", "coverageState",
          "unresolvedRequiredClaimIds", "conflictedRequiredClaimIds", "requiredObligationCount",
          "satisfiedObligationCount", "obligationCoverageRatio", "unresolvedObligationIds",
          "conflictedCriticalClaimIds", "closureCoverageState",
        ]));
        if (coverageProjection.closureCoverageState !== "PARTIAL" && coverageProjection.closureCoverageState !== "CONFLICTED") {
          throw new Error("repair coverage does not require mutation");
        }
        const unresolvedRequiredClaimIds = uniqueIdentifierArray(coverageProjection.unresolvedRequiredClaimIds);
        const conflictedRequiredClaimIds = uniqueIdentifierArray(coverageProjection.conflictedRequiredClaimIds);
        const conflictedCriticalClaimIds = uniqueIdentifierArray(coverageProjection.conflictedCriticalClaimIds);
        const unresolvedObligationIds = uniqueIdentifierArray(coverageProjection.unresolvedObligationIds);
        const mutationTargetIds = new Set([
          ...unresolvedRequiredClaimIds,
          ...conflictedRequiredClaimIds,
          ...conflictedCriticalClaimIds,
        ]);
        if ([...mutationTargetIds].some(claimId => !persistedClaimIds.has(claimId))) {
          throw new Error("repair coverage references an unbound persisted claim");
        }
        for (const obligationId of unresolvedObligationIds) {
          const obligation = contract.proofObligations.find(item => item.obligationId === obligationId);
          const persistedClaimId = obligation && persistedIdByContractClaimId.get(obligation.claimId);
          if (!persistedClaimId) throw new Error("repair coverage references an unbound proof obligation");
          mutationTargetIds.add(persistedClaimId);
        }
        if (mutationTargetIds.size === 0 || [...mutationTargetIds].some(claimId => !repairableIds.includes(claimId))) {
          throw new Error("repairability does not cover current mutation targets");
        }
      }
      if (hasSuccessorLineage) {
        const lineage = parseGoalContinuationSuccessorLineageV1(compilerInput.successorV1);
        const continuationAuthorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(contract, 2);
        const dispatchedPaths = [...new Set(lineage.dispatchPlan.flatMap(lane => lane.scope))].sort();
        if (lineage.successorIntentId !== boundaryIntent.intentId
          || lineage.rootIntentId !== contract.verificationPolicy.intentId
          || lineage.rootIntentRevisionId !== contract.verificationPolicy.intentRevisionId
          || lineage.goalId !== identity.goalId || lineage.goalVersionId !== identity.goalVersionId
          || lineage.goalVersionDigest.toLowerCase() !== goalVersionDigest
          || lineage.repositoryId !== identity.repositoryId || lineage.repositoryBindingId !== identity.repositoryBindingId
          || lineage.authorityRevision !== identity.authorityRevision
          || lineage.executionScopeApprovalId !== projection.scopeApprovalId
          || lineage.scopeDigest !== identity.scopeDigest
          || lineage.predecessorJobId === readback.executionJobId || lineage.predecessorRunId === readback.executionRunId
          || dispatchedPaths.length !== projection.requestedPaths.length
          || dispatchedPaths.some((path, index) => path !== [...projection.requestedPaths].sort()[index])
          || goalContinuationSuccessorAuthorizationDigestV1(continuationAuthorization) !== lineage.authorizationDigest
          || goalContinuationSuccessorPlanDigestV1(lineage.dispatchPlan) !== lineage.dispatchPlanDigest) {
          throw new Error("successor dispatch lineage mismatch");
        }
        compilerSuccessorLineage = lineage;
      }
      if (hasOrphanSuccessorLineage) {
        const lineage = parseOrphanGoalContinuationLineageV2(compilerInput.orphanSuccessorV2);
        const orphanAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(contract, 2);
        const dispatchedPaths = [...new Set(lineage.dispatchPlan.flatMap(lane => lane.scope))].sort();
        if (lineage.successorIntentId !== boundaryIntent.intentId
          || lineage.rootIntentId !== contract.verificationPolicy.intentId
          || lineage.rootIntentRevisionId !== contract.verificationPolicy.intentRevisionId
          || lineage.goalId !== identity.goalId || lineage.goalVersionId !== identity.goalVersionId
          || lineage.goalVersionDigest.toLowerCase() !== goalVersionDigest
          || lineage.repositoryId !== identity.repositoryId || lineage.successorBindingId !== identity.repositoryBindingId
          || lineage.authorityRevision !== identity.authorityRevision
          || lineage.executionScopeApprovalId !== projection.scopeApprovalId
          || lineage.scopeDigest !== identity.scopeDigest
          || lineage.predecessorBindingId === lineage.successorBindingId
          || lineage.predecessorJobId === readback.executionJobId || lineage.predecessorRunId === readback.executionRunId
          || dispatchedPaths.length !== projection.requestedPaths.length
          || dispatchedPaths.some((path, index) => path !== [...projection.requestedPaths].sort()[index])
          || orphanAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION"
          || goalContinuationOrphanAuthorizationDigestV2(orphanAuthorization) !== lineage.authorizationDigest
          || lineage.dispatchPlan.some(lane => lane.requiredCapabilities.some(capability => !orphanAuthorization.allowedCapabilities.includes(capability)))) {
          throw new Error("orphan successor dispatch lineage mismatch");
        }
        compilerOrphanSuccessorLineage = lineage;
      }
      goalDagCompilerInput = { contractVersion: 1, payloadDigest, payloadBase64: envelope.payloadBase64 };
    }
    let successorLineageV1: ExecutionOwnerV2ContinuationAuthorityV1["successorLineageV1"];
    if (hasSuccessorLineageEnvelope) {
      const envelope = record(value.successorLineageV1);
      exactKeys(envelope, new Set(["contractVersion", "payloadDigest", "payloadBase64"]));
      if (envelope.contractVersion !== 1 || typeof envelope.payloadBase64 !== "string"
        || envelope.payloadBase64.length > 87_384) throw new Error("invalid successor lineage envelope");
      const payloadDigest = digest(envelope.payloadDigest);
      const bytes = Buffer.from(envelope.payloadBase64, "base64");
      if (bytes.length === 0 || bytes.length > 65_536 || bytes.toString("base64") !== envelope.payloadBase64
        || createHash("sha256").update(bytes).digest("hex") !== payloadDigest) throw new Error("invalid successor lineage envelope");
      const text = bytes.toString("utf8");
      if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("invalid successor lineage utf8");
      const parsed = parseGoalContinuationSuccessorLineageV1(JSON.parse(text));
      if (canonicalJson(parsed) !== text || !compilerSuccessorLineage
        || canonicalJson(parsed) !== canonicalJson(compilerSuccessorLineage)) throw new Error("successor lineage envelope mismatch");
      successorLineageV1 = { contractVersion: 1, payloadDigest, payloadBase64: envelope.payloadBase64 };
    } else if (compilerSuccessorLineage) {
      throw new Error("owner projection omitted successor lineage transport");
    }
    let orphanSuccessorLineageV2: ExecutionOwnerV2ContinuationAuthorityV1["orphanSuccessorLineageV2"];
    if (hasOrphanSuccessorLineageEnvelope) {
      const envelope = record(value.orphanSuccessorLineageV2);
      exactKeys(envelope, new Set(["contractVersion", "payloadDigest", "payloadBase64"]));
      if (envelope.contractVersion !== 1 || typeof envelope.payloadBase64 !== "string"
        || envelope.payloadBase64.length > 87_384) throw new Error("invalid orphan successor lineage envelope");
      const payloadDigest = digest(envelope.payloadDigest);
      const bytes = Buffer.from(envelope.payloadBase64, "base64");
      if (bytes.length === 0 || bytes.length > 65_536 || bytes.toString("base64") !== envelope.payloadBase64
        || createHash("sha256").update(bytes).digest("hex") !== payloadDigest) throw new Error("invalid orphan successor lineage envelope");
      const text = bytes.toString("utf8");
      if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("invalid orphan successor lineage utf8");
      const parsed = parseOrphanGoalContinuationLineageV2(JSON.parse(text));
      if (canonicalJson(parsed) !== text || !compilerOrphanSuccessorLineage
        || canonicalJson(parsed) !== canonicalJson(compilerOrphanSuccessorLineage)) throw new Error("orphan successor lineage envelope mismatch");
      orphanSuccessorLineageV2 = { contractVersion: 1, payloadDigest, payloadBase64: envelope.payloadBase64 };
    } else if (compilerOrphanSuccessorLineage) {
      throw new Error("owner projection omitted orphan successor lineage transport");
    }
    return {
      contractVersion: 1,
      approvedByUserId: value.approvedByUserId,
      approvedAt: value.approvedAt,
      goalVersionId: value.goalVersionId,
      goalVersionDigest,
      acceptanceCriteria,
      ...(goalDagCompilerInput ? { goalDagCompilerInput } : {}),
      ...(successorLineageV1 ? { successorLineageV1 } : {}),
      ...(orphanSuccessorLineageV2 ? { orphanSuccessorLineageV2 } : {}),
    };
  } catch {
    throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }
}

function parseTrustedIntentProjection(
  input: unknown,
  identity: ExecutionOwnerV2Identity,
  expectedPaths: readonly string[],
): ExecutionOwnerV2TrustedIntentProjection {
  const value = record(input);
  const hasContinuationAuthority = Object.prototype.hasOwnProperty.call(value, "continuationAuthority");
  exactKeys(value, new Set([
    "organizationId", "workspaceId", "goalId", "goalVersionId", "planVersionId", "repositoryBindingId",
    "executionRunId", "writerLeaseId", "scopeApprovalId", "scopeDigest", "expectedHead",
    "requestedPaths", "action", "operationClass", "executionRequest",
    ...(hasContinuationAuthority ? ["continuationAuthority"] : []),
  ]));

  const organizationId = identifier(value.organizationId);
  const workspaceId = identifier(value.workspaceId);
  const goalId = identifier(value.goalId);
  const goalVersionId = identifier(value.goalVersionId);
  const planVersionId = identifier(value.planVersionId);
  const repositoryBindingId = identifier(value.repositoryBindingId);
  const executionRunId = identifier(value.executionRunId);
  const writerLeaseId = identifier(value.writerLeaseId);
  const scopeApprovalId = identifier(value.scopeApprovalId);
  const scopeDigest = digest(value.scopeDigest);
  const expectedHead = typeof value.expectedHead === "string" && HEAD.test(value.expectedHead)
    ? value.expectedHead.toLowerCase()
    : (() => { throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE"); })();
  if (!Array.isArray(value.requestedPaths)
    || value.requestedPaths.length < 1
    || value.requestedPaths.length > 64
    || value.requestedPaths.some(path => typeof path !== "string" || path.length === 0 || path.length > 512)
    || new Set(value.requestedPaths).size !== value.requestedPaths.length) {
    throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }
  const requestedPaths = value.requestedPaths as string[];
  if (requestedPaths.length !== expectedPaths.length
    || requestedPaths.some((path, index) => path !== expectedPaths[index])) {
    throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }
  if (typeof value.action !== "string" || value.action.trim() !== value.action
    || value.action.length === 0 || value.action.length > 512
    || /[\u0000-\u001F\u007F]/u.test(value.action)
    || value.operationClass !== "SOURCE_MUTATION") {
    throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }
  let executionRequest: ExecutionRequestAdmissionInput;
  try {
    executionRequest = parseExecutionRequestAdmissionInput(value.executionRequest);
  } catch {
    throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }

  if (workspaceId !== identity.workspaceId
    || goalId !== identity.goalId
    || goalVersionId !== identity.goalVersionId
    || planVersionId !== identity.planVersionId
    || repositoryBindingId !== identity.repositoryBindingId
    || executionRunId !== identity.executionRunId
    || writerLeaseId !== identity.leaseId
    || scopeDigest !== identity.scopeDigest
    || expectedHead !== identity.expectedHead
    || executionRequest.goal !== goalId
    || executionRequest.action !== value.action
    || executionRequest.source !== "USER"
    || executionRequest.authority.kind !== "USER_DELEGATION"
    || executionRequest.authority.authorityRef !== scopeApprovalId
    || executionRequest.scope.length !== requestedPaths.length
    || executionRequest.scope.some((path, index) => path !== requestedPaths[index])) {
    throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }
  const continuationAuthority = hasContinuationAuthority
    ? parseContinuationAuthorityV1(value.continuationAuthority, identity, { organizationId, action: value.action, scopeApprovalId, requestedPaths })
    : undefined;

  return {
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    planVersionId,
    repositoryBindingId,
    executionRunId,
    writerLeaseId,
    scopeApprovalId,
    scopeDigest,
    expectedHead,
    requestedPaths,
    action: value.action,
    operationClass: "SOURCE_MUTATION",
    executionRequest,
    ...(continuationAuthority ? { continuationAuthority } : {}),
  };
}

export interface ExecutionOwnerV2RejectedResponse {
  readonly protocolVersion: 2;
  readonly requestId: string;
  readonly operation: ExecutionOwnerV2Operation | "unknown";
  readonly result: "REJECTED";
  readonly errorCode: ExecutionOwnerV2Rejection;
}

export type ExecutionOwnerV2Response = ExecutionOwnerV2SuccessResponse | ExecutionOwnerV2RejectedResponse;

export function parseExecutionOwnerV2Response(input: unknown, expectedRequest: ExecutionOwnerV2Request): ExecutionOwnerV2Response {
  const value = record(input);
  if (value.protocolVersion !== 2) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  if (value.result === "REJECTED") {
    exactKeys(value, new Set(["protocolVersion", "requestId", "operation", "result", "errorCode"]));
    if ((value.operation !== expectedRequest.operation && value.operation !== "unknown")
      || (value.operation === "unknown" ? value.requestId !== "invalid-request" : value.requestId !== expectedRequest.requestId)
      || typeof value.errorCode !== "string"
      || !(EXECUTION_OWNER_V2_REJECTIONS as readonly string[]).includes(value.errorCode)) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    return value as unknown as ExecutionOwnerV2RejectedResponse;
  }
  if (value.requestId !== expectedRequest.requestId) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  exactKeys(value, new Set(["protocolVersion", "requestId", "operation", "result", "payload"]));
  if (value.result !== "OK" || value.operation !== expectedRequest.operation) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  const payload = record(value.payload);
  if (value.operation === "execution.runtime-context.read") {
    exactKeys(payload, new Set(["trustedIntent", "capabilityPolicyV2", "branchRef"]));
    if (expectedRequest.operation !== "execution.runtime-context.read") throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    const intent = parseTrustedIntentProjection(payload.trustedIntent, expectedRequest.identity, expectedRequest.requestedPaths);
    if (typeof payload.branchRef !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u.test(payload.branchRef)
      || payload.branchRef.split("/").some(part => part === "." || part === "..")
      || !record(payload.capabilityPolicyV2)) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    payload.trustedIntent = intent as unknown as Record<string, unknown>;
  } else if (value.operation === "execution.candidate-integrity.readback" || value.operation === "execution.candidate-integrity.verify") {
    try {
      if (payload.state === "ABSENT") {
        exactKeys(payload, new Set(["state", "readbackAt"]));
        if (expectedRequest.operation !== "execution.candidate-integrity.readback" && expectedRequest.operation !== "execution.candidate-integrity.verify") throw new Error("invalid operation");
        const readbackAt = timestamp(payload.readbackAt);
        const readbackMillis = Date.parse(readbackAt);
        if (readbackMillis < Date.parse(expectedRequest.requestedAt)
          || readbackMillis > Date.parse(expectedRequest.requestExpiresAt)) throw new Error("absent readback window");
        return {
          protocolVersion: 2,
          requestId: expectedRequest.requestId,
          operation: expectedRequest.operation,
          result: "OK",
          payload: { state: "ABSENT", readbackAt } as unknown as Record<string, unknown>,
        };
      }
      const readbackKeys = new Set(["candidateIntegrityRunEvidenceReadbackV1"]);
      const readbackWithDagKeys = new Set(["candidateIntegrityRunEvidenceReadbackV1", "postWriteGoalDagReevaluationV1"]);
      const includesDag = Object.hasOwn(payload, "postWriteGoalDagReevaluationV1");
      const includesRecordedState = Object.hasOwn(payload, "state");
      if (includesRecordedState && payload.state !== "RECORDED") throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
      const allowedKeys = new Set(includesDag ? readbackWithDagKeys : readbackKeys);
      if (includesRecordedState) allowedKeys.add("state");
      exactKeys(payload, allowedKeys);
      const readback = parseCandidateIntegrityRunEvidenceReadbackV1(payload.candidateIntegrityRunEvidenceReadbackV1);
      const scope = readback.scope;
      const readbackMillis = Date.parse(readback.readbackAt);
      if ((expectedRequest.operation !== "execution.candidate-integrity.readback" && expectedRequest.operation !== "execution.candidate-integrity.verify")
        || readbackMillis < Date.parse(expectedRequest.requestedAt)
        || readbackMillis > Date.parse(expectedRequest.requestExpiresAt)
        || scope.workspaceId !== expectedRequest.identity.workspaceId
        || scope.sessionId !== expectedRequest.identity.sessionId
        || scope.goalId !== expectedRequest.identity.goalId
        || scope.goalVersionId !== expectedRequest.identity.goalVersionId
        || scope.repositoryId !== expectedRequest.identity.repositoryId
        || scope.repositoryBindingId !== expectedRequest.identity.repositoryBindingId
        || scope.authorityRevision !== expectedRequest.identity.authorityRevision
        || scope.jobId !== expectedRequest.jobId
        || scope.executionRunId !== expectedRequest.identity.executionRunId) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
      payload.state = "RECORDED";
      payload.candidateIntegrityRunEvidenceReadbackV1 = readback as unknown as Record<string, unknown>;
      if (includesDag) {
        const goalDag = parseCandidateVerifierGoalDagReevaluationReadbackV1(payload.postWriteGoalDagReevaluationV1);
        const dagScope = goalDag.scope;
        const dagReadbackMillis = Date.parse(goalDag.readbackAt);
        if (dagReadbackMillis < Date.parse(expectedRequest.requestedAt)
          || dagReadbackMillis > Date.parse(expectedRequest.requestExpiresAt)
          || dagScope.workspaceId !== expectedRequest.identity.workspaceId
          || dagScope.sessionId !== expectedRequest.identity.sessionId
          || dagScope.deviceId !== expectedRequest.identity.deviceId
          || dagScope.goalId !== expectedRequest.identity.goalId
          || dagScope.goalVersionId !== expectedRequest.identity.goalVersionId
          || dagScope.repositoryId !== expectedRequest.identity.repositoryId
          || dagScope.repositoryBindingId !== expectedRequest.identity.repositoryBindingId
          || dagScope.authorityRevision !== expectedRequest.identity.authorityRevision
          || dagScope.jobId !== expectedRequest.jobId
          || dagScope.executionRunId !== expectedRequest.identity.executionRunId
          || dagScope.writerLeaseId !== expectedRequest.identity.leaseId
          || dagScope.writerEpoch !== expectedRequest.identity.epoch
          || dagScope.writerFencingToken !== expectedRequest.identity.fencingToken) {
          throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
        }
        payload.postWriteGoalDagReevaluationV1 = goalDag as unknown as Record<string, unknown>;
      }
    } catch (error) {
      if (error instanceof Error && error.message === "EXECUTION_OWNER_V2_INVALID_RESPONSE") throw error;
      throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    }
  } else if (value.operation === "execution.pm-acceptance.readback") {
    exactKeys(payload, new Set(["pmAcceptanceReadbackV1"]));
    if (expectedRequest.operation !== "execution.pm-acceptance.readback") throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    payload.pmAcceptanceReadbackV1 = parsePmAcceptanceReadbackV1(payload.pmAcceptanceReadbackV1, expectedRequest) as unknown as Record<string, unknown>;
  } else if (value.operation === "execution.authority.read") {
    exactKeys(payload, new Set(["workContextBodyBase64", "repository", "custody"]));
    if (typeof payload.workContextBodyBase64 !== "string" || payload.workContextBodyBase64.length === 0 || payload.workContextBodyBase64.length > 40 * 1024) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    const repository = record(payload.repository);
    if (Object.keys(repository).some(key => key !== "head" && key !== "changedPaths")
      || !("head" in repository)
      || typeof repository.head !== "string" || !HEAD.test(repository.head)
      || ("changedPaths" in repository && (!Array.isArray(repository.changedPaths) || repository.changedPaths.length > 32 || repository.changedPaths.some(path => typeof path !== "string" || path.length === 0 || path.length > 512)))) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    const custody = record(payload.custody);
    exactKeys(custody, new Set(["repositoryBindingId", "resolutionStatus", "writerAuthority", "lease", "currentEpoch", "currentFencingToken"]));
    if (typeof custody.repositoryBindingId !== "string"
      || custody.resolutionStatus !== "ACTIVE"
      || custody.writerAuthority !== "ACTIVE"
      || custody.repositoryBindingId !== expectedRequest.identity.repositoryBindingId
      || custody.currentEpoch !== expectedRequest.identity.epoch
      || custody.currentFencingToken !== expectedRequest.identity.fencingToken) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    const lease = record(custody.lease);
    exactKeys(lease, new Set([
      "leaseId", "ownerId", "repositoryBindingId", "executionRunId", "scopeDigest", "expectedHead", "epoch", "fencingToken", "status",
    ]));
    const expectedIdentity = expectedRequest.identity;
    if (lease.status !== "ACTIVE"
      || lease.leaseId !== expectedIdentity.leaseId
      || lease.ownerId !== expectedIdentity.deviceId
      || lease.repositoryBindingId !== expectedIdentity.repositoryBindingId
      || lease.executionRunId !== expectedIdentity.executionRunId
      || lease.scopeDigest !== expectedIdentity.scopeDigest
      || lease.expectedHead !== expectedIdentity.expectedHead
      || lease.epoch !== expectedIdentity.epoch
      || lease.fencingToken !== expectedIdentity.fencingToken) {
      throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
    }
  } else if (value.operation === "execution.authority.terminal") {
    exactResponseKeys(payload, new Set(["terminalRecorded", "released", "leaseId", "epoch", "fencingToken"]));
    if (payload.terminalRecorded !== true || payload.released !== false
      || payload.leaseId !== expectedRequest.identity.leaseId
      || payload.epoch !== expectedRequest.identity.epoch
      || payload.fencingToken !== expectedRequest.identity.fencingToken) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  } else {
    exactResponseKeys(payload, new Set(["released", "leaseId", "epoch", "fencingToken"]));
    if (payload.released !== true
      || payload.leaseId !== expectedRequest.identity.leaseId
      || payload.epoch !== expectedRequest.identity.epoch
      || payload.fencingToken !== expectedRequest.identity.fencingToken) throw new Error("EXECUTION_OWNER_V2_INVALID_RESPONSE");
  }
  return { protocolVersion: 2, requestId: expectedRequest.requestId, operation: expectedRequest.operation, result: "OK", payload };
}
