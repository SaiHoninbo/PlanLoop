import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { verifyCompletedExecutionHandoffArtifacts } from "./artifactVerification.js";

export interface RunExecutionGateInput {
  runDir: string;
  approvalPath: string;
}

export interface RunExecutionGateResult {
  runId: string;
  runDir: string;
  decisionArtifactPath: string;
}

interface ParsedApproval {
  approvalResult: "APPROVED";
  approvedBy: string;
  approvedAt: string;
  runId: string;
  allowedFiles: string[];
  dirtyBaseline: "clean";
  allowedDirtyFiles: string[];
  stopConditions: string[];
  forbiddenOperations: string[];
  boundaryAcknowledgement: string;
}

interface ExecutionGateDecision {
  gate_result: "AUTHORIZED";
  gate_type: "EXECUTION_AUTHORIZATION_BOUNDARY_MVP";
  created_by: "PLANLOOP_EXECUTION_GATE_MVP";
  run_id: string;
  run_dir: string;
  source_artifacts: {
    execution_prep_handoff: string;
    artifact_verification: "orchestrator:verify-artifacts";
    human_approval: string;
  };
  human_approval: {
    approval_result: "APPROVED";
    approved_by: string;
    approved_at: string;
    approval_text_present: true;
  };
  execution_scope: {
    allowed_files: string[];
    forbidden_files: string[];
    forbidden_operations: string[];
  };
  repo_safety: {
    dirty_baseline_declared: true;
    dirty_baseline: "clean";
    allowed_dirty_files: [];
    working_tree_required_clean_before_execution: true;
  };
  stop_conditions: string[];
  checks_passed: [
    "artifact_verification",
    "execution_prep_boundary",
    "human_approval_present",
    "allowed_files_present",
    "dirty_baseline_declared",
    "stop_conditions_present",
    "forbidden_operations_present",
    "no_execution_performed",
  ];
  execution_authorization: {
    authorized: true;
    authorization_scope: "allowed_files_only";
    does_not_execute: true;
    requires_separate_execution_lane: true;
  };
  no_execution_performed: true;
}

const REQUIRED_SECTION_HEADERS = [
  "# Execution Approval",
  "## Approved Run",
  "## Approved Scope",
  "## Dirty Baseline",
  "## Stop Conditions",
  "## Forbidden Operations",
  "## Boundary Acknowledgement",
] as const;

const REQUIRED_BOUNDARY_ACKNOWLEDGEMENT = [
  "I understand that execution-prep-handoff.md is not execution authorization.",
  "I authorize only the execution gate decision for the allowed files listed above.",
  "This does not perform execution.",
  "A separate execution lane is required before file edits, commits, pushes, PRs, merges, deployments, or destructive operations.",
].join("\n");

const REQUIRED_STOP_CONDITION_PATTERNS = [
  /dirty/i,
  /allowed_files|outside allowed files|outside allowed_files/i,
  /test/i,
  /package-lock/i,
  /force push|force_push/i,
] as const;

const REQUIRED_FORBIDDEN_OPERATIONS = [
  "force_push",
  "deploy",
  "merge",
  "delete_branch",
  "modify_runtime_artifacts",
] as const;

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

async function ensureFileExists(filePath: string, label: string): Promise<void> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw new Error(`${label} does not exist: ${filePath}`);
    }
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`${label} does not exist: ${filePath}`);
    }
    throw error;
  }
}

async function ensureTargetDoesNotExist(filePath: string): Promise<void> {
  try {
    await fs.access(filePath);
    throw new Error(`Execution gate decision artifact already exists: ${filePath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

function extractSection(markdown: string, heading: string, nextHeading?: string): string {
  const start = markdown.indexOf(heading);
  if (start === -1) {
    throw new Error(`Missing required approval section: ${heading}`);
  }

  const contentStart = start + heading.length;
  const end = nextHeading ? markdown.indexOf(nextHeading, contentStart) : markdown.length;
  if (nextHeading && end === -1) {
    throw new Error(`Missing required approval section: ${nextHeading}`);
  }

  return markdown.slice(contentStart, end === -1 ? markdown.length : end).trim();
}

function readRequiredScalar(sectionBody: string, key: string, label: string): string {
  const line = sectionBody
    .split("\n")
    .map(candidate => candidate.trimEnd())
    .find(candidate => candidate.startsWith(`${key}:`));
  if (!line) {
    throw new Error(`Missing required approval field: ${label}`);
  }

  const value = line.slice(`${key}:`.length).trim();
  if (!value) {
    throw new Error(`Missing required approval field: ${label}`);
  }

  return value;
}

function readListAfterLabel(sectionBody: string, label: string, fieldName: string): string[] {
  const lines = sectionBody.split("\n");
  const labelIndex = lines.findIndex(line => line.trim() === `${label}:`);
  if (labelIndex === -1) {
    throw new Error(`Missing required approval field: ${fieldName}`);
  }

  const items: string[] = [];
  for (let i = labelIndex + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      continue;
    }
    if (!trimmed.startsWith("- ")) {
      break;
    }
    items.push(trimmed.slice(2).trim());
  }

  return items;
}

function normalizeListSection(sectionBody: string): string[] {
  return sectionBody
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.startsWith("- "))
    .map(line => line.slice(2).trim())
    .filter(Boolean);
}

function validateAllowedFiles(allowedFiles: string[]): void {
  if (allowedFiles.length === 0) {
    throw new Error("Allowed files must be present and non-empty.");
  }

  for (const filePath of allowedFiles) {
    if (!filePath) {
      throw new Error("Allowed files must not contain empty strings.");
    }
    if (path.isAbsolute(filePath)) {
      throw new Error(`Allowed file must be relative: ${filePath}`);
    }
    if (filePath.includes("..")) {
      throw new Error(`Allowed file must not contain '..': ${filePath}`);
    }
    if (filePath.includes(".orchestrator/")) {
      throw new Error(`Allowed file must not target .orchestrator/**: ${filePath}`);
    }
    if (filePath.includes(".git/")) {
      throw new Error(`Allowed file must not target .git/**: ${filePath}`);
    }
    if (filePath === "**/*") {
      throw new Error("Allowed file must not be a broad root glob such as **/*.");
    }
  }
}

function validateStopConditions(stopConditions: string[]): void {
  if (stopConditions.length === 0) {
    throw new Error("Stop conditions must be present.");
  }

  for (const pattern of REQUIRED_STOP_CONDITION_PATTERNS) {
    if (!stopConditions.some(condition => pattern.test(condition))) {
      throw new Error("Stop conditions are missing a required semantic category.");
    }
  }
}

function validateForbiddenOperations(forbiddenOperations: string[]): void {
  if (forbiddenOperations.length === 0) {
    throw new Error("Forbidden operations must be present.");
  }

  for (const operation of REQUIRED_FORBIDDEN_OPERATIONS) {
    if (!forbiddenOperations.includes(operation)) {
      throw new Error(`Forbidden operations missing required entry: ${operation}`);
    }
  }
}

function parseApprovalMarkdown(markdown: string): ParsedApproval {
  for (const heading of REQUIRED_SECTION_HEADERS) {
    if (!markdown.includes(heading)) {
      throw new Error(`Missing required approval section: ${heading}`);
    }
  }

  const rootSection = extractSection(markdown, "# Execution Approval", "## Approved Run");
  const approvedRunSection = extractSection(markdown, "## Approved Run", "## Approved Scope");
  const approvedScopeSection = extractSection(markdown, "## Approved Scope", "## Dirty Baseline");
  const dirtyBaselineSection = extractSection(markdown, "## Dirty Baseline", "## Stop Conditions");
  const stopConditionsSection = extractSection(markdown, "## Stop Conditions", "## Forbidden Operations");
  const forbiddenOperationsSection = extractSection(markdown, "## Forbidden Operations", "## Boundary Acknowledgement");
  const boundarySection = extractSection(markdown, "## Boundary Acknowledgement");

  const approvalResult = readRequiredScalar(rootSection, "approval_result", "approval_result");
  if (approvalResult !== "APPROVED") {
    throw new Error("Approval result must be APPROVED.");
  }

  const approvedBy = readRequiredScalar(rootSection, "approved_by", "approved_by");
  const approvedAt = readRequiredScalar(rootSection, "approved_at", "approved_at");
  const runId = readRequiredScalar(approvedRunSection, "run_id", "run_id");
  const allowedFiles = readListAfterLabel(approvedScopeSection, "allowed_files", "allowed_files");
  validateAllowedFiles(allowedFiles);

  const dirtyBaseline = readRequiredScalar(
    dirtyBaselineSection,
    "dirty_baseline",
    "dirty_baseline",
  );
  if (dirtyBaseline !== "clean") {
    throw new Error("MVP only supports dirty_baseline: clean.");
  }

  const allowedDirtyFilesRaw = readRequiredScalar(
    dirtyBaselineSection,
    "allowed_dirty_files",
    "allowed_dirty_files",
  );
  if (allowedDirtyFilesRaw !== "[]") {
    throw new Error("MVP requires allowed_dirty_files: [].");
  }

  const stopConditions = normalizeListSection(stopConditionsSection);
  validateStopConditions(stopConditions);

  const forbiddenOperations = normalizeListSection(forbiddenOperationsSection);
  validateForbiddenOperations(forbiddenOperations);

  if (boundarySection !== REQUIRED_BOUNDARY_ACKNOWLEDGEMENT) {
    throw new Error("Boundary acknowledgement must match the required exact text.");
  }

  return {
    approvalResult: "APPROVED",
    approvedBy,
    approvedAt,
    runId,
    allowedFiles,
    dirtyBaseline: "clean",
    allowedDirtyFiles: [],
    stopConditions,
    forbiddenOperations,
    boundaryAcknowledgement: boundarySection,
  };
}

function buildDecisionArtifact(input: {
  runId: string;
  runDir: string;
  approvalPath: string;
  approval: ParsedApproval;
}): ExecutionGateDecision {
  return {
    gate_result: "AUTHORIZED",
    gate_type: "EXECUTION_AUTHORIZATION_BOUNDARY_MVP",
    created_by: "PLANLOOP_EXECUTION_GATE_MVP",
    run_id: input.runId,
    run_dir: toRepoRelativePath(input.runDir),
    source_artifacts: {
      execution_prep_handoff: "execution-prep-handoff.md",
      artifact_verification: "orchestrator:verify-artifacts",
      human_approval: toRepoRelativePath(input.approvalPath),
    },
    human_approval: {
      approval_result: "APPROVED",
      approved_by: input.approval.approvedBy,
      approved_at: input.approval.approvedAt,
      approval_text_present: true,
    },
    execution_scope: {
      allowed_files: input.approval.allowedFiles,
      forbidden_files: [".orchestrator/**", ".git/**", "package-lock.json"],
      forbidden_operations: input.approval.forbiddenOperations,
    },
    repo_safety: {
      dirty_baseline_declared: true,
      dirty_baseline: "clean",
      allowed_dirty_files: [],
      working_tree_required_clean_before_execution: true,
    },
    stop_conditions: input.approval.stopConditions,
    checks_passed: [
      "artifact_verification",
      "execution_prep_boundary",
      "human_approval_present",
      "allowed_files_present",
      "dirty_baseline_declared",
      "stop_conditions_present",
      "forbidden_operations_present",
      "no_execution_performed",
    ],
    execution_authorization: {
      authorized: true,
      authorization_scope: "allowed_files_only",
      does_not_execute: true,
      requires_separate_execution_lane: true,
    },
    no_execution_performed: true,
  };
}

export async function runExecutionGate(
  input: RunExecutionGateInput,
): Promise<RunExecutionGateResult> {
  const runDir = path.resolve(input.runDir);
  const approvalPath = path.resolve(input.approvalPath);
  await ensureRunDirExists(runDir);
  await ensureFileExists(approvalPath, "Approval file");

  const verification = await verifyCompletedExecutionHandoffArtifacts({ runDir });
  const decisionArtifactPath = path.join(runDir, "execution-gate-decision.json");
  await ensureTargetDoesNotExist(decisionArtifactPath);

  const approvalMarkdown = await fs.readFile(approvalPath, "utf8");
  const approval = parseApprovalMarkdown(approvalMarkdown);

  if (approval.runId !== verification.runId) {
    throw new Error("Approved run_id does not match the provided run.");
  }

  await fs.writeFile(
    decisionArtifactPath,
    `${JSON.stringify(
      buildDecisionArtifact({
        runId: verification.runId,
        runDir,
        approvalPath,
        approval,
      }),
      null,
      2,
    )}\n`,
    "utf8",
  );

  return {
    runId: verification.runId,
    runDir,
    decisionArtifactPath,
  };
}
