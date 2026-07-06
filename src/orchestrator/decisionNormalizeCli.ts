import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  normalizeCodexPlanReviewDecision,
  type DecisionOutcome,
} from "./decisionNormalize.js";

interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

function defaultIo(): CliIo {
  return {
    stdout: chunk => {
      process.stdout.write(chunk);
    },
    stderr: chunk => {
      process.stderr.write(chunk);
    },
  };
}

function fail(io: CliIo, message: string): number {
  io.stderr(`${message}\n`);
  return 1;
}

function parseRunDir(argv: string[]): string | string[] {
  const index = argv.indexOf("--run");
  if (index === -1) {
    return "Missing required --run <run-dir>.";
  }

  const runDir = argv[index + 1];
  if (!runDir || runDir.startsWith("--")) {
    return "Missing required --run <run-dir>.";
  }

  return [runDir];
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runDecisionNormalizeCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  const parsedRunDir = parseRunDir(argv);
  if (typeof parsedRunDir === "string") {
    return fail(io, parsedRunDir);
  }

  try {
    const [runDir] = parsedRunDir;
    const result = await normalizeCodexPlanReviewDecision({ runDir });

    io.stdout(
      `${JSON.stringify(
        {
          normalize_result: "PASS",
          run_id: result.runId,
          run_dir: toRepoRelativePath(result.runDir),
          review_summary: toRepoRelativePath(result.reviewSummaryPath),
          decision_artifact: toRepoRelativePath(result.decisionArtifactPath),
          review_result: result.reviewResult,
          decision_outcome: result.decisionOutcome as DecisionOutcome,
          safe_to_proceed: result.safeToProceed,
          recommended_next_gate: result.recommendedNextGate,
        },
        null,
        2,
      )}\n`,
    );

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(io, message);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDecisionNormalizeCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
