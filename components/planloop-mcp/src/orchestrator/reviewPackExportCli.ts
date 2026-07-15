import path from "node:path";
import { pathToFileURL } from "node:url";
import { createReviewPackExport } from "./reviewPackExport.js";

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

  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    return null;
  }

  return value;
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runReviewPackExportCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  const rootPath = readSingleFlag(argv, "--root");
  if (!rootPath) {
    return fail(io, "Missing required --root <path>.");
  }
  const runDir = readSingleFlag(argv, "--run");
  if (!runDir) {
    return fail(io, "Missing required --run <run-dir>.");
  }

  const outputDir = readSingleFlag(argv, "--output") ?? undefined;
  const finalReportPath = readSingleFlag(argv, "--final-report") ?? undefined;

  try {
    const result = await createReviewPackExport({
      rootPath,
      runDir,
      outputDir,
      finalReportPath,
    });

    io.stdout(
      `${JSON.stringify(
        {
          result: "PASS",
          run_id: result.runId,
          run_dir: toRepoRelativePath(result.runDir),
          output_dir: toRepoRelativePath(result.outputDir),
          artifacts: Object.fromEntries(
            Object.entries(result.artifacts).map(([key, value]) => [key, toRepoRelativePath(value)]),
          ),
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
  runReviewPackExportCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
