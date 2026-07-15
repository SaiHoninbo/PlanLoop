import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runOrchestratorCli } from "../src/orchestrator/cli.js";

const FIXED_DATE = new Date("2026-07-07T12:34:56.000Z");
const FIXED_SUFFIX = "deadbeef";

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-orchestrator-cli-"));

  try {
    return await run(tempDir);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function writeMarkdownInputs(tempDir: string) {
  const requestPath = path.join(tempDir, "request.md");
  const contextPath = path.join(tempDir, "repo-context-pack.md");
  const planPath = path.join(tempDir, "plan-draft.md");

  await fs.writeFile(requestPath, "# Request\n", "utf8");
  await fs.writeFile(contextPath, "# Context\n", "utf8");
  await fs.writeFile(planPath, "# Plan\n", "utf8");

  return { requestPath, contextPath, planPath };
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

test("runOrchestratorCli creates artifacts and prints stable repo-relative JSON", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { requestPath, contextPath, planPath } = await writeMarkdownInputs(tempDir);
      const capture = createIoCapture();

      const exitCode = await runOrchestratorCli(
        ["new", "--request", requestPath, "--context", contextPath, "--plan", planPath],
        {
          ...capture.io,
          now: () => FIXED_DATE,
          randomHex: () => FIXED_SUFFIX,
        },
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.run_id, "20260707T123456Z-deadbeef");
      assert.equal(payload.run_dir, ".orchestrator/runs/20260707T123456Z-deadbeef");
      assert.deepEqual(payload.artifacts, {
        request: ".orchestrator/runs/20260707T123456Z-deadbeef/request.md",
        repo_context_pack: ".orchestrator/runs/20260707T123456Z-deadbeef/repo-context-pack.md",
        plan_draft: ".orchestrator/runs/20260707T123456Z-deadbeef/plan-draft.md",
        execution_handoff:
          ".orchestrator/runs/20260707T123456Z-deadbeef/execution-handoff.md",
      });

      assert.equal(
        await fs.readFile(path.join(tempDir, payload.artifacts.request), "utf8"),
        "# Request\n",
      );
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runOrchestratorCli fails when --request is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runOrchestratorCli(["new", "--context", "a.md", "--plan", "b.md"], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --request/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runOrchestratorCli fails when --context is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runOrchestratorCli(["new", "--request", "a.md", "--plan", "b.md"], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --context/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runOrchestratorCli fails when --plan is missing", async () => {
  const capture = createIoCapture();

  const exitCode = await runOrchestratorCli(["new", "--request", "a.md", "--context", "b.md"], capture.io);

  assert.equal(exitCode, 1);
  assert.match(capture.stderr.join(""), /missing required --plan/i);
  assert.equal(capture.stdout.join(""), "");
});

test("runOrchestratorCli fails when an input markdown file is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { requestPath, contextPath } = await writeMarkdownInputs(tempDir);
      const capture = createIoCapture();

      const exitCode = await runOrchestratorCli(
        [
          "new",
          "--request",
          requestPath,
          "--context",
          contextPath,
          "--plan",
          path.join(tempDir, "missing-plan.md"),
        ],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /missing-plan\.md/);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("runOrchestratorCli surfaces writer collision errors clearly", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const { requestPath, contextPath, planPath } = await writeMarkdownInputs(tempDir);
      const firstCapture = createIoCapture();
      const secondCapture = createIoCapture();
      const args = ["new", "--request", requestPath, "--context", contextPath, "--plan", planPath];

      assert.equal(
        await runOrchestratorCli(args, {
          ...firstCapture.io,
          now: () => FIXED_DATE,
          randomHex: () => FIXED_SUFFIX,
        }),
        0,
      );

      assert.equal(
        await runOrchestratorCli(args, {
          ...secondCapture.io,
          now: () => FIXED_DATE,
          randomHex: () => FIXED_SUFFIX,
        }),
        1,
      );
      assert.match(secondCapture.stderr.join(""), /already exists/i);
      assert.equal(secondCapture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
