import fs from "node:fs/promises";
import path from "node:path";

export interface CreateRepoAdapterProfileInput {
  repo: string;
  outputPath?: string;
  routingPrior?: string[];
  preferredModes?: string[];
  commonRisks?: string[];
  verificationDefaults?: string[];
  avoidPatterns?: string[];
  codexReminders?: string[];
}

export interface CreateRepoAdapterProfileResult {
  repo: string;
  outputPath: string;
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

function buildRepoAdapterProfileMarkdown(input: {
  repo: string;
  routingPrior: string[];
  preferredModes: string[];
  commonRisks: string[];
  verificationDefaults: string[];
  avoidPatterns: string[];
  codexReminders: string[];
}): string {
  return [
    "# Repo Adapter Profile",
    "",
    "## Target Repo",
    input.repo,
    "",
    "## Purpose",
    "This artifact is a routing prior for GPT and a narrowing hint for Codex.",
    "It helps GPT choose a plausible repo and likely execution mode before Codex performs repo-local validation.",
    "",
    "## Product Boundary",
    "This profile is intentionally narrow.",
    "- routing prior only",
    "- not live repo truth",
    "- not target repo governance enforcement",
    "- not cross-repo execution",
    "- Codex still applies target-repo rules inside the selected repo",
    "",
    "## Routing Prior",
    ...buildBulletList(
      input.routingPrior,
      "No routing prior was predeclared. GPT should state why this repo is a plausible target.",
    ),
    "",
    "## Preferred Execution Modes",
    "These are preference hints, not authorization:",
    ...buildBulletList(
      input.preferredModes,
      "No preferred mode was predeclared. Codex must choose the lightest safe mode after repo-local precheck.",
    ),
    "",
    "## Common Risk Signals",
    ...buildBulletList(
      input.commonRisks,
      "No common risks were predeclared. Codex should derive risk from live repo truth and changed surface.",
    ),
    "",
    "## Verification Defaults",
    ...buildBulletList(
      input.verificationDefaults,
      "No verification defaults were predeclared. Codex must use target-repo checks and relevant tests.",
    ),
    "",
    "## Avoid Patterns",
    ...buildBulletList(
      input.avoidPatterns,
      "Do not let this profile override repo-local constraints or accepted repo conventions.",
    ),
    "",
    "## Codex Narrowing Reminders",
    ...buildBulletList(
      input.codexReminders,
      "Codex must treat this profile as a hint and enforce repo-local rules before execution.",
    ),
    "",
    "## Non-Authorization Boundary",
    "This profile is a planning artifact only.",
    "It helps GPT route and helps Codex narrow, but it does not authorize implementation or replace repo-local validation.",
    "",
  ].join("\n");
}

export async function createRepoAdapterProfile(
  input: CreateRepoAdapterProfileInput,
): Promise<CreateRepoAdapterProfileResult> {
  const repo = input.repo.trim();
  if (repo.length === 0) {
    throw new Error("Repo name must not be empty.");
  }

  const outputPath = path.resolve(input.outputPath ?? "repo-adapter-profile.md");
  await ensureOutputDoesNotExist(outputPath);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  await fs.writeFile(
    outputPath,
    buildRepoAdapterProfileMarkdown({
      repo,
      routingPrior: input.routingPrior ?? [],
      preferredModes: input.preferredModes ?? [],
      commonRisks: input.commonRisks ?? [],
      verificationDefaults: input.verificationDefaults ?? [],
      avoidPatterns: input.avoidPatterns ?? [],
      codexReminders: input.codexReminders ?? [],
    }),
    "utf8",
  );

  return {
    repo,
    outputPath,
  };
}
