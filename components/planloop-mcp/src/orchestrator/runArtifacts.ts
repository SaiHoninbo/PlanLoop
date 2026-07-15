import fs from "node:fs/promises";
import path from "node:path";
import type {
  CreateOrchestratorRunArtifactsInput,
  CreateOrchestratorRunArtifactsResult,
  OrchestratorRunArtifactPaths,
} from "./types.js";

const RUN_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/;
const FILE_NAMES = {
  request: "request.md",
  repoContextPack: "repo-context-pack.md",
  planDraft: "plan-draft.md",
  executionHandoff: "execution-handoff.md",
} satisfies Record<keyof OrchestratorRunArtifactPaths, string>;

function formatUtcRunTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
}

function normalizeRandomHex(randomHex: string): string {
  const normalized = randomHex.trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(normalized)) {
    throw new Error("randomHex provider must return exactly 8 hexadecimal characters.");
  }

  return normalized;
}

function buildRunId(now: Date, randomHex: string): string {
  const runId = `${formatUtcRunTimestamp(now)}-${normalizeRandomHex(randomHex)}`;
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error(`Generated invalid run id: ${runId}`);
  }

  return runId;
}

function getDefaultBaseDir(): string {
  return path.resolve(process.cwd(), ".orchestrator", "runs");
}

function resolveRunDir(baseDir: string, runId: string): string {
  const resolvedBaseDir = path.resolve(baseDir);
  const runDir = path.resolve(resolvedBaseDir, runId);
  const relative = path.relative(resolvedBaseDir, runDir);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Resolved run directory escapes the orchestrator base directory.");
  }

  return runDir;
}

function buildArtifactPaths(runDir: string): OrchestratorRunArtifactPaths {
  return {
    request: path.join(runDir, FILE_NAMES.request),
    repoContextPack: path.join(runDir, FILE_NAMES.repoContextPack),
    planDraft: path.join(runDir, FILE_NAMES.planDraft),
    executionHandoff: path.join(runDir, FILE_NAMES.executionHandoff),
  };
}

function buildExecutionHandoffSkeleton(runId: string): string {
  return [
    "# Execution Handoff",
    "",
    `run_id: ${runId}`,
    "state: blocked",
    "",
    "Execution is blocked.",
    "Codex execution has not been approved.",
    "Explicit approval is required before any future execution gate.",
    "This artifact is not proof of execution.",
    "No executor has been invoked.",
    "",
  ].join("\n");
}

export async function createOrchestratorRunArtifacts(
  input: CreateOrchestratorRunArtifactsInput,
): Promise<CreateOrchestratorRunArtifactsResult> {
  const baseDir = input.baseDir ? path.resolve(input.baseDir) : getDefaultBaseDir();
  const now = input.now?.() ?? new Date();
  const randomHex = input.randomHex?.() ?? Math.random().toString(16).slice(2, 10);
  const runId = buildRunId(now, randomHex);
  const runDir = resolveRunDir(baseDir, runId);
  const filePaths = buildArtifactPaths(runDir);

  await fs.mkdir(baseDir, { recursive: true });

  try {
    await fs.mkdir(runDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Orchestrator run directory already exists: ${runDir}`);
    }
    throw error;
  }

  await Promise.all([
    fs.writeFile(filePaths.request, input.requestMarkdown, "utf8"),
    fs.writeFile(filePaths.repoContextPack, input.repoContextPackMarkdown, "utf8"),
    fs.writeFile(filePaths.planDraft, input.planDraftMarkdown, "utf8"),
    fs.writeFile(filePaths.executionHandoff, buildExecutionHandoffSkeleton(runId), "utf8"),
  ]);

  return {
    runId,
    runDir,
    filePaths,
  };
}
