import { createHash } from "node:crypto";

export const FAST_PATH_KINDS = ["VERIFIER_PREWARM", "TEST_BUILD_PREWARM"] as const;
export type FastPathKind = typeof FAST_PATH_KINDS[number];

export interface FastPathPlanningContext {
  repositoryBindingId: string;
  executionRunId: string;
  expectedHead: string;
  currentHead: string;
  leaseStatus: "ACTIVE" | "RELEASED" | "FENCED" | "SUPERSEDED" | "UNPROVEN";
  readonlyVerifierAvailable: boolean;
  cleanWorktree: boolean;
  operationClasses: readonly ("CHECK" | "TEST" | "BUILD")[];
}

export interface FastPathDecision {
  kind: FastPathKind;
  repositoryBindingId: string;
  executionRunId: string;
  expectedHead: string;
  eligible: boolean;
  reason: string;
  mode: "READONLY_PLAN";
  discardable: true;
  authoritative: false;
  canMutateSource: false;
  canMutateGit: false;
  canMutateProduction: false;
  decisionDigest: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function decisionDigest(value: Omit<FastPathDecision, "decisionDigest">): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function makeDecision(kind: FastPathKind, eligible: boolean, reason: string, context: Pick<FastPathPlanningContext, "repositoryBindingId" | "executionRunId" | "expectedHead">): FastPathDecision {
  const base: Omit<FastPathDecision, "decisionDigest"> = {
    kind,
    repositoryBindingId: context.repositoryBindingId,
    executionRunId: context.executionRunId,
    expectedHead: context.expectedHead,
    eligible,
    reason,
    mode: "READONLY_PLAN",
    discardable: true,
    authoritative: false,
    canMutateSource: false,
    canMutateGit: false,
    canMutateProduction: false,
  };
  return { ...base, decisionDigest: decisionDigest(base) };
}

/**
 * Produce bounded metadata for the two V1 prewarm plans. The returned plan is
 * advisory and disposable: it cannot grant PM acceptance, acquire a lease,
 * write source/Git, or mutate production. A caller may ignore it at any time.
 */
export function planFastPaths(context: FastPathPlanningContext): readonly FastPathDecision[] {
  const identityStable = Boolean(context.repositoryBindingId && context.executionRunId && context.expectedHead && context.currentHead === context.expectedHead);
  const leaseActive = context.leaseStatus === "ACTIVE";
  const verifierEligible = identityStable && leaseActive && context.readonlyVerifierAvailable;

  const testBuildEligible = identityStable && leaseActive && context.cleanWorktree && context.operationClasses.length > 0;

  return [
    makeDecision("VERIFIER_PREWARM", verifierEligible, verifierEligible ? "readonly verifier and exact active authority are available" : "readonly verifier, active authority, or exact repository identity is unavailable", context),
    makeDecision("TEST_BUILD_PREWARM", testBuildEligible, testBuildEligible ? "clean exact-head workspace permits readonly test/build planning" : "workspace is not clean, authority is not active, or no bounded test/build class is declared", context),
  ];
}
