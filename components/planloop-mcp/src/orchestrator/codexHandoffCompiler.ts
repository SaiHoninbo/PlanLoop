import fs from "node:fs/promises";
import path from "node:path";

export interface CreateCodexExecutionHandoffInput {
  requestPath: string;
  outputPath?: string;
  repoAdapterProfilePath?: string;
  accelerationCandidatePackPath?: string;
  repoVisibilitySummaryPath?: string;
  executionModeDecisionPath?: string;
}

export interface CreateCodexExecutionHandoffResult {
  requestPath: string;
  outputPath: string;
}

interface InputArtifact {
  label: string;
  path: string;
  content: string;
}

function normalizeLine(line: string): string {
  return line.trim();
}

async function readRequiredMarkdown(filePath: string, label: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`${label} markdown does not exist: ${filePath}`);
    }
    throw error;
  }
}

async function ensureOutputDoesNotExist(filePath: string): Promise<void> {
  try {
    await fs.stat(filePath);
    throw new Error(`Output artifact already exists: ${filePath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

function extractScalar(markdown: string, heading: string): string | null {
  const lines = markdown.split("\n");
  const headingIndex = lines.findIndex(line => normalizeLine(line) === heading);
  if (headingIndex === -1) {
    return null;
  }

  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const line = normalizeLine(lines[index]);
    if (line === "") {
      continue;
    }

    if (line.startsWith("#")) {
      return null;
    }

    return line;
  }

  return null;
}

function extractSectionList(markdown: string, heading: string): string[] {
  const lines = markdown.split("\n");
  const headingIndex = lines.findIndex(line => normalizeLine(line) === heading);
  if (headingIndex === -1) {
    return [];
  }

  const results: string[] = [];
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = normalizeLine(raw);

    if (line === "") {
      if (results.length > 0) {
        break;
      }
      continue;
    }

    if (line.startsWith("## ")) {
      break;
    }

    if (line.startsWith("- ")) {
      results.push(line.slice(2).trim());
      continue;
    }

    if (results.length > 0 && raw.startsWith("  ")) {
      results[results.length - 1] = `${results[results.length - 1]} ${line}`;
      continue;
    }
  }

  return results;
}

function extractSectionKeyValues(markdown: string, heading: string): Record<string, string> {
  const lines = markdown.split("\n");
  const headingIndex = lines.findIndex(line => normalizeLine(line) === heading);
  if (headingIndex === -1) {
    return {};
  }

  const result: Record<string, string> = {};
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const line = normalizeLine(lines[index]);

    if (line === "") {
      continue;
    }

    if (line.startsWith("## ")) {
      break;
    }

    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    if (key && value) {
      result[key] = value;
    }
  }

  return result;
}

function buildBulletList(items: string[], fallback: string): string[] {
  if (items.length === 0) {
    return [`- ${fallback}`];
  }

  return items.map(item => `- ${item}`);
}

function buildCodexExecutionHandoffMarkdown(input: {
  requestMarkdown: string;
  sourceArtifacts: InputArtifact[];
  selectedMode: string | null;
  fallbackMode: string | null;
  fastLaneDecision: string | null;
  fastLaneMapping: string | null;
  fastLaneRejectionCode: string | null;
  fastLaneRepoTruthRequirement: string | null;
  fastLaneReason: string | null;
  allowedFiles: string[];
  forbiddenScope: string[];
  riskInputs: string[];
  stopConditions: string[];
  codexValidation: string[];
}): string {
  return [
    "# Codex Execution Handoff",
    "",
    "## Objective",
    input.requestMarkdown.trim(),
    "",
    "## Purpose",
    "This artifact compiles prior planning artifacts into a single Codex-facing execution handoff.",
    "It is designed to reduce handoff friction, not to skip repo-local validation.",
    "",
    "## Product Boundary",
    "- handoff artifact only",
    "- not authorization",
    "- not live repo truth",
    "- no-secret handoff only",
    "- not target repo governance enforcement",
    "- not cross-repo execution",
    "- Codex still validates target repo state before execution",
    "",
    "## Source Artifacts Used",
    ...buildBulletList(
      input.sourceArtifacts.map(artifact => `${artifact.label}: ${artifact.path}`),
      "No optional planning artifacts were supplied.",
    ),
    "",
    "## Selected Candidate Mode",
    input.selectedMode ?? "not predeclared; Codex must infer from repo-local validation",
    "",
    "## Fallback Mode",
    input.fallbackMode ?? "not predeclared; Codex must choose the lightest safe fallback",
    "",
    "## Fast Lane Assessment",
    `fast_lane_decision: ${input.fastLaneDecision ?? "not provided"}`,
    `fast_lane_repo_truth_requirement: ${input.fastLaneRepoTruthRequirement ?? "REQUIRED_AT_EXECUTION_PREFLIGHT"}`,
    `fast_lane_mapping: ${input.fastLaneMapping ?? "none"}`,
    `fast_lane_rejection_code: ${input.fastLaneRejectionCode ?? "none"}`,
    "",
    input.fastLaneReason ?? "No explicit Fast Lane assessment reason was parsed from the source artifacts.",
    "",
    "## Fast Lane Guidance",
    ...(input.fastLaneDecision === "ELIGIBLE"
      ? [
          "Fast Lane is eligible as selector-level metadata only.",
          "Eligible Fast Lane maps to COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE.",
          "- precheck repo truth",
          "- lock allowed files",
          "- implement within allowed files only",
          "- verify",
          "- forbidden diff / scope check",
          "- commit",
          "- push",
          "- final closeout evidence",
        ]
      : [
          "Fast Lane is rejected for this slice.",
          `Use safer fallback guidance: ${input.fallbackMode ?? "Codex must choose the lightest safe fallback"}`,
          "Do not treat this handoff as live repo truth certification or execution authorization.",
        ]),
    "",
    "## Narrowed Allowed Files Candidate",
    ...buildBulletList(
      input.allowedFiles,
      "No allowed-files candidate was parsed. Codex must define exact allowed files before editing.",
    ),
    "",
    "## Forbidden Scope Candidate",
    ...buildBulletList(
      input.forbiddenScope,
      "No forbidden scope was parsed. Codex must declare forbidden files before editing.",
    ),
    "",
    "## Risk Inputs",
    ...buildBulletList(
      input.riskInputs,
      "No explicit risk inputs were parsed from the source artifacts.",
    ),
    "",
    "## Stop Conditions",
    ...buildBulletList(
      input.stopConditions,
      "No explicit stop conditions were parsed from the source artifacts.",
    ),
    "",
    "## Required Codex Validation",
    ...buildBulletList(
      input.codexValidation,
      "Validate repo-local truth, allowed files, target repo rules, and verification before execution.",
    ),
    "",
    "## Codex Execution Reminder",
    "Codex should treat this handoff as compiled context, not as permission.",
    "If target repo truth conflicts with the handoff, Codex must narrow, split, or block based on repo-local rules.",
    "If source artifacts appear to contain secrets, credentials, or tokens, stop and remove that material from the handoff path before execution.",
    "",
    "## Non-Authorization Boundary",
    "This handoff does not authorize execution.",
    "It must not be used to shuttle secret material between planning and execution steps.",
    "It only compiles planning artifacts so Codex can start from a narrower, more stable execution context.",
    "",
  ].join("\n");
}

export async function createCodexExecutionHandoff(
  input: CreateCodexExecutionHandoffInput,
): Promise<CreateCodexExecutionHandoffResult> {
  const requestPath = path.resolve(input.requestPath);
  const requestMarkdown = await readRequiredMarkdown(requestPath, "Request");
  const outputPath = path.resolve(
    input.outputPath ?? path.join(path.dirname(requestPath), "codex-execution-handoff.md"),
  );

  const sourceArtifacts: InputArtifact[] = [];
  const optionalArtifacts: Array<{ label: string; candidatePath?: string }> = [
    { label: "Repo adapter profile", candidatePath: input.repoAdapterProfilePath },
    { label: "Acceleration candidate pack", candidatePath: input.accelerationCandidatePackPath },
    { label: "Repo visibility bootstrap summary", candidatePath: input.repoVisibilitySummaryPath },
    { label: "Execution mode decision", candidatePath: input.executionModeDecisionPath },
  ];

  for (const artifact of optionalArtifacts) {
    if (!artifact.candidatePath) {
      continue;
    }

    const resolvedPath = path.resolve(artifact.candidatePath);
    sourceArtifacts.push({
      label: artifact.label,
      path: resolvedPath,
      content: await readRequiredMarkdown(resolvedPath, artifact.label),
    });
  }

  const accelerationPack = sourceArtifacts.find(artifact => artifact.label === "Acceleration candidate pack")?.content;
  const modeDecision = sourceArtifacts.find(artifact => artifact.label === "Execution mode decision")?.content;

  const allowedFiles = accelerationPack
    ? extractSectionList(accelerationPack, "## Candidate Allowed Files")
    : [];
  const forbiddenScope = accelerationPack
    ? extractSectionList(accelerationPack, "## Negative Scope")
    : [];
  const riskInputs = modeDecision
    ? extractSectionList(modeDecision, "## Risk Inputs")
    : [];
  const stopConditions = modeDecision
    ? extractSectionList(modeDecision, "## Stop Conditions")
    : [];
  const codexValidation = modeDecision
    ? extractSectionList(modeDecision, "## Required Codex Validation")
    : [];
  const fastLaneAssessment = modeDecision
    ? extractSectionKeyValues(modeDecision, "## Fast Lane Assessment")
    : {};
  const fastLaneReason = modeDecision
    ? extractScalar(modeDecision, "## Fast Lane Reason")
    : null;
  const selectedMode = modeDecision
    ? extractScalar(modeDecision, "## Selected Candidate Mode")
    : null;
  const fallbackMode = modeDecision
    ? extractScalar(modeDecision, "## Fallback Mode")
    : null;

  await ensureOutputDoesNotExist(outputPath);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(
    outputPath,
    buildCodexExecutionHandoffMarkdown({
      requestMarkdown,
      sourceArtifacts,
      selectedMode,
      fallbackMode,
      fastLaneDecision: fastLaneAssessment.fast_lane_decision ?? null,
      fastLaneMapping: fastLaneAssessment.fast_lane_mapping ?? null,
      fastLaneRejectionCode: fastLaneAssessment.fast_lane_rejection_code ?? null,
      fastLaneRepoTruthRequirement: fastLaneAssessment.fast_lane_repo_truth_requirement ?? null,
      fastLaneReason,
      allowedFiles,
      forbiddenScope,
      riskInputs,
      stopConditions,
      codexValidation,
    }),
    "utf8",
  );

  return {
    requestPath,
    outputPath,
  };
}
