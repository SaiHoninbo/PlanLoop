import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runRepoAdapterProfileCli } from "../src/orchestrator/repoAdapterProfileCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-repo-adapter-profile-"));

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

test("runRepoAdapterProfileCli creates a repo adapter profile and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runRepoAdapterProfileCli(
        [
          "--repo",
          "Pixiu",
          "--routing-prior",
          "Choose this repo when the primary product outcome lands in Pixiu.",
          "--preferred-mode",
          "COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE",
          "--common-risk",
          "Customer-facing contract changes need tighter narrowing.",
          "--verification-default",
          "typecheck",
          "--verification-default",
          "relevant tests",
          "--avoid-pattern",
          "Do not treat this profile as live repo truth.",
          "--codex-reminder",
          "Read target repo rules before execution.",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");
      assert.deepEqual(JSON.parse(capture.stdout.join("")), {
        result: "PASS",
        repo: "Pixiu",
        output: "repo-adapter-profile.md",
      });

      const generated = await fs.readFile(path.join(tempDir, "repo-adapter-profile.md"), "utf8");
      assert.match(generated, /# Repo Adapter Profile/);
      assert.match(generated, /## Target Repo\nPixiu/);
      assert.match(generated, /routing prior only/);
      assert.match(generated, /not live repo truth/);
      assert.match(generated, /COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE/);
      assert.match(generated, /Customer-facing contract changes need tighter narrowing\./);
      assert.match(generated, /Read target repo rules before execution\./);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runRepoAdapterProfileCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runRepoAdapterProfileCli(
        ["--repo", "FoodTruck", "--output", "artifacts/repo-profile.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(JSON.parse(capture.stdout.join("")).output, "artifacts/repo-profile.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "repo-profile.md"), "utf8");
      assert.match(generated, /FoodTruck/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runRepoAdapterProfileCli fails when --repo is missing", async () => {
  const capture = createIoCapture();
  const exitCode = await runRepoAdapterProfileCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --repo/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runRepoAdapterProfileCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "repo-adapter-profile.md"), "existing\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runRepoAdapterProfileCli(["--repo", "Pixiu"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runRepoAdapterProfileCli fails when a repeated flag is missing a value", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runRepoAdapterProfileCli(
        ["--repo", "Pixiu", "--routing-prior"],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Missing required value for --routing-prior/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
