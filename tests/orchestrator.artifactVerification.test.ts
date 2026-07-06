import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runOrchestratorCli } from "../src/orchestrator/cli.js";
import { runReviewRequestCli } from "../src/orchestrator/reviewRequestCli.js";
import { runReviewImportCli } from "../src/orchestrator/reviewImportCli.js";
import { runDecisionNormalizeCli } from "../src/orchestrator/decisionNormalizeCli.js";
import { runHandoffRouterCli } from "../src/orchestrator/handoffRouterCli.js";
import { runHandoffConsumerCli } from "../src/orchestrator/handoffConsumerCli.js";
import { runArtifactVerificationCli } from "../src/orchestrator/artifactVerificationCli.js";

const FIXED_DATE = new Date("2026-07-07T12:34:56.000Z");
const FIXED_SUFFIX = "deadbeef";
const RUN_ID = "20260707T123456Z-deadbeef";
const FIXTURE_DIR = path.resolve("tests/fixtures/orchestrator-chain");

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-artifact-verifier-"));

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

async function runCompletedExecutionHandoffChain(tempDir: string): Promise<string> {
  const previousCwd = process.cwd();
  process.chdir(tempDir);

  try {
    const requestPath = path.join(FIXTURE_DIR, "request.md");
    const contextPath = path.join(FIXTURE_DIR, "repo-context-pack.md");
    const planPath = path.join(FIXTURE_DIR, "plan-draft.md");
    const reviewPath = path.join(FIXTURE_DIR, "codex-review.md");

    const silentIo = {
      stdout: () => {},
      stderr: (chunk: string) => {
        throw new Error(`unexpected stderr: ${chunk}`);
      },
    };

    const newExitCode = await runOrchestratorCli(
      ["new", "--request", requestPath, "--context", contextPath, "--plan", planPath],
      {
        ...silentIo,
        now: () => FIXED_DATE,
        randomHex: () => FIXED_SUFFIX,
      },
    );
    assert.equal(newExitCode, 0);

    const runDir = path.join(tempDir, ".orchestrator", "runs", RUN_ID);

    assert.equal(
      await runReviewRequestCli(["--run", `.orchestrator/runs/${RUN_ID}`], silentIo),
      0,
    );
    assert.equal(
      await runReviewImportCli([
        "--run",
        `.orchestrator/runs/${RUN_ID}`,
        "--review",
        reviewPath,
        "--result",
        "PASS_WITH_NOTES",
        "--safe-to-proceed",
        "true",
        "--next-gate",
        "PLANLOOP_IMPLEMENTATION_GATE",
      ], silentIo),
      0,
    );
    assert.equal(
      await runDecisionNormalizeCli(["--run", `.orchestrator/runs/${RUN_ID}`], silentIo),
      0,
    );
    assert.equal(await runHandoffRouterCli(["--run", `.orchestrator/runs/${RUN_ID}`], silentIo), 0);
    assert.equal(
      await runHandoffConsumerCli(["--run", `.orchestrator/runs/${RUN_ID}`], silentIo),
      0,
    );

    return runDir;
  } finally {
    process.chdir(previousCwd);
  }
}

test("verifier passes on a complete valid EXECUTION_HANDOFF run", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runArtifactVerificationCli(["--run", `.orchestrator/runs/${RUN_ID}`], capture.io);

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        verification_result: "PASS",
        run_id: RUN_ID,
        run_dir: `.orchestrator/runs/${RUN_ID}`,
        verified_artifacts: [
          "request.md",
          "repo-context-pack.md",
          "plan-draft.md",
          "execution-handoff.md",
          "codex-plan-review-request.md",
          "codex-plan-review-result.md",
          "codex-plan-review-summary.json",
          "codex-plan-review-decision.json",
          "codex-plan-review-handoff.json",
          "execution-prep-handoff.md",
        ],
        checks_passed: [
          "artifact_presence",
          "transport_metadata",
          "decision_consistency",
          "route_alignment",
          "ownership_boundary",
          "execution_boundary",
        ],
      });

      await assert.doesNotReject(fs.access(path.join(runDir, "execution-prep-handoff.md")));
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("verifier fails when a required artifact is missing", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      for (const missingFile of [
        "codex-plan-review-summary.json",
        "codex-plan-review-decision.json",
        "codex-plan-review-handoff.json",
        "execution-prep-handoff.md",
      ]) {
        const capture = createIoCapture();
        const targetPath = path.join(runDir, missingFile);
        const backupPath = `${targetPath}.bak`;
        await fs.rename(targetPath, backupPath);

        try {
          const exitCode = await runArtifactVerificationCli(["--run", `.orchestrator/runs/${RUN_ID}`], capture.io);
          assert.equal(exitCode, 1);
          assert.match(capture.stderr.join(""), new RegExp(missingFile.replace(/\./g, "\\.")));
          assert.equal(capture.stdout.join(""), "");
        } finally {
          await fs.rename(backupPath, targetPath);
        }
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("verifier fails on transport metadata drift", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const summaryPath = path.join(runDir, "codex-plan-review-summary.json");
      const summary = JSON.parse(await fs.readFile(summaryPath, "utf8"));

      for (const mutation of [
        { review_transport: "WRONG_TRANSPORT" },
        { codex_invocation: "WRONG_INVOCATION" },
        { human_decision_required: false },
      ]) {
        const capture = createIoCapture();
        await fs.writeFile(summaryPath, `${JSON.stringify({ ...summary, ...mutation }, null, 2)}\n`, "utf8");

        const exitCode = await runArtifactVerificationCli(["--run", `.orchestrator/runs/${RUN_ID}`], capture.io);
        assert.equal(exitCode, 1);
        assert.match(capture.stderr.join(""), /review summary/i);
        assert.equal(capture.stdout.join(""), "");

        await fs.writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("verifier fails on decision and route inconsistency", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const decisionPath = path.join(runDir, "codex-plan-review-decision.json");
      const handoffPath = path.join(runDir, "codex-plan-review-handoff.json");
      const decision = JSON.parse(await fs.readFile(decisionPath, "utf8"));
      const handoff = JSON.parse(await fs.readFile(handoffPath, "utf8"));

      const cases = [
        {
          write: () =>
            fs.writeFile(
              decisionPath,
              `${JSON.stringify({ ...decision, decision_outcome: "BLOCKED" }, null, 2)}\n`,
              "utf8",
            ),
          pattern: /decision_outcome inconsistent/i,
        },
        {
          write: () =>
            fs.writeFile(
              decisionPath,
              `${JSON.stringify({ ...decision, safe_to_proceed: false }, null, 2)}\n`,
              "utf8",
            ),
          pattern: /safe_to_proceed mismatch/i,
        },
        {
          write: () =>
            fs.writeFile(
              decisionPath,
              `${JSON.stringify({ ...decision, recommended_next_gate: null }, null, 2)}\n`,
              "utf8",
            ),
          pattern: /recommended_next_gate mismatch/i,
        },
        {
          write: () =>
            fs.writeFile(
              handoffPath,
              `${JSON.stringify({ ...handoff, route_type: "HOLD_PATH" }, null, 2)}\n`,
              "utf8",
            ),
          pattern: /route_type inconsistent/i,
        },
      ];

      for (const scenario of cases) {
        const capture = createIoCapture();
        await scenario.write();

        const exitCode = await runArtifactVerificationCli(["--run", `.orchestrator/runs/${RUN_ID}`], capture.io);
        assert.equal(exitCode, 1);
        assert.match(capture.stderr.join(""), scenario.pattern);
        assert.equal(capture.stdout.join(""), "");

        await fs.writeFile(decisionPath, `${JSON.stringify(decision, null, 2)}\n`, "utf8");
        await fs.writeFile(handoffPath, `${JSON.stringify(handoff, null, 2)}\n`, "utf8");
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("verifier fails on ownership and execution boundary drift", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const executionPrepPath = path.join(runDir, "execution-prep-handoff.md");
      const executionHandoffPath = path.join(runDir, "execution-handoff.md");
      const originalExecutionPrep = await fs.readFile(executionPrepPath, "utf8");
      const originalExecutionHandoff = await fs.readFile(executionHandoffPath, "utf8");

      await fs.writeFile(
        executionPrepPath,
        originalExecutionPrep.replace("It does not authorize execution.", ""),
        "utf8",
      );
      {
        const capture = createIoCapture();
        const exitCode = await runArtifactVerificationCli(["--run", `.orchestrator/runs/${RUN_ID}`], capture.io);
        assert.equal(exitCode, 1);
        assert.match(capture.stderr.join(""), /execution-prep boundary text/i);
      }

      await fs.writeFile(executionPrepPath, originalExecutionPrep, "utf8");
      await fs.writeFile(
        executionHandoffPath,
        originalExecutionHandoff.replace("No executor has been invoked.", ""),
        "utf8",
      );
      {
        const capture = createIoCapture();
        const exitCode = await runArtifactVerificationCli(["--run", `.orchestrator/runs/${RUN_ID}`], capture.io);
        assert.equal(exitCode, 1);
        assert.match(capture.stderr.join(""), /execution-handoff boundary semantics/i);
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("verifier fails closed on unsupported non-EXECUTION_HANDOFF route", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const summaryPath = path.join(runDir, "codex-plan-review-summary.json");
      const decisionPath = path.join(runDir, "codex-plan-review-decision.json");
      const handoffPath = path.join(runDir, "codex-plan-review-handoff.json");
      const summary = JSON.parse(await fs.readFile(summaryPath, "utf8"));
      const decision = JSON.parse(await fs.readFile(decisionPath, "utf8"));
      const handoff = JSON.parse(await fs.readFile(handoffPath, "utf8"));

      await fs.writeFile(
        summaryPath,
        `${JSON.stringify(
          {
            ...summary,
            review_result: "BLOCKED",
            safe_to_proceed: false,
            recommended_next_gate: null,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      await fs.writeFile(
        decisionPath,
        `${JSON.stringify(
          {
            ...decision,
            review_result: "BLOCKED",
            decision_outcome: "BLOCKED",
            safe_to_proceed: false,
            recommended_next_gate: null,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      await fs.writeFile(
        handoffPath,
        `${JSON.stringify(
          {
            ...handoff,
            route_type: "BLOCKED_PATH",
            review_result: "BLOCKED",
            decision_outcome: "BLOCKED",
            safe_to_proceed: false,
            recommended_next_gate: null,
            route_reason: "Decision outcome BLOCKED maps to BLOCKED_PATH",
          },
          null,
          2,
        )}\n`,
        "utf8",
      );

      const capture = createIoCapture();
      const exitCode = await runArtifactVerificationCli(["--run", `.orchestrator/runs/${RUN_ID}`], capture.io);

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /unsupported route_type/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});
