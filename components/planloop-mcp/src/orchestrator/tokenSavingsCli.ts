import path from "node:path";
import { pathToFileURL } from "node:url";
import { createTokenSavingsSummary } from "./tokenSavings.js";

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

export async function runTokenSavingsCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  const runsPath = readSingleFlag(argv, "--runs") ?? undefined;
  const inputPath = readSingleFlag(argv, "--input") ?? undefined;
  const outputPath = readSingleFlag(argv, "--output") ?? undefined;

  try {
    const result = await createTokenSavingsSummary({
      runsPath,
      inputPath,
      outputPath,
    });

    if (result.outputPath) {
      io.stdout(`${toRepoRelativePath(result.outputPath)}\n`);
    } else {
      io.stdout(result.markdown);
      if (!result.markdown.endsWith("\n")) {
        io.stdout("\n");
      }
    }

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(io, message);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runTokenSavingsCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
