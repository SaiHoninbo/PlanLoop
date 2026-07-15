import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runExecutionFeedbackIntakeCli } from "../src/orchestrator/executionFeedbackIntakeCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-feedback-intake-"));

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

test("runExecutionFeedbackIntakeCli creates an execution feedback summary and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(
        path.join(tempDir, "closure.md"),
        [
          "result: PASS_WITH_BROWSER_SMOKE_BLOCKED",
          "formal_state: LEVEL0_CONSOLE_UX_POLISH_BATCH_CLOSED_REMOTE_ALIGNED",
          "target_repo: PlanLoopMCP",
          "candidate_mode: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          "browser_smoke: BLOCKED",
          "changed_files:",
          "  - src/index.ts",
          "  - tests/status.test.ts",
          "verification:",
          "  git_diff_check: PASS",
          "  npm_run_check: PASS",
          "  npm_test: PASS",
          "blocking_reason:",
          "  - local localhost isolation prevented stable live browser access",
          "",
        ].join("\n"),
        "utf8",
      );

      const capture = createIoCapture();
      const exitCode = await runExecutionFeedbackIntakeCli(["--closure", "closure.md"], capture.io);

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        result: "PASS",
        closure: "closure.md",
        output: "execution-feedback-summary.md",
      });

      const generated = await fs.readFile(path.join(tempDir, "execution-feedback-summary.md"), "utf8");
      assert.match(generated, /# Execution Feedback Summary/);
      assert.match(generated, /PlanLoopMCP/);
      assert.match(generated, /COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
      assert.match(generated, /src\/index\.ts/);
      assert.match(generated, /tests\/status\.test\.ts/);
      assert.match(generated, /git_diff_check/);
      assert.match(generated, /npm_run_check/);
      assert.match(generated, /npm_test/);
      assert.match(generated, /BLOCKED/);
      assert.match(generated, /live browser access/i);
      assert.match(generated, /This summary is feedback intake only\./);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runExecutionFeedbackIntakeCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "closure.md"), "result: PASS\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runExecutionFeedbackIntakeCli(
        ["--closure", "closure.md", "--output", "artifacts/feedback.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.output, "artifacts/feedback.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "feedback.md"), "utf8");
      assert.match(generated, /# Execution Feedback Summary/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runExecutionFeedbackIntakeCli fails when --closure is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runExecutionFeedbackIntakeCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --closure/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runExecutionFeedbackIntakeCli fails when closure markdown does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runExecutionFeedbackIntakeCli(["--closure", "missing.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Closure markdown does not exist/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runExecutionFeedbackIntakeCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "closure.md"), "result: PASS\n", "utf8");
      await fs.writeFile(path.join(tempDir, "execution-feedback-summary.md"), "existing\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runExecutionFeedbackIntakeCli(["--closure", "closure.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
