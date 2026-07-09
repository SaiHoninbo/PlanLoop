import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCodexHandoffCompilerCli } from "../src/orchestrator/codexHandoffCompilerCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-codex-handoff-compiler-"));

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

test("runCodexHandoffCompilerCli creates a codex execution handoff and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nImplement the next bounded slice.\n", "utf8");
      await fs.writeFile(
        path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"),
        [
          "# Cross-Repo Acceleration Candidate Pack",
          "",
          "## Candidate Allowed Files",
          "- src/orchestrator/codexHandoffCompiler.ts",
          "- src/orchestrator/codexHandoffCompilerCli.ts",
          "",
          "## Negative Scope",
          "- scripts/*",
          "- src/index.ts",
        ].join("\n"),
        "utf8",
      );
      await fs.writeFile(
        path.join(tempDir, "execution-mode-decision.md"),
        [
          "# Execution Mode Decision",
          "",
          "## Selected Candidate Mode",
          "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          "",
          "## Fallback Mode",
          "PLAN_THEN_IMPLEMENT",
          "",
          "## Fast Lane Assessment",
          "fast_lane_decision: ELIGIBLE",
          "fast_lane_repo_truth_requirement: REQUIRED_AT_EXECUTION_PREFLIGHT",
          "fast_lane_mapping: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          "fast_lane_rejection_code: none",
          "",
          "## Fast Lane Reason",
          "Fast Lane is eligible because the slice is bounded and low risk.",
          "",
          "## Risk Inputs",
          "- bounded scope",
          "- exact allowed files",
          "",
          "## Stop Conditions",
          "- allowed files need expansion beyond the declared slice",
          "",
          "## Required Codex Validation",
          "- validate live repo truth inside the selected target repo before execution",
          "- confirm exact allowed files and forbidden files before editing",
        ].join("\n"),
        "utf8",
      );

      const capture = createIoCapture();
      const exitCode = await runCodexHandoffCompilerCli(
        [
          "--request",
          "request.md",
          "--acceleration-candidate-pack",
          "cross-repo-acceleration-candidate-pack.md",
          "--execution-mode-decision",
          "execution-mode-decision.md",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");
      assert.deepEqual(JSON.parse(capture.stdout.join("")), {
        result: "PASS",
        request: "request.md",
        output: "codex-execution-handoff.md",
      });

      const generated = await fs.readFile(path.join(tempDir, "codex-execution-handoff.md"), "utf8");
      assert.match(generated, /# Codex Execution Handoff/);
      assert.match(generated, /COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
      assert.match(generated, /PLAN_THEN_IMPLEMENT/);
      assert.match(generated, /src\/orchestrator\/codexHandoffCompiler\.ts/);
      assert.match(generated, /scripts\/\*/);
      assert.match(generated, /handoff artifact only/);
      assert.match(generated, /not authorization/);
      assert.match(generated, /not live repo truth/);
      assert.match(generated, /no-secret handoff only/);
      assert.match(generated, /must not be used to shuttle secret material/);
      assert.match(generated, /fast_lane_decision: ELIGIBLE/);
      assert.match(generated, /fast_lane_mapping: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
      assert.match(generated, /REQUIRED_AT_EXECUTION_PREFLIGHT/);
      assert.match(generated, /precheck repo truth/);
      assert.match(generated, /final closeout evidence/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCodexHandoffCompilerCli includes Fast Lane rejection context and fallback guidance when rejected", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nImplement the next bounded slice.\n", "utf8");
      await fs.writeFile(
        path.join(tempDir, "execution-mode-decision.md"),
        [
          "# Execution Mode Decision",
          "",
          "## Selected Candidate Mode",
          "PLAN_THEN_IMPLEMENT",
          "",
          "## Fallback Mode",
          "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          "",
          "## Fast Lane Assessment",
          "fast_lane_decision: REJECTED",
          "fast_lane_repo_truth_requirement: REQUIRED_AT_EXECUTION_PREFLIGHT",
          "fast_lane_mapping: none",
          "fast_lane_rejection_code: BLOCKED_FAST_LANE_NOT_ELIGIBLE",
          "",
          "## Fast Lane Reason",
          "Fast Lane is rejected because the scope is still broad.",
        ].join("\n"),
        "utf8",
      );

      const capture = createIoCapture();
      const exitCode = await runCodexHandoffCompilerCli(
        ["--request", "request.md", "--execution-mode-decision", "execution-mode-decision.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const generated = await fs.readFile(path.join(tempDir, "codex-execution-handoff.md"), "utf8");
      assert.match(generated, /fast_lane_decision: REJECTED/);
      assert.match(generated, /BLOCKED_FAST_LANE_NOT_ELIGIBLE/);
      assert.match(generated, /Use safer fallback guidance: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
      assert.doesNotMatch(generated, /certif(y|ies) live repo truth/i);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCodexHandoffCompilerCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nImplement handoff compiler.\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runCodexHandoffCompilerCli(
        ["--request", "request.md", "--output", "artifacts/handoff.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(JSON.parse(capture.stdout.join("")).output, "artifacts/handoff.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "handoff.md"), "utf8");
      assert.match(generated, /Codex Execution Handoff/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCodexHandoffCompilerCli fails when --request is missing", async () => {
  const capture = createIoCapture();
  const exitCode = await runCodexHandoffCompilerCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --request/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runCodexHandoffCompilerCli fails when optional artifact does not exist", async () => {
  await withTempDir(async tempDir => {
    await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nImplement handoff compiler.\n", "utf8");
    const capture = createIoCapture();
    const exitCode = await runCodexHandoffCompilerCli(
      [
        "--request",
        path.join(tempDir, "request.md"),
        "--repo-adapter-profile",
        path.join(tempDir, "missing-profile.md"),
      ],
      capture.io,
    );

    assert.equal(exitCode, 1);
    assert.match(capture.stderr.join(""), /Repo adapter profile markdown does not exist/i);
    assert.equal(capture.stdout.join(""), "");
  });
});

test("runCodexHandoffCompilerCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nImplement handoff compiler.\n", "utf8");
      await fs.writeFile(path.join(tempDir, "codex-execution-handoff.md"), "existing\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runCodexHandoffCompilerCli(["--request", "request.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
