import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createOrchestratorRunArtifacts } from "./runArtifacts.js";

interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  now?: () => Date;
  randomHex?: () => string;
}

interface ParsedNewCommandArgs {
  requestPath: string;
  contextPath: string;
  planPath: string;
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

function readRequiredFlag(argv: string[], flag: "--request" | "--context" | "--plan"): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }

  return argv[index + 1];
}

function parseNewCommandArgs(argv: string[]): ParsedNewCommandArgs | string {
  const requestPath = readRequiredFlag(argv, "--request");
  if (!requestPath) {
    return "Missing required --request <file>.";
  }

  const contextPath = readRequiredFlag(argv, "--context");
  if (!contextPath) {
    return "Missing required --context <file>.";
  }

  const planPath = readRequiredFlag(argv, "--plan");
  if (!planPath) {
    return "Missing required --plan <file>.";
  }

  return {
    requestPath,
    contextPath,
    planPath,
  };
}

async function readMarkdownFile(filePath: string): Promise<string> {
  return fs.readFile(path.resolve(filePath), "utf8");
}

function toRepoRelativePath(filePath: string): string {
  return path.relative(process.cwd(), filePath);
}

export async function runOrchestratorCli(argv: string[], io: CliIo = defaultIo()): Promise<number> {
  const [subcommand, ...restArgs] = argv;

  if (subcommand !== "new") {
    return fail(io, `Unsupported subcommand: ${subcommand ?? "(missing)"}`);
  }

  const parsedArgs = parseNewCommandArgs(restArgs);
  if (typeof parsedArgs === "string") {
    return fail(io, parsedArgs);
  }

  try {
    const [requestMarkdown, repoContextPackMarkdown, planDraftMarkdown] = await Promise.all([
      readMarkdownFile(parsedArgs.requestPath),
      readMarkdownFile(parsedArgs.contextPath),
      readMarkdownFile(parsedArgs.planPath),
    ]);

    const result = await createOrchestratorRunArtifacts({
      requestMarkdown,
      repoContextPackMarkdown,
      planDraftMarkdown,
      now: io.now,
      randomHex: io.randomHex,
    });

    io.stdout(
      `${JSON.stringify(
        {
          run_id: result.runId,
          run_dir: toRepoRelativePath(result.runDir),
          artifacts: {
            request: toRepoRelativePath(result.filePaths.request),
            repo_context_pack: toRepoRelativePath(result.filePaths.repoContextPack),
            plan_draft: toRepoRelativePath(result.filePaths.planDraft),
            execution_handoff: toRepoRelativePath(result.filePaths.executionHandoff),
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
  runOrchestratorCli(process.argv.slice(2))
    .then(exitCode => {
      process.exit(exitCode);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
