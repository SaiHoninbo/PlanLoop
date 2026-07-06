import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export const REVIEW_TRANSPORT = "GPT_MAC_APP_MANUAL_PASTE";
export const CODEX_INVOCATION = "MANUAL_EXTERNAL_CHAT";

export const REVIEW_RESULT_VALUES = [
  "PASS",
  "PASS_WITH_NOTES",
  "BLOCKED",
  "NEEDS_REVISION",
  "REJECTED",
] as const;

export type ReviewResult = (typeof REVIEW_RESULT_VALUES)[number];

export interface ImportCodexPlanReviewInput {
  runDir: string;
  reviewPath: string;
  reviewResult: ReviewResult;
  safeToProceed: boolean;
  recommendedNextGate?: string;
}

export interface ImportCodexPlanReviewResult {
  runId: string;
  runDir: string;
  codexPlanReviewResultPath: string;
  codexPlanReviewSummaryPath: string;
  reviewResult: ReviewResult;
  safeToProceed: boolean;
  recommendedNextGate: string | null;
}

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
  review_transport: typeof REVIEW_TRANSPORT;
  codex_invocation: typeof CODEX_INVOCATION;
  human_decision_required: true;
}

const REQUIRED_ARTIFACTS = [
  "request.md",
  "repo-context-pack.md",
  "plan-draft.md",
  "codex-plan-review-request.md",
] as const;

function getArtifactPath(runDir: string, fileName: string): string {
  return path.join(runDir, fileName);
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

async function ensureArtifactExists(runDir: string, fileName: string): Promise<void> {
  const artifactPath = getArtifactPath(runDir, fileName);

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
}

async function readReviewMarkdown(reviewPath: string): Promise<string> {
  const resolvedReviewPath = path.resolve(reviewPath);

  try {
    return await fs.readFile(resolvedReviewPath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Review input does not exist: ${resolvedReviewPath}`);
    }
    throw error;
  }
}

async function ensureTargetDoesNotExist(filePath: string): Promise<void> {
  try {
    await fs.access(filePath);
    throw new Error(`Review import artifact already exists: ${filePath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

function buildReviewSummary(input: {
  runId: string;
  runDir: string;
  reviewRequestPath: string;
  reviewResultPath: string;
  reviewSummaryPath: string;
  importedFrom: string;
  reviewResult: ReviewResult;
  safeToProceed: boolean;
  recommendedNextGate: string | null;
}): ReviewSummary {
  return {
    run_id: input.runId,
    run_dir: toRepoRelativePath(input.runDir),
    review_request: toRepoRelativePath(input.reviewRequestPath),
    review_result_artifact: toRepoRelativePath(input.reviewResultPath),
    review_summary_artifact: toRepoRelativePath(input.reviewSummaryPath),
    imported_from: toRepoRelativePath(input.importedFrom),
    review_result: input.reviewResult,
    safe_to_proceed: input.safeToProceed,
    recommended_next_gate: input.recommendedNextGate,
    review_transport: REVIEW_TRANSPORT,
    codex_invocation: CODEX_INVOCATION,
    human_decision_required: true,
  };
}

export async function importCodexPlanReview(
  input: ImportCodexPlanReviewInput,
): Promise<ImportCodexPlanReviewResult> {
  const runDir = path.resolve(input.runDir);
  await ensureRunDirExists(runDir);
  await Promise.all(REQUIRED_ARTIFACTS.map(fileName => ensureArtifactExists(runDir, fileName)));

  const reviewMarkdown = await readReviewMarkdown(input.reviewPath);
  const runId = path.basename(runDir);
  const recommendedNextGate = input.recommendedNextGate ?? null;
  const reviewRequestPath = getArtifactPath(runDir, "codex-plan-review-request.md");
  const codexPlanReviewResultPath = getArtifactPath(runDir, "codex-plan-review-result.md");
  const codexPlanReviewSummaryPath = getArtifactPath(runDir, "codex-plan-review-summary.json");

  await ensureTargetDoesNotExist(codexPlanReviewResultPath);
  await ensureTargetDoesNotExist(codexPlanReviewSummaryPath);

  await fs.writeFile(codexPlanReviewResultPath, reviewMarkdown, "utf8");
  await fs.writeFile(
    codexPlanReviewSummaryPath,
    `${JSON.stringify(
      buildReviewSummary({
        runId,
        runDir,
        reviewRequestPath,
        reviewResultPath: codexPlanReviewResultPath,
        reviewSummaryPath: codexPlanReviewSummaryPath,
        importedFrom: path.resolve(input.reviewPath),
        reviewResult: input.reviewResult,
        safeToProceed: input.safeToProceed,
        recommendedNextGate,
      }),
      null,
      2,
    )}\n`,
    "utf8",
  );

  return {
    runId,
    runDir,
    codexPlanReviewResultPath,
    codexPlanReviewSummaryPath,
    reviewResult: input.reviewResult,
    safeToProceed: input.safeToProceed,
    recommendedNextGate,
  };
}
