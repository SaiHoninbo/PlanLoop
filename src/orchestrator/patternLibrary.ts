import fs from "node:fs/promises";
import path from "node:path";

export interface CreatePatternLibraryInput {
  requestPath: string;
  outputPath?: string;
  executionFeedbackSummaryPath?: string;
  accelerationCandidatePackPath?: string;
  executionModeDecisionPath?: string;
  codexExecutionHandoffPath?: string;
}

export interface CreatePatternLibraryResult {
  requestPath: string;
  outputPath: string;
}

interface InputArtifact {
  label: string;
  path: string;
  content: string;
}

interface PatternEntry {
  name: string;
  appliesWhen: string;
  reuseRule: string;
  avoidRule: string;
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
    if (line.startsWith("## ")) {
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
    }
  }

  return results;
}

function buildBulletList(items: string[], fallback: string): string[] {
  if (items.length === 0) {
    return [`- ${fallback}`];
  }

  return items.map(item => `- ${item}`);
}

function containsAny(text: string, patterns: string[]): boolean {
  return patterns.some(pattern => text.includes(pattern));
}

function inferPatterns(input: {
  requestMarkdown: string;
  sourceArtifacts: InputArtifact[];
}): PatternEntry[] {
  const combinedText = [
    input.requestMarkdown,
    ...input.sourceArtifacts.map(artifact => artifact.content),
  ]
    .join("\n\n")
    .toLowerCase();

  const patterns: PatternEntry[] = [];

  if (containsAny(combinedText, ["combined_implement_verify_commit_push_close", "combined execution"])) {
    patterns.push({
      name: "Combined bounded slice",
      appliesWhen: "The slice is bounded, low-to-medium risk, and exact allowed files can stay stable through closeout.",
      reuseRule: "Prefer a combined implementation batch when repo-local truth is clean and verification is explicit.",
      avoidRule: "Do not reuse this pattern when allowed files expand, high-risk contracts enter scope, or repo-local rules require split handling.",
    });
  }

  if (containsAny(combinedText, ["browser_smoke: blocked", "browser evidence", "http route"])) {
    patterns.push({
      name: "Browser evidence fallback hygiene",
      appliesWhen: "UI-adjacent work closes with tests or HTTP verification but live browser evidence is unavailable.",
      reuseRule: "Record blocked browser smoke explicitly and keep substitute evidence separate from browser-evidence claims.",
      avoidRule: "Do not label HTTP route verification or automated tests as browser evidence.",
    });
  }

  if (containsAny(combinedText, ["exact allowed files", "allowed files need expansion", "forbidden scope"])) {
    patterns.push({
      name: "Allowed-files narrowing first",
      appliesWhen: "The main risk is scope drift rather than repo-truth failure.",
      reuseRule: "Narrow exact allowed files before widening gates or reopening governance discussion.",
      avoidRule: "Do not silently expand scope just because adjacent files look related.",
    });
  }

  if (containsAny(combinedText, ["blocked_only_on_real_repo_truth_risk", "remote diverged", "dirty tracked"])) {
    patterns.push({
      name: "Block only on real repo-truth risk",
      appliesWhen: "Live repo truth or hard repo-local constraints conflict with the planned slice.",
      reuseRule: "Use blocking only for real repo-truth risk, remote divergence, or hard rule conflict.",
      avoidRule: "Do not block merely because governance exists or because a combined path needs narrowing.",
    });
  }

  if (containsAny(combinedText, ["codex execution handoff", "execution mode decision", "repo adapter profile"])) {
    patterns.push({
      name: "Artifact chain compilation",
      appliesWhen: "Visibility, candidate, profile, and mode artifacts already exist before execution starts.",
      reuseRule: "Compile prior artifacts into a Codex-facing handoff so execution starts from a narrower context.",
      avoidRule: "Do not force Codex to restitch prior planning artifacts manually when compiled context already exists.",
    });
  }

  if (patterns.length === 0) {
    patterns.push({
      name: "No inferred reusable pattern yet",
      appliesWhen: "The provided inputs do not expose a strong reusable loop pattern.",
      reuseRule: "Capture clearer closure or planning artifacts before trying to generalize.",
      avoidRule: "Do not overfit one-off artifacts into a reusable default without stable evidence.",
    });
  }

  return patterns;
}

function buildPatternLibraryMarkdown(input: {
  requestMarkdown: string;
  sourceArtifacts: InputArtifact[];
  patterns: PatternEntry[];
}): string {
  const patternBlocks = input.patterns.flatMap(pattern => [
    `### ${pattern.name}`,
    `- applies_when: ${pattern.appliesWhen}`,
    `- reuse_rule: ${pattern.reuseRule}`,
    `- avoid_rule: ${pattern.avoidRule}`,
    "",
  ]);

  return [
    "# Pattern Library",
    "",
    "## Objective Context",
    input.requestMarkdown.trim(),
    "",
    "## Purpose",
    "This artifact distills reusable acceleration patterns from prior planning, handoff, and feedback artifacts.",
    "It is meant to speed up the next GPT to Codex loop by preserving what already worked and what should be avoided.",
    "",
    "## Product Boundary",
    "- reusable pattern artifact only",
    "- not authorization",
    "- not live repo truth",
    "- no-secret pattern artifact only",
    "- not target repo governance enforcement",
    "- not cross-repo execution",
    "- Codex still validates target repo state before execution",
    "",
    "## Source Artifacts Used",
    ...buildBulletList(
      input.sourceArtifacts.map(artifact => `${artifact.label}: ${artifact.path}`),
      "No optional artifacts were supplied.",
    ),
    "",
    "## Reusable Patterns",
    ...patternBlocks,
    "## Library Usage Rule",
    "Use this library as a routing and acceleration hint only.",
    "If live repo truth or repo-local constraints conflict with a stored pattern, Codex must narrow, split, or block based on the current repo state.",
    "Do not preserve secrets, credentials, or tokens as reusable patterns.",
    "",
    "## Non-Authorization Boundary",
    "This library stores reusable patterns.",
    "It must not retain secret material from prior artifacts.",
    "It does not authorize execution and does not replace repo-local validation.",
    "",
  ].join("\n");
}

export async function createPatternLibrary(
  input: CreatePatternLibraryInput,
): Promise<CreatePatternLibraryResult> {
  const requestPath = path.resolve(input.requestPath);
  const requestMarkdown = await readRequiredMarkdown(requestPath, "Request");
  const outputPath = path.resolve(
    input.outputPath ?? path.join(path.dirname(requestPath), "pattern-library.md"),
  );

  const sourceArtifacts: InputArtifact[] = [];
  const optionalArtifacts: Array<{ label: string; candidatePath?: string }> = [
    { label: "Execution feedback summary", candidatePath: input.executionFeedbackSummaryPath },
    { label: "Acceleration candidate pack", candidatePath: input.accelerationCandidatePackPath },
    { label: "Execution mode decision", candidatePath: input.executionModeDecisionPath },
    { label: "Codex execution handoff", candidatePath: input.codexExecutionHandoffPath },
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

  await ensureOutputDoesNotExist(outputPath);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const patterns = inferPatterns({
    requestMarkdown,
    sourceArtifacts,
  });

  await fs.writeFile(
    outputPath,
    buildPatternLibraryMarkdown({
      requestMarkdown,
      sourceArtifacts,
      patterns,
    }),
    "utf8",
  );

  return {
    requestPath,
    outputPath,
  };
}
