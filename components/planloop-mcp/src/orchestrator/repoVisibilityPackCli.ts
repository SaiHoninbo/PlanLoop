import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRepoVisibilityPack } from "./repoVisibilityPack.js";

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

export async function runRepoVisibilityPackCli(
  argv: string[],
  io: CliIo = defaultIo(),
): Promise<number> {
  const rootPath = readSingleFlag(argv, "--root");
  if (!rootPath) {
    return fail(io, "Missing required --root <path>.");
  }

  const mode = readSingleFlag(argv, "--mode");
  if (!mode) {
    return fail(io, "Missing required --mode <mode>.");
  }

  const outputPath = readSingleFlag(argv, "--output") ?? undefined;

  try {
    const result = await createRepoVisibilityPack({
      rootPath,
      mode,
      outputPath,
    });

    io.stdout(
      `${JSON.stringify(
        {
          result: "PASS",
          root: toRepoRelativePath(result.rootPath),
          mode: result.mode,
          output_dir: toRepoRelativePath(result.outputPath),
          artifacts: {
            repo_truth: toRepoRelativePath(result.artifacts.repoTruth),
            repo_tree: toRepoRelativePath(result.artifacts.repoTree),
            safe_files_index: toRepoRelativePath(result.artifacts.safeFilesIndex),
            bootstrap_summary: toRepoRelativePath(result.artifacts.bootstrapSummary),
            excluded_files: toRepoRelativePath(result.artifacts.excludedFiles),
            sensitive_paths_blocked: toRepoRelativePath(result.artifacts.sensitivePathsBlocked),
            full_repo_context_parts: result.artifacts.contextParts.map(toRepoRelativePath),
          },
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
  runRepoVisibilityPackCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
