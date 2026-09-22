import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { admitPlanLoopExecutionRequest } from "./executionRequestAdmission.js";

interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

function defaultIo(): CliIo {
  return {
    stdout: chunk => process.stdout.write(chunk),
    stderr: chunk => process.stderr.write(chunk),
  };
}

function fail(io: CliIo, message: string): number {
  io.stderr(`${message}\n`);
  return 1;
}

function readInputPath(argv: string[]): string | undefined {
  const index = argv.indexOf("--input");
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

export async function runExecutionRequestAdmissionCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  const inputPath = readInputPath(argv);
  if (!inputPath) return fail(io, "Missing required --input <json-file>.");

  try {
    const payload = JSON.parse(await fs.readFile(path.resolve(inputPath), "utf8")) as unknown;
    io.stdout(`${JSON.stringify(admitPlanLoopExecutionRequest(payload), null, 2)}\n`);
    return 0;
  } catch (error) {
    return fail(io, error instanceof Error ? error.message : String(error));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runExecutionRequestAdmissionCli(process.argv.slice(2))
    .then(exitCode => process.exit(exitCode))
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
