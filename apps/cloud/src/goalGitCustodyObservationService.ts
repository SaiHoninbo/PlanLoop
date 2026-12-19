import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  canonicalGoalGitCustodyObservationV1Bytes,
  canonicalGoalGitCustodyObservationV2Bytes,
  canonicalContractBytes,
  canonicalJson,
  computeWriterLeaseDigest,
  evaluateGoalGitCustody,
  evaluateGoalGitLifecycleReconciliationV2,
  isExactGoalGitCustodyCandidateCommit,
  isRelativePathWithinAllowedPath,
  parseGoalGitCustodyObservationV1,
  parseGoalGitCustodyObservationV2,
  remoteContainsGoalGitCustodyCommit,
  verifyAcceptedCandidateEscrowManifestV2,
  goalGitCustodyIdentityDigest,
  type GoalGitCustodyEvaluationInput,
  type GoalGitCustodyIdentity,
  type GoalGitCustodyWriterAuthority,
  type GoalGitCustodyObservationV1Envelope,
  type GoalGitCustodyObservationV1Facts,
  type GoalGitCustodyObservationV2Envelope,
  type GoalGitCustodyObservationV2Facts,
  type GoalGitLifecycleReconciliationV2,
  type GitPathOwnershipClassification,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { readAcceptedCandidateEscrowAuthority } from "./acceptedCandidateEscrowAuthorityService.js";
import { readExternalDurableEscrowAdmission, type ExternalDurableEscrowAdmissionReadback } from "./externalDurableEscrowAdmissionService.js";
import {
  expectedCommitTreeAuthorityMatchesFacts,
  persistExpectedCommitTreeAuthority,
  readExpectedCommitTreeAuthority,
} from "./expectedCommitTreeAuthorityService.js";
import { materializeEngineeringExecutionPmAcceptanceV2Evidence } from "./engineeringExecutionPmAcceptanceService.js";
import { recordGoalGitCustodyRevision, verifyGoalGitCustodyRevisionReceipt } from "./goalGitCustodyService.js";
import { hasGoalGitCustodyIssuedPushAuthority } from "./goalGitCustodyPushAuthorityService.js";
import { readWriterLeaseCustody, type WriterLeaseCustodyScope, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";

type Db = PrismaClient & Record<string, any>;
type JsonRecord = Record<string, any>;

const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1_000;
const MAX_REMOTE_READBACK_AGE_MS = 5 * 60 * 1_000;
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/u;

function reject(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function digestText(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (isRecord(value)) return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`)
    .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function jsonDigest(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function acceptanceEvidenceDigest(rows: readonly JsonRecord[]): string {
  const entries = rows.slice().sort((left, right) => String(left.id).localeCompare(String(right.id)))
    .map((evidence) => [
      String(evidence.id),
      `${String(evidence.evidenceClass)}:${String(evidence.payloadDigest).toLowerCase()}:${new Date(evidence.observedAt).toISOString()}:${new Date(evidence.freshnessExpiresAt).toISOString()}`,
    ] as const);
  return createHash("sha256").update(canonicalContractBytes("ENGINEERING_EXECUTION_PM_ACCEPTANCE_EVIDENCE_V1", entries)).digest("hex");
}

export function goalGitCustodyPmAcceptanceProof(decision: unknown): "VALID" | "INVALID" {
  return decision === "ACCEPTED" || decision === "ACCEPTED_WITH_DECLARED_LIMITS" ? "VALID" : "INVALID";
}

export function deriveGoalGitCustodyEscrowProofs(input: {
  currentCandidateBytesDigest: string;
  escrowBytesDigest: string;
  escrowManifestDigest: string | null;
  escrowStorageClass: string;
  acceptedEscrowDigest: string;
}): { currentCandidateBytesMatchEscrow: boolean; durableEscrowVerified: boolean } {
  const currentCandidateBytesMatchEscrow = input.currentCandidateBytesDigest.toLowerCase() === input.escrowBytesDigest.toLowerCase();
  const acceptedManifestMatches = input.escrowManifestDigest !== null
    && input.escrowManifestDigest.toLowerCase() === input.acceptedEscrowDigest.toLowerCase();
  return {
    currentCandidateBytesMatchEscrow,
    durableEscrowVerified: input.escrowStorageClass === "EXTERNAL_DURABLE"
      && acceptedManifestMatches
      && currentCandidateBytesMatchEscrow,
  };
}

export function deriveGoalGitCustodyDurableEscrowProof(input: {
  signedObservationProof: boolean;
  acceptedAuthorityDurableEscrowProven: unknown;
}): boolean {
  return input.signedObservationProof && input.acceptedAuthorityDurableEscrowProven === true;
}

export function deriveGoalGitCustodyExternalDurableAdmissionProof(input: {
  signedObservationProof: boolean;
  externalAdmissionDurableEscrowProven: unknown;
}): boolean {
  return input.signedObservationProof && input.externalAdmissionDurableEscrowProven === true;
}

export function deriveGoalGitCustodyCommitProofs(
  facts: Pick<GoalGitCustodyObservationV1Facts, "baselineCommit" | "observation" | "expectedCommitTreeOid">,
  expectedCommitTreeOid: string | null = null,
): { matchingCommitObserved: boolean; expectedParentMatches: boolean; commitTreeMatchesAcceptedRevision: boolean; exactCandidateCommit: boolean } {
  const observation = facts.observation;
  const matchingCommitObserved = observation.committedSha !== null
    && (observation.committedSha === observation.canonicalHead || observation.canonicalAncestors.includes(observation.committedSha));
  const expectedParentMatches = observation.expectedParent === facts.baselineCommit;
  // The device's signed report cannot establish its own expected Tree.
  const commitTreeMatchesAcceptedRevision = expectedCommitTreeOid !== null
    && expectedCommitTreeOid === facts.expectedCommitTreeOid && observation.commitTree === expectedCommitTreeOid;
  return {
    matchingCommitObserved,
    expectedParentMatches,
    commitTreeMatchesAcceptedRevision,
    exactCandidateCommit: isExactGoalGitCustodyCandidateCommit(facts, expectedCommitTreeOid),
  };
}

/** An exact, independently anchored direct child is the expected local
 * commit step. Other canonical movement still requires reconciliation. */
export function goalGitCustodyCanonicalLineageAdvanced(input: {
  facts: GoalGitCustodyObservationV1Facts;
  commitProofs: ReturnType<typeof deriveGoalGitCustodyCommitProofs>;
  expectedTreeAuthorityMatches: boolean;
  integrationContainmentProven: boolean;
}): boolean {
  const { facts, commitProofs, expectedTreeAuthorityMatches, integrationContainmentProven } = input;
  const observation = facts.observation;
  if (observation.canonicalHead === null || observation.canonicalHead === facts.baselineCommit) return false;
  const exactExpectedCommit = expectedTreeAuthorityMatches
    && commitProofs.matchingCommitObserved && commitProofs.commitTreeMatchesAcceptedRevision
    && commitProofs.expectedParentMatches && observation.committedSha !== null
    && observation.currentHead === observation.committedSha
    && observation.canonicalHead === observation.committedSha
    && observation.uniqueCommits.length <= 1
    && observation.uniqueCommits.every(commit => commit === observation.committedSha);
  return integrationContainmentProven || !exactExpectedCommit;
}

/** The terminal HEAD anchors the pre-commit candidate. A later HEAD requires
 * the exact previously persisted tree authority and a single direct child. */
export function goalGitCustodyTerminalHeadMatchesObservation(input: {
  terminal: JsonRecord;
  facts: GoalGitCustodyObservationV1Facts;
  expectedTreeAuthority: unknown;
  writerLease: { leaseId: string; epoch: number; fencingToken: number };
  acceptedAuthorityId: string;
}): boolean {
  const { terminal, facts, expectedTreeAuthority, writerLease, acceptedAuthorityId } = input;
  if (typeof terminal.finalHead !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(terminal.finalHead)) return false;
  const terminalHead = terminal.finalHead.toLowerCase();
  const observation = facts.observation;
  if (observation.committedSha === null && observation.commitTree === null && observation.expectedParent === null) {
    return observation.currentHead === terminalHead;
  }
  return observation.committedSha !== null
    && observation.currentHead === observation.committedSha
    && observation.canonicalHead === observation.committedSha
    && observation.expectedParent === terminalHead
    && terminalHead === facts.baselineCommit
    && observation.commitTree === facts.expectedCommitTreeOid
    && observation.uniqueCommits.length <= 1
    && observation.uniqueCommits.every(commit => commit === observation.committedSha)
    && expectedCommitTreeAuthorityMatchesFacts(expectedTreeAuthority, facts, writerLease, acceptedAuthorityId);
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify(sortedUnique(left)) === JSON.stringify(sortedUnique(right));
}

function validShortBranchName(value: string): boolean {
  const segments = value.split("/");
  return BRANCH_NAME.test(value)
    && !value.includes("..")
    && !value.includes("//")
    && !value.includes("@{")
    && !value.endsWith(".")
    && segments.every(segment => segment.length > 0
      && segment !== "."
      && segment !== ".."
      && !segment.startsWith(".")
      && !segment.endsWith(".lock"));
}

/** Git's worktree porcelain reports attached branches as full refs. Preserve the
 * observation's short branch spelling and strip only the exact heads prefix. */
function normalizeCompanionBranchRef(value: string | null): string | null | undefined {
  if (value === null) return null;
  const headsPrefix = "refs/heads/";
  if (value.startsWith(headsPrefix)) {
    const shortName = value.slice(headsPrefix.length);
    return validShortBranchName(shortName) ? shortName : undefined;
  }
  if (value.startsWith("refs/")) return undefined;
  return validShortBranchName(value) ? value : undefined;
}

function sameEscrowFiles(
  left: readonly { path: string; sha256: string; byteLength: number }[],
  right: readonly { path: string; sha256: string; byteLength: number }[],
): boolean {
  const normalize = (files: readonly { path: string; sha256: string; byteLength: number }[]) => files
    .map(file => ({ path: file.path, sha256: file.sha256.toLowerCase(), byteLength: file.byteLength }))
    .sort((a, b) => a.path.localeCompare(b.path));
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

export function externalDurableAdmissionMatchesCustody(input: {
  admission: ExternalDurableEscrowAdmissionReadback | null;
  facts: GoalGitCustodyObservationV1Facts;
  acceptedAuthority: JsonRecord;
  writerLease: { leaseId: string; epoch: number; fencingToken: number };
}): boolean {
  const admission = input.admission;
  const { facts, acceptedAuthority, writerLease } = input;
  return Boolean(admission
    && admission.schemaVersion === 1
    && admission.purpose === "EXTERNAL_DURABLE_ESCROW_ADMISSION"
    && admission.durableEscrowProven === true
    && admission.organizationId === facts.organizationId
    && admission.workspaceId === facts.workspaceId
    && admission.goalId === facts.goalId
    && admission.goalVersionId === facts.goalVersionId
    && admission.repositoryBindingId === facts.repositoryBindingId
    && admission.repositoryId === facts.repositoryId
    && admission.deviceId === facts.deviceId
    && admission.jobId === facts.engineeringExecutionJobId
    && admission.executionRunId === facts.executionRunId
    && admission.writerLeaseId === writerLease.leaseId
    && admission.writerLeaseId === facts.writerLeaseId
    && admission.writerEpoch === writerLease.epoch
    && admission.writerFencingToken === writerLease.fencingToken
    && admission.terminalProofDigest === facts.terminalProofDigest
    && admission.custodyRevision === facts.custodyRevision
    && admission.baselineCommit.toLowerCase() === facts.baselineCommit.toLowerCase()
    && admission.candidateContentDigest.toLowerCase() === facts.observation.currentCandidateBytesDigest.toLowerCase()
    && admission.candidateContentDigest.toLowerCase() === facts.observation.escrowBytesDigest.toLowerCase()
    && admission.acceptedDiffSha256.toLowerCase() === facts.diffSha256.toLowerCase()
    && admission.changedPathsDigest.toLowerCase() === facts.changedPathsDigest.toLowerCase()
    && admission.acceptedEscrowDigest.toLowerCase() === facts.escrowDigest.toLowerCase()
    && admission.manifestDigest.toLowerCase() === admission.acceptedEscrowDigest.toLowerCase()
    && facts.observation.escrowStorageClass === "EXTERNAL_DURABLE"
    && facts.observation.escrowManifestDigest?.toLowerCase() === admission.manifestDigest.toLowerCase()
    && admission.writeObjectBytesDigest.toLowerCase() === admission.readbackObjectBytesDigest.toLowerCase()
    && acceptedAuthority.durableEscrowProven === false
    && acceptedAuthority.organizationId === admission.organizationId
    && acceptedAuthority.workspaceId === admission.workspaceId
    && acceptedAuthority.goalId === admission.goalId
    && acceptedAuthority.goalVersionId === admission.goalVersionId
    && acceptedAuthority.repositoryBindingId === admission.repositoryBindingId
    && acceptedAuthority.repositoryId === admission.repositoryId
    && acceptedAuthority.deviceId === admission.deviceId
    && acceptedAuthority.jobId === admission.jobId
    && acceptedAuthority.executionRunId === admission.executionRunId
    && acceptedAuthority.terminalProofDigest === admission.terminalProofDigest
    && acceptedAuthority.candidateContentDigest === admission.candidateContentDigest.toLowerCase()
    && acceptedAuthority.custodyRevision === admission.custodyRevision
    && acceptedAuthority.baselineCommit === admission.baselineCommit.toLowerCase()
    && acceptedAuthority.acceptedDiffSha256 === admission.acceptedDiffSha256.toLowerCase()
    && acceptedAuthority.changedPathsDigest === admission.changedPathsDigest.toLowerCase()
    && acceptedAuthority.acceptedEscrowDigest === admission.acceptedEscrowDigest.toLowerCase()
    && isRecord(acceptedAuthority.manifest)
    && acceptedAuthority.manifest.durableEscrowProven === false
    && acceptedAuthority.manifest.escrowDigest === admission.manifestDigest.toLowerCase()
    && acceptedAuthority.manifest.candidateContentDigest === admission.candidateContentDigest.toLowerCase()
    && sameEscrowFiles(admission.files, acceptedAuthority.manifest.files));
}

export interface GoalGitCustodyObservationReceipt {
  custodyId: string;
  revisionId: string;
  revision: number;
  state: string;
  decisionDigest: string;
}

/**
 * Find an already persisted exact device request before consuming its nonce.
 * This permits recovery from a lost HTTP response while keeping requestId
 * reuse with different signed facts fail-closed.
 */
export async function readGoalGitCustodyObservationReceipt(
  prisma: PrismaClient,
  envelope: GoalGitCustodyObservationV1Envelope,
): Promise<GoalGitCustodyObservationReceipt | null> {
  const facts = envelope.facts;
  const rows = await (prisma as Db).goalGitCustodyRevision.findMany({
    where: {
      organizationId: facts.organizationId,
      workspaceId: facts.workspaceId,
      goalId: facts.goalId,
      idempotencyKey: facts.requestId,
    },
    include: { custody: true },
    orderBy: { revision: "desc" },
    take: 2,
  });
  if (!Array.isArray(rows) || rows.length === 0) return null;
  if (rows.length !== 1) reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_AMBIGUOUS", "the request identity matches more than one custody aggregate", 409);

  const row = rows[0] as JsonRecord;
  const custody = isRecord(row.custody) ? row.custody : await (prisma as Db).goalGitCustody.findUnique({ where: { id: row.custodyId } });
  if (!custody || custody.organizationId !== facts.organizationId || custody.workspaceId !== facts.workspaceId
    || custody.goalId !== facts.goalId || custody.repositoryBindingId !== facts.repositoryBindingId
    || custody.goalVersionId !== facts.goalVersionId || custody.repositoryId !== facts.repositoryId) {
    reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT", "the request identity was already used for a different custody identity", 409);
  }

  const evaluation = row.evaluation as JsonRecord;
  if (!isRecord(evaluation) || !digestText(row.evaluationDigest) || jsonDigest(evaluation) !== row.evaluationDigest
    || !digestText(row.decisionDigest) || jsonDigest(row.decision) !== row.decisionDigest
    || !isRecord(row.decision) || row.decision.state !== row.state) {
    reject("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the prior custody receipt failed its persisted digest checks", 500);
  }
  let priorEnvelope: GoalGitCustodyObservationV1Envelope;
  try {
    priorEnvelope = parseGoalGitCustodyObservationV1(evaluation.deviceAttestation);
  } catch {
    reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT", "the prior request does not contain matching signed custody facts", 409);
  }
  if (evaluation.lifecycleReconciliation?.status === "PASS"
    || row.sourceCustodyClosed === true || row.retirementEligible === true
    || row.decision.sourceCustodyClosed === true || row.decision.retirementEligible === true
    || ["SOURCE_CUSTODY_CLOSED", "RETIREMENT_ELIGIBLE", "RETIRED"].includes(String(row.state))) {
    reject("GOAL_GIT_CUSTODY_V1_CANNOT_AUTHORIZE_LIFECYCLE_CLOSEOUT", "V1 custody receipts cannot authorize lifecycle closeout");
  }
  const priorCanonical = Buffer.from(canonicalGoalGitCustodyObservationV1Bytes(priorEnvelope.facts));
  const incomingCanonical = Buffer.from(canonicalGoalGitCustodyObservationV1Bytes(facts));
  if (priorEnvelope.signature !== envelope.signature || !priorCanonical.equals(incomingCanonical)) {
    reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT", "requestId was reused with different signed custody facts", 409);
  }

  return {
    custodyId: String(row.custodyId),
    revisionId: String(row.id),
    revision: Number(row.revision),
    state: String(row.state),
    decisionDigest: String(row.decisionDigest),
  };
}

/** V2 exact-request recovery; V1 parsing and canonical bytes remain untouched. */
export async function readGoalGitCustodyObservationV2Receipt(
  prisma: PrismaClient,
  envelope: GoalGitCustodyObservationV2Envelope,
): Promise<GoalGitCustodyObservationReceipt | null> {
  const facts = envelope.facts;
  const rows = await (prisma as Db).goalGitCustodyRevision.findMany({
    where: {
      organizationId: facts.organizationId,
      workspaceId: facts.workspaceId,
      goalId: facts.goalId,
      idempotencyKey: facts.requestId,
    },
    include: { custody: true },
    orderBy: { revision: "desc" },
    take: 2,
  });
  if (!Array.isArray(rows) || rows.length === 0) return null;
  if (rows.length !== 1) reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_AMBIGUOUS", "the request identity matches more than one custody aggregate", 409);

  const row = rows[0] as JsonRecord;
  const custody = isRecord(row.custody) ? row.custody : await (prisma as Db).goalGitCustody.findUnique({ where: { id: row.custodyId } });
  if (!custody || custody.organizationId !== facts.organizationId || custody.workspaceId !== facts.workspaceId
    || custody.goalId !== facts.goalId || custody.repositoryBindingId !== facts.repositoryBindingId
    || custody.goalVersionId !== facts.goalVersionId || custody.repositoryId !== facts.repositoryId) {
    reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT", "the request identity was already used for a different custody identity", 409);
  }

  const evaluation = row.evaluation as JsonRecord;
  if (!isRecord(evaluation) || !digestText(row.evaluationDigest) || jsonDigest(evaluation) !== row.evaluationDigest
    || !digestText(row.decisionDigest) || jsonDigest(row.decision) !== row.decisionDigest
    || !isRecord(row.decision) || row.decision.state !== row.state) {
    reject("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the prior custody receipt failed its persisted digest checks", 500);
  }
  const lifecycleReconciliation = evaluation.lifecycleReconciliation;
  if (!isRecord(lifecycleReconciliation) || lifecycleReconciliation.contractVersion !== "GOAL_GIT_LIFECYCLE_V2"
    || (lifecycleReconciliation.status !== "PASS" && lifecycleReconciliation.status !== "BLOCKED")
    || (row.decision.sourceCustodyClosed === true && lifecycleReconciliation.status !== "PASS")
    || (row.decision.lifecycleReconciliation !== undefined
      && stableSerialize(row.decision.lifecycleReconciliation) !== stableSerialize(lifecycleReconciliation))) {
    reject("GOAL_GIT_CUSTODY_LEDGER_INTEGRITY_FAILURE", "the V2 custody receipt is missing its signed lifecycle result", 500);
  }
  let priorEnvelope: GoalGitCustodyObservationV2Envelope;
  try {
    priorEnvelope = parseGoalGitCustodyObservationV2(evaluation.deviceAttestation);
  } catch {
    reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT", "the prior request does not contain matching signed V2 custody facts", 409);
  }
  const priorCanonical = Buffer.from(canonicalGoalGitCustodyObservationV2Bytes(priorEnvelope.facts));
  const incomingCanonical = Buffer.from(canonicalGoalGitCustodyObservationV2Bytes(facts));
  if (priorEnvelope.signature !== envelope.signature || !priorCanonical.equals(incomingCanonical)) {
    reject("GOAL_GIT_CUSTODY_IDEMPOTENCY_CONFLICT", "requestId was reused with different signed V2 custody facts", 409);
  }

  await verifyGoalGitCustodyRevisionReceipt(prisma, custody, row);
  return {
    custodyId: String(row.custodyId),
    revisionId: String(row.id),
    revision: Number(row.revision),
    state: String(row.state),
    decisionDigest: String(row.decisionDigest),
  };
}

function evidenceBindsAcceptance(scope: unknown, acceptance: JsonRecord, job: JsonRecord, terminalProofDigest: string): boolean {
  if (!isRecord(scope)) return false;
  return scope.goalId === job.goalId
    && scope.goalVersionId === job.goalVersionId
    && scope.repositoryBindingId === job.repositoryBindingId
    && scope.executionRunId === job.executionRunId
    && scope.engineeringExecutionJobId === job.id
    && scope.terminalProofDigest === terminalProofDigest
    && scope.custodyRevision === acceptance.reviewedCustodyRevision
    && scope.baselineCommit === acceptance.reviewedBaselineCommit
    && (acceptance.reviewedCandidateSchemaVersion === 2
      ? scope.candidateContentDigest === acceptance.reviewedCandidateContentDigest
      : scope.escrowDigest === acceptance.reviewedEscrowDigest)
    && scope.diffSha256 === acceptance.reviewedDiffSha256
    && scope.changedPathsDigest === acceptance.reviewedChangedPathsDigest;
}

function currentWriterAuthority(input: {
  acceptedLease: JsonRecord;
  custody: Awaited<ReturnType<typeof readWriterLeaseCustody>>;
  events: readonly JsonRecord[];
  terminalProofDigest: string;
  integrationObservedAt: string | null;
}): GoalGitCustodyWriterAuthority {
  const { acceptedLease, custody, events, terminalProofDigest, integrationObservedAt } = input;
  const terminalRecorded = events.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED"
    && event.lease?.leaseId === acceptedLease.leaseId
    && event.lease?.executionRunId === acceptedLease.executionRunId
    && event.terminal?.terminalProofDigest === terminalProofDigest);
  const released = events.find(event => event.action === "WRITER_LEASE_RELEASED"
    && event.lease?.leaseId === acceptedLease.leaseId
    && event.lease?.executionRunId === acceptedLease.executionRunId
    && event.terminal?.terminalProofDigest === terminalProofDigest);
  if (!terminalRecorded && !released) reject("GOAL_GIT_CUSTODY_WRITER_TERMINAL_UNPROVEN", "the exact accepted WriterLease has no matching immutable terminal record");

  const latest = custody.lease;
  const acceptedLeaseIsCurrent = latest?.leaseId === acceptedLease.leaseId;
  const activeSuccessor = custody.resolutionStatus === "ACTIVE" && !acceptedLeaseIsCurrent;
  if (!activeSuccessor && acceptedLeaseIsCurrent && custody.resolutionStatus === "ACTIVE"
    && custody.writerAuthority === "ACTIVE"
    && custody.currentEpoch === acceptedLease.epoch
    && custody.currentFencingToken === acceptedLease.fencingToken) {
    return {
      status: "ACTIVE",
      referencedLeaseId: acceptedLease.leaseId,
      referencedLeaseDigest: computeWriterLeaseDigest(acceptedLease as any),
      currentEpoch: custody.currentEpoch,
      currentFencingToken: custody.currentFencingToken,
      transitionProof: {
        valid: true,
        transition: "NONE",
        referencesAcceptedLease: Boolean(terminalRecorded),
        occurredAfterIntegration: false,
      },
      supersedingWriterActive: false,
    };
  }
  const status: GoalGitCustodyWriterAuthority["status"] = activeSuccessor
    ? "SUPERSEDED"
    : acceptedLeaseIsCurrent && custody.resolutionStatus === "FENCED" && custody.reason === "LEASE_RELEASED"
      ? "RELEASED"
      : "FENCED";
  const transition = activeSuccessor ? "SUPERSEDE" : status === "RELEASED" ? "RELEASE" : "FENCE";
  const successorIssue = activeSuccessor && latest
    ? events.find(event => event.action === "WRITER_LEASE_ISSUED" && event.lease?.leaseId === latest.leaseId)
    : null;
  const transitionAt = successorIssue?.occurredAt ?? released?.occurredAt ?? terminalRecorded?.occurredAt ?? "";
  const integrationAt = integrationObservedAt === null ? Number.POSITIVE_INFINITY : Date.parse(integrationObservedAt);
  const occurredAfterIntegration = Number.isFinite(integrationAt) && Date.parse(transitionAt) > integrationAt;

  return {
    status,
    referencedLeaseId: latest?.leaseId ?? acceptedLease.leaseId,
    referencedLeaseDigest: latest ? computeWriterLeaseDigest(latest as any) : computeWriterLeaseDigest(acceptedLease as any),
    currentEpoch: custody.currentEpoch,
    currentFencingToken: custody.currentFencingToken,
    transitionProof: {
      valid: true,
      transition,
      referencesAcceptedLease: Boolean(terminalRecorded || released),
      occurredAfterIntegration,
    },
    supersedingWriterActive: activeSuccessor,
  };
}

function freshObservationAt(value: string, now: number): boolean {
  const observedAt = Date.parse(value);
  return Number.isFinite(observedAt) && observedAt <= now && now - observedAt <= MAX_REMOTE_READBACK_AGE_MS;
}

/**
 * Produces lifecycle evidence only from the complete signed V2 envelope and
 * Cloud-read authority. Every Companion dirty path is represented separately
 * by canonical worktree identity; paths remain relative and no local absolute
 * path is added to the persisted evaluation.
 */
export function deriveGoalGitCustodyLifecycleV2(input: {
  envelope: GoalGitCustodyObservationV2Envelope;
  acceptedIdentity: GoalGitCustodyIdentity;
  writerAuthority: GoalGitCustodyWriterAuthority;
  now: number;
}): GoalGitLifecycleReconciliationV2 {
  const { envelope, acceptedIdentity, writerAuthority, now } = input;
  const facts: GoalGitCustodyObservationV2Facts = envelope.facts;
  const inventory = facts.companionInventory;
  const anchors = facts.readObservationAnchors;
  const writerIdentity = facts.writerWorktreeIdentity;
  const blockers = new Set<string>();
  const acceptedAuthorityDigest = goalGitCustodyIdentityDigest(acceptedIdentity);

  if (envelope.requestVersion !== 2 || envelope.purpose !== "GOAL_GIT_CUSTODY_OBSERVATION_V2") blockers.add("V2_SIGNED_OBSERVATION_REQUIRED");
  if (!freshObservationAt(facts.issuedAt, now)
    || !freshObservationAt(anchors.observedAt, now)
    || !freshObservationAt(inventory.observedAt, now)) blockers.add("V2_OBSERVATION_STALE_OR_FUTURE");
  if (inventory.repositoryPathDigest !== facts.worktreeIdentity.pathDigest) blockers.add("COMPANION_REPOSITORY_IDENTITY_MISMATCH");

  const anchorIdentity = anchors.worktreeIdentity;
  if (anchors.gitProbeStatus !== "COMPLETE") blockers.add(anchors.gitProbeStatus === "NOT_REQUESTED" ? "MCP_OBSERVATION_NOT_REQUESTED" : "MCP_GIT_PROBE_NOT_COMPLETE");
  if (anchors.observationCoherence !== "COHERENT" || anchors.observationId === null) blockers.add("MCP_OBSERVATION_NOT_COHERENT");
  if (anchorIdentity.status !== "PROVEN"
    || anchorIdentity.pathDigest !== writerIdentity.pathDigest
    || anchorIdentity.device !== writerIdentity.device
    || anchorIdentity.inode !== writerIdentity.inode) blockers.add("MCP_WRITER_IDENTITY_NOT_PROVEN");
  if (anchors.headAnchor === null || anchors.headAnchor !== facts.observation.currentHead) blockers.add("MCP_HEAD_ANCHOR_MISMATCH");
  if (anchors.statusDigest === null) blockers.add("MCP_STATUS_ANCHOR_MISSING");

  if (inventory.status !== "PASS" || inventory.completeness !== "COMPLETE") blockers.add("COMPANION_INVENTORY_NOT_COMPLETE");
  if (writerAuthority.status === "UNPROVEN") blockers.add("WRITER_AUTHORITY_NOT_PROVEN");
  if (writerAuthority.supersedingWriterActive) blockers.add("SUPERSEDING_WRITER_ACTIVE");
  const writerMatches = inventory.worktrees.filter(item => item.canonicalPathDigest === writerIdentity.pathDigest
    && item.device === writerIdentity.device && item.inode === writerIdentity.inode);
  if (writerMatches.length !== 1) blockers.add("COMPANION_WRITER_IDENTITY_NOT_UNIQUE");
  const writerWorktree = writerMatches.length === 1 ? writerMatches[0] : null;
  let writerAuthorityMatches = false;
  if (writerWorktree) {
    if (writerWorktree.head !== facts.observation.currentHead || writerWorktree.head !== anchors.headAnchor) blockers.add("COMPANION_WRITER_HEAD_MISMATCH");
    const companionBranchRef = normalizeCompanionBranchRef(writerWorktree.branchRef);
    const observationBranchRef = normalizeCompanionBranchRef(facts.observation.branchRef);
    if (companionBranchRef === undefined || observationBranchRef === undefined
      || companionBranchRef !== observationBranchRef
      || writerWorktree.detached !== (writerWorktree.branchRef === null)) blockers.add("COMPANION_WRITER_BRANCH_MISMATCH");
    if (writerWorktree.identityStatus !== "PROVEN") blockers.add("COMPANION_WRITER_IDENTITY_NOT_PROVEN");
    if (writerWorktree.statusCompleteness !== "COMPLETE" || writerWorktree.cleanliness === "UNKNOWN") blockers.add("COMPANION_WRITER_STATUS_NOT_COMPLETE");
    if (writerWorktree.rawStatusDigest === null) blockers.add("COMPANION_WRITER_RAW_STATUS_DIGEST_MISSING");
    if (anchors.statusDigest !== null && writerWorktree.rawStatusDigest !== null
      && anchors.statusDigest !== writerWorktree.rawStatusDigest) blockers.add("MCP_COMPANION_RAW_STATUS_MISMATCH");
    const binding = writerWorktree.binding;
    writerAuthorityMatches = Boolean(binding
      && binding.repositoryBindingId === facts.repositoryBindingId
      && binding.goalId === facts.goalId
      && binding.goalVersionId === facts.goalVersionId
      && binding.custodyRevision === facts.custodyRevision
      && binding.writerLeaseId === acceptedIdentity.writerLease.leaseId
      && binding.writerEpoch === acceptedIdentity.writerLease.epoch
      && binding.writerFencingToken === acceptedIdentity.writerLease.fencingToken
      && binding.authorityDigest === acceptedAuthorityDigest
      && writerWorktree.owner === "CURRENT_GOAL"
      && writerWorktree.goalId === facts.goalId
      && writerWorktree.goalState === "ACTIVE"
      && writerWorktree.bindingStatus === "MATCHED"
      && writerWorktree.writerCustody === writerAuthority.status);
    if (!writerAuthorityMatches) blockers.add(binding ? "COMPANION_WRITER_AUTHORITY_MISMATCH" : "COMPANION_WRITER_AUTHORITY_NOT_BOUND");
  }

  const pathsByRelativePath = new Map<string, Array<GoalGitCustodyObservationV2Facts["companionInventory"]["worktrees"][number]>>();
  for (const item of inventory.worktrees) {
    if (item.identityStatus !== "PROVEN") blockers.add("COMPANION_WORKTREE_IDENTITY_INCOMPLETE");
    if (item.statusCompleteness !== "COMPLETE" || item.cleanliness === "UNKNOWN") blockers.add("COMPANION_WORKTREE_STATUS_INCOMPLETE");
    if (item.bindingStatus === "MISMATCH" || item.bindingStatus === "AMBIGUOUS") blockers.add("COMPANION_WORKTREE_BINDING_MISMATCH");
    const statusPaths = sortedUnique([...item.stagedPaths, ...item.unstagedPaths, ...item.untrackedPaths]);
    if (!sameStrings(statusPaths, item.changedPaths)) blockers.add("COMPANION_PATH_SET_MISMATCH");
    if (item.cleanliness === "CLEAN" && statusPaths.length > 0) blockers.add("COMPANION_CLEAN_STATUS_HAS_PATHS");
    const paths = sortedUnique([...statusPaths, ...item.changedPaths]);
    for (const path of paths) {
      const group = pathsByRelativePath.get(path) ?? [];
      group.push(item);
      pathsByRelativePath.set(path, group);
    }
  }
  const classifications: GitPathOwnershipClassification[] = [...pathsByRelativePath.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, occurrences]) => {
      const matchingWriter = occurrences.filter(item => item.canonicalPathDigest === writerIdentity.pathDigest
        && item.device === writerIdentity.device && item.inode === writerIdentity.inode);
      const isAuthoritativeWriter = occurrences.length === 1 && matchingWriter.length === 1 && writerAuthorityMatches;
      const worktreeDigests = [...new Set(occurrences.map(item => item.canonicalPathDigest))].sort();
      const authorityDigests = [...new Set(occurrences.map(item => item.binding?.authorityDigest ?? "UNBOUND"))].sort();
      const evidenceDigest = jsonDigest({
        path,
        worktrees: occurrences.map(item => ({
          canonicalPathDigest: item.canonicalPathDigest,
          rawStatusDigest: item.rawStatusDigest,
          changedPathDigest: item.changedPathDigest,
        })).sort((left, right) => left.canonicalPathDigest.localeCompare(right.canonicalPathDigest)),
      });
      return {
        path,
        ownership: isAuthoritativeWriter ? "CURRENT_GOAL" as const : "UNKNOWN_ORPHANED" as const,
        overlap: occurrences.length > 1 || isAuthoritativeWriter ? "OVERLAPPING_CURRENT_GOAL" as const : "UNKNOWN" as const,
        disposition: "UNRESOLVED" as const,
        evidenceRef: `companion-v2-path-owners:${jsonDigest({ worktreeDigests, authorityDigests })}`,
        evidenceDigest,
        provenance: isAuthoritativeWriter ? "AUTHORITATIVE_EVIDENCE" as const : "LOCAL_OBSERVATION_ONLY" as const,
      };
    });
  const evaluated = evaluateGoalGitLifecycleReconciliationV2({
    deviceAttestation: envelope,
    classifications,
  });
  if (blockers.size === 0) return evaluated;
  const reasons = sortedUnique([...evaluated.reasons, ...blockers]);
  const { contentDigest: _discardedDigest, ...base } = evaluated;
  const blocked = {
    ...base,
    status: "BLOCKED" as const,
    sourceCustodyClosed: false,
    reasons,
  };
  const contentDigest = createHash("sha256").update(canonicalJson(blocked), "utf8").digest("hex");
  return { ...blocked, contentDigest };
}

/**
 * Builds the custody evaluation exclusively from a device-signed observation
 * plus Cloud-owned Job, PM acceptance, Verification, Evidence and WriterLease
 * readbacks. Caller-supplied proof booleans are never accepted by this seam.
 */
export async function recordGoalGitCustodyObservation(input: {
  prisma: PrismaClient;
  writerLeaseCustody: WriterLeaseCustodyStore;
  envelope: GoalGitCustodyObservationV1Envelope | GoalGitCustodyObservationV2Envelope;
  session: { id: string; organizationId: string; workspaceId: string; deviceId: string; repositoryId: string | null; currentGoalRepoBindingId?: string | null };
  now?: number;
}): Promise<{ custodyId: string; revisionId: string; revision: number; state: string; decisionDigest: string }> {
  const prisma = input.prisma as Db;
  const facts = input.envelope.facts;
  const now = input.now ?? Date.now();
  if (facts.sessionId !== input.session.id || facts.organizationId !== input.session.organizationId || facts.workspaceId !== input.session.workspaceId || facts.deviceId !== input.session.deviceId) {
    reject("GOAL_GIT_CUSTODY_SESSION_BINDING_MISMATCH", "the signed custody observation does not match its active Control Session", 403);
  }
  if (input.session.repositoryId !== facts.repositoryId || input.session.currentGoalRepoBindingId !== facts.repositoryBindingId) {
    reject("GOAL_GIT_CUSTODY_SESSION_BINDING_MISMATCH", "the signed custody observation does not match the session repository authority", 409);
  }

  const job = await prisma.engineeringExecutionJob.findUnique({ where: { id: facts.engineeringExecutionJobId } });
  if (!job || job.organizationId !== facts.organizationId || job.workspaceId !== facts.workspaceId || job.goalId !== facts.goalId
    || job.goalVersionId !== facts.goalVersionId || job.repositoryBindingId !== facts.repositoryBindingId || job.repositoryId !== facts.repositoryId
    || job.targetDeviceId !== facts.deviceId || job.intentId !== facts.intentId || job.executionRunId !== facts.executionRunId
    || job.writerLeaseId !== facts.writerLeaseId || job.status !== "COMPLETED"
    || job.repositoryObservationHead?.toLowerCase() !== facts.head
    || job.repositoryObservationBranch !== facts.branch
    || job.repositoryObservationDigest?.toLowerCase() !== facts.statusDigest) {
    reject("GOAL_GIT_CUSTODY_JOB_BINDING_MISMATCH", "the signed observation does not match one completed authoritative execution Job", 409);
  }
  const terminal = (isRecord(job.terminalResult) ? job.terminalResult : null) as JsonRecord | null;
  const expectedTerminalHead = input.envelope.requestVersion === 2
    ? input.envelope.facts.observation.currentHead
    : input.envelope.facts.baselineCommit;
  if (!terminal || terminal.executionRunId !== facts.executionRunId || terminal.jobId !== job.id || terminal.deviceId !== facts.deviceId
    || terminal.repositoryBindingId !== facts.repositoryBindingId || terminal.terminalProofDigest !== facts.terminalProofDigest
    || !digestText(terminal.changedPathsDigest) || terminal.changedPathsDigest.toLowerCase() !== facts.changedPathsDigest
    || typeof terminal.finalHead !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(terminal.finalHead)
    || terminal.finalHead.toLowerCase() !== expectedTerminalHead) {
    reject("GOAL_GIT_CUSTODY_TERMINAL_BINDING_MISMATCH", "the signed observation does not match the persisted terminal proof", 409);
  }

  const [version, binding, acceptanceRow, escrowAuthority, externalDurableAdmission, expectedTreeAuthority] = await Promise.all([
    prisma.goalVersion.findUnique({ where: { id: job.goalVersionId } }),
    prisma.goalRepoBinding.findUnique({ where: { id: job.repositoryBindingId } }),
    prisma.engineeringExecutionPmAcceptance.findFirst({ where: {
      jobId: job.id,
      organizationId: facts.organizationId,
      workspaceId: facts.workspaceId,
      executionRunId: facts.executionRunId,
      terminalProofDigest: facts.terminalProofDigest,
    } }),
    readAcceptedCandidateEscrowAuthority(prisma, {
      organizationId: facts.organizationId,
      workspaceId: facts.workspaceId,
      jobId: job.id,
      executionRunId: facts.executionRunId,
    }),
    readExternalDurableEscrowAdmission(prisma, {
      organizationId: facts.organizationId,
      workspaceId: facts.workspaceId,
      jobId: job.id,
      executionRunId: facts.executionRunId,
    }),
    readExpectedCommitTreeAuthority(prisma, {
      jobId: job.id,
      executionRunId: facts.executionRunId,
    }),
  ]);
  const acceptance = acceptanceRow as unknown as JsonRecord | null;
  const pmAcceptanceProof = goalGitCustodyPmAcceptanceProof(acceptance?.decision);
  if (!version || version.goalId !== job.goalId || version.organizationId !== facts.organizationId || version.workspaceId !== facts.workspaceId
    || !binding || binding.goalId !== job.goalId || binding.goalVersionId !== job.goalVersionId || binding.repositoryId !== job.repositoryId
    || binding.organizationId !== facts.organizationId || binding.workspaceId !== facts.workspaceId || binding.sessionId !== facts.sessionId) {
    reject("GOAL_GIT_CUSTODY_AUTHORITY_BINDING_MISMATCH", "the persisted GoalVersion or RepoBinding no longer matches the execution identity", 409);
  }
  if (!acceptance
    || acceptance.jobId !== job.id
    || acceptance.organizationId !== facts.organizationId
    || acceptance.workspaceId !== facts.workspaceId
    || acceptance.goalId !== facts.goalId
    || acceptance.goalVersionId !== facts.goalVersionId
    || acceptance.repositoryBindingId !== facts.repositoryBindingId
    || acceptance.repositoryId !== facts.repositoryId
    || acceptance.deviceId !== facts.deviceId
    || acceptance.executionRunId !== facts.executionRunId
    || acceptance.terminalProofDigest !== facts.terminalProofDigest
    || pmAcceptanceProof !== "VALID"
    || acceptance.actorUserId === null || acceptance.reviewedCustodyRevision !== facts.custodyRevision
    || !digestText(acceptance.evidenceDigest) || !digestText(acceptance.requestDigest) || !digestText(acceptance.decisionDigest)
    || acceptance.reviewedCandidateSchemaVersion !== 2 || acceptance.reviewedEscrowDigest !== null
    || !digestText(acceptance.reviewedCandidateContentDigest)
    || !isRecord(terminal) || !digestText(terminal.candidateContentDigest)
    || terminal.candidateContentDigest.toLowerCase() !== acceptance.reviewedCandidateContentDigest.toLowerCase()
    || facts.observation.currentCandidateBytesDigest !== acceptance.reviewedCandidateContentDigest.toLowerCase()
    || acceptance.reviewedBaselineCommit.toLowerCase() !== facts.baselineCommit
    || acceptance.reviewedDiffSha256.toLowerCase() !== facts.diffSha256
    || acceptance.reviewedChangedPathsDigest.toLowerCase() !== facts.changedPathsDigest) {
    reject("GOAL_GIT_CUSTODY_PM_ACCEPTANCE_REQUIRED", "a durable PM V2 acceptance for this exact candidate identity and terminal proof is required", 409);
  }
  let pmAcceptanceEvidence: Uint8Array;
  try {
    pmAcceptanceEvidence = materializeEngineeringExecutionPmAcceptanceV2Evidence(acceptance);
  } catch {
    reject("GOAL_GIT_CUSTODY_PM_ACCEPTANCE_REQUIRED", "the persisted PM V2 decision bytes do not reproduce their authority digest", 409);
  }
  if (createHash("sha256").update(pmAcceptanceEvidence).digest("hex") !== acceptance.decisionDigest.toLowerCase()) {
    reject("GOAL_GIT_CUSTODY_PM_ACCEPTANCE_REQUIRED", "the persisted PM V2 decision digest is invalid", 409);
  }
  if (!escrowAuthority || escrowAuthority.pmAcceptanceId !== acceptance.id
    || escrowAuthority.organizationId !== facts.organizationId || escrowAuthority.workspaceId !== facts.workspaceId
    || escrowAuthority.goalId !== facts.goalId || escrowAuthority.goalVersionId !== facts.goalVersionId
    || escrowAuthority.repositoryBindingId !== facts.repositoryBindingId || escrowAuthority.repositoryId !== facts.repositoryId
    || escrowAuthority.deviceId !== facts.deviceId || escrowAuthority.jobId !== job.id
    || escrowAuthority.executionRunId !== facts.executionRunId || escrowAuthority.terminalProofDigest !== facts.terminalProofDigest
    || escrowAuthority.candidateContentDigest !== acceptance.reviewedCandidateContentDigest.toLowerCase()
    || escrowAuthority.custodyRevision !== facts.custodyRevision
    || escrowAuthority.baselineCommit !== acceptance.reviewedBaselineCommit.toLowerCase()
    || escrowAuthority.acceptedDiffSha256 !== acceptance.reviewedDiffSha256.toLowerCase()
    || escrowAuthority.changedPathsDigest !== acceptance.reviewedChangedPathsDigest.toLowerCase()
    || escrowAuthority.pmAcceptanceDigest !== acceptance.decisionDigest.toLowerCase()
    || escrowAuthority.acceptedEscrowDigest !== facts.escrowDigest
    || escrowAuthority.manifest.escrowDigest !== escrowAuthority.acceptedEscrowDigest
    || escrowAuthority.manifest.candidateContentDigest !== escrowAuthority.candidateContentDigest
    || escrowAuthority.manifest.terminalProofDigest !== escrowAuthority.terminalProofDigest
    || escrowAuthority.manifest.pmAcceptanceDigest !== escrowAuthority.pmAcceptanceDigest
    || escrowAuthority.manifest.reviewEvidenceSetDigest !== escrowAuthority.reviewEvidenceSetDigest
    || escrowAuthority.manifest.verifierEvidenceDigest !== escrowAuthority.verifierEvidenceDigest
    || !sameStrings(escrowAuthority.manifest.changedPaths, facts.observation.changedPaths)
    || escrowAuthority.durableEscrowProven !== false) {
    reject("GOAL_GIT_CUSTODY_ACCEPTED_ESCROW_AUTHORITY_REQUIRED", "the Cloud accepted escrow authority does not bind the exact PM V2 candidate and final manifest identity", 409);
  }
  try {
    verifyAcceptedCandidateEscrowManifestV2(escrowAuthority.manifest);
  } catch {
    reject("GOAL_GIT_CUSTODY_ACCEPTED_ESCROW_AUTHORITY_INVALID", "the Cloud accepted escrow authority manifest is invalid", 409);
  }
  if (facts.observation.escrowManifestDigest !== escrowAuthority.acceptedEscrowDigest) {
    reject("GOAL_GIT_CUSTODY_ACCEPTED_ESCROW_AUTHORITY_MISMATCH", "the signed manifest identity does not match the Cloud accepted escrow authority", 409);
  }

  const verification = await prisma.verification.findUnique({ where: { id: acceptance.verificationId }, include: { claim: true } });
  if (verification?.independent === true) {
    reject("GOAL_GIT_CUSTODY_PM_EVIDENCE_STALE", "persisted independent=true has no Cloud-owned verifier provenance", 409);
  }
  const verificationAt = verification?.evaluatedAt instanceof Date ? verification.evaluatedAt.getTime() : Number.NaN;
  const verifierPass = Boolean(verification && verification.organizationId === facts.organizationId && verification.workspaceId === facts.workspaceId
    && verification.goalId === facts.goalId && verification.epistemicState === "SUPPORTED" && verification.classificationReason === "NONE"
    && verification.independent && verification.complete && verification.fresh && verification.verifierId === acceptance.verifierId
    && verification.verifierVersion === acceptance.verifierVersion && Number.isFinite(verificationAt) && verificationAt <= now
    && now - verificationAt <= MAX_EVIDENCE_AGE_MS && verification.claim?.id === verification.claimId
    && verification.claim?.organizationId === facts.organizationId && verification.claim?.workspaceId === facts.workspaceId
    && verification.claim?.goalId === facts.goalId && verification.claim?.epistemicState === "SUPPORTED"
    && verification.claim?.classificationReason === "NONE" && verification.claim?.applicability === "APPLICABLE");
  const evidenceIds: string[] = Array.isArray(acceptance.evidenceItemIds) && acceptance.evidenceItemIds.every((value: unknown): value is string => typeof value === "string")
    ? acceptance.evidenceItemIds
    : [];
  const evidenceIdsValid = evidenceIds.length > 0 && evidenceIds.length <= 64
    && new Set(evidenceIds).size === evidenceIds.length
    && JSON.stringify(evidenceIds) === JSON.stringify(evidenceIds.slice().sort());
  const evidenceRows = await prisma.evidenceItem.findMany({ where: { id: { in: evidenceIds }, organizationId: facts.organizationId, workspaceId: facts.workspaceId, goalId: facts.goalId } });
  const evidencePass = evidenceIdsValid && evidenceRows.length === evidenceIds.length && evidenceRows.length > 0 && evidenceRows.every((evidence: JsonRecord) => {
    const observedAt = evidence.observedAt instanceof Date ? evidence.observedAt.getTime() : Number.NaN;
    const expiresAt = evidence.freshnessExpiresAt instanceof Date ? evidence.freshnessExpiresAt.getTime() : Number.NaN;
    return evidenceBindsAcceptance(evidence.scope, acceptance, job, facts.terminalProofDigest)
      && digestText(evidence.payloadDigest) && Number.isFinite(observedAt) && observedAt <= now
      && now - observedAt <= MAX_EVIDENCE_AGE_MS
      && Number.isFinite(expiresAt) && expiresAt > now;
  });
  const evidenceDigestPass = evidencePass && acceptanceEvidenceDigest(evidenceRows as JsonRecord[]) === acceptance.evidenceDigest.toLowerCase();
  if (!verifierPass || !evidenceDigestPass) reject("GOAL_GIT_CUSTODY_PM_EVIDENCE_STALE", "the persisted independent verification or accepted evidence is no longer current or fails its PM acceptance digest", 409);

  const scope: WriterLeaseCustodyScope = {
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    repositoryBindingId: facts.repositoryBindingId,
  };
  const [writerReadback, events] = await Promise.all([
    readWriterLeaseCustody(input.writerLeaseCustody, scope, now),
    input.writerLeaseCustody.listEvents(scope),
  ]);
  const issued = events.find(event => event.action === "WRITER_LEASE_ISSUED" && event.lease.leaseId === facts.writerLeaseId && event.lease.executionRunId === facts.executionRunId);
  const terminalRecorded = events.find(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED" && event.lease.leaseId === facts.writerLeaseId && event.lease.executionRunId === facts.executionRunId
    && event.terminal?.terminalProofDigest === facts.terminalProofDigest && event.terminal?.changedPathsDigest === facts.changedPathsDigest);
  const released = events.find(event => event.action === "WRITER_LEASE_RELEASED" && event.lease.leaseId === facts.writerLeaseId && event.lease.executionRunId === facts.executionRunId
    && event.terminal?.terminalProofDigest === facts.terminalProofDigest && event.terminal?.changedPathsDigest === facts.changedPathsDigest);
  const terminalEvent = released ?? terminalRecorded;
  if (!issued || !terminalEvent || !issued.admission?.scopeDigest || issued.lease.expectedHead.toLowerCase() !== acceptance.reviewedBaselineCommit.toLowerCase()) {
    reject("GOAL_GIT_CUSTODY_WRITER_LEDGER_MISMATCH", "the exact admission and immutable terminal facts are not present in Cloud WriterLease custody", 409);
  }
  if (!goalGitCustodyTerminalHeadMatchesObservation({
    terminal,
    facts,
    expectedTreeAuthority,
    writerLease: {
      leaseId: terminalEvent.lease.leaseId,
      epoch: terminalEvent.lease.epoch,
      fencingToken: terminalEvent.lease.fencingToken,
    },
    acceptedAuthorityId: String(escrowAuthority.id),
  })) {
    reject("GOAL_GIT_CUSTODY_TERMINAL_BINDING_MISMATCH", "the observed HEAD does not match the terminal baseline or its exact persisted commit tree", 409);
  }
  const acceptedLease = terminalEvent.lease as unknown as JsonRecord;
  const leaseDigest = computeWriterLeaseDigest(terminalEvent.lease);
  const auditCandidates = await prisma.auditEvent.findMany({
    where: { organizationId: facts.organizationId, resourceType: "WRITER_LEASE", resourceId: facts.repositoryBindingId, action: { in: ["WRITER_LEASE_TERMINAL_RECORDED", "WRITER_LEASE_RELEASED"] } },
    orderBy: { createdAt: "desc" },
    take: 64,
  });
  const writerLeaseAuditEvent = auditCandidates.find((event: JsonRecord) => isRecord(event.metadata)
    && isRecord(event.metadata.lease) && event.metadata.lease.leaseId === facts.writerLeaseId
    && event.metadata.terminal?.terminalProofDigest === facts.terminalProofDigest
    && event.action === terminalEvent.action);
  if (!writerLeaseAuditEvent) reject("GOAL_GIT_CUSTODY_WRITER_AUDIT_MISSING", "the exact WriterLease terminal audit event is unavailable", 409);

  const activeSuccessor = writerReadback.resolutionStatus === "ACTIVE" && writerReadback.lease?.leaseId !== facts.writerLeaseId;
  const pathSubset = facts.observation.changedPaths.every(path => terminalEvent.lease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)));
  const terminalPaths = Array.isArray(terminal.changedPaths) ? terminal.changedPaths.filter((value: unknown): value is string => typeof value === "string") : null;
  const observedDeltaMatches = terminalPaths !== null && sameStrings(terminalPaths, facts.observation.changedPaths)
    && terminal.changedPathsDigest === facts.changedPathsDigest && facts.diffSha256 === acceptance.reviewedDiffSha256.toLowerCase();
  const escrowProofs = deriveGoalGitCustodyEscrowProofs({
    currentCandidateBytesDigest: facts.observation.currentCandidateBytesDigest,
    escrowBytesDigest: facts.observation.escrowBytesDigest,
    escrowManifestDigest: facts.observation.escrowManifestDigest,
    escrowStorageClass: facts.observation.escrowStorageClass,
    acceptedEscrowDigest: externalDurableAdmission?.acceptedEscrowDigest ?? "",
  });
  const candidateBytesMatchEscrow = escrowProofs.currentCandidateBytesMatchEscrow;
  // 0031 remains a non-durable accepted-candidate authority. Only the exact
  // immutable 0032 Cloud admission, joined to the signed observation and the
  // exact active-or-post-integration WriterLease identity, can prove external durability.
  const externalAdmissionMatches = externalDurableAdmissionMatchesCustody({
    admission: externalDurableAdmission,
    facts,
    acceptedAuthority: escrowAuthority as unknown as JsonRecord,
    writerLease: {
      leaseId: terminalEvent.lease.leaseId,
      epoch: terminalEvent.lease.epoch,
      fencingToken: terminalEvent.lease.fencingToken,
    },
  });
  const externalEscrowVerified = deriveGoalGitCustodyExternalDurableAdmissionProof({
    signedObservationProof: escrowProofs.durableEscrowVerified,
    externalAdmissionDurableEscrowProven: externalAdmissionMatches && externalDurableAdmission?.durableEscrowProven === true,
  });
  const expectedTreeAuthorityMatches = expectedCommitTreeAuthorityMatchesFacts(expectedTreeAuthority, facts, {
    leaseId: terminalEvent.lease.leaseId,
    epoch: terminalEvent.lease.epoch,
    fencingToken: terminalEvent.lease.fencingToken,
  }, (escrowAuthority as unknown as JsonRecord).id);
  const commitProofs = deriveGoalGitCustodyCommitProofs(
    facts,
    expectedTreeAuthorityMatches ? expectedTreeAuthority.expectedCommitTreeOid : null,
  );
  if ((facts.observation.currentHead !== terminal.finalHead.toLowerCase()
      || facts.observation.committedSha !== null) && !commitProofs.exactCandidateCommit) {
    reject("GOAL_GIT_CUSTODY_TERMINAL_BINDING_MISMATCH", "the observed HEAD does not match the terminal baseline or the exact accepted candidate commit", 409);
  }
  const matchingCommitObserved = commitProofs.matchingCommitObserved;
  const remoteFresh = facts.observation.remoteObservedAt !== null
    && Date.parse(facts.observation.remoteObservedAt) <= now
    && now - Date.parse(facts.observation.remoteObservedAt) <= MAX_REMOTE_READBACK_AGE_MS
    && facts.observation.remoteHead !== null;
  const remoteContainsCommit = matchingCommitObserved && remoteFresh && remoteContainsGoalGitCustodyCommit(facts.observation);
  const remoteContainment = remoteContainsCommit && facts.observation.remoteContainment === "PROVEN";
  const integrationContainment = commitProofs.exactCandidateCommit && remoteContainment
    && facts.observation.integrationContainment === "PROVEN";
  const identity = {
    repositoryBindingId: facts.repositoryBindingId,
    goalId: facts.goalId,
    goalVersionId: facts.goalVersionId,
    custodyRevision: facts.custodyRevision,
    writerLease: { leaseId: facts.writerLeaseId, epoch: terminalEvent.lease.epoch, fencingToken: terminalEvent.lease.fencingToken, leaseDigest },
    acceptedCandidate: {
      baselineCommit: acceptance.reviewedBaselineCommit.toLowerCase(),
      escrowDigest: escrowAuthority.acceptedEscrowDigest,
      diffSha256: acceptance.reviewedDiffSha256.toLowerCase(),
      changedPathsDigest: acceptance.reviewedChangedPathsDigest.toLowerCase(),
    },
  };
  const explicitPushAuthority = input.envelope.requestVersion === 2 && integrationContainment && remoteFresh
    && typeof binding.canonicalRemoteIdentity === "string" && typeof binding.branch === "string"
    && await hasGoalGitCustodyIssuedPushAuthority({
      prisma: input.prisma, facts, acceptedIdentity: identity,
      registeredRemoteIdentity: binding.canonicalRemoteIdentity, registeredDefaultBranch: binding.branch,
    });
  const writerAuthority = currentWriterAuthority({
    acceptedLease,
    custody: writerReadback,
    events: events as unknown as readonly JsonRecord[],
    terminalProofDigest: facts.terminalProofDigest,
    integrationObservedAt: remoteContainsCommit ? facts.observation.remoteObservedAt : null,
  });
  const proofs = {
    pmAcceptance: pmAcceptanceProof,
    verifier: "PASS" as const,
    durableEscrowVerified: externalEscrowVerified,
    currentCandidateBytesMatchEscrow: candidateBytesMatchEscrow,
    observedGoalOwnedDeltaMatches: observedDeltaMatches,
    outOfScopeBytes: !pathSubset,
    overlappingWriter: activeSuccessor,
    canonicalAncestryAdmissible: facts.observation.canonicalAncestors.includes(facts.baselineCommit)
      || facts.observation.canonicalHead === facts.baselineCommit,
    matchingCommitObserved,
    commitTreeMatchesAcceptedRevision: commitProofs.commitTreeMatchesAcceptedRevision,
    expectedParentMatches: commitProofs.expectedParentMatches,
    extraLocalCommits: facts.observation.uniqueCommits.length > 1,
    freshRemoteReadback: remoteFresh,
    remoteContainsMatchingCommit: remoteContainsCommit,
    forcePushRequired: facts.observation.remoteHead !== null && facts.observation.remoteHead !== facts.baselineCommit
      && !facts.observation.canonicalAncestors.includes(facts.observation.remoteHead),
    explicitPushAuthority,
    canonicalLineageAdvanced: goalGitCustodyCanonicalLineageAdvanced({
      facts, commitProofs, expectedTreeAuthorityMatches, integrationContainmentProven: integrationContainment,
    }),
    remoteLineageAdvanced: facts.observation.remoteHead !== null && facts.observation.remoteHead !== facts.baselineCommit,
    integrationContainmentProven: integrationContainment,
    remoteContainmentProven: remoteContainment,
    ambiguousUniqueSourceBytes: !candidateBytesMatchEscrow || facts.observation.uniqueCommits.length > 1,
    // V1 has no bounded successor-anchor readback here. Treat an unknown
    // child reference as present so this observation can never infer retirement.
    childGoalReferencesCustody: true,
    durableEscrowOutsideDisposableWorkspace: externalEscrowVerified,
    retirementObserved: facts.observation.retirementObservedAt !== null && facts.observation.retirementReferenceDigest !== null,
  };
  const v2Envelope = input.envelope.requestVersion === 2 ? input.envelope : null;
  const lifecycleReconciliation = v2Envelope
    ? deriveGoalGitCustodyLifecycleV2({
      envelope: v2Envelope,
      acceptedIdentity: identity,
      writerAuthority,
      now,
    })
    : undefined;
  const evaluation: GoalGitCustodyEvaluationInput = {
    mode: "SOURCE_CHANGE",
    acceptedIdentity: identity,
    currentAuthorityReadback: {
      repositoryBindingId: facts.repositoryBindingId,
      goalId: facts.goalId,
      goalVersionId: facts.goalVersionId,
      custodyRevision: facts.custodyRevision,
      acceptedCandidate: identity.acceptedCandidate,
    },
    currentWriterAuthority: writerAuthority,
    observation: {
      branchRef: facts.observation.branchRef,
      worktreeRealpath: null,
      worktreeStatusDigest: facts.observation.worktreeStatusDigest,
      worktreeState: facts.observation.worktreeState,
      indexState: facts.observation.indexState,
      currentHead: facts.observation.currentHead,
      canonicalHead: facts.observation.canonicalHead,
      remoteHead: facts.observation.remoteHead,
      committedSha: facts.observation.committedSha,
      containment: integrationContainment ? "PROVEN" : facts.observation.integrationContainment === "NOT_PROVEN" ? "NOT_PROVEN" : "UNKNOWN",
      uniqueCommits: facts.observation.uniqueCommits,
      untrackedState: facts.observation.worktreeState === "UNKNOWN" ? "UNKNOWN" : facts.observation.worktreeState === "CLEAN" && facts.observation.indexState === "EMPTY" ? "NONE" : "PRESENT",
    },
    proofs,
    ...(lifecycleReconciliation ? { lifecycleReconciliation } : {}),
    deviceAttestation: input.envelope,
  };
  const decision = evaluateGoalGitCustody(evaluation);
  if (decision.state === "COMMIT_ELIGIBLE"
    && facts.observation.committedSha === null
    && facts.observation.commitTree === null
    && facts.observation.expectedParent === null) {
    await persistExpectedCommitTreeAuthority(input.prisma, {
      facts,
      acceptedAuthority: escrowAuthority as unknown as JsonRecord,
      writerLease: {
        leaseId: terminalEvent.lease.leaseId,
        epoch: terminalEvent.lease.epoch,
        fencingToken: terminalEvent.lease.fencingToken,
      },
      eligibilityDecisionDigest: jsonDigest(decision),
      requestDigest: createHash("sha256").update(v2Envelope
        ? canonicalGoalGitCustodyObservationV2Bytes(v2Envelope.facts)
        : canonicalGoalGitCustodyObservationV1Bytes(facts)).digest("hex"),
      observedAt: new Date(now),
    });
  }
  const readback = await recordGoalGitCustodyRevision(input.prisma, {
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    idempotencyKey: facts.requestId,
    evaluation,
    writerLeaseAuditEventId: writerLeaseAuditEvent.id,
  });
  return { custodyId: readback.custodyId, revisionId: readback.revisionId, revision: readback.revision, state: decision.state, decisionDigest: readback.currentDecisionDigest };
}
