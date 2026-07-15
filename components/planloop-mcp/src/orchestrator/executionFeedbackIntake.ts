import fs from "node:fs/promises";
import path from "node:path";

export interface CreateExecutionFeedbackSummaryInput {
  closurePath: string;
  outputPath?: string;
}

export interface CreateExecutionFeedbackSummaryResult {
  closurePath: string;
  outputPath: string;
}

function normalizeLine(line: string): string {
  return line.trim();
}

async function readRequiredMarkdown(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Closure markdown does not exist: ${filePath}`);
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

function buildBulletList(items: string[], fallback: string): string[] {
  if (items.length === 0) {
    return [`- ${fallback}`];
  }

  return items.map(item => `- ${item}`);
}

function inferScopeNarrowing(markdown: string): string[] {
  const changedFiles = extractBlockList(markdown, "changed_files");
  if (changedFiles.length > 0) {
    return [`Codex closed the slice with ${changedFiles.length} changed files inside the accepted scope.`];
  }

  return [];
}

function inferReusablePattern(markdown: string): string {
  const result = extractScalar(markdown, "result");
  const browserSmokeStatus = extractScalar(markdown, "browser_smoke");

  if (result?.startsWith("PASS") && browserSmokeStatus === "BLOCKED") {
    return "Use automated verification plus explicit browser-evidence blockage when the UI-adjacent slice closes cleanly without live browser access.";
  }

  if (result?.startsWith("PASS")) {
    return "Prefer a combined implementation slice when repo-local verification and exact allowed files are sufficient to close in one batch.";
  }

  return "No reusable pattern inferred from the closure record.";
}

function inferNextRecommendation(markdown: string): string {
  const browserSmokeStatus = extractScalar(markdown, "browser_smoke");

  if (browserSmokeStatus === "BLOCKED") {
    return "Do not require browser evidence by default for the next similar slice unless the changed surface or repo-local rules explicitly require it.";
  }

  return "Use this feedback to narrow the next acceleration candidate before Codex reruns repo-local validation.";
}

function buildExecutionFeedbackSummaryMarkdown(input: {
  closureMarkdown: string;
}): string {
  const targetRepo = extractScalar(input.closureMarkdown, "target_repo");
  const originalObjective = extractScalar(input.closureMarkdown, "objective");
  const gptProposedMode = extractScalar(input.closureMarkdown, "candidate_mode");
  const codexSelectedMode =
    extractScalar(input.closureMarkdown, "selected_mode") ?? extractScalar(input.closureMarkdown, "formal_state");
  const filesAccepted = extractBlockList(input.closureMarkdown, "changed_files");
  const filesRejected = extractBlockList(input.closureMarkdown, "rejected_files");
  const blockersEncountered = extractBlockList(input.closureMarkdown, "blocking_reason");
  const verificationActuallyUsed = extractVerificationPasses(input.closureMarkdown);
  const browserEvidenceStatus = extractScalar(input.closureMarkdown, "browser_smoke");
  const scopeNarrowing = inferScopeNarrowing(input.closureMarkdown);
  const reusablePattern = inferReusablePattern(input.closureMarkdown);
  const nextRecommendation = inferNextRecommendation(input.closureMarkdown);

  return [
    "# Execution Feedback Summary",
    "",
    "## Target Repo",
    targetRepo ?? "not declared in closure record",
    "",
    "## Original Objective",
    originalObjective ?? "not declared in closure record",
    "",
    "## GPT Proposed Mode",
    gptProposedMode ?? "not declared in closure record",
    "",
    "## Codex Selected Mode",
    codexSelectedMode ?? "not declared in closure record",
    "",
    "## Scope Narrowing",
    ...buildBulletList(scopeNarrowing, "No explicit narrowing was inferred from the closure record."),
    "",
    "## Files Accepted",
    ...buildBulletList(filesAccepted, "No accepted file list was declared in the closure record."),
    "",
    "## Files Rejected",
    ...buildBulletList(filesRejected, "No rejected file list was declared in the closure record."),
    "",
    "## Verification Actually Used",
    ...buildBulletList(
      verificationActuallyUsed,
      "No verification PASS lines were parsed from the closure record.",
    ),
    "",
    "## Blockers Encountered",
    ...buildBulletList(blockersEncountered, "No blockers were declared in the closure record."),
    "",
    "## Browser Evidence Status",
    browserEvidenceStatus ?? "not declared in closure record",
    "",
    "## Reusable Pattern",
    reusablePattern,
    "",
    "## Next Acceleration Recommendation",
    nextRecommendation,
    "",
    "## Non-Authorization Boundary",
    "This summary is feedback intake only.",
    "It does not override repo-local truth, target repo rules, or Codex execution constraints.",
    "",
  ].join("\n");
}

export async function createExecutionFeedbackSummary(
  input: CreateExecutionFeedbackSummaryInput,
): Promise<CreateExecutionFeedbackSummaryResult> {
  const closurePath = path.resolve(input.closurePath);
  const closureMarkdown = await readRequiredMarkdown(closurePath);
  const outputPath = path.resolve(
    input.outputPath ?? path.join(path.dirname(closurePath), "execution-feedback-summary.md"),
  );

  await ensureOutputDoesNotExist(outputPath);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(
    outputPath,
    buildExecutionFeedbackSummaryMarkdown({
      closureMarkdown,
    }),
    "utf8",
  );

  return {
    closurePath,
    outputPath,
  };
}
