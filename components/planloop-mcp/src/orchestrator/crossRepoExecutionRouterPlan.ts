import fs from "node:fs/promises";
import path from "node:path";

export interface CreateCrossRepoExecutionRouterPlanInput {
  requestPath: string;
  outputPath?: string;
  targetRepo?: string;
  knownBaseline?: string[];
  candidateScope?: string[];
}

export interface CreateCrossRepoExecutionRouterPlanResult {
  requestPath: string;
  outputPath: string;
  targetRepo: string | null;
}

async function readRequiredMarkdown(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Request markdown does not exist: ${filePath}`);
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

function buildBulletList(items: string[], fallback: string): string[] {
  if (items.length === 0) {
    return [`- ${fallback}`];
  }

  return items.map(item => `- ${item}`);
}

function buildCrossRepoExecutionPlanMarkdown(input: {
  objectiveMarkdown: string;
  targetRepo: string | null;
  knownBaseline: string[];
  candidateScope: string[];
}): string {
  const targetRepo =
    input.targetRepo ?? "Codex must identify the validated target repo during repo-local validation.";
  const baselineLines = buildBulletList(
    input.knownBaseline,
    "No baseline was predeclared. Codex must derive it from live repo truth.",
  );
  const candidateScopeLines = buildBulletList(
    input.candidateScope,
    "No candidate scope was predeclared. Codex must narrow exact allowed files.",
  );

  return [
    "# Cross-Repo Planning, Repo-Local Execution",
    "",
    "## Objective",
    input.objectiveMarkdown.trim(),
    "",
    "## Operating Model",
    "GPT routes across repos.",
    "Codex executes inside the validated target repo.",
    "Final execution is the fastest path that survives repo-local validation.",
    "",
    "## GPT Acceleration Candidate",
    "This section is an acceleration candidate, not authorization.",
    "Recommended approach:",
    "- Start from the product or engineering objective, not from repo-local governance expansion.",
    "- Prefer the lightest safe execution mode that can survive repo-local checks.",
    "- Merge adjacent low-risk work only when the target repo can validate one bounded batch cleanly.",
    "- Avoid governance docs unless the target repo lacks a necessary boundary for this specific work.",
    "",
    "## Target Repo Routing",
    `Recommended target repo: ${targetRepo}`,
    "Reason:",
    "- Choose the repo where the primary product or engineering outcome actually lands.",
    "- Treat repo-specific governance rules as adapter input, not as the global process.",
    "- Planning may compare multiple repos, but execution must happen inside one validated target repo only.",
    "Alternative repos considered:",
    "- Defer any repo that adds governance density without being the true implementation target.",
    "",
    "## Work Type Classification",
    "Primary type:",
    "- implementation / bugfix / refactor / docs / governance / audit",
    "Risk level:",
    "- low / medium / high",
    "",
    "## Suggested Lightest Safe Mode",
    "Candidate mode:",
    "- FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
    "- COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
    "- PLAN_THEN_IMPLEMENT",
    "- SPLIT_GATE_ONLY_WHEN_NEEDED",
    "- BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK",
    "This mode must be validated by Codex after repo-local precheck.",
    "",
    "## Candidate Allowed Files",
    "Candidate only, subject to Codex validation:",
    ...candidateScopeLines,
    "",
    "## Known Repo Baseline",
    ...baselineLines,
    "",
    "## Codex Repo-Local Constraint Checks",
    "Before execution, Codex must read and enforce:",
    "- AGENTS.md",
    "- README",
    "- relevant docs",
    "- package scripts",
    "- tests",
    "- existing governance or review patterns",
    "Codex must run:",
    "- git branch --show-current",
    "- git rev-parse HEAD",
    "- git rev-parse origin/main",
    "- git status --short --untracked-files=all",
    "- git diff --name-status",
    "- git diff --cached --name-status",
    "",
    "## Codex Narrowing Rules",
    "If GPT's acceleration candidate conflicts with repo-local constraints, Codex must:",
    "- narrow scope",
    "- split work",
    "- block execution",
    "- or request a revised plan",
    "Codex must not treat this plan as execution authorization.",
    "",
    "## Stop Conditions",
    "Stop if:",
    "- dirty baseline conflicts with this work",
    "- staged files exist unexpectedly",
    "- remote diverged",
    "- target repo rules conflict with proposed scope",
    "- allowed files need expansion",
    "- browser evidence is required but unavailable",
    "- auth / payment / migration / destructive data path is touched",
    "",
    "## Verification Requirements",
    "Minimum:",
    "- lint / typecheck if available",
    "- build if available",
    "- relevant tests",
    "- browser evidence only if actually obtained",
    "Do not claim browser evidence from HTTP route tests.",
    "",
    "## Execution Closure Requirements",
    "Codex must report:",
    "- result",
    "- formal state",
    "- branch",
    "- HEAD",
    "- origin/main",
    "- changed files",
    "- verification results",
    "- browser evidence status",
    "- tracked dirty after",
    "- staged files after",
    "- commit hash",
    "- push status",
    "",
    "## Non-Authorization Boundary",
    "This plan is a product and implementation planning artifact.",
    "It supports planning across repos and execution inside one validated target repo.",
    "It is not execution authorization.",
    "GPT may propose aggressive acceleration candidates.",
    "Codex must still enforce repo-local constraints before execution.",
    "",
  ].join("\n");
}

export async function createCrossRepoExecutionRouterPlan(
  input: CreateCrossRepoExecutionRouterPlanInput,
): Promise<CreateCrossRepoExecutionRouterPlanResult> {
  const requestPath = path.resolve(input.requestPath);
  const requestMarkdown = await readRequiredMarkdown(requestPath);
  const outputPath = path.resolve(
    input.outputPath ?? path.join(path.dirname(requestPath), "cross-repo-execution-plan.md"),
  );

  await ensureOutputDoesNotExist(outputPath);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  await fs.writeFile(
    outputPath,
    buildCrossRepoExecutionPlanMarkdown({
      objectiveMarkdown: requestMarkdown,
      targetRepo: input.targetRepo ?? null,
      knownBaseline: input.knownBaseline ?? [],
      candidateScope: input.candidateScope ?? [],
    }),
    "utf8",
  );

  return {
    requestPath,
    outputPath,
    targetRepo: input.targetRepo ?? null,
  };
}
