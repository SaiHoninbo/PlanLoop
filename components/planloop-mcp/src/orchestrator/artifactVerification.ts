import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { REVIEW_RESULT_VALUES, type ReviewResult } from "./reviewImport.js";
import { DECISION_OUTCOME_VALUES, type DecisionOutcome } from "./decisionNormalize.js";
import { ROUTE_TYPE_VALUES, type RouteType } from "./handoffRouter.js";

interface ReviewSummary {
  run_id: string;
  run_dir: string;
  review_request: string;
  review_result_artifact: string;
  review_summary_artifact: string;
  imported_from: string;
  review_result: ReviewResult;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  review_transport: string;
  codex_invocation: string;
  human_decision_required: boolean;
}

interface DecisionArtifact {
  decision_artifact_version: number;
  decision_source: string;
  run_id: string;
  run_dir: string;
  review_summary: string;
  review_result_artifact: string;
  review_result: ReviewResult;
  decision_outcome: DecisionOutcome;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  review_transport: string;
  codex_invocation: string;
  human_decision_required: boolean;
}

interface HandoffArtifact {
  handoff_artifact_version: number;
  handoff_source: string;
  created_by: string;
  run_id: string;
  run_dir: string;
  decision_artifact: string;
  review_result: ReviewResult;
  decision_outcome: DecisionOutcome;
  route_type: RouteType;
  route_reason: string;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  human_decision_required: boolean;
}

export interface VerifyArtifactsInput {
  runDir: string;
}

export interface VerifyArtifactsResult {
  runId: string;
  runDir: string;
  verifiedArtifacts: string[];
  checksPassed: string[];
}

const REQUIRED_ARTIFACTS = [
  "request.md",
  "repo-context-pack.md",
  "plan-draft.md",
  "execution-handoff.md",
  "codex-plan-review-request.md",
  "codex-plan-review-result.md",
  "codex-plan-review-summary.json",
  "codex-plan-review-decision.json",
  "codex-plan-review-handoff.json",
  "execution-prep-handoff.md",
] as const;

const CHECKS_PASSED = [
  "artifact_presence",
  "transport_metadata",
  "decision_consistency",
  "route_alignment",
  "ownership_boundary",
  "execution_boundary",
] as const;

const SUPPORTED_ROUTE_TYPE: RouteType = "EXECUTION_HANDOFF";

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

function normalizeDecisionOutcome(
  reviewResult: ReviewResult,
  safeToProceed: boolean,
): DecisionOutcome {
  switch (reviewResult) {
    case "PASS":
    case "PASS_WITH_NOTES":
      return safeToProceed ? "PROCEED" : "HOLD";
    case "BLOCKED":
      return "BLOCKED";
    case "NEEDS_REVISION":
      return "REVISE";
    case "REJECTED":
      return "REJECT";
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

function assertRunDirMatches(runId: string, recordedRunDir: string, runDir: string, artifactPath: string): void {
  if (path.basename(runDir) !== runId) {
    throw new Error(`Run directory basename does not match run_id in ${artifactPath}`);
  }

  const expectedSuffix = path.join(".orchestrator", "runs", runId);
  const normalizedRecorded = path.normalize(recordedRunDir);
  const normalizedExpectedSuffix = path.normalize(expectedSuffix);
  const repoRelativeRunDir = path.normalize(toRepoRelativePath(runDir));

  if (
    normalizedRecorded !== repoRelativeRunDir &&
    !normalizedRecorded.endsWith(normalizedExpectedSuffix)
  ) {
    throw new Error(`Invalid run_dir in ${artifactPath}: ${recordedRunDir}`);
  }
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

async function ensureArtifactExists(runDir: string, fileName: string): Promise<string> {
  const artifactPath = path.join(runDir, fileName);

  try {
    const stat = await fs.stat(artifactPath);
    if (!stat.isFile()) {
      throw new Error(`Missing required artifact: ${artifactPath}`);
    }
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Missing required artifact: ${artifactPath}`);
    }
    throw error;
  }

  return artifactPath;
}

async function readJsonFile(filePath: string, invalidMessage: string): Promise<unknown> {
  const raw = await fs.readFile(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${invalidMessage}: ${filePath}`);
  }
}

function validateReviewSummary(summary: unknown, runDir: string, artifactPath: string): asserts summary is ReviewSummary {
  if (!summary || typeof summary !== "object") {
    throw new Error(`Invalid review summary JSON: ${artifactPath}`);
  }

  const candidate = summary as Record<string, unknown>;
  if (typeof candidate.run_id !== "string" || candidate.run_id.length === 0) {
    throw new Error(`Invalid review summary: missing run_id in ${artifactPath}`);
  }

  assertRunDirMatches(candidate.run_id, String(candidate.run_dir ?? ""), runDir, artifactPath);

  if (!REVIEW_RESULT_VALUES.includes(candidate.review_result as ReviewResult)) {
    throw new Error(`Invalid review summary: unsupported review_result in ${artifactPath}`);
  }

  if (typeof candidate.safe_to_proceed !== "boolean") {
    throw new Error(`Invalid review summary: safe_to_proceed must be boolean in ${artifactPath}`);
  }

  if (
    candidate.recommended_next_gate !== null &&
    typeof candidate.recommended_next_gate !== "string"
  ) {
    throw new Error(
      `Invalid review summary: recommended_next_gate must be string|null in ${artifactPath}`,
    );
  }

  if (candidate.review_transport !== "GPT_MAC_APP_MANUAL_PASTE") {
    throw new Error(`Invalid review summary: review_transport drift in ${artifactPath}`);
  }

  if (candidate.codex_invocation !== "MANUAL_EXTERNAL_CHAT") {
    throw new Error(`Invalid review summary: codex_invocation drift in ${artifactPath}`);
  }

  if (candidate.human_decision_required !== true) {
    throw new Error(`Invalid review summary: human_decision_required must be true in ${artifactPath}`);
  }
}

function validateDecisionArtifact(
  decision: unknown,
  summary: ReviewSummary,
  runDir: string,
  artifactPath: string,
): asserts decision is DecisionArtifact {
  if (!decision || typeof decision !== "object") {
    throw new Error(`Invalid decision artifact JSON: ${artifactPath}`);
  }

  const candidate = decision as Record<string, unknown>;
  if (candidate.decision_source !== "CODEX_PLAN_REVIEW_SUMMARY") {
    throw new Error(`Invalid decision artifact: decision_source mismatch in ${artifactPath}`);
  }

  if (typeof candidate.run_id !== "string" || candidate.run_id !== summary.run_id) {
    throw new Error(`Invalid decision artifact: run_id mismatch in ${artifactPath}`);
  }

  assertRunDirMatches(summary.run_id, String(candidate.run_dir ?? ""), runDir, artifactPath);

  if (candidate.review_result !== summary.review_result) {
    throw new Error(`Invalid decision artifact: review_result mismatch in ${artifactPath}`);
  }

  if (candidate.safe_to_proceed !== summary.safe_to_proceed) {
    throw new Error(`Invalid decision artifact: safe_to_proceed mismatch in ${artifactPath}`);
  }

  if (candidate.recommended_next_gate !== summary.recommended_next_gate) {
    throw new Error(`Invalid decision artifact: recommended_next_gate mismatch in ${artifactPath}`);
  }

  if (!DECISION_OUTCOME_VALUES.includes(candidate.decision_outcome as DecisionOutcome)) {
    throw new Error(`Invalid decision artifact: unsupported decision_outcome in ${artifactPath}`);
  }

  const expectedOutcome = normalizeDecisionOutcome(summary.review_result, summary.safe_to_proceed);
  if (candidate.decision_outcome !== expectedOutcome) {
    throw new Error(`Invalid decision artifact: decision_outcome inconsistent with summary in ${artifactPath}`);
  }
}

function validateDecisionConsistency(decision: DecisionArtifact, artifactPath: string): void {
  if (decision.decision_outcome === "PROCEED") {
    if (!decision.safe_to_proceed) {
      throw new Error(`Invalid decision artifact: PROCEED requires safe_to_proceed=true in ${artifactPath}`);
    }
    if (!decision.recommended_next_gate) {
      throw new Error(`Invalid decision artifact: PROCEED requires recommended_next_gate in ${artifactPath}`);
    }
    return;
  }

  if (decision.safe_to_proceed) {
    throw new Error(
      `Invalid decision artifact: ${decision.decision_outcome} requires safe_to_proceed=false in ${artifactPath}`,
    );
  }
}

function validateHandoffArtifact(
  handoff: unknown,
  decision: DecisionArtifact,
  runDir: string,
  artifactPath: string,
): asserts handoff is HandoffArtifact {
  if (!handoff || typeof handoff !== "object") {
    throw new Error(`Invalid handoff artifact JSON: ${artifactPath}`);
  }

  const candidate = handoff as Record<string, unknown>;
  if (candidate.handoff_source !== "CODEX_PLAN_REVIEW_DECISION") {
    throw new Error(`Invalid handoff artifact: handoff_source mismatch in ${artifactPath}`);
  }

  if (candidate.created_by !== "PLANLOOP_DECISION_HANDOFF_ROUTER_MVP") {
    throw new Error(`Invalid handoff artifact: created_by mismatch in ${artifactPath}`);
  }

  if (typeof candidate.run_id !== "string" || candidate.run_id !== decision.run_id) {
    throw new Error(`Invalid handoff artifact: run_id mismatch in ${artifactPath}`);
  }

  assertRunDirMatches(decision.run_id, String(candidate.run_dir ?? ""), runDir, artifactPath);

  if (candidate.decision_outcome !== decision.decision_outcome) {
    throw new Error(`Invalid handoff artifact: decision_outcome mismatch in ${artifactPath}`);
  }

  if (candidate.safe_to_proceed !== decision.safe_to_proceed) {
    throw new Error(`Invalid handoff artifact: safe_to_proceed mismatch in ${artifactPath}`);
  }

  if (candidate.recommended_next_gate !== decision.recommended_next_gate) {
    throw new Error(`Invalid handoff artifact: recommended_next_gate mismatch in ${artifactPath}`);
  }

  if (!ROUTE_TYPE_VALUES.includes(candidate.route_type as RouteType)) {
    throw new Error(`Invalid handoff artifact: unsupported route_type in ${artifactPath}`);
  }

  const expectedRouteType = mapDecisionOutcomeToRouteType(decision.decision_outcome);
  if (candidate.route_type !== expectedRouteType) {
    throw new Error(`Invalid handoff artifact: route_type inconsistent with decision_outcome in ${artifactPath}`);
  }

  const expectedRouteReason = `Decision outcome ${decision.decision_outcome} maps to ${expectedRouteType}`;
  if (candidate.route_reason !== expectedRouteReason) {
    throw new Error(`Invalid handoff artifact: route_reason mismatch in ${artifactPath}`);
  }

  if (candidate.route_type !== SUPPORTED_ROUTE_TYPE) {
    throw new Error(
      `Unsupported route_type for verifier MVP: ${String(candidate.route_type)} in ${artifactPath}`,
    );
  }
}

function verifyExecutionHandoffBoundary(markdown: string, artifactPath: string): void {
  const requiredPatterns = [
    /not been approved/i,
    /explicit approval is required/i,
    /not proof of execution/i,
    /no executor has been invoked/i,
  ];

  for (const pattern of requiredPatterns) {
    if (!pattern.test(markdown)) {
      throw new Error(`Invalid execution-handoff boundary semantics in ${artifactPath}`);
    }
  }
}

function verifyExecutionPrepBoundary(markdown: string, artifactPath: string): void {
  const requiredLines = [
    "This artifact is an execution-prep handoff only.",
    "It does not authorize execution.",
    "Human approval and a separate execution gate are required before any file edits, commits, pushes, PRs, merges, deployments, or destructive operations.",
  ];

  for (const line of requiredLines) {
    if (!markdown.includes(line)) {
      throw new Error(`Invalid execution-prep boundary text in ${artifactPath}`);
    }
  }
}

export async function verifyCompletedExecutionHandoffArtifacts(
  input: VerifyArtifactsInput,
): Promise<VerifyArtifactsResult> {
  const runDir = path.resolve(input.runDir);
  await ensureRunDirExists(runDir);

  await Promise.all(REQUIRED_ARTIFACTS.map(fileName => ensureArtifactExists(runDir, fileName)));

  const reviewSummaryPath = path.join(runDir, "codex-plan-review-summary.json");
  const decisionArtifactPath = path.join(runDir, "codex-plan-review-decision.json");
  const handoffArtifactPath = path.join(runDir, "codex-plan-review-handoff.json");
  const executionHandoffPath = path.join(runDir, "execution-handoff.md");
  const executionPrepHandoffPath = path.join(runDir, "execution-prep-handoff.md");

  const reviewSummary = await readJsonFile(
    reviewSummaryPath,
    "Invalid review summary JSON",
  );
  validateReviewSummary(reviewSummary, runDir, reviewSummaryPath);

  const decisionArtifact = await readJsonFile(
    decisionArtifactPath,
    "Invalid decision artifact JSON",
  );
  validateDecisionArtifact(decisionArtifact, reviewSummary, runDir, decisionArtifactPath);
  validateDecisionConsistency(decisionArtifact, decisionArtifactPath);

  const handoffArtifact = await readJsonFile(
    handoffArtifactPath,
    "Invalid handoff artifact JSON",
  );
  validateHandoffArtifact(handoffArtifact, decisionArtifact, runDir, handoffArtifactPath);

  const [executionHandoffMarkdown, executionPrepMarkdown] = await Promise.all([
    fs.readFile(executionHandoffPath, "utf8"),
    fs.readFile(executionPrepHandoffPath, "utf8"),
  ]);

  verifyExecutionHandoffBoundary(executionHandoffMarkdown, executionHandoffPath);
  verifyExecutionPrepBoundary(executionPrepMarkdown, executionPrepHandoffPath);

  return {
    runId: reviewSummary.run_id,
    runDir,
    verifiedArtifacts: [...REQUIRED_ARTIFACTS],
    checksPassed: [...CHECKS_PASSED],
  };
}
