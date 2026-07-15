import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runReviewImportCli } from "../src/orchestrator/reviewImportCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-review-import-"));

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
    path.join(runDir, "codex-plan-review-request.md"),
    "# Codex Plan Review Request\n\nReview only.\n",
    "utf8",
  );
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

test("runReviewImportCli imports review evidence and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runId, runDir } = await createRunDir(tempDir);
      const reviewPath = path.join(tempDir, "codex-review.md");
      await fs.writeFile(reviewPath, "# Codex Review\n\nPASS_WITH_NOTES\n", "utf8");
      const capture = createIoCapture();

      const beforeRequest = await fs.readFile(path.join(runDir, "codex-plan-review-request.md"), "utf8");

      const exitCode = await runReviewImportCli(
        [
          "--run",
          path.relative(tempDir, runDir),
          "--review",
          reviewPath,
          "--result",
          "PASS_WITH_NOTES",
          "--safe-to-proceed",
          "true",
          "--next-gate",
          "PLANLOOP_IMPLEMENTATION_GATE",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        import_result: "PASS",
        run_id: runId,
        run_dir: `.orchestrator/runs/${runId}`,
        codex_plan_review_result: `.orchestrator/runs/${runId}/codex-plan-review-result.md`,
        codex_plan_review_summary: `.orchestrator/runs/${runId}/codex-plan-review-summary.json`,
        review_result: "PASS_WITH_NOTES",
        safe_to_proceed: true,
        recommended_next_gate: "PLANLOOP_IMPLEMENTATION_GATE",
        review_transport: "GPT_MAC_APP_MANUAL_PASTE",
        codex_invocation: "MANUAL_EXTERNAL_CHAT",
        human_decision_required: true,
      });

      assert.equal(
        await fs.readFile(path.join(runDir, "codex-plan-review-result.md"), "utf8"),
        "# Codex Review\n\nPASS_WITH_NOTES\n",
      );

      const summary = JSON.parse(
        await fs.readFile(path.join(runDir, "codex-plan-review-summary.json"), "utf8"),
      );
      assert.equal(summary.run_id, runId);
      assert.equal(summary.run_dir, `.orchestrator/runs/${runId}`);
      assert.equal(
        summary.review_request,
        `.orchestrator/runs/${runId}/codex-plan-review-request.md`,
      );
      assert.equal(
        summary.review_result_artifact,
        `.orchestrator/runs/${runId}/codex-plan-review-result.md`,
      );
      assert.equal(
        summary.review_summary_artifact,
        `.orchestrator/runs/${runId}/codex-plan-review-summary.json`,
      );
      assert.equal(summary.imported_from, "codex-review.md");
      assert.equal(summary.review_result, "PASS_WITH_NOTES");
      assert.equal(summary.safe_to_proceed, true);
      assert.equal(summary.recommended_next_gate, "PLANLOOP_IMPLEMENTATION_GATE");
      assert.equal(summary.review_transport, "GPT_MAC_APP_MANUAL_PASTE");
      assert.equal(summary.codex_invocation, "MANUAL_EXTERNAL_CHAT");
      assert.equal(summary.human_decision_required, true);

      assert.equal(
        await fs.readFile(path.join(runDir, "codex-plan-review-request.md"), "utf8"),
        beforeRequest,
      );
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewImportCli allows safe_to_proceed false without next gate", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      const reviewPath = path.join(tempDir, "codex-review.md");
      await fs.writeFile(reviewPath, "# Codex Review\n\nBLOCKED\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runReviewImportCli(
        [
          "--run",
          path.relative(tempDir, runDir),
          "--review",
          reviewPath,
          "--result",
          "BLOCKED",
          "--safe-to-proceed",
          "false",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.recommended_next_gate, null);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewImportCli fails when --run is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewImportCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --run/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewImportCli fails when --review is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewImportCli(
    ["--run", "run-dir", "--result", "PASS", "--safe-to-proceed", "false"],
    capture.io,
  );

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --review/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewImportCli fails when --result is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewImportCli(
    ["--run", "run-dir", "--review", "review.md", "--safe-to-proceed", "false"],
    capture.io,
  );

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --result/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewImportCli fails when --safe-to-proceed is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewImportCli(
    ["--run", "run-dir", "--review", "review.md", "--result", "PASS"],
    capture.io,
  );

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --safe-to-proceed/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewImportCli fails when the run directory does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();

      const exitCode = await runReviewImportCli(
        [
          "--run",
          ".orchestrator/runs/does-not-exist",
          "--review",
          "codex-review.md",
          "--result",
          "PASS",
          "--safe-to-proceed",
          "false",
        ],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Run directory does not exist/i);
      assert.match(capture.stderr.join(""), /does-not-exist/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewImportCli fails when the review input does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      const capture = createIoCapture();

      const exitCode = await runReviewImportCli(
        [
          "--run",
          path.relative(tempDir, runDir),
          "--review",
          "missing-review.md",
          "--result",
          "PASS",
          "--safe-to-proceed",
          "false",
        ],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Review input does not exist:/);
      assert.match(capture.stderr.join(""), /missing-review\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewImportCli fails when codex-plan-review-request.md is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      await fs.rm(path.join(runDir, "codex-plan-review-request.md"));
      const reviewPath = path.join(tempDir, "codex-review.md");
      await fs.writeFile(reviewPath, "# Codex Review\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runReviewImportCli(
        [
          "--run",
          path.relative(tempDir, runDir),
          "--review",
          reviewPath,
          "--result",
          "PASS",
          "--safe-to-proceed",
          "false",
        ],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required artifact:/);
      assert.match(capture.stderr.join(""), /codex-plan-review-request\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewImportCli fails when the result enum is invalid", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewImportCli(
    [
      "--run",
      "run-dir",
      "--review",
      "review.md",
      "--result",
      "MAYBE",
      "--safe-to-proceed",
      "false",
    ],
    capture.io,
  );

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /Invalid --result value/);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewImportCli fails when safe-to-proceed is not boolean", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewImportCli(
    [
      "--run",
      "run-dir",
      "--review",
      "review.md",
      "--result",
      "PASS",
      "--safe-to-proceed",
      "maybe",
    ],
    capture.io,
  );

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /Expected true or false/);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewImportCli fails when next gate is missing for safe-to-proceed true", async () => {
  const capture = createIoCapture();

  const exitCode = await runReviewImportCli(
    [
      "--run",
      "run-dir",
      "--review",
      "review.md",
      "--result",
      "PASS",
      "--safe-to-proceed",
      "true",
    ],
    capture.io,
  );

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --next-gate/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runReviewImportCli fails closed when result artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      const reviewPath = path.join(tempDir, "codex-review.md");
      await fs.writeFile(reviewPath, "# Codex Review\n", "utf8");
      await fs.writeFile(path.join(runDir, "codex-plan-review-result.md"), "existing\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runReviewImportCli(
        [
          "--run",
          path.relative(tempDir, runDir),
          "--review",
          reviewPath,
          "--result",
          "PASS",
          "--safe-to-proceed",
          "false",
        ],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /already exists/);
      assert.match(capture.stderr.join(""), /codex-plan-review-result\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runReviewImportCli fails closed when summary artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { runDir } = await createRunDir(tempDir);
      const reviewPath = path.join(tempDir, "codex-review.md");
      await fs.writeFile(reviewPath, "# Codex Review\n", "utf8");
      await fs.writeFile(path.join(runDir, "codex-plan-review-summary.json"), "{}\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runReviewImportCli(
        [
          "--run",
          path.relative(tempDir, runDir),
          "--review",
          reviewPath,
          "--result",
          "PASS",
          "--safe-to-proceed",
          "false",
        ],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /already exists/);
      assert.match(capture.stderr.join(""), /codex-plan-review-summary\.json/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
