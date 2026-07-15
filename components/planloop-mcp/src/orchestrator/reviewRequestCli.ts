import path from "node:path";
import { pathToFileURL } from "node:url";
import { createCodexPlanReviewRequest } from "./reviewRequest.js";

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
  if (!runDir) {
    return "Missing required --run <run-dir>.";
  }

  return [runDir];
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runReviewRequestCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  const parsedRunDir = parseRunDir(argv);
  if (typeof parsedRunDir === "string") {
    return fail(io, parsedRunDir);
  }

  try {
    const [runDir] = parsedRunDir;
    const result = await createCodexPlanReviewRequest({ runDir });

    io.stdout(
      `${JSON.stringify(
        {
          result: "PASS",
          run_id: result.runId,
          run_dir: toRepoRelativePath(result.runDir),
          codex_plan_review_request: toRepoRelativePath(result.codexPlanReviewRequestPath),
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
  runReviewRequestCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
