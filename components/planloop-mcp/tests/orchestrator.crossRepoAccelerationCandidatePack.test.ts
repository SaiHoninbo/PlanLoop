import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCrossRepoAccelerationCandidatePackCli } from "../src/orchestrator/crossRepoAccelerationCandidatePackCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-cross-repo-pack-"));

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

test("runCrossRepoAccelerationCandidatePackCli creates an acceleration candidate pack and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(
        path.join(tempDir, "request.md"),
        "# Objective\n\nShip a bounded product slice in the right repo.\n",
        "utf8",
      );
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        [
          "--request",
          "request.md",
          "--preferred-target-repo",
          "FoodTruck",
          "--target-repo-candidate",
          "FoodTruck",
          "--target-repo-candidate",
          "Pixiu",
          "--known-baseline",
          "main == origin/main",
          "--candidate-scope",
          "src/orders.ts",
          "--negative-scope",
          "docs/governance/**",
          "--evidence-default",
          "typecheck",
          "--evidence-default",
          "relevant tests",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        result: "PASS",
        request: "request.md",
        output: "cross-repo-acceleration-candidate-pack.md",
        preferred_target_repo: "FoodTruck",
      });

      const generated = await fs.readFile(
        path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"),
        "utf8",
      );
      assert.match(generated, /# Cross-Repo Acceleration Candidate Pack/);
      assert.match(generated, /GPT attacks by expanding plausible acceleration paths\./);
      assert.match(generated, /Codex defends by enforcing repo-local constraints inside one validated target repo\./);
      assert.match(generated, /FoodTruck/);
      assert.match(generated, /Pixiu/);
      assert.match(generated, /docs\/governance\/\*\*/);
      assert.match(generated, /typecheck/);
      assert.match(generated, /relevant tests/);
      assert.match(generated, /Codex should not block merely because governance exists\./);
      assert.match(generated, /selected_mode/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        ["--request", "request.md", "--output", "artifacts/candidate-pack.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.output, "artifacts/candidate-pack.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "candidate-pack.md"), "utf8");
      assert.match(generated, /# Cross-Repo Acceleration Candidate Pack/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli fails when --request is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runCrossRepoAccelerationCandidatePackCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --request/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runCrossRepoAccelerationCandidatePackCli fails when request markdown does not exist", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runCrossRepoAccelerationCandidatePackCli(["--request", "missing.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Request markdown does not exist/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      await fs.writeFile(path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"), "existing\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(["--request", "request.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runCrossRepoAccelerationCandidatePackCli fails when a repeated flag is missing a value", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nRefine a product slice.\n", "utf8");
      const capture = createIoCapture();

      const exitCode = await runCrossRepoAccelerationCandidatePackCli(
        ["--request", "request.md", "--negative-scope"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required value for --negative-scope/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
