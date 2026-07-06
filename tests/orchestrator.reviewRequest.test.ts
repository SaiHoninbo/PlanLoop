import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runReviewRequestCli } from "../src/orchestrator/reviewRequestCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-review-request-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function createRunDir(tempDir: string, runId = "20260707T123456Z-deadbeef") {
  const runDir = path.join(tempDir, ".orchestrator", "runs", runId);
  await fs.mkdir(runDir, { recursive: true });

  await fs.writeFile(path.join(runDir, "request.md"), "# Request\n\nUser wants X.\n", "utf8");
  await fs.writeFile(
    path.join(runDir, "repo-context-pack.md"),
    "# Repo Context\n\nCurrent repo context.\n",
    "utf8",
  );
  await fs.writeFile(path.join(runDir, "plan-draft.md"), "# Plan Draft\n\nDo steps A and B.\n", "utf8");
  await fs.writeFile(
    path.join(runDir, "execution-handoff.md"),
    "# Execution Handoff\n\nExisting execution artifact.\n",
    "utf8",
  );

  return { runId, runDir };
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

test("runReviewRequestCli generates codex plan review handoff and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runId, runDir } = await createRunDir(tempDir);
      const capture = createIoCapture();

      const beforeExecutionHandoff = await fs.readFile(
        path.join(runDir, "execution-handoff.md"),
        "utf8",
      );

      const exitCode = await runReviewRequestCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        result: "PASS",
        run_id: runId,
        run_dir: `.orchestrator/runs/${runId}`,
        codex_plan_review_request: `.orchestrator/runs/${runId}/codex-plan-review-request.md`,
      });

      const generated = await fs.readFile(
        path.join(runDir, "codex-plan-review-request.md"),
        "utf8",
      );
      assert.match(generated, /# Codex Plan Review Request/);
      assert.match(generated, /You are Codex plan reviewer only\./);
      assert.match(generated, /## Current Request/);
      assert.match(generated, /## Repo Context/);
      assert.match(generated, /## Plan Draft/);
      assert.match(generated, /## Forbidden Behavior/);
      assert.match(generated, /no file edits/i);
      assert.match(generated, /no shell execution/i);
      assert.match(generated, /no commit/i);
      assert.match(generated, /no push/i);
      assert.match(generated, /no PR/i);
      assert.match(generated, /no implementation/i);

      assert.equal(
        await fs.readFile(path.join(runDir, "execution-handoff.md"), "utf8"),
        beforeExecutionHandoff,
      );
      assert.equal(
        await fs.readFile(path.join(runDir, "request.md"), "utf8"),
        "# Request\n\nUser wants X.\n",
      );
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewRequestCli fails when --run is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewRequestCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --run/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewRequestCli fails when the run directory does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const missingRun = ".orchestrator/runs/does-not-exist";

      const exitCode = await runReviewRequestCli(["--run", missingRun], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Run directory does not exist/i);
      assert.match(capture.stderr.join(""), /does-not-exist/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewRequestCli fails when request.md is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      await fs.rm(path.join(runDir, "request.md"));
      const capture = createIoCapture();

      const exitCode = await runReviewRequestCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required artifact:/);
      assert.match(capture.stderr.join(""), /request\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewRequestCli fails when repo-context-pack.md is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      await fs.rm(path.join(runDir, "repo-context-pack.md"));
      const capture = createIoCapture();

      const exitCode = await runReviewRequestCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /repo-context-pack\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewRequestCli fails when plan-draft.md is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      await fs.rm(path.join(runDir, "plan-draft.md"));
      const capture = createIoCapture();

      const exitCode = await runReviewRequestCli(
        ["--run", path.relative(tempDir, runDir)],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /plan-draft\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
