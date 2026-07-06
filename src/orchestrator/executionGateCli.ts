import path from "node:path";
import { pathToFileURL } from "node:url";
import { runExecutionGate } from "./executionGate.js";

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

function readRequiredFlag(argv: string[], flag: "--run" | "--approval"): string | undefined {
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

function parseArgs(argv: string[]): { runDir: string; approvalPath: string } | string {
  const runDir = readRequiredFlag(argv, "--run");
  if (!runDir) {
    return "Missing required --run <run-dir>.";
  }

  const approvalPath = readRequiredFlag(argv, "--approval");
  if (!approvalPath) {
    return "Missing required --approval <approval-file.md>.";
  }

  return { runDir, approvalPath };
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runExecutionGateCli(
  argv: string[],
  io: CliIo = defaultIo(),
): Promise<number> {
  const parsed = parseArgs(argv);
  if (typeof parsed === "string") {
    return fail(io, parsed);
  }

  try {
    const result = await runExecutionGate({
      runDir: parsed.runDir,
      approvalPath: parsed.approvalPath,
    });

    io.stdout(
      `${JSON.stringify(
        {
          gate_result: "AUTHORIZED",
          run_id: result.runId,
          run_dir: toRepoRelativePath(result.runDir),
          execution_gate_decision: toRepoRelativePath(result.decisionArtifactPath),
          no_execution_performed: true,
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
  runExecutionGateCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
