import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import type { CandidateVerifierPostWriteGoalCoverageReadbackV1 } from "./candidateIntegrityEvidenceV1.js";
import type { GoalDagLaneModeV1, GoalDagLaneStatusV1, EvidenceReuseEliminationProof } from "./goalContinuationDagCompilerV1.js";

export interface GoalContinuationDagReevaluationLaneV1 {
  readonly laneId: string;
  readonly mode: GoalDagLaneModeV1;
  readonly status: GoalDagLaneStatusV1;
  readonly dependencies: readonly string[];
  readonly semanticStrategyIdV1?: string;
}

/** Sanitized, observation-only result of compiling a post-write Goal graph.
 * It intentionally omits executable scope, capabilities, and request material. */
export interface CandidateVerifierGoalDagReevaluationReadbackV1 {
  readonly schemaVersion: 1;
  readonly state: "COMPILED" | "NOT_PROVEN";
  readonly executionAuthority: "NONE";
  readonly scope: CandidateVerifierPostWriteGoalCoverageReadbackV1["scope"];
  readonly goalVersionDigest: string;
  readonly semanticRevision: number | null;
  readonly readbackAt: string;
  readonly sourceGraphDigest: string | null;
  /** Earliest expiry among exact terminal Candidate Integrity evidence reused by this projection. */
  readonly evidenceFreshUntil: string | null;
  readonly sourceSnapshotDigest: string | null;
  readonly disposition: "VERIFICATION_REQUIRED" | "FURTHER_REVIEW_REQUIRED" | "ACCEPTANCE_PENDING" | "NOT_PROVEN";
  readonly lanes: readonly GoalContinuationDagReevaluationLaneV1[];
  readonly laneBlockers: Readonly<Record<string, readonly string[]>>;
  readonly blockers: readonly string[];
  readonly evidenceReuseEliminations: readonly EvidenceReuseEliminationProof[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/iu.test(value);
}

function boundedString(value: unknown, max = 256): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max
    && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).length === allowed.length && Object.keys(value).every(key => allowed.includes(key));
}

export function parseCandidateVerifierGoalDagReevaluationReadbackV1(value: unknown): CandidateVerifierGoalDagReevaluationReadbackV1 {
  if (!isRecord(value) || !exactKeys(value, [
    "schemaVersion", "state", "executionAuthority", "scope", "goalVersionDigest", "semanticRevision",
    "readbackAt", "sourceGraphDigest", "evidenceFreshUntil", "sourceSnapshotDigest", "disposition", "lanes", "laneBlockers", "blockers", "evidenceReuseEliminations",
  ])) throw new Error("invalid post-write Goal DAG readback fields");
  if (value.schemaVersion !== 1 || (value.state !== "COMPILED" && value.state !== "NOT_PROVEN") || value.executionAuthority !== "NONE") {
    throw new Error("invalid post-write Goal DAG readback state");
  }
  const scope = value.scope;
  if (!isRecord(scope) || !exactKeys(scope, [
    "organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId",
    "repositoryId", "repositoryBindingId", "authorityRevision", "jobId", "executionRunId", "writerLeaseId",
    "writerEpoch", "writerFencingToken", "terminalProofDigest", "candidateContentDigest",
  ])) throw new Error("invalid post-write Goal DAG scope");
  const uuidFields = ["organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId"] as const;
  for (const key of uuidFields) {
    if (!boundedString(scope[key]) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(scope[key] as string)) throw new Error(`invalid post-write Goal DAG ${key}`);
  }
  if (!Number.isSafeInteger(scope.authorityRevision) || Number(scope.authorityRevision) < 1
    || !Number.isSafeInteger(scope.writerEpoch) || Number(scope.writerEpoch) < 1
    || !Number.isSafeInteger(scope.writerFencingToken) || Number(scope.writerFencingToken) < 1
    || !boundedString(scope.writerLeaseId) || !sha256(scope.terminalProofDigest) || !sha256(scope.candidateContentDigest)) {
    throw new Error("invalid post-write Goal DAG terminal scope");
  }
  if (!sha256(value.goalVersionDigest) || typeof value.readbackAt !== "string"
    || !Number.isFinite(Date.parse(value.readbackAt)) || new Date(value.readbackAt).toISOString() !== value.readbackAt) {
    throw new Error("invalid post-write Goal DAG version or timestamp");
  }
  if (value.state === "NOT_PROVEN") {
    if (value.semanticRevision !== null || value.sourceGraphDigest !== null || value.evidenceFreshUntil !== null || value.sourceSnapshotDigest !== null || value.disposition !== "NOT_PROVEN"
      || !Array.isArray(value.lanes) || value.lanes.length !== 0
      || !isRecord(value.laneBlockers) || Object.keys(value.laneBlockers).length !== 0
      || !Array.isArray(value.blockers) || !Array.isArray(value.evidenceReuseEliminations) || value.evidenceReuseEliminations.length !== 0) {
      throw new Error("invalid NOT_PROVEN Goal DAG projection");
    }
    return value as unknown as CandidateVerifierGoalDagReevaluationReadbackV1;
  }
  if (!Number.isSafeInteger(value.semanticRevision) || Number(value.semanticRevision) < 0
    || !sha256(value.sourceGraphDigest)
    || (value.evidenceFreshUntil !== null && (typeof value.evidenceFreshUntil !== "string"
      || !Number.isFinite(Date.parse(value.evidenceFreshUntil)) || new Date(value.evidenceFreshUntil).toISOString() !== value.evidenceFreshUntil
      || Date.parse(value.evidenceFreshUntil) <= Date.parse(value.readbackAt)))
    || !sha256(value.sourceSnapshotDigest)
    || !["VERIFICATION_REQUIRED", "FURTHER_REVIEW_REQUIRED", "ACCEPTANCE_PENDING"].includes(String(value.disposition))
    || !Array.isArray(value.lanes) || value.lanes.length > 1_024
    || !Array.isArray(value.blockers) || value.blockers.length > 1_024
    || !Array.isArray(value.evidenceReuseEliminations) || value.evidenceReuseEliminations.length > 512
    || !isRecord(value.laneBlockers) || Object.keys(value.laneBlockers).length > 1_024) {
    throw new Error("invalid compiled Goal DAG projection");
  }
  const laneIds = new Set<string>();
  for (const lane of value.lanes) {
    if (!isRecord(lane) || !exactKeys(lane, ["laneId", "mode", "status", "dependencies", ...(Object.hasOwn(lane, "semanticStrategyIdV1") ? ["semanticStrategyIdV1"] : [])])
      || !boundedString(lane.laneId) || laneIds.has(lane.laneId)
      || !["READONLY", "WRITER", "VERIFIER"].includes(String(lane.mode))
      || !["READY", "RUNNING", "PASS", "FAIL", "BLOCKED", "WAITING"].includes(String(lane.status))
      || lane.status === "READY" || lane.status === "RUNNING"
      || (lane.mode === "WRITER" && (lane.laneId !== "writer:goal" || lane.status !== "PASS"))
      || (lane.mode === "READONLY" && lane.status !== "PASS")
      || (lane.mode === "VERIFIER" && lane.status !== "BLOCKED")
      || !Array.isArray(lane.dependencies) || lane.dependencies.length > 1_024
      || new Set(lane.dependencies).size !== lane.dependencies.length
      || lane.dependencies.some(dependency => dependency === lane.laneId)
      || lane.dependencies.some(dependency => !boundedString(dependency))
      || (lane.semanticStrategyIdV1 !== undefined && !boundedString(lane.semanticStrategyIdV1, 256))) {
      throw new Error("invalid read-only Goal DAG lane");
    }
    laneIds.add(lane.laneId as string);
  }
  for (const [laneId, blockers] of Object.entries(value.laneBlockers)) {
    if (!laneIds.has(laneId) || !Array.isArray(blockers) || blockers.length > 32 || blockers.some(item => !boundedString(item))) {
      throw new Error("invalid Goal DAG lane blockers");
    }
  }
  const writers = value.lanes.filter(lane => (lane as Record<string, unknown>).mode === "WRITER");
  if (writers.length !== 1 || !value.lanes.some(lane => (lane as Record<string, unknown>).laneId === "writer:goal")) {
    throw new Error("post-write DAG must contain exactly one observed terminal Writer");
  }
  for (const lane of value.lanes) {
    const dependencies = (lane as Record<string, unknown>).dependencies as string[];
    if (dependencies.some(dependency => !laneIds.has(dependency))) throw new Error("post-write DAG dependency is missing");
    const laneId = (lane as Record<string, unknown>).laneId as string;
    const mode = (lane as Record<string, unknown>).mode;
    const status = (lane as Record<string, unknown>).status;
    const laneBlockers = value.laneBlockers[laneId];
    if (mode === "READONLY" && dependencies.length !== 0) throw new Error("post-write READONLY lane must be a graph source");
    if (mode === "VERIFIER" && (dependencies.length !== 1 || dependencies[0] !== "writer:goal")) {
      throw new Error("post-write Verifier must depend on the completed terminal Writer");
    }
    if (status === "BLOCKED" && (!Array.isArray(laneBlockers) || laneBlockers.length === 0)) throw new Error("blocked DAG lane requires a reason");
    if (status !== "BLOCKED" && laneBlockers !== undefined) throw new Error("non-blocked DAG lane cannot have blockers");
  }
  const readonlyLaneIds = value.lanes.filter(lane => (lane as Record<string, unknown>).mode === "READONLY")
    .map(lane => (lane as Record<string, unknown>).laneId as string).sort();
  const writerLane = value.lanes.find(lane => (lane as Record<string, unknown>).laneId === "writer:goal") as Record<string, unknown>;
  const writerDependencies = [...(writerLane.dependencies as string[])].sort();
  if (canonicalJson(readonlyLaneIds) !== canonicalJson(writerDependencies)) throw new Error("terminal Writer must depend on every fresh READONLY lane");
  const dependenciesByLane = new Map(value.lanes.map(raw => {
    const lane = raw as Record<string, unknown>;
    return [lane.laneId as string, lane.dependencies as string[]] as const;
  }));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (laneId: string): void => {
    if (visited.has(laneId)) return;
    if (visiting.has(laneId)) throw new Error("post-write DAG dependency cycle");
    visiting.add(laneId);
    for (const dependency of dependenciesByLane.get(laneId) ?? []) visit(dependency);
    visiting.delete(laneId);
    visited.add(laneId);
  };
  for (const laneId of laneIds) visit(laneId);
  if (value.disposition === "VERIFICATION_REQUIRED"
    && !value.lanes.some(lane => (lane as Record<string, unknown>).mode === "VERIFIER")) throw new Error("verification disposition has no verifier lane");
  if (value.disposition === "ACCEPTANCE_PENDING"
    && value.lanes.some(lane => (lane as Record<string, unknown>).mode === "VERIFIER")) throw new Error("acceptance pending cannot hide a verifier lane");
  if (value.blockers.some(item => !boundedString(item))) throw new Error("invalid Goal DAG blockers");
  const expectedDigest = value.sourceSnapshotDigest;
  const digestInput = {
    scope,
    goalVersionDigest: value.goalVersionDigest,
    semanticRevision: value.semanticRevision,
    readbackAt: value.readbackAt,
    sourceGraphDigest: value.sourceGraphDigest,
    evidenceFreshUntil: value.evidenceFreshUntil,
    disposition: value.disposition,
    lanes: value.lanes,
    laneBlockers: value.laneBlockers,
    blockers: value.blockers,
    evidenceReuseEliminations: value.evidenceReuseEliminations,
  };
  const calculatedDigest = createHash("sha256").update(canonicalJson(digestInput), "utf8").digest("hex");
  if (calculatedDigest !== expectedDigest) throw new Error("post-write Goal DAG source digest mismatch");
  return value as unknown as CandidateVerifierGoalDagReevaluationReadbackV1;
}
