import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import { goalContinuationSuccessorPlanDigestV1 } from "./goalContinuationSuccessorV1.js";

const DIGEST = /^[a-f0-9]{64}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const TIMESTAMP = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/u;
const CAPABILITIES = new Set(["LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD", "AUTO_REPAIR", "INDEPENDENT_VERIFIER", "GIT_LIFECYCLE", "CLOUD_SYNC", "PLUGIN_SYNC", "MULTI_AGENT", "EXTERNAL_MCP_CONNECTORS"]);

export interface GoalContinuationOrphanAuthorizationV2 {
  contractVersion: 2;
  mode: "DISABLED" | "SAME_GOAL_ORPHAN_DISPOSITION";
  expiresAt: string | null;
  maxSuccessorJobs: number | null;
  allowedCapabilities: readonly string[];
}

export interface OrphanGoalContinuationPlanLaneV2 {
  laneId: string;
  mode: "READONLY" | "WRITER";
  strategyId: string | null;
  dependencies: readonly string[];
  scope: readonly string[];
  requiredCapabilities: readonly string[];
  materialGate: false;
}

export interface OrphanGoalContinuationLineageV2 {
  contractVersion: 2;
  source: "CLOUD_AUTHORIZED_ORPHAN_SAME_GOAL_CONTINUATION";
  rootIntentId: string;
  rootIntentRevisionId: string;
  rootIntentPayloadDigest: string;
  predecessorJobId: string;
  predecessorRunId: string;
  predecessorLeaseId: string;
  predecessorBindingId: string;
  sourceWriterEpoch: number;
  sourceWriterFencingToken: number;
  sourceCurrentEpoch: number;
  sourceCurrentFencingToken: number;
  dispositionId: string;
  dispositionDigest: string;
  fenceRecoveryId: string;
  fenceEventDigest: string;
  goalId: string;
  /** Historical source GoalVersion FK and numeric revision; schema version is intentionally separate. */
  sourceGoalVersionId: string;
  sourceGoalVersion: number;
  sourceContractSchemaVersion: number;
  sourceGoalVersionDigest: string;
  /** Current successor GoalVersion FK, numeric revision, and contract schema version. */
  goalVersionId: string;
  goalVersion: number;
  contractSchemaVersion: number;
  goalVersionDigest: string;
  repositoryId: string;
  successorBindingId: string;
  authorityRevision: number;
  executionScopeApprovalId: string;
  scopeDigest: string;
  authorizationDigest: string;
  sourceGraphDigest: string;
  dispatchPlanDigest: string;
  dispatchPlan: readonly OrphanGoalContinuationPlanLaneV2[];
  successorIdentityDigest: string;
  dispatchDigest: string;
  successorIntentId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  if (Object.keys(value).length !== keys.length || Object.keys(value).some(key => !allowed.has(key)) || keys.some(key => !Object.hasOwn(value, key))) throw new Error(`${name} has missing or unknown fields`);
}
function id(value: unknown, name: string): string { if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`${name} is invalid`); return value; }
function digest(value: unknown, name: string): string { if (typeof value !== "string" || !DIGEST.test(value)) throw new Error(`${name} is invalid`); return value; }
function sha256(value: unknown): string { return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex"); }
function canonicalPath(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value !== value.normalize("NFC") || value.startsWith("/")
    || value.includes("\\") || /[\u0000-\u001f\u007f]/u.test(value) || /^[A-Za-z]:/u.test(value)
    || value.split("/").some(segment => segment.length === 0 || segment === "." || segment === "..")) throw new Error(`${name} is not a canonical repository-relative path`);
  return value;
}
function sortedIds(value: unknown, name: string, allowed?: ReadonlySet<string>): string[] {
  if (!Array.isArray(value) || value.length > 64) throw new Error(`${name} must be a bounded array`);
  const values = value.map((entry, index) => {
    if (typeof entry !== "string" || !IDENTIFIER.test(entry) || (allowed && !allowed.has(entry))) throw new Error(`${name}[${index}] is invalid`);
    return entry;
  });
  if (new Set(values).size !== values.length) throw new Error(`${name} contains duplicates`);
  return values.sort();
}

export function disabledGoalContinuationOrphanAuthorizationV2(): GoalContinuationOrphanAuthorizationV2 {
  return Object.freeze({ contractVersion: 2, mode: "DISABLED", expiresAt: null, maxSuccessorJobs: null, allowedCapabilities: Object.freeze([]) });
}

export function parseGoalContinuationOrphanAuthorizationV2(value: unknown): GoalContinuationOrphanAuthorizationV2 {
  if (!isRecord(value)) throw new Error("orphanContinuationV2 must be an object");
  exactKeys(value, ["contractVersion", "mode", "expiresAt", "maxSuccessorJobs", "allowedCapabilities"], "orphanContinuationV2");
  if (value.contractVersion !== 2) throw new Error("orphanContinuationV2 version is unsupported");
  if (value.mode === "DISABLED") {
    if (value.expiresAt !== null || value.maxSuccessorJobs !== null || !Array.isArray(value.allowedCapabilities) || value.allowedCapabilities.length !== 0) throw new Error("disabled orphan continuation cannot carry authority");
    return disabledGoalContinuationOrphanAuthorizationV2();
  }
  if (value.mode !== "SAME_GOAL_ORPHAN_DISPOSITION" || typeof value.expiresAt !== "string"
    || !TIMESTAMP.test(value.expiresAt) || !Number.isFinite(Date.parse(value.expiresAt))
    || !Number.isSafeInteger(value.maxSuccessorJobs) || (value.maxSuccessorJobs as number) < 1 || (value.maxSuccessorJobs as number) > 10_000) {
    throw new Error("orphanContinuationV2 authorization fields are invalid");
  }
  return Object.freeze({ contractVersion: 2, mode: "SAME_GOAL_ORPHAN_DISPOSITION",
    expiresAt: new Date(Date.parse(value.expiresAt)).toISOString(), maxSuccessorJobs: value.maxSuccessorJobs as number,
    allowedCapabilities: Object.freeze(sortedIds(value.allowedCapabilities, "orphanContinuationV2.allowedCapabilities", CAPABILITIES)) });
}

export function readGoalContinuationOrphanAuthorizationFromGoalContractV2(value: unknown, schemaVersion: number): GoalContinuationOrphanAuthorizationV2 {
  if (schemaVersion !== 2 || !isRecord(value) || !isRecord(value.verificationPolicy)
    || !Object.hasOwn(value.verificationPolicy, "orphanContinuationV2")) return disabledGoalContinuationOrphanAuthorizationV2();
  return parseGoalContinuationOrphanAuthorizationV2(value.verificationPolicy.orphanContinuationV2);
}

export function readGoalContinuationOrphanAuthorizationFromScopeV2(value: unknown): GoalContinuationOrphanAuthorizationV2 {
  if (!isRecord(value) || !Object.hasOwn(value, "orphanContinuationV2")) return disabledGoalContinuationOrphanAuthorizationV2();
  return parseGoalContinuationOrphanAuthorizationV2(value.orphanContinuationV2);
}

export function goalContinuationOrphanAuthorizationDigestV2(value: unknown): string {
  return sha256(parseGoalContinuationOrphanAuthorizationV2(value));
}

export type GoalContinuationOrphanAuthorizationDecisionV2 =
  | { state: "AUTHORIZED" }
  | { state: "BLOCKED"; reason: "NOT_AUTHORIZED" | "EXPIRED" | "SUCCESSOR_LIMIT_REACHED" | "CAPABILITY_EXPANSION" | "SCOPE_EXPANSION" | "MATERIAL_GATE_REQUIRED" | "ORPHAN_DISPOSITION_NOT_APPLIED" };

export function evaluateGoalContinuationOrphanAuthorizationV2(input: {
  authorization: unknown; now: Date; existingSuccessorJobs: number; approvedRelativePaths: readonly string[];
  requestedRelativePaths: readonly string[]; requiredCapabilities: readonly string[]; materialGate: boolean;
  orphanDispositionApplied: boolean;
}): GoalContinuationOrphanAuthorizationDecisionV2 {
  let authorization: GoalContinuationOrphanAuthorizationV2;
  try { authorization = parseGoalContinuationOrphanAuthorizationV2(input.authorization); }
  catch { return { state: "BLOCKED", reason: "NOT_AUTHORIZED" }; }
  if (authorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION" || authorization.expiresAt === null || authorization.maxSuccessorJobs === null) return { state: "BLOCKED", reason: "NOT_AUTHORIZED" };
  if (!Number.isFinite(input.now.getTime()) || Date.parse(authorization.expiresAt) <= input.now.getTime()) return { state: "BLOCKED", reason: "EXPIRED" };
  if (!input.orphanDispositionApplied) return { state: "BLOCKED", reason: "ORPHAN_DISPOSITION_NOT_APPLIED" };
  if (!Number.isSafeInteger(input.existingSuccessorJobs) || input.existingSuccessorJobs < 0) return { state: "BLOCKED", reason: "NOT_AUTHORIZED" };
  if (input.existingSuccessorJobs >= authorization.maxSuccessorJobs) return { state: "BLOCKED", reason: "SUCCESSOR_LIMIT_REACHED" };
  if (input.materialGate) return { state: "BLOCKED", reason: "MATERIAL_GATE_REQUIRED" };
  if (input.requiredCapabilities.length === 0 || input.requiredCapabilities.some(value => !authorization.allowedCapabilities.includes(value))) return { state: "BLOCKED", reason: "CAPABILITY_EXPANSION" };
  try {
    const approved = input.approvedRelativePaths.map(path => canonicalPath(path, "approved path"));
    const requested = input.requestedRelativePaths.map(path => canonicalPath(path, "requested path"));
    if (!approved.length || !requested.length || requested.some(path => !approved.some(scope => path === scope || path.startsWith(`${scope}/`)))) return { state: "BLOCKED", reason: "SCOPE_EXPANSION" };
  } catch { return { state: "BLOCKED", reason: "SCOPE_EXPANSION" }; }
  return { state: "AUTHORIZED" };
}

const PLAN_KEYS = ["laneId", "mode", "strategyId", "dependencies", "scope", "requiredCapabilities", "materialGate"] as const;
const LINEAGE_KEYS = ["contractVersion", "source", "rootIntentId", "rootIntentRevisionId", "rootIntentPayloadDigest", "predecessorJobId", "predecessorRunId", "predecessorLeaseId", "predecessorBindingId", "sourceWriterEpoch", "sourceWriterFencingToken", "sourceCurrentEpoch", "sourceCurrentFencingToken", "dispositionId", "dispositionDigest", "fenceRecoveryId", "fenceEventDigest", "goalId", "sourceGoalVersionId", "sourceGoalVersion", "sourceContractSchemaVersion", "sourceGoalVersionDigest", "goalVersionId", "goalVersion", "contractSchemaVersion", "goalVersionDigest", "repositoryId", "successorBindingId", "authorityRevision", "executionScopeApprovalId", "scopeDigest", "authorizationDigest", "sourceGraphDigest", "dispatchPlanDigest", "dispatchPlan", "successorIdentityDigest", "dispatchDigest", "successorIntentId"] as const;

function parsePlan(value: unknown): OrphanGoalContinuationPlanLaneV2[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) throw new Error("orphan dispatch plan is invalid");
  const lanes = value.map((item, index) => {
    if (!isRecord(item)) throw new Error(`dispatchPlan[${index}] is invalid`);
    exactKeys(item, PLAN_KEYS, `dispatchPlan[${index}]`);
    if (item.mode !== "READONLY" && item.mode !== "WRITER") throw new Error("orphan dispatch supports only existing READONLY/WRITER lanes");
    if (item.materialGate !== false) throw new Error("orphan continuation cannot cross a material gate");
    if (item.strategyId !== null) id(item.strategyId, "strategyId");
    const dependencies = sortedIds(item.dependencies, "dependencies");
    const scope = Array.isArray(item.scope) ? item.scope.map((path, pathIndex) => canonicalPath(path, `scope[${pathIndex}]`)).sort() : [];
    if (!scope.length) throw new Error("orphan dispatch lane has empty scope");
    const requiredCapabilities = sortedIds(item.requiredCapabilities, "requiredCapabilities", CAPABILITIES);
    return Object.freeze({ laneId: id(item.laneId, "laneId"), mode: item.mode as "READONLY" | "WRITER",
      strategyId: item.strategyId as string | null, dependencies: Object.freeze(dependencies), scope: Object.freeze(scope),
      requiredCapabilities: Object.freeze(requiredCapabilities), materialGate: false as const });
  });
  if (new Set(lanes.map(lane => lane.laneId)).size !== lanes.length) throw new Error("orphan dispatch has duplicate lane IDs");
  return lanes;
}

export function parseOrphanGoalContinuationLineageV2(value: unknown): OrphanGoalContinuationLineageV2 {
  if (!isRecord(value)) throw new Error("orphan successor lineage must be an object");
  exactKeys(value, LINEAGE_KEYS, "orphan successor lineage");
  if (value.contractVersion !== 2 || value.source !== "CLOUD_AUTHORIZED_ORPHAN_SAME_GOAL_CONTINUATION") throw new Error("orphan successor lineage version is unsupported");
  if (!Number.isSafeInteger(value.authorityRevision) || (value.authorityRevision as number) < 1) throw new Error("authorityRevision is invalid");
  for (const [name, counter] of [["sourceWriterEpoch", value.sourceWriterEpoch], ["sourceWriterFencingToken", value.sourceWriterFencingToken],
    ["sourceCurrentEpoch", value.sourceCurrentEpoch], ["sourceCurrentFencingToken", value.sourceCurrentFencingToken]] as const) {
    if (!Number.isSafeInteger(counter) || (counter as number) < 1) throw new Error(`${name} is invalid`);
  }
  if ((value.sourceCurrentEpoch as number) <= (value.sourceWriterEpoch as number)
    || (value.sourceCurrentFencingToken as number) <= (value.sourceWriterFencingToken as number)) throw new Error("source fence counters must advance");
  if (!Number.isSafeInteger(value.sourceGoalVersion) || (value.sourceGoalVersion as number) < 1
    || !Number.isSafeInteger(value.sourceContractSchemaVersion) || (value.sourceContractSchemaVersion as number) < 1
    || !Number.isSafeInteger(value.goalVersion) || (value.goalVersion as number) < 1
    || !Number.isSafeInteger(value.contractSchemaVersion) || (value.contractSchemaVersion as number) < 1) throw new Error("GoalVersion numeric revision or contract schema version is invalid");
  const dispatchPlan = parsePlan(value.dispatchPlan);
  const fields = {
    rootIntentId: id(value.rootIntentId, "rootIntentId"), rootIntentRevisionId: id(value.rootIntentRevisionId, "rootIntentRevisionId"), rootIntentPayloadDigest: digest(value.rootIntentPayloadDigest, "rootIntentPayloadDigest"),
    predecessorJobId: id(value.predecessorJobId, "predecessorJobId"), predecessorRunId: id(value.predecessorRunId, "predecessorRunId"), predecessorLeaseId: id(value.predecessorLeaseId, "predecessorLeaseId"), predecessorBindingId: id(value.predecessorBindingId, "predecessorBindingId"),
    sourceWriterEpoch: value.sourceWriterEpoch as number, sourceWriterFencingToken: value.sourceWriterFencingToken as number,
    sourceCurrentEpoch: value.sourceCurrentEpoch as number, sourceCurrentFencingToken: value.sourceCurrentFencingToken as number,
    dispositionId: id(value.dispositionId, "dispositionId"), dispositionDigest: digest(value.dispositionDigest, "dispositionDigest"), fenceRecoveryId: id(value.fenceRecoveryId, "fenceRecoveryId"), fenceEventDigest: digest(value.fenceEventDigest, "fenceEventDigest"),
    goalId: id(value.goalId, "goalId"), sourceGoalVersionId: id(value.sourceGoalVersionId, "sourceGoalVersionId"),
    sourceGoalVersion: value.sourceGoalVersion as number, sourceContractSchemaVersion: value.sourceContractSchemaVersion as number,
    sourceGoalVersionDigest: digest(value.sourceGoalVersionDigest, "sourceGoalVersionDigest"),
    goalVersionId: id(value.goalVersionId, "goalVersionId"), goalVersion: value.goalVersion as number,
    contractSchemaVersion: value.contractSchemaVersion as number, goalVersionDigest: digest(value.goalVersionDigest, "goalVersionDigest"), repositoryId: id(value.repositoryId, "repositoryId"), successorBindingId: id(value.successorBindingId, "successorBindingId"),
    authorityRevision: value.authorityRevision as number, executionScopeApprovalId: id(value.executionScopeApprovalId, "executionScopeApprovalId"), scopeDigest: digest(value.scopeDigest, "scopeDigest"),
    authorizationDigest: digest(value.authorizationDigest, "authorizationDigest"), sourceGraphDigest: digest(value.sourceGraphDigest, "sourceGraphDigest"),
    dispatchPlanDigest: digest(value.dispatchPlanDigest, "dispatchPlanDigest"),
  };
  if (goalContinuationSuccessorPlanDigestV1(dispatchPlan) !== fields.dispatchPlanDigest) throw new Error("orphan dispatch plan digest mismatch");
  const successorIdentityDigest = sha256({ rootIntentId: fields.rootIntentId, predecessorJobId: fields.predecessorJobId, predecessorRunId: fields.predecessorRunId,
    predecessorLeaseId: fields.predecessorLeaseId, predecessorBindingId: fields.predecessorBindingId,
    sourceWriterEpoch: fields.sourceWriterEpoch, sourceWriterFencingToken: fields.sourceWriterFencingToken,
    sourceCurrentEpoch: fields.sourceCurrentEpoch, sourceCurrentFencingToken: fields.sourceCurrentFencingToken, dispositionId: fields.dispositionId, dispositionDigest: fields.dispositionDigest,
    goalId: fields.goalId, sourceGoalVersionId: fields.sourceGoalVersionId, sourceGoalVersion: fields.sourceGoalVersion,
    sourceContractSchemaVersion: fields.sourceContractSchemaVersion, sourceGoalVersionDigest: fields.sourceGoalVersionDigest,
    goalVersionId: fields.goalVersionId, goalVersion: fields.goalVersion, contractSchemaVersion: fields.contractSchemaVersion,
    goalVersionDigest: fields.goalVersionDigest, repositoryId: fields.repositoryId });
  if (successorIdentityDigest !== value.successorIdentityDigest) throw new Error("orphan successor identity digest mismatch");
  const successorIntentId = `orphan-successor-v2-${successorIdentityDigest.slice(0, 40)}`;
  const dispatchDigest = sha256({ ...fields, dispatchPlan, successorIdentityDigest, successorIntentId });
  if (successorIntentId !== value.successorIntentId || dispatchDigest !== value.dispatchDigest) throw new Error("orphan successor dispatch identity mismatch");
  return Object.freeze({ contractVersion: 2, source: "CLOUD_AUTHORIZED_ORPHAN_SAME_GOAL_CONTINUATION", ...fields,
    dispatchPlan: Object.freeze(dispatchPlan), successorIdentityDigest, dispatchDigest, successorIntentId });
}

export function createOrphanGoalContinuationLineageV2(input: Omit<OrphanGoalContinuationLineageV2,
  "contractVersion" | "source" | "successorIdentityDigest" | "dispatchDigest" | "successorIntentId" | "dispatchPlanDigest">): OrphanGoalContinuationLineageV2 {
  const dispatchPlan = parsePlan(input.dispatchPlan);
  const dispatchPlanDigest = goalContinuationSuccessorPlanDigestV1(dispatchPlan);
  const identity = { rootIntentId: input.rootIntentId, predecessorJobId: input.predecessorJobId, predecessorRunId: input.predecessorRunId,
    predecessorLeaseId: input.predecessorLeaseId, predecessorBindingId: input.predecessorBindingId,
    sourceWriterEpoch: input.sourceWriterEpoch, sourceWriterFencingToken: input.sourceWriterFencingToken,
    sourceCurrentEpoch: input.sourceCurrentEpoch, sourceCurrentFencingToken: input.sourceCurrentFencingToken, dispositionId: input.dispositionId,
    dispositionDigest: input.dispositionDigest, goalId: input.goalId, sourceGoalVersionId: input.sourceGoalVersionId,
    sourceGoalVersion: input.sourceGoalVersion, sourceContractSchemaVersion: input.sourceContractSchemaVersion,
    sourceGoalVersionDigest: input.sourceGoalVersionDigest, goalVersionId: input.goalVersionId, goalVersion: input.goalVersion,
    contractSchemaVersion: input.contractSchemaVersion, goalVersionDigest: input.goalVersionDigest, repositoryId: input.repositoryId };
  const successorIdentityDigest = sha256(identity);
  const successorIntentId = `orphan-successor-v2-${successorIdentityDigest.slice(0, 40)}`;
  const fields = { ...input, dispatchPlan, dispatchPlanDigest };
  const dispatchDigest = sha256({ ...fields, successorIdentityDigest, successorIntentId });
  return parseOrphanGoalContinuationLineageV2({ contractVersion: 2, source: "CLOUD_AUTHORIZED_ORPHAN_SAME_GOAL_CONTINUATION", ...fields,
    successorIdentityDigest, dispatchDigest, successorIntentId });
}
