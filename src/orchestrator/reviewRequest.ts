import fs from "node:fs/promises";
import path from "node:path";

export interface CreateCodexPlanReviewRequestInput {
  runDir: string;
}

export interface CreateCodexPlanReviewRequestResult {
  runId: string;
  runDir: string;
  codexPlanReviewRequestPath: string;
}

const REQUIRED_ARTIFACTS = {
  request: "request.md",
  repoContextPack: "repo-context-pack.md",
  planDraft: "plan-draft.md",
} as const;

function getRequiredArtifactPath(runDir: string, fileName: string): string {
  return path.join(runDir, fileName);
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

async function readRequiredArtifact(runDir: string, fileName: string): Promise<string> {
  const artifactPath = getRequiredArtifactPath(runDir, fileName);

  try {
    return await fs.readFile(artifactPath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Missing required artifact: ${artifactPath}`);
    }
    throw error;
  }
}

function buildCodexPlanReviewRequestMarkdown(input: {
  requestMarkdown: string;
  repoContextPackMarkdown: string;
  planDraftMarkdown: string;
}): string {
  return [
    "# Codex Plan Review Request",
    "",
    "## Role",
    "You are Codex plan reviewer only.",
    "",
    "## Current Request",
    input.requestMarkdown.trim(),
    "",
    "## Repo Context",
    input.repoContextPackMarkdown.trim(),
    "",
    "## Plan Draft",
    input.planDraftMarkdown.trim(),
    "",
    "## Required Review Output",
    "Return a structured review with:",
    "- result",
    "- blockers",
    "- risks",
    "- missing assumptions",
    "- scope violations",
    "- recommended next gate",
    "- whether implementation is safe to proceed",
    "",
    "## Stop Conditions",
    "Stop and report BLOCKED if:",
    "- required context is missing",
    "- repo state is ambiguous",
    "- allowed files are unclear",
    "- the plan requires implementation",
    "- the plan requires shell execution",
    "",
    "## Forbidden Behavior",
    "Do not:",
    "- no file edits",
    "- no shell execution",
    "- no commit",
    "- no push",
    "- no PR",
    "- no implementation",
    "- no artifact mutation",
    "- no inferred repo state beyond provided context",
    "",
  ].join("\n");
}

export async function createCodexPlanReviewRequest(
  input: CreateCodexPlanReviewRequestInput,
): Promise<CreateCodexPlanReviewRequestResult> {
  const runDir = path.resolve(input.runDir);
  await ensureRunDirExists(runDir);

  const [requestMarkdown, repoContextPackMarkdown, planDraftMarkdown] = await Promise.all([
    readRequiredArtifact(runDir, REQUIRED_ARTIFACTS.request),
    readRequiredArtifact(runDir, REQUIRED_ARTIFACTS.repoContextPack),
    readRequiredArtifact(runDir, REQUIRED_ARTIFACTS.planDraft),
  ]);

  const runId = path.basename(runDir);
  const codexPlanReviewRequestPath = path.join(runDir, "codex-plan-review-request.md");

  await fs.writeFile(
    codexPlanReviewRequestPath,
    buildCodexPlanReviewRequestMarkdown({
      requestMarkdown,
      repoContextPackMarkdown,
      planDraftMarkdown,
    }),
    "utf8",
  );

  return {
    runId,
    runDir,
    codexPlanReviewRequestPath,
  };
}
