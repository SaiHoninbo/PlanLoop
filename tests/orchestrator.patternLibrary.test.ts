import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPatternLibraryCli } from "../src/orchestrator/patternLibraryCli.js";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-pattern-library-"));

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

test("runPatternLibraryCli creates a pattern library and prints stable JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nPreserve reusable acceleration patterns.\n", "utf8");
      await fs.writeFile(
        path.join(tempDir, "execution-feedback-summary.md"),
        [
          "# Execution Feedback Summary",
          "",
          "## Browser Evidence Status",
          "BLOCKED",
          "",
          "## Reusable Pattern",
          "Prefer a combined implementation slice when exact allowed files are sufficient.",
        ].join("\n"),
        "utf8",
      );
      await fs.writeFile(
        path.join(tempDir, "cross-repo-acceleration-candidate-pack.md"),
        [
          "# Cross-Repo Acceleration Candidate Pack",
          "",
          "## Candidate Allowed Files",
          "- exact allowed files",
          "",
          "## Negative Scope",
          "- scripts/*",
          "",
          "## Block Only On Real Repo Truth Risk",
          "Prefer narrowing over blocking.",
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
          "## Risk Inputs",
          "- exact allowed files",
          "- browser evidence blocked",
        ].join("\n"),
        "utf8",
      );
      await fs.writeFile(
        path.join(tempDir, "codex-execution-handoff.md"),
        "# Codex Execution Handoff\n\n## Product Boundary\n- not authorization\n",
        "utf8",
      );

      const capture = createIoCapture();
      const exitCode = await runPatternLibraryCli(
        [
          "--request",
          "request.md",
          "--execution-feedback-summary",
          "execution-feedback-summary.md",
          "--acceleration-candidate-pack",
          "cross-repo-acceleration-candidate-pack.md",
          "--execution-mode-decision",
          "execution-mode-decision.md",
          "--codex-execution-handoff",
          "codex-execution-handoff.md",
        ],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");
      assert.deepEqual(JSON.parse(capture.stdout.join("")), {
        result: "PASS",
        request: "request.md",
        output: "pattern-library.md",
      });

      const generated = await fs.readFile(path.join(tempDir, "pattern-library.md"), "utf8");
      assert.match(generated, /# Pattern Library/);
      assert.match(generated, /Combined bounded slice/);
      assert.match(generated, /Browser evidence fallback hygiene/);
      assert.match(generated, /Allowed-files narrowing first/);
      assert.match(generated, /Artifact chain compilation/);
      assert.match(generated, /not authorization/);
      assert.match(generated, /no-secret pattern artifact only/);
      assert.match(generated, /must not retain secret material/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runPatternLibraryCli supports explicit output path", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nCapture patterns.\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runPatternLibraryCli(
        ["--request", "request.md", "--output", "artifacts/patterns.md"],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(JSON.parse(capture.stdout.join("")).output, "artifacts/patterns.md");
      const generated = await fs.readFile(path.join(tempDir, "artifacts", "patterns.md"), "utf8");
      assert.match(generated, /Pattern Library/);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runPatternLibraryCli fails when --request is missing", async () => {
  const capture = createIoCapture();
  const exitCode = await runPatternLibraryCli([], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --request/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runPatternLibraryCli fails when optional artifact does not exist", async () => {
  await withTempDir(async tempDir => {
    await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nCapture patterns.\n", "utf8");
    const capture = createIoCapture();
    const exitCode = await runPatternLibraryCli(
      [
        "--request",
        path.join(tempDir, "request.md"),
        "--execution-feedback-summary",
        path.join(tempDir, "missing-summary.md"),
      ],
      capture.io,
    );

    assert.equal(exitCode, 1);
    assert.match(capture.stderr.join(""), /Execution feedback summary markdown does not exist/i);
    assert.equal(capture.stdout.join(""), "");
  });
});

test("runPatternLibraryCli fails closed when output artifact already exists", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(tempDir, "request.md"), "# Objective\n\nCapture patterns.\n", "utf8");
      await fs.writeFile(path.join(tempDir, "pattern-library.md"), "existing\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runPatternLibraryCli(["--request", "request.md"], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /Output artifact already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
