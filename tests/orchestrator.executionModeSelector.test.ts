import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runExecutionModeSelectorCli } from "../src/orchestrator/executionModeSelectorCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-execution-mode-selector-"));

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

test("runExecutionModeSelectorCli creates an execution mode decision and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(
        path.join(tempDir, "request.md"),
        [
          "# Objective",
          "",
          "Implement a bounded product slice with exact allowed files and low risk.",
        ].join("\n"),
        "utf8",
      );
      await fs.writeFile(
        path.join(tempDir, "repo-adapter-profile.md"),
        "# Repo Adapter Profile\n\n- routing prior only\n",
        "utf8",
      );
      await fs.writeFile(
        path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"),
        "# Cross-Repo Acceleration Candidate Pack\n\n- exact allowed files\n- low risk\n",
        "utf8",
      );

      const capture = createIoCapture();
      const exitCode = await runExecutionModeSelectorCli(
        [
          "--request",
          "request.md",
          "--repo-adapter-profile",
          "repo-adapter-profile.md",
          "--acceleration-candidate-pack",
          "cross-repo-acceleration-candidate-pack.md",
          "--risk-input",
          "bounded implementation slice",
          "--stop-condition",
          "allowed files need expansion beyond the declared slice",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");
      assert.deepEqual(JSON.parse(capture.stdout.join("")), {
        result: "PASS",
        request: "request.md",
        output: "execution-mode-decision.md",
        selected_mode: "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
        fallback_mode: "PLAN_THEN_IMPLEMENT",
      });

      const generated = await fs.readFile(path.join(tempDir, "execution-mode-decision.md"), "utf8");
      assert.match(generated, /# Execution Mode Decision/);
      assert.match(generated, /COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
      assert.match(generated, /fast_lane_decision: ELIGIBLE/);
      assert.match(generated, /fast_lane_mapping: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
      assert.match(generated, /fast_lane_repo_truth_requirement: REQUIRED_AT_EXECUTION_PREFLIGHT/);
      assert.match(generated, /FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE is an existing execution mode/);
      assert.match(generated, /Repo adapter profile: .*repo-adapter-profile\.md/);
      assert.match(generated, /Acceleration candidate pack: .*cross-repo-acceleration-candidate-pack\.md/);
      assert.match(generated, /suggestion artifact only/);
      assert.match(generated, /not authorization/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runExecutionModeSelectorCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nPlan a combined slice.\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runExecutionModeSelectorCli(
        ["--request", "request.md", "--output", "artifacts/execution-mode.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(JSON.parse(capture.stdout.join("")).output, "artifacts/execution-mode.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "execution-mode.md"), "utf8");
      assert.match(generated, /COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runExecutionModeSelectorCli selects split mode for high-risk inputs", async () => {
  await withTempDir(async tempDir => {
    await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nTouch auth and schema paths.\n", "utf8");
    const capture = createIoCapture();
    const exitCode = await runExecutionModeSelectorCli(
      ["--request", path.join(tempDir, "request.md"), "--risk-input", "schema migration risk"],
      capture.io,
    );

    assert.equal(exitCode, 0);
    const payload = JSON.parse(capture.stdout.join(""));
    assert.equal(payload.selected_mode, "SPLIT_GATE_ONLY_WHEN_NEEDED");
    assert.equal(payload.fallback_mode, "PLAN_THEN_IMPLEMENT");
    const generated = await fs.readFile(path.join(tempDir, "execution-mode-decision.md"), "utf8");
    assert.match(generated, /fast_lane_decision: REJECTED/);
    assert.match(generated, /fast_lane_rejection_code: BLOCKED_FAST_LANE_NOT_ELIGIBLE/);
  });
});

test("runExecutionModeSelectorCli selects blocked mode only on repo-truth blocker input", async () => {
  await withTempDir(async tempDir => {
    await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nProceed if safe.\n", "utf8");
    const capture = createIoCapture();
    const exitCode = await runExecutionModeSelectorCli(
      ["--request", path.join(tempDir, "request.md"), "--risk-input", "remote diverged"],
      capture.io,
    );

    assert.equal(exitCode, 0);
    const payload = JSON.parse(capture.stdout.join(""));
    assert.equal(payload.selected_mode, "BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK");
    const generated = await fs.readFile(path.join(tempDir, "execution-mode-decision.md"), "utf8");
    assert.match(generated, /fast_lane_decision: REJECTED/);
    assert.match(generated, /fast_lane_rejection_code: BLOCKED_FAST_LANE_NOT_ELIGIBLE/);
    assert.match(generated, /does not certify live repo truth/i);
  });
});

test("runExecutionModeSelectorCli rejects Fast Lane for secret and authority signals", async () => {
  await withTempDir(async tempDir => {
    await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nProceed if safe.\n", "utf8");
    const capture = createIoCapture();
    const exitCode = await runExecutionModeSelectorCli(
      [
        "--request",
        path.join(tempDir, "request.md"),
        "--risk-input",
        "secret token tunnel credential filesystem permission execution authority",
      ],
      capture.io,
    );

    assert.equal(exitCode, 0);
    const payload = JSON.parse(capture.stdout.join(""));
    assert.equal(payload.selected_mode, "SPLIT_GATE_ONLY_WHEN_NEEDED");
    const generated = await fs.readFile(path.join(tempDir, "execution-mode-decision.md"), "utf8");
    assert.match(generated, /fast_lane_decision: REJECTED/);
    assert.match(generated, /fast_lane_rejection_code: BLOCKED_FAST_LANE_NOT_ELIGIBLE/);
  });
});

test("runExecutionModeSelectorCli fails when --request is missing", async () => {
  const capture = createIoCapture();
  const exitCode = await runExecutionModeSelectorCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --request/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runExecutionModeSelectorCli fails when optional artifact does not exist", async () => {
  await withTempDir(async tempDir => {
    await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nProceed if safe.\n", "utf8");
    const capture = createIoCapture();
    const exitCode = await runExecutionModeSelectorCli(
      [
        "--request",
        path.join(tempDir, "request.md"),
        "--repo-visibility-summary",
        path.join(tempDir, "missing-summary.md"),
      ],
      capture.io,
    );

    assert.equal(exitCode, 1);
    assert.match(capture.stderr.join(""), /Repo visibility bootstrap summary markdown does not exist/i);
    assert.equal(capture.stdout.join(""), "");
  });
});

test("runExecutionModeSelectorCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nCombined slice.\n", "utf8");
      await fs.writeFile(path.join(tempDir, "execution-mode-decision.md"), "existing\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runExecutionModeSelectorCli(["--request", "request.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runExecutionModeSelectorCli fails when a repeated flag is missing a value", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nCombined slice.\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runExecutionModeSelectorCli(
        ["--request", "request.md", "--risk-input"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required value for --risk-input/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
