import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { type RouteType, ROUTE_TYPE_VALUES } from "./handoffRouter.js";

interface HandoffArtifact {
  handoff_artifact_version: number;
  handoff_source: string;
  created_by: string;
  run_id: string;
  run_dir: string;
  decision_artifact: string;
  review_result: string;
  decision_outcome: string;
  route_type: RouteType;
  route_reason: string;
  safe_to_proceed: boolean;
  recommended_next_gate: string | null;
  human_decision_required: boolean;
}

export interface ConsumeHandoffInput {
  runDir: string;
}

export interface ConsumeHandoffResult {
  runId: string;
  runDir: string;
  handoffArtifactPath: string;
  downstreamArtifactPath: string;
  decisionOutcome: string;
  routeType: RouteType;
  recommendedNextGate: string | null;
}

const DOWNSTREAM_FILE_NAMES: Record<RouteType, string> = {
  EXECUTION_HANDOFF: "execution-prep-handoff.md",
  HOLD_PATH: "hold-path.md",
  BLOCKED_PATH: "blocked-path.md",
  REVISION_PATH: "revision-request.md",
  REJECTED_PATH: "rejected-path.md",
};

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

async function readHandoffArtifact(runDir: string): Promise<{ path: string; handoff: HandoffArtifact }> {
  const handoffArtifactPath = path.join(runDir, "codex-plan-review-handoff.json");

  let handoffRaw: string;
  try {
    handoffRaw = await fs.readFile(handoffArtifactPath, "utf8");
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      throw new Error(`Missing required artifact: ${handoffArtifactPath}`);
    }
    throw error;
  }

  let handoff: unknown;
  try {
    handoff = JSON.parse(handoffRaw);
  } catch {
    throw new Error(`Invalid handoff artifact JSON: ${handoffArtifactPath}`);
  }

  validateHandoffArtifact(handoff, handoffArtifactPath);
  return { path: handoffArtifactPath, handoff };
}

function validateHandoffArtifact(
  handoff: unknown,
  handoffArtifactPath: string,
): asserts handoff is HandoffArtifact {
  if (!handoff || typeof handoff !== "object") {
    throw new Error(`Invalid handoff artifact JSON: ${handoffArtifactPath}`);
  }

  const candidate = handoff as Record<string, unknown>;
  if (typeof candidate.run_id !== "string" || candidate.run_id.length === 0) {
    throw new Error(`Invalid handoff artifact: missing run_id in ${handoffArtifactPath}`);
  }

  if (!ROUTE_TYPE_VALUES.includes(candidate.route_type as RouteType)) {
    throw new Error(`Invalid handoff artifact: unsupported route_type in ${handoffArtifactPath}`);
  }

  if (typeof candidate.safe_to_proceed !== "boolean") {
    throw new Error(
      `Invalid handoff artifact: safe_to_proceed must be boolean in ${handoffArtifactPath}`,
    );
  }

  if (
    candidate.recommended_next_gate !== null &&
    typeof candidate.recommended_next_gate !== "string"
  ) {
    throw new Error(
      `Invalid handoff artifact: recommended_next_gate must be string|null in ${handoffArtifactPath}`,
    );
  }
}

async function ensureTargetDoesNotExist(filePath: string): Promise<void> {
  try {
    await fs.access(filePath);
    throw new Error(`Downstream artifact already exists: ${filePath}`);
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

function buildSourceSnapshotLines(handoff: HandoffArtifact): string[] {
  return [
    "## Source Handoff Snapshot",
    `handoff_source: ${handoff.handoff_source}`,
    `source_created_by: ${handoff.created_by}`,
    `review_result: ${handoff.review_result}`,
    `safe_to_proceed: ${handoff.safe_to_proceed}`,
    `route_reason: ${handoff.route_reason}`,
  ];
}

function buildExecutionPrepHandoffMarkdown(handoff: HandoffArtifact): string {
  return [
    "# Execution Prep Handoff",
    "",
    `run_id: ${handoff.run_id}`,
    `run_dir: ${handoff.run_dir}`,
    `decision_outcome: ${handoff.decision_outcome}`,
    `route_type: ${handoff.route_type}`,
    `recommended_next_gate: ${handoff.recommended_next_gate ?? "null"}`,
    "",
    "This artifact is an execution-prep handoff only.",
    "It does not authorize execution.",
    "Human approval and a separate execution gate are required before any file edits, commits, pushes, PRs, merges, deployments, or destructive operations.",
    "",
    ...buildSourceSnapshotLines(handoff),
    "",
  ].join("\n");
}

function buildGenericRouteMarkdown(
  title: string,
  intro: string,
  handoff: HandoffArtifact,
): string {
  return [
    `# ${title}`,
    "",
    `run_id: ${handoff.run_id}`,
    `run_dir: ${handoff.run_dir}`,
    `decision_outcome: ${handoff.decision_outcome}`,
    `route_type: ${handoff.route_type}`,
    `recommended_next_gate: ${handoff.recommended_next_gate ?? "null"}`,
    "",
    intro,
    "",
    ...buildSourceSnapshotLines(handoff),
    "",
  ].join("\n");
}

function buildDownstreamMarkdown(handoff: HandoffArtifact): string {
  switch (handoff.route_type) {
    case "EXECUTION_HANDOFF":
      return buildExecutionPrepHandoffMarkdown(handoff);
    case "HOLD_PATH":
      return buildGenericRouteMarkdown(
        "Hold Path",
        "This route remains on hold and requires additional manual review or follow-up before any later execution gate.",
        handoff,
      );
    case "BLOCKED_PATH":
      return buildGenericRouteMarkdown(
        "Blocked Path",
        "This route is blocked and must not move forward until the blocker is resolved through a separate follow-up path.",
        handoff,
      );
    case "REVISION_PATH":
      return buildGenericRouteMarkdown(
        "Revision Request",
        "This route requires plan revision before any later execution handoff can be considered.",
        handoff,
      );
    case "REJECTED_PATH":
      return buildGenericRouteMarkdown(
        "Rejected Path",
        "This route is rejected and should move toward rejection or closeout handling rather than execution.",
        handoff,
      );
  }
}

export async function consumeHandoffToDownstreamArtifact(
  input: ConsumeHandoffInput,
): Promise<ConsumeHandoffResult> {
  const runDir = path.resolve(input.runDir);
  await ensureRunDirExists(runDir);

  const { path: handoffArtifactPath, handoff } = await readHandoffArtifact(runDir);
  const downstreamFileName = DOWNSTREAM_FILE_NAMES[handoff.route_type];
  const downstreamArtifactPath = path.join(runDir, downstreamFileName);

  await ensureTargetDoesNotExist(downstreamArtifactPath);
  await fs.writeFile(downstreamArtifactPath, buildDownstreamMarkdown(handoff), "utf8");

  return {
    runId: handoff.run_id,
    runDir,
    handoffArtifactPath,
    downstreamArtifactPath,
    decisionOutcome: handoff.decision_outcome,
    routeType: handoff.route_type,
    recommendedNextGate: handoff.recommended_next_gate,
  };
}
