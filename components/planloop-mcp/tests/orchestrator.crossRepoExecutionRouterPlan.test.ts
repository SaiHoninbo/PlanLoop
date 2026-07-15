import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCrossRepoExecutionRouterPlanCli } from "../src/orchestrator/crossRepoExecutionRouterPlanCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-cross-repo-plan-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function createIoCapture() {
  const stdout: string[] = [];
  const stderr: string[] = [];

  return {
    stdout,
    stderr,
    io: {
      stdout: (chunk: string) => {
        stdout.push(chunk);
      },
      stderr: (chunk: string) => {
        stderr.push(chunk);
      },
    },
  };
}

test("runCrossRepoExecutionRouterPlanCli creates a cross-repo execution plan and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const requestPath = path.join(tempDir, "request.md");
      await fs.writeFile(
        requestPath,
        "# Objective\n\nShip a scoped product change in the best target repo.\n",
        "utf8",
      );

      const capture = createIoCapture();
      const exitCode = await runCrossRepoExecutionRouterPlanCli(
        [
          "--request",
          "request.md",
          "--target-repo",
          "Pixiu",
          "--known-baseline",
          "main == origin/main",
          "--candidate-scope",
          "src/app.ts",
          "--candidate-scope",
          "tests/app.test.ts",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        result: "PASS",
        request: "request.md",
        output: "cross-repo-execution-plan.md",
        target_repo: "Pixiu",
      });

      const generated = await fs.readFile(path.join(tempDir, "cross-repo-execution-plan.md"), "utf8");
      assert.match(generated, /# Cross-Repo Planning, Repo-Local Execution/);
      assert.match(generated, /GPT routes across repos\./);
      assert.match(generated, /Codex executes inside the validated target repo\./);
      assert.match(generated, /This section is an acceleration candidate, not authorization\./);
      assert.match(generated, /Recommended target repo: Pixiu/);
      assert.match(generated, /Planning may compare multiple repos, but execution must happen inside one validated target repo only\./);
      assert.match(generated, /main == origin\/main/);
      assert.match(generated, /src\/app\.ts/);
      assert.match(generated, /tests\/app\.test\.ts/);
      assert.match(generated, /Codex must run:/);
      assert.match(generated, /git branch --show-current/);
      assert.match(generated, /Do not claim browser evidence from HTTP route tests\./);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoExecutionRouterPlanCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoExecutionRouterPlanCli(
        ["--request", "request.md", "--output", "artifacts/router-plan.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.output, "artifacts/router-plan.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "router-plan.md"), "utf8");
      assert.match(generated, /# Cross-Repo Planning, Repo-Local Execution/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoExecutionRouterPlanCli fails when --request is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runCrossRepoExecutionRouterPlanCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --request/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runCrossRepoExecutionRouterPlanCli fails when request markdown does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runCrossRepoExecutionRouterPlanCli(["--request", "missing.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Request markdown does not exist/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoExecutionRouterPlanCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      await fs.writeFile(path.join(tempDir, "cross-repo-execution-plan.md"), "existing\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoExecutionRouterPlanCli(["--request", "request.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoExecutionRouterPlanCli fails when a repeated flag is missing a value", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoExecutionRouterPlanCli(
        ["--request", "request.md", "--candidate-scope"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required value for --candidate-scope/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
