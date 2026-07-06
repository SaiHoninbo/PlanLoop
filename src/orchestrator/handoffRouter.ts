import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DECISION_OUTCOME_VALUES, type DecisionOutcome } from "./decisionNormalize.js";

export const ROUTE_TYPE_VALUES = [
  "EXECUTION_HANDOFF",
  "HOLD_PATH",
  "BLOCKED_PATH",
  "REVISION_PATH",
  "REJECTED_PATH",
] as const;

export type RouteType = (typeof ROUTE_TYPE_VALUES)[number];

interface DecisionArtifact {
  decision_artifact_version: number;
  decision_source: string;
  run_id: string;
  run_dir: string;
  review_summary: string;
  review_result_artifact: string;
  review_result: string;
  decision_outcome: DecisionOutcome;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  review_transport: string;
  codex_invocation: string;
  human_decision_required: boolean;
}

interface HandoffArtifact {
  handoff_artifact_version: 1;
  handoff_source: "CODEX_PLAN_REVIEW_DECISION";
  created_by: "PLANLOOP_DECISION_HANDOFF_ROUTER_MVP";
  run_id: string;
  run_dir: string;
  decision_artifact: string;
  review_result: string;
  decision_outcome: DecisionOutcome;
  route_type: RouteType;
  route_reason: string;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  human_decision_required: boolean;
}

export interface RouteDecisionHandoffInput {
  runDir: string;
}

export interface RouteDecisionHandoffResult {
  runId: string;
  runDir: string;
  decisionArtifactPath: string;
  handoffArtifactPath: string;
  decisionOutcome: DecisionOutcome;
  routeType: RouteType;
  recommendedNextGate: string | null;
}

function toRepoRelativePath(filePath: string): string {
  const cwd = realpathSync(process.cwd());
  let resolvedFilePath: string;
  try {
    resolvedFilePath = realpathSync(filePath);
  } catch {
    resolvedFilePath = path.resolve(filePath);
  }

  const relativePath = path.relative(cwd, resolvedFilePath);
  return relativePath.startsWith("..") ? filePath : relativePath;
}

async function ensureRunDirExists(runDir: string): Promise<void> {
  let stat;
  try {
    stat = await fs.stat(runDir);
  } catch {
    throw new Error(`Run directory does not exist: ${runDir}`);
  }

  if (!stat.isDirectory()) {
    throw new Error(`Run directory does not exist: ${runDir}`);
  }
}

async function readDecisionArtifact(runDir: string): Promise<{ path: string; decision: DecisionArtifact }> {
  const decisionArtifactPath = path.join(runDir, "codex-plan-review-decision.json");

  let decisionRaw: string;
  try {
    decisionRaw = await fs.readFile(decisionArtifactPath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Missing required artifact: ${decisionArtifactPath}`);
    }
    throw error;
  }

  let decision: unknown;
  try {
    decision = JSON.parse(decisionRaw);
  } catch {
    throw new Error(`Invalid decision artifact JSON: ${decisionArtifactPath}`);
  }

  validateDecisionArtifact(decision, decisionArtifactPath);
  return { path: decisionArtifactPath, decision };
}

function validateDecisionArtifact(
  decision: unknown,
  decisionArtifactPath: string,
): asserts decision is DecisionArtifact {
  if (!decision || typeof decision !== "object") {
    throw new Error(`Invalid decision artifact JSON: ${decisionArtifactPath}`);
  }

  const candidate = decision as Record<string, unknown>;
  if (typeof candidate.run_id !== "string" || candidate.run_id.length === 0) {
    throw new Error(`Invalid decision artifact: missing run_id in ${decisionArtifactPath}`);
  }

  if (!DECISION_OUTCOME_VALUES.includes(candidate.decision_outcome as DecisionOutcome)) {
    throw new Error(
      `Invalid decision artifact: unsupported decision_outcome in ${decisionArtifactPath}`,
    );
  }

  if (typeof candidate.safe_to_proceed !== "boolean") {
    throw new Error(
      `Invalid decision artifact: safe_to_proceed must be boolean in ${decisionArtifactPath}`,
    );
  }

  if (
    candidate.recommended_next_gate !== null &&
    typeof candidate.recommended_next_gate !== "string"
  ) {
    throw new Error(
      `Invalid decision artifact: recommended_next_gate must be string|null in ${decisionArtifactPath}`,
    );
  }
}

function mapDecisionOutcomeToRouteType(decisionOutcome: DecisionOutcome): RouteType {
  switch (decisionOutcome) {
    case "PROCEED":
      return "EXECUTION_HANDOFF";
    case "HOLD":
      return "HOLD_PATH";
    case "BLOCKED":
      return "BLOCKED_PATH";
    case "REVISE":
      return "REVISION_PATH";
    case "REJECT":
      return "REJECTED_PATH";
  }
}

function buildRouteReason(decisionOutcome: DecisionOutcome, routeType: RouteType): string {
  return `Decision outcome ${decisionOutcome} maps to ${routeType}`;
}

function validateRoutingConsistency(decision: DecisionArtifact, decisionArtifactPath: string): void {
  if (decision.decision_outcome === "PROCEED") {
    if (!decision.safe_to_proceed) {
      throw new Error(
        `Invalid decision artifact: PROCEED requires safe_to_proceed=true in ${decisionArtifactPath}`,
      );
    }
    if (!decision.recommended_next_gate) {
      throw new Error(
        `Invalid decision artifact: PROCEED requires recommended_next_gate in ${decisionArtifactPath}`,
      );
    }
    return;
  }

  if (decision.safe_to_proceed) {
    throw new Error(
      `Invalid decision artifact: ${decision.decision_outcome} requires safe_to_proceed=false in ${decisionArtifactPath}`,
    );
  }
}

async function ensureTargetDoesNotExist(filePath: string): Promise<void> {
  try {
    await fs.access(filePath);
    throw new Error(`Handoff artifact already exists: ${filePath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

function buildHandoffArtifact(input: {
  runDir: string;
  decisionArtifactPath: string;
  decision: DecisionArtifact;
  routeType: RouteType;
}): HandoffArtifact {
  return {
    handoff_artifact_version: 1,
    handoff_source: "CODEX_PLAN_REVIEW_DECISION",
    created_by: "PLANLOOP_DECISION_HANDOFF_ROUTER_MVP",
    run_id: input.decision.run_id,
    run_dir: toRepoRelativePath(input.runDir),
    decision_artifact: toRepoRelativePath(input.decisionArtifactPath),
    review_result: input.decision.review_result,
    decision_outcome: input.decision.decision_outcome,
    route_type: input.routeType,
    route_reason: buildRouteReason(input.decision.decision_outcome, input.routeType),
    safe_to_proceed: input.decision.safe_to_proceed,
    recommended_next_gate: input.decision.recommended_next_gate,
    human_decision_required: input.decision.human_decision_required,
  };
}

export async function routeDecisionToHandoff(
  input: RouteDecisionHandoffInput,
): Promise<RouteDecisionHandoffResult> {
  const runDir = path.resolve(input.runDir);
  await ensureRunDirExists(runDir);

  const { path: decisionArtifactPath, decision } = await readDecisionArtifact(runDir);
  validateRoutingConsistency(decision, decisionArtifactPath);

  const routeType = mapDecisionOutcomeToRouteType(decision.decision_outcome);
  const handoffArtifactPath = path.join(runDir, "codex-plan-review-handoff.json");

  await ensureTargetDoesNotExist(handoffArtifactPath);
  await fs.writeFile(
    handoffArtifactPath,
    `${JSON.stringify(
      buildHandoffArtifact({
        runDir,
        decisionArtifactPath,
        decision,
        routeType,
      }),
      null,
      2,
    )}\n`,
    "utf8",
  );

  return {
    runId: decision.run_id,
    runDir,
    decisionArtifactPath,
    handoffArtifactPath,
    decisionOutcome: decision.decision_outcome,
    routeType,
    recommendedNextGate: decision.recommended_next_gate,
  };
}
