import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { verifyCompletedExecutionHandoffArtifacts } from "./artifactVerification.js";
import { observeReadonlyGit } from "./readonlyGitObservation.js";
import { projectReadonlyGitSnapshot, type ProjectedSection } from "./readonlyGitMarkdownProjection.js";

interface ReviewSummary {
  run_id: string;
  run_dir: string;
  review_result: string;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  review_transport: string;
  codex_invocation: string;
  human_decision_required: boolean;
  review_request: string;
  review_result_artifact: string;
  review_summary_artifact: string;
}

interface DecisionArtifact {
  decision_source: string;
  run_id: string;
  run_dir: string;
  review_summary: string;
  review_result_artifact: string;
  review_result: string;
  decision_outcome: string;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  review_transport: string;
  codex_invocation: string;
  human_decision_required: boolean;
}

interface HandoffArtifact {
  handoff_source: string;
  created_by: string;
  run_id: string;
  run_dir: string;
  decision_artifact: string;
  review_result: string;
  decision_outcome: string;
  route_type: string;
  route_reason: string;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  human_decision_required: boolean;
}

interface RepoTruth {
  branch: string;
  head: string;
  originMain: string | null;
  observationCompleteness: "COMPLETE" | "PARTIAL";
  cleanliness: "CLEAN" | "DIRTY" | "UNKNOWN";
  headStability: "STABLE" | "CHANGED" | "UNKNOWN";
  comparisonRefStability: "STABLE" | "CHANGED" | "UNKNOWN";
  alignment: "EQUAL" | "DIFFERENT" | "UNKNOWN";
  statusSection: ProjectedSection;
  trackedSection: ProjectedSection;
  stagedSection: ProjectedSection;
}

interface FinalReportReference {
  path: string;
  result: string | null;
  formalState: string | null;
  changedFiles: string[];
  verificationPasses: string[];
}

interface ReviewPackManifest {
  review_pack_version: 1;
  run_id: string;
  run_dir: string;
  output_dir: string;
  source_artifacts: Record<string, string | null>;
  generated_artifacts: Record<string, string>;
  final_report_reference: string | null;
  product_boundary: string[];
}

export interface CreateReviewPackExportInput {
  rootPath: string;
  runDir: string;
  outputDir?: string;
  finalReportPath?: string;
}

export interface CreateReviewPackExportResult {
  runId: string;
  runDir: string;
  outputDir: string;
  artifacts: Record<string, string>;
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

function normalizeLine(line: string): string {
  return line.trim();
}

function buildBulletList(items: string[], fallback: string): string[] {
  if (items.length === 0) {
    return [`- ${fallback}`];
  }

  return items.map(item => `- ${item}`);
}

function buildObservationSection(section: ProjectedSection, emptyText: string): string[] {
  if (section.state === "COMPLETE_EMPTY") return [`- ${emptyText}`];
  if (section.state === "COMPLETE_WITH_RECORDS") return section.lines.map(line => `- ${line}`);
  return [`- Observation ${section.state.toLowerCase()}.`, ...section.commandStatus.map(line => `  - ${line}`)];
}

function extractScalar(markdown: string, key: string): string | null {
  const match = markdown.match(new RegExp(`^${key}:\\s*(.+)$`, "im"));
  return match ? match[1].trim() : null;
}

function extractIndentedBlock(markdown: string, heading: string): string[] {
  const lines = markdown.split("\n");
  const target = `${heading}:`;
  const startIndex = lines.findIndex(line => normalizeLine(line) === target);

  if (startIndex === -1) {
    return [];
  }

  const blockLines: string[] = [];
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("  ") || line.startsWith("\t")) {
      blockLines.push(normalizeLine(line));
      continue;
    }

    if (normalizeLine(line) === "") {
      continue;
    }

    break;
  }

  return blockLines;
}

function extractBlockList(markdown: string, heading: string): string[] {
  return extractIndentedBlock(markdown, heading)
    .filter(line => line.startsWith("- "))
    .map(line => line.slice(2).trim());
}

function extractVerificationPasses(markdown: string): string[] {
  return extractIndentedBlock(markdown, "verification")
    .filter(line => line.includes(": PASS"))
    .map(line => line.replace(/: PASS.*$/i, "").trim());
}

async function collectRepoTruth(rootPath: string): Promise<RepoTruth> {
  const snapshot = await observeReadonlyGit({ rootPath, comparisonRef: "origin/main" });
  const projection = projectReadonlyGitSnapshot(snapshot);
  const scalar = (result: typeof snapshot.branch): string | null => result.semanticOutputUsable && result.semanticOutcome === "RESOLVED" ? result.stdout.toString("utf8").trim() || null : null;
  return {
    branch: scalar(snapshot.branch) ?? "",
    head: scalar(snapshot.headBefore) ?? "",
    originMain: scalar(snapshot.comparisonBefore),
    observationCompleteness: snapshot.completeness,
    cleanliness: snapshot.cleanliness,
    headStability: snapshot.headStability,
    comparisonRefStability: snapshot.comparisonRefStability,
    alignment:snapshot.alignment,
    statusSection:projection.status,
    trackedSection:projection.unstagedDiff,
    stagedSection:projection.stagedDiff,
  };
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

async function ensureOutputDirDoesNotExist(dirPath: string): Promise<void> {
  try {
    await fs.stat(dirPath);
    throw new Error(`Review pack output directory already exists: ${dirPath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

async function readRequiredJson<T>(filePath: string, label: string): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Missing required artifact: ${filePath}`);
    }
    throw error;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Invalid ${label} JSON: ${filePath}`);
  }
}

async function readOptionalMarkdown(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function readFinalReportReference(finalReportPath: string | undefined): Promise<FinalReportReference | null> {
  if (!finalReportPath) {
    return null;
  }

  const resolvedPath = path.resolve(finalReportPath);
  let markdown: string;
  try {
    markdown = await fs.readFile(resolvedPath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Final report markdown does not exist: ${resolvedPath}`);
    }
    throw error;
  }

  return {
    path: resolvedPath,
    result: extractScalar(markdown, "result"),
    formalState: extractScalar(markdown, "formal_state"),
    changedFiles: extractBlockList(markdown, "changed_files"),
    verificationPasses: extractVerificationPasses(markdown),
  };
}

function buildRepoTruthMarkdown(input: { runId: string; repoTruth: RepoTruth }): string {
  return [
    "# Repo Truth",
    "",
    `run_id: ${input.runId}`,
    `branch: ${input.repoTruth.branch || "UNAVAILABLE"}`,
    `head: ${input.repoTruth.head || "UNAVAILABLE"}`,
    `origin_main: ${input.repoTruth.originMain ?? "UNAVAILABLE"}`,
    "",
    "## Observation Status",
    `repository_observation_completeness: ${input.repoTruth.observationCompleteness}`,
    `repository_cleanliness: ${input.repoTruth.cleanliness}`,
    `commit_anchor_stability: ${input.repoTruth.headStability}`,
    `comparison_ref_stability: ${input.repoTruth.comparisonRefStability}`,
    `alignment: ${input.repoTruth.alignment}`,
    "",
    "## Working Tree Snapshot",
    ...buildObservationSection(input.repoTruth.statusSection,"No working-tree entries reported by git status --short --untracked-files=all."),
    "",
    "## Tracked Diff",
    ...buildObservationSection(input.repoTruth.trackedSection,"No tracked diff reported by git diff --name-status."),
    "",
    "## Staged Diff",
    ...buildObservationSection(input.repoTruth.stagedSection,"No staged diff reported by git diff --cached --name-status."),
    "",
    "## Non-Authorization Boundary",
    "This repo truth is export-time evidence only.",
    "It is not execution authorization and it does not replace later repo-local validation.",
    "",
  ].join("\n");
}

function buildGateSummaryMarkdown(input: {
  runId: string;
  runDir: string;
  reviewSummary: ReviewSummary;
  decision: DecisionArtifact;
  handoff: HandoffArtifact;
}): string {
  return [
    "# Gate Summary",
    "",
    `run_id: ${input.runId}`,
    `run_dir: ${toRepoRelativePath(input.runDir)}`,
    `review_result: ${input.reviewSummary.review_result}`,
    `safe_to_proceed: ${String(input.reviewSummary.safe_to_proceed)}`,
    `recommended_next_gate: ${input.reviewSummary.recommended_next_gate ?? "null"}`,
    `decision_outcome: ${input.decision.decision_outcome}`,
    `route_type: ${input.handoff.route_type}`,
    `route_reason: ${input.handoff.route_reason}`,
    "",
    "## Review Transport",
    `- review_transport: ${input.reviewSummary.review_transport}`,
    `- codex_invocation: ${input.reviewSummary.codex_invocation}`,
    `- human_decision_required: ${String(input.reviewSummary.human_decision_required)}`,
    "",
    "## Artifact References",
    `- review_request: ${input.reviewSummary.review_request}`,
    `- review_result_artifact: ${input.reviewSummary.review_result_artifact}`,
    `- review_summary_artifact: ${input.reviewSummary.review_summary_artifact}`,
    `- decision_artifact: ${input.handoff.decision_artifact}`,
    "",
    "## Boundary Reminder",
    "`execution-prep-handoff.md` remains execution preparation only.",
    "This summary does not turn handoff, review, or route metadata into authorization.",
    "",
  ].join("\n");
}

function buildVerificationMarkdown(input: {
  verification: Awaited<ReturnType<typeof verifyCompletedExecutionHandoffArtifacts>>;
}): string {
  return [
    "# Verification",
    "",
    "## Verification Result",
    "PASS",
    "",
    "## Checks Passed",
    ...buildBulletList(input.verification.checksPassed, "No verification checks were recorded."),
    "",
    "## Verified Artifacts",
    ...buildBulletList(input.verification.verifiedArtifacts, "No verified artifacts were recorded."),
    "",
    "## Boundary Reminder",
    "This is export-time verification evidence for the completed execution-handoff chain only.",
    "It is not execution authorization and it does not replace later repo-local validation.",
    "",
  ].join("\n");
}

function buildChangedFilesMarkdown(input: {
  finalReport: FinalReportReference | null;
}): string {
  return [
    "# Changed Files",
    "",
    ...(input.finalReport
      ? [
          `final_report_path: ${toRepoRelativePath(input.finalReport.path)}`,
          "",
          "## Declared Changed Files",
          ...buildBulletList(
            input.finalReport.changedFiles,
            "The provided final report did not declare a changed_files block.",
          ),
          "",
          "## Declared Verification Passes",
          ...buildBulletList(
            input.finalReport.verificationPasses,
            "The provided final report did not declare verification PASS lines.",
          ),
        ]
      : [
          "No final report was supplied to the review-pack exporter.",
          "",
          "## Declared Changed Files",
          "- unavailable until a final report is referenced",
          "",
          "## Declared Verification Passes",
          "- unavailable until a final report is referenced",
        ]),
    "",
    "## Boundary Reminder",
    "This file reports declared execution closeout scope only when a final report is explicitly supplied.",
    "It does not infer changed source files from planning or handoff artifacts alone.",
    "",
  ].join("\n");
}

function buildHandoffSnapshotMarkdown(input: {
  reviewSummary: ReviewSummary;
  decision: DecisionArtifact;
  handoff: HandoffArtifact;
  executionPrepMarkdown: string | null;
}): string {
  return [
    "# Handoff Snapshot",
    "",
    `run_id: ${input.reviewSummary.run_id}`,
    `review_result: ${input.reviewSummary.review_result}`,
    `decision_outcome: ${input.decision.decision_outcome}`,
    `route_type: ${input.handoff.route_type}`,
    `recommended_next_gate: ${input.handoff.recommended_next_gate ?? "null"}`,
    "",
    "## Route Snapshot",
    `- handoff_source: ${input.handoff.handoff_source}`,
    `- created_by: ${input.handoff.created_by}`,
    `- route_reason: ${input.handoff.route_reason}`,
    `- safe_to_proceed: ${String(input.handoff.safe_to_proceed)}`,
    "",
    "## Execution Prep Snapshot",
    ...(input.executionPrepMarkdown
      ? buildBulletList(
          input.executionPrepMarkdown
            .split("\n")
            .map(normalizeLine)
            .filter(line =>
              line.startsWith("This artifact is an execution-prep handoff only.") ||
              line.startsWith("It does not authorize execution.") ||
              line.startsWith("Human approval and a separate execution gate are required") ||
              line.startsWith("route_reason:"),
            ),
          "execution-prep-handoff.md exists but no snapshot lines matched the export filter.",
        )
      : ["- execution-prep-handoff.md was not available for snapshot export."]),
    "",
    "## Boundary Reminder",
    "This snapshot is reviewer-facing context only.",
    "It does not modify upstream handoff artifacts and it does not authorize execution.",
    "",
  ].join("\n");
}

function buildFinalReportReferenceMarkdown(input: { finalReport: FinalReportReference | null }): string {
  return [
    "# Final Report Reference",
    "",
    ...(input.finalReport
      ? [
          `path: ${toRepoRelativePath(input.finalReport.path)}`,
          `result: ${input.finalReport.result ?? "not declared"}`,
          `formal_state: ${input.finalReport.formalState ?? "not declared"}`,
        ]
      : [
          "No final report reference was supplied.",
          "result: unavailable",
          "formal_state: unavailable",
        ]),
    "",
    "## Boundary Reminder",
    "A final report remains evidence only.",
    "This reference file does not parse, validate, or authorize execution closeout on its own.",
    "",
  ].join("\n");
}

export async function createReviewPackExport(
  input: CreateReviewPackExportInput,
): Promise<CreateReviewPackExportResult> {
  const runDir = path.resolve(input.runDir);
  await ensureRunDirExists(runDir);

  const runId = path.basename(runDir);
  const reviewSummaryPath = path.join(runDir, "codex-plan-review-summary.json");
  const decisionArtifactPath = path.join(runDir, "codex-plan-review-decision.json");
  const handoffArtifactPath = path.join(runDir, "codex-plan-review-handoff.json");
  const executionPrepHandoffPath = path.join(runDir, "execution-prep-handoff.md");
  const outputDir = path.resolve(
    input.outputDir ?? path.join(process.cwd(), ".orchestrator", "review-packs", runId),
  );

  const repoTruth = await collectRepoTruth(input.rootPath);
  const verification = await verifyCompletedExecutionHandoffArtifacts({ runDir });
  const [reviewSummary, decision, handoff, executionPrepMarkdown, finalReport] = await Promise.all([
    readRequiredJson<ReviewSummary>(reviewSummaryPath, "review summary"),
    readRequiredJson<DecisionArtifact>(decisionArtifactPath, "decision artifact"),
    readRequiredJson<HandoffArtifact>(handoffArtifactPath, "handoff artifact"),
    readOptionalMarkdown(executionPrepHandoffPath),
    readFinalReportReference(input.finalReportPath),
  ]);

  await ensureOutputDirDoesNotExist(outputDir);
  await fs.mkdir(outputDir, { recursive: true });

  const artifacts = {
    repo_truth: path.join(outputDir, "repo-truth.md"),
    gate_summary: path.join(outputDir, "gate-summary.md"),
    verification: path.join(outputDir, "verification.md"),
    changed_files: path.join(outputDir, "changed-files.md"),
    handoff_snapshot: path.join(outputDir, "handoff-snapshot.md"),
    final_report_reference: path.join(outputDir, "final-report-reference.md"),
    manifest: path.join(outputDir, "review-pack-manifest.json"),
  };

  const manifest: ReviewPackManifest = {
    review_pack_version: 1,
    run_id: runId,
    run_dir: toRepoRelativePath(runDir),
    output_dir: toRepoRelativePath(outputDir),
    source_artifacts: {
      review_summary: toRepoRelativePath(reviewSummaryPath),
      decision_artifact: toRepoRelativePath(decisionArtifactPath),
      handoff_artifact: toRepoRelativePath(handoffArtifactPath),
      execution_prep_handoff: executionPrepMarkdown ? toRepoRelativePath(executionPrepHandoffPath) : null,
      final_report: finalReport ? toRepoRelativePath(finalReport.path) : null,
    },
    generated_artifacts: Object.fromEntries(
      Object.entries(artifacts).map(([key, value]) => [key, toRepoRelativePath(value)]),
    ),
    final_report_reference: finalReport ? toRepoRelativePath(finalReport.path) : null,
    product_boundary: [
      "review-pack export only",
      "readonly source consumption only",
      "not authorization",
      "not control surface",
      "does not modify upstream handoff or final-report artifacts",
    ],
  };

  await Promise.all([
    fs.writeFile(artifacts.repo_truth, buildRepoTruthMarkdown({ runId, repoTruth }), "utf8"),
    fs.writeFile(
      artifacts.gate_summary,
      buildGateSummaryMarkdown({ runId, runDir, reviewSummary, decision, handoff }),
      "utf8",
    ),
    fs.writeFile(artifacts.verification, buildVerificationMarkdown({ verification }), "utf8"),
    fs.writeFile(artifacts.changed_files, buildChangedFilesMarkdown({ finalReport }), "utf8"),
    fs.writeFile(
      artifacts.handoff_snapshot,
      buildHandoffSnapshotMarkdown({ reviewSummary, decision, handoff, executionPrepMarkdown }),
      "utf8",
    ),
    fs.writeFile(
      artifacts.final_report_reference,
      buildFinalReportReferenceMarkdown({ finalReport }),
      "utf8",
    ),
    fs.writeFile(artifacts.manifest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
  ]);

  return {
    runId,
    runDir,
    outputDir,
    artifacts,
  };
}
