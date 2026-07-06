import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CODEX_INVOCATION,
  importCodexPlanReview,
  REVIEW_RESULT_VALUES,
  REVIEW_TRANSPORT,
  type ReviewResult,
} from "./reviewImport.js";

interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

interface ParsedReviewImportArgs {
  runDir: string;
  reviewPath: string;
  reviewResult: ReviewResult;
  safeToProceed: boolean;
  recommendedNextGate?: string;
}

interface ParseError {
  error: string;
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

function parseError(message: string): ParseError {
  return { error: message };
}

function isParseError(value: unknown): value is ParseError {
  return typeof value === "object" && value !== null && "error" in value;
}

function readRequiredFlag(argv: string[], flag: "--run" | "--review" | "--result" | "--safe-to-proceed"): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }

  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    return undefined;
  }

  return value;
}

function readOptionalFlag(argv: string[], flag: "--next-gate"): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }

  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    return undefined;
  }

  return value;
}

function parseBoolean(value: string | undefined): boolean | ParseError {
  if (!value) {
    return parseError("Missing required --safe-to-proceed <true|false>.");
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  return parseError("Invalid --safe-to-proceed value. Expected true or false.");
}

function parseReviewResult(value: string | undefined): ReviewResult | ParseError {
  if (!value) {
    return parseError("Missing required --result <value>.");
  }

  if (REVIEW_RESULT_VALUES.includes(value as ReviewResult)) {
    return value as ReviewResult;
  }

  return parseError(
    `Invalid --result value. Expected one of: ${REVIEW_RESULT_VALUES.join(", ")}.`,
  );
}

function parseReviewImportArgs(argv: string[]): ParsedReviewImportArgs | string {
  const runDir = readRequiredFlag(argv, "--run");
  if (!runDir) {
    return "Missing required --run <run-dir>.";
  }

  const reviewPath = readRequiredFlag(argv, "--review");
  if (!reviewPath) {
    return "Missing required --review <markdown-file>.";
  }

  const reviewResult = parseReviewResult(readRequiredFlag(argv, "--result"));
  if (isParseError(reviewResult)) {
    return reviewResult.error;
  }

  const safeToProceed = parseBoolean(readRequiredFlag(argv, "--safe-to-proceed"));
  if (isParseError(safeToProceed)) {
    return safeToProceed.error;
  }

  const recommendedNextGate = readOptionalFlag(argv, "--next-gate");
  if (safeToProceed && !recommendedNextGate) {
    return "Missing required --next-gate <gate-name> when --safe-to-proceed is true.";
  }

  return {
    runDir,
    reviewPath,
    reviewResult,
    safeToProceed,
    recommendedNextGate,
  };
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runReviewImportCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  const parsedArgs = parseReviewImportArgs(argv);
  if (typeof parsedArgs === "string") {
    return fail(io, parsedArgs);
  }

  try {
    const result = await importCodexPlanReview({
      runDir: parsedArgs.runDir,
      reviewPath: parsedArgs.reviewPath,
      reviewResult: parsedArgs.reviewResult,
      safeToProceed: parsedArgs.safeToProceed,
      recommendedNextGate: parsedArgs.recommendedNextGate,
    });

    io.stdout(
      `${JSON.stringify(
        {
          import_result: "PASS",
          run_id: result.runId,
          run_dir: toRepoRelativePath(result.runDir),
          codex_plan_review_result: toRepoRelativePath(result.codexPlanReviewResultPath),
          codex_plan_review_summary: toRepoRelativePath(result.codexPlanReviewSummaryPath),
          review_result: result.reviewResult,
          safe_to_proceed: result.safeToProceed,
          recommended_next_gate: result.recommendedNextGate,
          review_transport: REVIEW_TRANSPORT,
          codex_invocation: CODEX_INVOCATION,
          human_decision_required: true,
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
  runReviewImportCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
