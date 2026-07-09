import path from "node:path";
import { pathToFileURL } from "node:url";
import { createCrossRepoAccelerationCandidatePack } from "./crossRepoAccelerationCandidatePack.js";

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

function readRepeatedFlag(argv: string[], flag: string): string[] {
  const values: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === flag) {
      const value = argv[index + 1];
      if (!value) {
        throw new Error(`Missing required value for ${flag}.`);
      }
      values.push(value);
      index += 1;
    }
  }

  return values;
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runCrossRepoAccelerationCandidatePackCli(
  argv: string[],
  io: CliIo = defaultIo(),
): Promise<number> {
  const requestPath = readSingleFlag(argv, "--request");
  if (!requestPath) {
    return fail(io, "Missing required --request <markdown-file>.");
  }

  const outputPath = readSingleFlag(argv, "--output") ?? undefined;
  const preferredTargetRepo = readSingleFlag(argv, "--preferred-target-repo") ?? undefined;

  try {
    const result = await createCrossRepoAccelerationCandidatePack({
      requestPath,
      outputPath,
      preferredTargetRepo,
      targetRepoCandidates: readRepeatedFlag(argv, "--target-repo-candidate"),
      knownBaseline: readRepeatedFlag(argv, "--known-baseline"),
      candidateScope: readRepeatedFlag(argv, "--candidate-scope"),
      negativeScope: readRepeatedFlag(argv, "--negative-scope"),
      evidenceDefaults: readRepeatedFlag(argv, "--evidence-default"),
    });

    io.stdout(
      `${JSON.stringify(
        {
          result: "PASS",
          request: toRepoRelativePath(result.requestPath),
          output: toRepoRelativePath(result.outputPath),
          preferred_target_repo: result.preferredTargetRepo,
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
  runCrossRepoAccelerationCandidatePackCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
