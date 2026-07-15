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
import { runExecutionGateCli } from "../src/orchestrator/executionGateCli.js";

const FIXED_DATE = new Date("2026-07-07T12:34:56.000Z");
const FIXED_SUFFIX = "deadbeef";
const RUN_ID = "20260707T123456Z-deadbeef";
const FIXTURE_DIR = path.resolve("tests/fixtures/orchestrator-chain");

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-execution-gate-"));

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

function buildApprovalMarkdown(overrides?: {
  rootSection?: string;
  approvedRunSection?: string;
  approvedScopeSection?: string;
  dirtyBaselineSection?: string;
  stopConditionsSection?: string;
  forbiddenOperationsSection?: string;
  boundarySection?: string;
}): string {
  return [
    overrides?.rootSection ??
      "# Execution Approval\napproval_result: APPROVED\napproved_by: md\napproved_at: 2026-07-07T12:45:00Z",
    overrides?.approvedRunSection ?? `## Approved Run\nrun_id: ${RUN_ID}`,
    overrides?.approvedScopeSection ??
      "## Approved Scope\nallowed_files:\n- src/example.ts\n- docs/example.md",
    overrides?.dirtyBaselineSection ??
      "## Dirty Baseline\ndirty_baseline: clean\nallowed_dirty_files: []",
    overrides?.stopConditionsSection ??
      "## Stop Conditions\n- If working tree is dirty beyond declared baseline, stop.\n- If diff touches files outside allowed_files, stop.\n- If tests fail, stop.\n- If package-lock.json changes without explicit approval, stop.\n- If execution requires force push, stop.",
    overrides?.forbiddenOperationsSection ??
      "## Forbidden Operations\n- force_push\n- deploy\n- merge\n- delete_branch\n- modify_runtime_artifacts",
    overrides?.boundarySection ??
      "## Boundary Acknowledgement\nI understand that execution-prep-handoff.md is not execution authorization.\nI authorize only the execution gate decision for the allowed files listed above.\nThis does not perform execution.\nA separate execution lane is required before file edits, commits, pushes, PRs, merges, deployments, or destructive operations.",
    "",
  ].join("\n\n");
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

    assert.equal(
      await runOrchestratorCli(
        ["new", "--request", requestPath, "--context", contextPath, "--plan", planPath],
        {
          ...silentIo,
          now: () => FIXED_DATE,
          randomHex: () => FIXED_SUFFIX,
        },
      ),
      0,
    );

    const runPath = `.orchestrator/runs/${RUN_ID}`;

    assert.equal(await runReviewRequestCli(["--run", runPath], silentIo), 0);
    assert.equal(
      await runReviewImportCli(
        [
          "--run",
          runPath,
          "--review",
          reviewPath,
          "--result",
          "PASS_WITH_NOTES",
          "--safe-to-proceed",
          "true",
          "--next-gate",
          "PLANLOOP_IMPLEMENTATION_GATE",
        ],
        silentIo,
      ),
      0,
    );
    assert.equal(await runDecisionNormalizeCli(["--run", runPath], silentIo), 0);
    assert.equal(await runHandoffRouterCli(["--run", runPath], silentIo), 0);
    assert.equal(await runHandoffConsumerCli(["--run", runPath], silentIo), 0);

    return path.join(tempDir, runPath);
  } finally {
    process.chdir(previousCwd);
  }
}

async function writeApprovalFile(tempDir: string, markdown: string): Promise<string> {
  const approvalPath = path.join(tempDir, "execution-approval.md");
  await fs.writeFile(approvalPath, markdown, "utf8");
  return approvalPath;
}

test("execution gate passes with valid approval", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    const approvalPath = await writeApprovalFile(tempDir, buildApprovalMarkdown());
    process.chdir(tempDir);

    try {
      const capture = createIoCapture();
      const exitCode = await runExecutionGateCli(
        ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
        capture.io,
      );

      assert.equal(exitCode, 0);
      assert.equal(capture.stderr.join(""), "");

      const payload = JSON.parse(capture.stdout.join(""));
      assert.deepEqual(payload, {
        gate_result: "AUTHORIZED",
        run_id: RUN_ID,
        run_dir: `.orchestrator/runs/${RUN_ID}`,
        execution_gate_decision: `.orchestrator/runs/${RUN_ID}/execution-gate-decision.json`,
        no_execution_performed: true,
      });

      const decision = JSON.parse(
        await fs.readFile(path.join(runDir, "execution-gate-decision.json"), "utf8"),
      );
      assert.equal(decision.gate_type, "EXECUTION_AUTHORIZATION_BOUNDARY_MVP");
      assert.equal(decision.no_execution_performed, true);
      assert.equal(decision.execution_authorization.authorized, true);
      assert.equal(decision.execution_authorization.does_not_execute, true);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate fails without artifact verification pass", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const approvalPath = await writeApprovalFile(tempDir, buildApprovalMarkdown());

      const scenarios = [
        async () => {
          const target = path.join(runDir, "execution-prep-handoff.md");
          await fs.rename(target, `${target}.bak`);
          return async () => fs.rename(`${target}.bak`, target);
        },
        async () => {
          const summaryPath = path.join(runDir, "codex-plan-review-summary.json");
          const original = await fs.readFile(summaryPath, "utf8");
          const summary = JSON.parse(original);
          await fs.writeFile(
            summaryPath,
            `${JSON.stringify({ ...summary, review_transport: "WRONG_TRANSPORT" }, null, 2)}\n`,
            "utf8",
          );
          return async () => fs.writeFile(summaryPath, original, "utf8");
        },
        async () => {
          const handoffPath = path.join(runDir, "codex-plan-review-handoff.json");
          const original = await fs.readFile(handoffPath, "utf8");
          const handoff = JSON.parse(original);
          await fs.writeFile(
            handoffPath,
            `${JSON.stringify(
              {
                ...handoff,
                decision_outcome: "BLOCKED",
                route_type: "BLOCKED_PATH",
                route_reason: "Decision outcome BLOCKED maps to BLOCKED_PATH",
                safe_to_proceed: false,
                recommended_next_gate: null,
              },
              null,
              2,
            )}\n`,
            "utf8",
          );
          return async () => fs.writeFile(handoffPath, original, "utf8");
        },
      ];

      for (const setup of scenarios) {
        const cleanup = await setup();
        try {
          const capture = createIoCapture();
          const exitCode = await runExecutionGateCli(
            ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
            capture.io,
          );
          assert.equal(exitCode, 1);
          assert.equal(capture.stdout.join(""), "");
        } finally {
          await cleanup();
        }
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate fails without human approval", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const scenarios = [
        {
          args: ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", "missing-approval.md"],
          pattern: /Approval file does not exist/i,
        },
        {
          markdown: buildApprovalMarkdown({
            rootSection:
              "# Execution Approval\napproval_result: REJECTED\napproved_by: md\napproved_at: 2026-07-07T12:45:00Z",
          }),
          pattern: /Approval result must be APPROVED/i,
        },
        {
          markdown: buildApprovalMarkdown({
            rootSection:
              "# Execution Approval\napproval_result: APPROVED\napproved_by: \napproved_at: 2026-07-07T12:45:00Z",
          }),
          pattern: /approved_by/i,
        },
        {
          markdown: buildApprovalMarkdown({
            rootSection:
              "# Execution Approval\napproval_result: APPROVED\napproved_by: md\napproved_at: ",
          }),
          pattern: /approved_at/i,
        },
        {
          markdown: buildApprovalMarkdown({
            approvedRunSection: "## Approved Run\nrun_id: 20260707T000000Z-deadbeef",
          }),
          pattern: /run_id does not match/i,
        },
      ];

      for (const scenario of scenarios) {
        const capture = createIoCapture();
        const args =
          scenario.args ??
          [
            "--run",
            `.orchestrator/runs/${RUN_ID}`,
            "--approval",
            await writeApprovalFile(tempDir, scenario.markdown!),
          ];
        const exitCode = await runExecutionGateCli(args, capture.io);
        assert.equal(exitCode, 1);
        assert.match(capture.stderr.join(""), scenario.pattern);
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate fails on invalid allowed files", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const cases = [
        { markdown: buildApprovalMarkdown({ approvedScopeSection: "## Approved Scope\nallowed_files:" }), pattern: /non-empty/i },
        { markdown: buildApprovalMarkdown({ approvedScopeSection: "## Approved Scope\nallowed_files:\n- /absolute/path.ts" }), pattern: /relative/i },
        { markdown: buildApprovalMarkdown({ approvedScopeSection: "## Approved Scope\nallowed_files:\n- ../escape.ts" }), pattern: /must not contain '\.\.'/i },
        { markdown: buildApprovalMarkdown({ approvedScopeSection: "## Approved Scope\nallowed_files:\n- .orchestrator/runs/foo" }), pattern: /\.orchestrator/i },
        { markdown: buildApprovalMarkdown({ approvedScopeSection: "## Approved Scope\nallowed_files:\n- **/*" }), pattern: /broad root glob/i },
      ];

      for (const scenario of cases) {
        const capture = createIoCapture();
        const approvalPath = await writeApprovalFile(tempDir, scenario.markdown);
        const exitCode = await runExecutionGateCli(
          ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
          capture.io,
        );
        assert.equal(exitCode, 1);
        assert.match(capture.stderr.join(""), scenario.pattern);
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate fails on dirty baseline ambiguity", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const cases = [
        {
          markdown: buildApprovalMarkdown({
            dirtyBaselineSection: "## Dirty Baseline\nallowed_dirty_files: []",
          }),
          pattern: /dirty_baseline/i,
        },
        {
          markdown: buildApprovalMarkdown({
            dirtyBaselineSection:
              "## Dirty Baseline\ndirty_baseline: declared_dirty\nallowed_dirty_files:\n- src/example.ts",
          }),
          pattern: /only supports dirty_baseline: clean/i,
        },
      ];

      for (const scenario of cases) {
        const capture = createIoCapture();
        const approvalPath = await writeApprovalFile(tempDir, scenario.markdown);
        const exitCode = await runExecutionGateCli(
          ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
          capture.io,
        );
        assert.equal(exitCode, 1);
        assert.match(capture.stderr.join(""), scenario.pattern);
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate fails on missing stop conditions", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const badStopConditions = [
        "- If working tree is dirty beyond declared baseline, stop.",
        "- If tests fail, stop.",
        "- If package-lock.json changes without explicit approval, stop.",
        "- If execution requires force push, stop.",
      ].join("\n");
      const approvalPath = await writeApprovalFile(
        tempDir,
        buildApprovalMarkdown({
          stopConditionsSection: `## Stop Conditions\n${badStopConditions}`,
        }),
      );
      const capture = createIoCapture();
      const exitCode = await runExecutionGateCli(
        ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /missing a required semantic category/i);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate fails on missing forbidden operations", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    await runCompletedExecutionHandoffChain(tempDir);
    process.chdir(tempDir);

    try {
      const approvalPath = await writeApprovalFile(
        tempDir,
        buildApprovalMarkdown({
          forbiddenOperationsSection:
            "## Forbidden Operations\n- force_push\n- deploy\n- merge\n- delete_branch",
        }),
      );
      const capture = createIoCapture();
      const exitCode = await runExecutionGateCli(
        ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /modify_runtime_artifacts/i);
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate is collision fail-closed", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    const approvalPath = await writeApprovalFile(tempDir, buildApprovalMarkdown());
    process.chdir(tempDir);

    try {
      await fs.writeFile(path.join(runDir, "execution-gate-decision.json"), "{}\n", "utf8");
      const capture = createIoCapture();
      const exitCode = await runExecutionGateCli(
        ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
        capture.io,
      );

      assert.equal(exitCode, 1);
      assert.match(capture.stderr.join(""), /already exists/i);
      assert.equal(capture.stdout.join(""), "");
    } finally {
      process.chdir(previousCwd);
    }
  });
});

test("execution gate does not execute", async () => {
  await withTempDir(async tempDir => {
    const previousCwd = process.cwd();
    const runDir = await runCompletedExecutionHandoffChain(tempDir);
    const approvalPath = await writeApprovalFile(tempDir, buildApprovalMarkdown());
    process.chdir(tempDir);

    try {
      const beforeFiles = new Set(await fs.readdir(runDir));
      const capture = createIoCapture();
      const exitCode = await runExecutionGateCli(
        ["--run", `.orchestrator/runs/${RUN_ID}`, "--approval", approvalPath],
        capture.io,
      );

      assert.equal(exitCode, 0);
      const afterFiles = new Set(await fs.readdir(runDir));
      const newFiles = [...afterFiles].filter(file => !beforeFiles.has(file));
      assert.deepEqual(newFiles, ["execution-gate-decision.json"]);

      const payload = JSON.parse(capture.stdout.join(""));
      assert.equal(payload.no_execution_performed, true);
    } finally {
      process.chdir(previousCwd);
    }
  });
});
