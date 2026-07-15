import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { REVIEW_RESULT_VALUES, type ReviewResult } from "./reviewImport.js";

export const DECISION_OUTCOME_VALUES = [
  "PROCEED",
  "HOLD",
  "BLOCKED",
  "REVISE",
  "REJECT",
] as const;

export type DecisionOutcome = (typeof DECISION_OUTCOME_VALUES)[number];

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

export interface NormalizeReviewDecisionInput {
  runDir: string;
}

export interface NormalizeReviewDecisionResult {
  runId: string;
  runDir: string;
  reviewSummaryPath: string;
  decisionArtifactPath: string;
  reviewResult: ReviewResult;
  decisionOutcome: DecisionOutcome;
  safeToProceed: boolean;
  recommendedNextGate: string | null;
}

interface DecisionArtifact {
  decision_artifact_version: 1;
  decision_source: "CODEX_PLAN_REVIEW_SUMMARY";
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

async function readReviewSummary(runDir: string): Promise<{ path: string; summary: ReviewSummary }> {
  const reviewSummaryPath = path.join(runDir, "codex-plan-review-summary.json");

  let summaryRaw: string;
  try {
    summaryRaw = await fs.readFile(reviewSummaryPath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Missing required artifact: ${reviewSummaryPath}`);
    }
    throw error;
  }

  let summary: unknown;
  try {
    summary = JSON.parse(summaryRaw);
  } catch {
    throw new Error(`Invalid review summary JSON: ${reviewSummaryPath}`);
  }

  validateReviewSummary(summary, reviewSummaryPath);
  return { path: reviewSummaryPath, summary };
}

function validateReviewSummary(summary: unknown, reviewSummaryPath: string): asserts summary is ReviewSummary {
  if (!summary || typeof summary !== "object") {
    throw new Error(`Invalid review summary JSON: ${reviewSummaryPath}`);
  }

  const candidate = summary as Record<string, unknown>;
  if (typeof candidate.run_id !== "string" || candidate.run_id.length === 0) {
    throw new Error(`Invalid review summary: missing run_id in ${reviewSummaryPath}`);
  }

  if (!REVIEW_RESULT_VALUES.includes(candidate.review_result as ReviewResult)) {
    throw new Error(`Invalid review summary: unsupported review_result in ${reviewSummaryPath}`);
  }

  if (typeof candidate.safe_to_proceed !== "boolean") {
    throw new Error(`Invalid review summary: safe_to_proceed must be boolean in ${reviewSummaryPath}`);
  }

  if (
    candidate.recommended_next_gate !== null &&
    typeof candidate.recommended_next_gate !== "string"
  ) {
    throw new Error(
      `Invalid review summary: recommended_next_gate must be string|null in ${reviewSummaryPath}`,
    );
  }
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

function validateDecisionConsistency(summary: ReviewSummary, reviewSummaryPath: string): void {
  if (summary.safe_to_proceed && !summary.recommended_next_gate) {
    throw new Error(
      `Invalid review summary: recommended_next_gate is required when safe_to_proceed is true in ${reviewSummaryPath}`,
    );
  }

  if (
    summary.safe_to_proceed &&
    (summary.review_result === "BLOCKED" ||
      summary.review_result === "NEEDS_REVISION" ||
      summary.review_result === "REJECTED")
  ) {
    throw new Error(
      `Invalid review summary: ${summary.review_result} cannot set safe_to_proceed=true in ${reviewSummaryPath}`,
    );
  }
}

function buildDecisionArtifact(input: {
  runDir: string;
  reviewSummaryPath: string;
  summary: ReviewSummary;
  decisionOutcome: DecisionOutcome;
}): DecisionArtifact {
  return {
    decision_artifact_version: 1,
    decision_source: "CODEX_PLAN_REVIEW_SUMMARY",
    run_id: input.summary.run_id,
    run_dir: toRepoRelativePath(input.runDir),
    review_summary: toRepoRelativePath(input.reviewSummaryPath),
    review_result_artifact: input.summary.review_result_artifact,
    review_result: input.summary.review_result,
    decision_outcome: input.decisionOutcome,
    safe_to_proceed: input.summary.safe_to_proceed,
    recommended_next_gate: input.summary.recommended_next_gate,
    review_transport: input.summary.review_transport,
    codex_invocation: input.summary.codex_invocation,
    human_decision_required: input.summary.human_decision_required,
  };
}

export async function normalizeCodexPlanReviewDecision(
  input: NormalizeReviewDecisionInput,
): Promise<NormalizeReviewDecisionResult> {
  const runDir = path.resolve(input.runDir);
  await ensureRunDirExists(runDir);

  const { path: reviewSummaryPath, summary } = await readReviewSummary(runDir);
  validateDecisionConsistency(summary, reviewSummaryPath);

  const decisionOutcome = normalizeDecisionOutcome(
    summary.review_result,
    summary.safe_to_proceed,
  );
  const decisionArtifactPath = path.join(runDir, "codex-plan-review-decision.json");

  await fs.writeFile(
    decisionArtifactPath,
    `${JSON.stringify(
      buildDecisionArtifact({
        runDir,
        reviewSummaryPath,
        summary,
        decisionOutcome,
      }),
      null,
      2,
    )}\n`,
    "utf8",
  );

  return {
    runId: summary.run_id,
    runDir,
    reviewSummaryPath,
    decisionArtifactPath,
    reviewResult: summary.review_result,
    decisionOutcome,
    safeToProceed: summary.safe_to_proceed,
    recommendedNextGate: summary.recommended_next_gate,
  };
}
