import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import { isRelativePathWithinAllowedPath } from "./relativePathScope.js";

/**
 * Opt-in authority copied into both the immutable GoalVersion contract and
 * its human-approved execution-scope plan. Cloud requires an exact digest
 * match; missing policy is DISABLED so historical records never gain
 * successor-dispatch authority by upgrading the reader.
 */
export interface GoalContinuationSuccessorAuthorizationV1 {
  contractVersion: 1;
  mode: "DISABLED" | "SAME_GOAL_BOUNDED";
  expiresAt: string | null;
  maxSuccessorJobs: number | null;
  allowedCapabilities: readonly string[];
}

export interface GoalContinuationSuccessorPlanLaneV1 {
  laneId: string;
  mode: "READONLY" | "WRITER" | "VERIFIER" | "REPAIR";
  /** ACC-2 identity is available only for compiler-mapped strategies. */
  strategyId: string | null;
  /** Exact compiler dependency identities, including already satisfied lanes. */
  dependencies: readonly string[];
  scope: readonly string[];
  requiredCapabilities: readonly string[];
  materialGate: false;
}

/** Cloud-authored lineage persisted in the successor Engineering Intent. */
export interface GoalContinuationSuccessorLineageV1 {
  contractVersion: 1;
  source: "CLOUD_AUTHORIZED_SAME_GOAL_CONTINUATION";
  rootIntentId: string;
  rootIntentRevisionId: string;
  rootIntentPayloadDigest: string;
  predecessorJobId: string;
  predecessorRunId: string;
  predecessorTerminalProofDigest: string;
  goalId: string;
  goalVersionId: string;
  goalVersionDigest: string;
  repositoryId: string;
  repositoryBindingId: string;
  authorityRevision: number;
  executionScopeApprovalId: string;
  scopeDigest: string;
  authorizationDigest: string;
  sourceGraphDigest: string;
  dispatchPlanDigest: string;
  dispatchPlan: readonly GoalContinuationSuccessorPlanLaneV1[];
  successorIdentityDigest: string;
  dispatchDigest: string;
  successorIntentId: string;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const OFFSET_TIMESTAMP = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/u;
const CAPABILITIES = new Set([
  "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD", "AUTO_REPAIR",
  "INDEPENDENT_VERIFIER", "GIT_LIFECYCLE", "CLOUD_SYNC", "PLUGIN_SYNC",
  "MULTI_AGENT", "EXTERNAL_MCP_CONNECTORS",
]);
const AUTHORIZATION_KEYS = ["contractVersion", "mode", "expiresAt", "maxSuccessorJobs", "allowedCapabilities"] as const;
const LINEAGE_KEYS = [
  "contractVersion", "source", "rootIntentId", "rootIntentRevisionId", "rootIntentPayloadDigest",
  "predecessorJobId", "predecessorRunId", "predecessorTerminalProofDigest", "goalId", "goalVersionId",
  "goalVersionDigest", "repositoryId", "repositoryBindingId", "authorityRevision", "executionScopeApprovalId",
  "scopeDigest", "authorizationDigest", "sourceGraphDigest", "dispatchPlanDigest", "dispatchPlan", "successorIdentityDigest", "dispatchDigest", "successorIntentId",
] as const;

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`${name} contains unknown field ${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${name}.${key} is required`);
}

function identifier(value: unknown, name: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function digest(value: unknown, name: string): string {
  if (typeof value !== "string" || !SHA256.test(value)) throw new Error(`${name} is invalid`);
  return value;
}

function isCanonicalRelativePath(value: string): boolean {
  return value.length > 0
    && value === value.normalize("NFC")
    && !/[\\\u0000-\u001f\u007f]/u.test(value)
    && !value.startsWith("/")
    && !/^[A-Za-z]:/u.test(value)
    && !value.split("/").some(segment => segment.length === 0 || segment === "." || segment === "..");
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function sortedUniqueStrings(value: unknown, name: string, allowed?: ReadonlySet<string>): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) throw new Error(`${name} must be a non-empty bounded array`);
  const items = value.map((entry, index) => {
    if (typeof entry !== "string" || !IDENTIFIER.test(entry) || (allowed && !allowed.has(entry))) throw new Error(`${name}[${index}] is invalid`);
    return entry;
  });
  if (new Set(items).size !== items.length) throw new Error(`${name} contains duplicates`);
  return items.sort();
}

export function disabledGoalContinuationSuccessorAuthorizationV1(): GoalContinuationSuccessorAuthorizationV1 {
  return Object.freeze({ contractVersion: 1, mode: "DISABLED", expiresAt: null, maxSuccessorJobs: null, allowedCapabilities: Object.freeze([]) });
}

export function parseGoalContinuationSuccessorAuthorizationV1(value: unknown): GoalContinuationSuccessorAuthorizationV1 {
  const root = record(value, "successorExecutionV1");
  exactKeys(root, AUTHORIZATION_KEYS, "successorExecutionV1");
  if (root.contractVersion !== 1) throw new Error("successorExecutionV1.contractVersion is unsupported");
  if (root.mode === "DISABLED") {
    if (root.expiresAt !== null || root.maxSuccessorJobs !== null || !Array.isArray(root.allowedCapabilities) || root.allowedCapabilities.length !== 0) {
      throw new Error("disabled successor authorization must not carry execution scope");
    }
    return disabledGoalContinuationSuccessorAuthorizationV1();
  }
  if (root.mode !== "SAME_GOAL_BOUNDED") throw new Error("successorExecutionV1.mode is invalid");
  if (typeof root.expiresAt !== "string" || !OFFSET_TIMESTAMP.test(root.expiresAt) || !Number.isFinite(Date.parse(root.expiresAt))) {
    throw new Error("successorExecutionV1.expiresAt is invalid");
  }
  if (!Number.isSafeInteger(root.maxSuccessorJobs) || (root.maxSuccessorJobs as number) < 1 || (root.maxSuccessorJobs as number) > 10_000) {
    throw new Error("successorExecutionV1.maxSuccessorJobs is invalid");
  }
  return Object.freeze({
    contractVersion: 1,
    mode: "SAME_GOAL_BOUNDED",
    expiresAt: new Date(Date.parse(root.expiresAt)).toISOString(),
    maxSuccessorJobs: root.maxSuccessorJobs as number,
    allowedCapabilities: Object.freeze(sortedUniqueStrings(root.allowedCapabilities, "successorExecutionV1.allowedCapabilities", CAPABILITIES)),
  });
}

/** Missing authorization is fail-closed for all historical scope approvals. */
export function readGoalContinuationSuccessorAuthorizationV1(planPayload: unknown): GoalContinuationSuccessorAuthorizationV1 {
  const root = record(planPayload, "execution scope plan");
  if (!Object.prototype.hasOwnProperty.call(root, "successorExecutionV1")) return disabledGoalContinuationSuccessorAuthorizationV1();
  return parseGoalContinuationSuccessorAuthorizationV1(root.successorExecutionV1);
}

/** GoalVersion contracts without an explicit field remain permanently disabled. */
export function readGoalContinuationSuccessorAuthorizationFromGoalContractV1(contractPayload: unknown, contractSchemaVersion = 1): GoalContinuationSuccessorAuthorizationV1 {
  const root = record(contractPayload, "GoalVersion contract");
  const verificationPolicy = record(root.verificationPolicy, "GoalVersion verificationPolicy");
  if (!Number.isSafeInteger(contractSchemaVersion) || contractSchemaVersion < 1) throw new Error("GoalVersion contract schema version is invalid");
  // Only V2 defines this authorization location. An unknown later schema
  // must not inherit V2's execution semantics by coincidence.
  if (contractSchemaVersion !== 2) return disabledGoalContinuationSuccessorAuthorizationV1();
  if (!Object.prototype.hasOwnProperty.call(verificationPolicy, "successorExecutionV1")) return disabledGoalContinuationSuccessorAuthorizationV1();
  return parseGoalContinuationSuccessorAuthorizationV1(verificationPolicy.successorExecutionV1);
}

export function goalContinuationSuccessorAuthorizationDigestV1(value: unknown): string {
  return sha256(parseGoalContinuationSuccessorAuthorizationV1(value));
}

export type GoalContinuationSuccessorAuthorizationDecisionV1 =
  | { state: "AUTHORIZED" }
  | { state: "BLOCKED"; reason: "NOT_AUTHORIZED" | "EXPIRED" | "SUCCESSOR_LIMIT_REACHED" | "CAPABILITY_EXPANSION" | "SCOPE_EXPANSION" | "MATERIAL_GATE_REQUIRED" | "PREDECESSOR_LEASE_NOT_CLOSED" };

export function evaluateGoalContinuationSuccessorAuthorizationV1(input: {
  authorization: unknown;
  now: Date;
  existingSuccessorJobs: number;
  approvedRelativePaths: readonly string[];
  requestedRelativePaths: readonly string[];
  requiredCapabilities: readonly string[];
  materialGate: boolean;
  predecessorLeaseStatus: "ACTIVE" | "RELEASED" | "FENCED" | "UNKNOWN";
}): GoalContinuationSuccessorAuthorizationDecisionV1 {
  let authorization: GoalContinuationSuccessorAuthorizationV1;
  try { authorization = parseGoalContinuationSuccessorAuthorizationV1(input.authorization); }
  catch { return { state: "BLOCKED", reason: "NOT_AUTHORIZED" }; }
  if (authorization.mode !== "SAME_GOAL_BOUNDED" || authorization.expiresAt === null || authorization.maxSuccessorJobs === null) {
    return { state: "BLOCKED", reason: "NOT_AUTHORIZED" };
  }
  if (!Number.isFinite(input.now.getTime()) || Date.parse(authorization.expiresAt) <= input.now.getTime()) {
    return { state: "BLOCKED", reason: "EXPIRED" };
  }
  if (!Number.isSafeInteger(input.existingSuccessorJobs) || input.existingSuccessorJobs < 0) {
    return { state: "BLOCKED", reason: "NOT_AUTHORIZED" };
  }
  // Fencing an orphan does not authorize a successor under the existing V1
  // policy. Only a normal, verified release can enable further dispatch.
  if (input.predecessorLeaseStatus !== "RELEASED") {
    return { state: "BLOCKED", reason: "PREDECESSOR_LEASE_NOT_CLOSED" };
  }
  if (input.existingSuccessorJobs >= authorization.maxSuccessorJobs) {
    return { state: "BLOCKED", reason: "SUCCESSOR_LIMIT_REACHED" };
  }
  if (input.materialGate) return { state: "BLOCKED", reason: "MATERIAL_GATE_REQUIRED" };
  const allowedCapabilities = new Set(authorization.allowedCapabilities);
  if (input.requiredCapabilities.length === 0 || input.requiredCapabilities.some(capability => !allowedCapabilities.has(capability))) {
    return { state: "BLOCKED", reason: "CAPABILITY_EXPANSION" };
  }
  if (input.approvedRelativePaths.length === 0 || input.requestedRelativePaths.length === 0
    || input.approvedRelativePaths.some(path => !isCanonicalRelativePath(path))
    || input.requestedRelativePaths.some(path => !isCanonicalRelativePath(path))
    || input.requestedRelativePaths.some(requested => !input.approvedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(requested, allowed)))) {
    return { state: "BLOCKED", reason: "SCOPE_EXPANSION" };
  }
  return { state: "AUTHORIZED" };
}

function canonicalSuccessorPlanLanes(lanesValue: unknown): GoalContinuationSuccessorPlanLaneV1[] {
  if (!Array.isArray(lanesValue) || lanesValue.length === 0 || lanesValue.length > 512) throw new Error("successor dispatch plan is invalid");
  const lanes: GoalContinuationSuccessorPlanLaneV1[] = lanesValue.map((raw, index): GoalContinuationSuccessorPlanLaneV1 => {
    const lane = record(raw, `successor dispatch plan[${index}]`);
    exactKeys(lane, ["laneId", "mode", "strategyId", "dependencies", "scope", "requiredCapabilities", "materialGate"], `successor dispatch plan[${index}]`);
    if (!(lane.mode === "READONLY" || lane.mode === "WRITER" || lane.mode === "VERIFIER" || lane.mode === "REPAIR")) throw new Error(`successor dispatch plan[${index}].mode is invalid`);
    if (lane.materialGate !== false) throw new Error(`successor dispatch plan[${index}] cannot carry a material-gated operation`);
    if (!Array.isArray(lane.scope) || lane.scope.length === 0 || lane.scope.some(path => typeof path !== "string" || !isCanonicalRelativePath(path))) throw new Error(`successor dispatch plan[${index}].scope is invalid`);
    if (lane.mode === "VERIFIER" && lane.strategyId === null) throw new Error(`successor dispatch plan[${index}].strategyId is required for a verifier`);
    if (!Array.isArray(lane.dependencies) || lane.dependencies.length > 512) throw new Error(`successor dispatch plan[${index}].dependencies is invalid`);
    const dependencies = (lane.dependencies as unknown[]).map((dependency, dependencyIndex) => identifier(dependency, `successor dispatch plan[${index}].dependencies[${dependencyIndex}]`)).sort();
    if (new Set(dependencies).size !== dependencies.length || dependencies.includes(String(lane.laneId))) throw new Error(`successor dispatch plan[${index}].dependencies are duplicated or self-referential`);
    return {
      laneId: identifier(lane.laneId, `successor dispatch plan[${index}].laneId`),
      mode: lane.mode,
      strategyId: lane.strategyId === null ? null : identifier(lane.strategyId, `successor dispatch plan[${index}].strategyId`),
      dependencies,
      scope: [...new Set(lane.scope as string[])].sort(),
      requiredCapabilities: sortedUniqueStrings(lane.requiredCapabilities, `successor dispatch plan[${index}].requiredCapabilities`, CAPABILITIES),
      materialGate: false,
    };
  }).sort((left, right) => left.laneId < right.laneId ? -1 : left.laneId > right.laneId ? 1 : 0);
  if (new Set(lanes.map(lane => lane.laneId)).size !== lanes.length) throw new Error("successor dispatch plan contains duplicate lanes");
  return lanes;
}

export function goalContinuationSuccessorPlanDigestV1(lanesValue: unknown): string {
  const lanes = canonicalSuccessorPlanLanes(lanesValue);
  return sha256({ domain: "planloop.goal-continuation-successor-plan", version: 1, lanes });
}

export interface GoalContinuationSuccessorDispatchIdentityInputV1 {
  rootIntentId: string;
  rootIntentRevisionId: string;
  rootIntentPayloadDigest: string;
  predecessorJobId: string;
  predecessorRunId: string;
  predecessorTerminalProofDigest: string;
  goalId: string;
  goalVersionId: string;
  goalVersionDigest: string;
  repositoryId: string;
  repositoryBindingId: string;
  authorityRevision: number;
  executionScopeApprovalId: string;
  scopeDigest: string;
  authorizationDigest: string;
  sourceGraphDigest: string;
  dispatchPlan: readonly GoalContinuationSuccessorPlanLaneV1[];
}

/** Stable, server-derived Intent identity; the database primary/unique key
 * then deduplicates concurrent wakeups without a process-local lock. */
export function createGoalContinuationSuccessorLineageV1(input: GoalContinuationSuccessorDispatchIdentityInputV1): GoalContinuationSuccessorLineageV1 {
  const normalized = {
    rootIntentId: identifier(input.rootIntentId, "rootIntentId"),
    rootIntentRevisionId: identifier(input.rootIntentRevisionId, "rootIntentRevisionId"),
    rootIntentPayloadDigest: digest(input.rootIntentPayloadDigest, "rootIntentPayloadDigest"),
    predecessorJobId: identifier(input.predecessorJobId, "predecessorJobId"),
    predecessorRunId: identifier(input.predecessorRunId, "predecessorRunId"),
    predecessorTerminalProofDigest: digest(input.predecessorTerminalProofDigest, "predecessorTerminalProofDigest"),
    goalId: identifier(input.goalId, "goalId"),
    goalVersionId: identifier(input.goalVersionId, "goalVersionId"),
    goalVersionDigest: digest(input.goalVersionDigest, "goalVersionDigest"),
    repositoryId: identifier(input.repositoryId, "repositoryId"),
    repositoryBindingId: identifier(input.repositoryBindingId, "repositoryBindingId"),
    authorityRevision: input.authorityRevision,
    executionScopeApprovalId: identifier(input.executionScopeApprovalId, "executionScopeApprovalId"),
    scopeDigest: digest(input.scopeDigest, "scopeDigest"),
    authorizationDigest: digest(input.authorizationDigest, "authorizationDigest"),
    sourceGraphDigest: digest(input.sourceGraphDigest, "sourceGraphDigest"),
    dispatchPlan: canonicalSuccessorPlanLanes(input.dispatchPlan),
  };
  if (!Number.isSafeInteger(normalized.authorityRevision) || normalized.authorityRevision < 1) throw new Error("authorityRevision is invalid");
  const dispatchPlanDigest = goalContinuationSuccessorPlanDigestV1(normalized.dispatchPlan);
  const stableIdentity = {
    rootIntentId: normalized.rootIntentId,
    rootIntentRevisionId: normalized.rootIntentRevisionId,
    rootIntentPayloadDigest: normalized.rootIntentPayloadDigest,
    predecessorJobId: normalized.predecessorJobId,
    predecessorRunId: normalized.predecessorRunId,
    predecessorTerminalProofDigest: normalized.predecessorTerminalProofDigest,
    goalId: normalized.goalId,
    goalVersionId: normalized.goalVersionId,
  };
  const successorIdentityDigest = sha256({ domain: "planloop.goal-continuation-successor-key", version: 1, ...stableIdentity });
  // Mutable authority/graph snapshots remain part of the immutable dispatch
  // content, but must not create a second idempotency key for one terminal.
  const dispatchDigest = sha256({ domain: "planloop.goal-continuation-successor-dispatch", version: 1, successorIdentityDigest, ...normalized, dispatchPlanDigest });
  return Object.freeze({
    contractVersion: 1,
    source: "CLOUD_AUTHORIZED_SAME_GOAL_CONTINUATION",
    ...normalized,
    dispatchPlanDigest,
    successorIdentityDigest,
    dispatchDigest,
    successorIntentId: `successor-v1-${successorIdentityDigest}`,
  });
}

export function parseGoalContinuationSuccessorLineageV1(value: unknown): GoalContinuationSuccessorLineageV1 {
  const root = record(value, "successorV1");
  exactKeys(root, LINEAGE_KEYS, "successorV1");
  if (root.contractVersion !== 1 || root.source !== "CLOUD_AUTHORIZED_SAME_GOAL_CONTINUATION") throw new Error("successorV1 identity is invalid");
  const expected = createGoalContinuationSuccessorLineageV1({
    rootIntentId: root.rootIntentId as string,
    rootIntentRevisionId: root.rootIntentRevisionId as string,
    rootIntentPayloadDigest: root.rootIntentPayloadDigest as string,
    predecessorJobId: root.predecessorJobId as string,
    predecessorRunId: root.predecessorRunId as string,
    predecessorTerminalProofDigest: root.predecessorTerminalProofDigest as string,
    goalId: root.goalId as string,
    goalVersionId: root.goalVersionId as string,
    goalVersionDigest: root.goalVersionDigest as string,
    repositoryId: root.repositoryId as string,
    repositoryBindingId: root.repositoryBindingId as string,
    authorityRevision: root.authorityRevision as number,
    executionScopeApprovalId: root.executionScopeApprovalId as string,
    scopeDigest: root.scopeDigest as string,
    authorizationDigest: root.authorizationDigest as string,
    sourceGraphDigest: root.sourceGraphDigest as string,
    dispatchPlan: root.dispatchPlan as readonly GoalContinuationSuccessorPlanLaneV1[],
  });
  if (root.successorIdentityDigest !== expected.successorIdentityDigest
    || root.dispatchPlanDigest !== expected.dispatchPlanDigest
    || root.dispatchDigest !== expected.dispatchDigest
    || root.successorIntentId !== expected.successorIntentId) throw new Error("successorV1 derived identity mismatch");
  return expected;
}
