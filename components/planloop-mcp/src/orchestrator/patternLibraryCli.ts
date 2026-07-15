import path from "node:path";
import { pathToFileURL } from "node:url";
import { createPatternLibrary } from "./patternLibrary.js";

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

function readSingleFlag(argv: string[], flag: string): string | null {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return null;
  }

  return argv[index + 1] ?? null;
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runPatternLibraryCli(
  argv: string[],
  io: CliIo = defaultIo(),
): Promise<number> {
  const requestPath = readSingleFlag(argv, "--request");
  if (!requestPath) {
    return fail(io, "Missing required --request <markdown-file>.");
  }

  const outputPath = readSingleFlag(argv, "--output") ?? undefined;

  try {
    const result = await createPatternLibrary({
      requestPath,
      outputPath,
      executionFeedbackSummaryPath: readSingleFlag(argv, "--execution-feedback-summary") ?? undefined,
      accelerationCandidatePackPath: readSingleFlag(argv, "--acceleration-candidate-pack") ?? undefined,
      executionModeDecisionPath: readSingleFlag(argv, "--execution-mode-decision") ?? undefined,
      codexExecutionHandoffPath: readSingleFlag(argv, "--codex-execution-handoff") ?? undefined,
    });

    io.stdout(
      `${JSON.stringify(
        {
          result: "PASS",
          request: toRepoRelativePath(result.requestPath),
          output: toRepoRelativePath(result.outputPath),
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
  runPatternLibraryCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
