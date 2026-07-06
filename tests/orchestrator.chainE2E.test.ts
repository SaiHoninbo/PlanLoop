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

const FIXED_DATE = new Date("2026-07-07T12:34:56.000Z");
const FIXED_SUFFIX = "deadbeef";
const RUN_ID = "20260707T123456Z-deadbeef";
const FIXTURE_DIR = path.resolve("tests/fixtures/orchestrator-chain");

async function withTempDir<T>(run: (tempDir: string) => Promise<T>): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-orchestrator-chain-e2e-"));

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

async function readFixture(name: string): Promise<string> {
  return fs.readFile(path.join(FIXTURE_DIR, name), "utf8");
}

async function runChain(tempDir: string) {
  const previousCwd = process.cwd();
  process.chdir(tempDir);

  try {
    const requestPath = path.join(FIXTURE_DIR, "request.md");
    const contextPath = path.join(FIXTURE_DIR, "repo-context-pack.md");
    const planPath = path.join(FIXTURE_DIR, "plan-draft.md");
    const reviewPath = path.join(FIXTURE_DIR, "codex-review.md");

    const newCapture = createIoCapture();
    const newExitCode = await runOrchestratorCli(
      ["new", "--request", requestPath, "--context", contextPath, "--plan", planPath],
      {
        ...newCapture.io,
        now: () => FIXED_DATE,
        randomHex: () => FIXED_SUFFIX,
      },
    );
    assert.equal(newExitCode, 0);
    assert.equal(newCapture.stderr.join(""), "");
    const newPayload = JSON.parse(newCapture.stdout.join(""));
    assert.equal(newPayload.run_id, RUN_ID);
    assert.equal(newPayload.run_dir, `.orchestrator/runs/${RUN_ID}`);

    const runDir = path.join(tempDir, newPayload.run_dir);
    const upstreamExecutionHandoffBefore = await fs.readFile(
      path.join(runDir, "execution-handoff.md"),
      "utf8",
    );

    const reviewRequestCapture = createIoCapture();
    assert.equal(
      await runReviewRequestCli(["--run", newPayload.run_dir], reviewRequestCapture.io),
      0,
    );
    assert.equal(reviewRequestCapture.stderr.join(""), "");
    const reviewRequestPayload = JSON.parse(reviewRequestCapture.stdout.join(""));
    assert.equal(
      reviewRequestPayload.codex_plan_review_request,
      `.orchestrator/runs/${RUN_ID}/codex-plan-review-request.md`,
    );

    const reviewImportCapture = createIoCapture();
    assert.equal(
      await runReviewImportCli(
        [
          "--run",
          newPayload.run_dir,
          "--review",
          reviewPath,
          "--result",
          "PASS_WITH_NOTES",
          "--safe-to-proceed",
          "true",
          "--next-gate",
          "PLANLOOP_IMPLEMENTATION_GATE",
        ],
        reviewImportCapture.io,
      ),
      0,
    );
    assert.equal(reviewImportCapture.stderr.join(""), "");
    const reviewImportPayload = JSON.parse(reviewImportCapture.stdout.join(""));
    assert.equal(reviewImportPayload.review_transport, "GPT_MAC_APP_MANUAL_PASTE");
    assert.equal(reviewImportPayload.codex_invocation, "MANUAL_EXTERNAL_CHAT");
    assert.equal(reviewImportPayload.human_decision_required, true);

    const normalizeCapture = createIoCapture();
    assert.equal(
      await runDecisionNormalizeCli(["--run", newPayload.run_dir], normalizeCapture.io),
      0,
    );
    assert.equal(normalizeCapture.stderr.join(""), "");
    const normalizePayload = JSON.parse(normalizeCapture.stdout.join(""));
    assert.equal(normalizePayload.decision_outcome, "PROCEED");
    assert.equal(normalizePayload.safe_to_proceed, true);

    const routeCapture = createIoCapture();
    assert.equal(
      await runHandoffRouterCli(["--run", newPayload.run_dir], routeCapture.io),
      0,
    );
    assert.equal(routeCapture.stderr.join(""), "");
    const routePayload = JSON.parse(routeCapture.stdout.join(""));
    assert.equal(routePayload.route_type, "EXECUTION_HANDOFF");

    const consumeCapture = createIoCapture();
    assert.equal(
      await runHandoffConsumerCli(["--run", newPayload.run_dir], consumeCapture.io),
      0,
    );
    assert.equal(consumeCapture.stderr.join(""), "");
    const consumePayload = JSON.parse(consumeCapture.stdout.join(""));
    assert.equal(
      consumePayload.downstream_artifact,
      `.orchestrator/runs/${RUN_ID}/execution-prep-handoff.md`,
    );

    return {
      runDir,
      newPayload,
      reviewImportPayload,
      normalizePayload,
      routePayload,
      consumePayload,
      upstreamExecutionHandoffBefore,
    };
  } finally {
    process.chdir(previousCwd);
  }
}

test("manual review chain replay passes end-to-end", async () => {
  await withTempDir(async tempDir => {
    const chain = await runChain(tempDir);
    const expectedArtifacts = [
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
    ];

    for (const artifact of expectedArtifacts) {
      const artifactPath = path.join(chain.runDir, artifact);
      await assert.doesNotReject(fs.access(artifactPath));
    }

    assert.equal(
      await fs.readFile(path.join(chain.runDir, "request.md"), "utf8"),
      await readFixture("request.md"),
    );
    assert.equal(
      await fs.readFile(path.join(chain.runDir, "repo-context-pack.md"), "utf8"),
      await readFixture("repo-context-pack.md"),
    );
    assert.equal(
      await fs.readFile(path.join(chain.runDir, "plan-draft.md"), "utf8"),
      await readFixture("plan-draft.md"),
    );
    assert.equal(
      await fs.readFile(path.join(chain.runDir, "codex-plan-review-result.md"), "utf8"),
      await readFixture("codex-review.md"),
    );
  });
});

test("upstream and downstream ownership remains intact", async () => {
  await withTempDir(async tempDir => {
    const chain = await runChain(tempDir);
    const upstreamExecutionHandoffAfter = await fs.readFile(
      path.join(chain.runDir, "execution-handoff.md"),
      "utf8",
    );
    const downstreamExecutionPrep = await fs.readFile(
      path.join(chain.runDir, "execution-prep-handoff.md"),
      "utf8",
    );

    assert.equal(upstreamExecutionHandoffAfter, chain.upstreamExecutionHandoffBefore);
    assert.match(downstreamExecutionPrep, /# Execution Prep Handoff/);
    assert.match(downstreamExecutionPrep, /## Source Handoff Snapshot/);
    assert.match(downstreamExecutionPrep, /handoff_source: CODEX_PLAN_REVIEW_DECISION/);
    assert.match(
      downstreamExecutionPrep,
      /source_created_by: PLANLOOP_DECISION_HANDOFF_ROUTER_MVP/,
    );
    assert.match(
      downstreamExecutionPrep,
      /This artifact is an execution-prep handoff only\./,
    );
    assert.match(downstreamExecutionPrep, /It does not authorize execution\./);
    assert.match(
      downstreamExecutionPrep,
      /Human approval and a separate execution gate are required before any file edits, commits, pushes, PRs, merges, deployments, or destructive operations\./,
    );
  });
});

test("transport metadata and route decision alignment survive full replay", async () => {
  await withTempDir(async tempDir => {
    const chain = await runChain(tempDir);
    const summary = JSON.parse(
      await fs.readFile(path.join(chain.runDir, "codex-plan-review-summary.json"), "utf8"),
    );
    const decision = JSON.parse(
      await fs.readFile(path.join(chain.runDir, "codex-plan-review-decision.json"), "utf8"),
    );
    const handoff = JSON.parse(
      await fs.readFile(path.join(chain.runDir, "codex-plan-review-handoff.json"), "utf8"),
    );

    assert.equal(summary.review_transport, "GPT_MAC_APP_MANUAL_PASTE");
    assert.equal(summary.codex_invocation, "MANUAL_EXTERNAL_CHAT");
    assert.equal(summary.human_decision_required, true);

    assert.equal(decision.review_result, "PASS_WITH_NOTES");
    assert.equal(decision.decision_outcome, "PROCEED");
    assert.equal(decision.safe_to_proceed, true);
    assert.equal(decision.recommended_next_gate, "PLANLOOP_IMPLEMENTATION_GATE");

    assert.equal(handoff.decision_outcome, decision.decision_outcome);
    assert.equal(handoff.route_type, "EXECUTION_HANDOFF");
    assert.equal(handoff.safe_to_proceed, true);
    assert.equal(handoff.recommended_next_gate, "PLANLOOP_IMPLEMENTATION_GATE");
  });
});
