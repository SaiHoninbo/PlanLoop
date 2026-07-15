import test from "node:test";
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { createPolicyContext } from "../src/policy.js";
import { createOrchestratorRunArtifacts } from "../src/orchestrator/runArtifacts.js";
import { createCodexPlanReviewRequest } from "../src/orchestrator/reviewRequest.js";
import { importCodexPlanReview } from "../src/orchestrator/reviewImport.js";
import { normalizeCodexPlanReviewDecision } from "../src/orchestrator/decisionNormalize.js";
import { routeDecisionToHandoff } from "../src/orchestrator/handoffRouter.js";
import { consumeHandoffToDownstreamArtifact } from "../src/orchestrator/handoffConsumer.js";
import { createReviewPackExport } from "../src/orchestrator/reviewPackExport.js";

const execFile = promisify(execFileCallback);
const UNSAFE_VALUES = [
  "/tmp/planloop-secret-root",
  "/Users/example/private-root",
  "realpath: /Users/example/private-root",
  "token: sk-test-secret",
  "credential: hunter2",
  "tunnel: https://example.trycloudflare.com",
  "env: OPENAI_API_KEY=secret",
  "shell: git status --short",
];

async function requestWithHostHeader(input: {
  host: string;
  port: number;
  path: string;
  hostHeader: string;
}): Promise<{ statusCode: number; contentType: string; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: input.host,
        port: input.port,
        path: input.path,
        method: "GET",
        headers: {
          Host: input.hostHeader,
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            contentType: String(res.headers["content-type"] ?? ""),
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );

    req.on("error", reject);
    req.end();
  });
}

async function initGitRepo(tempDir: string): Promise<void> {
  await execFile("git", ["init", "-b", "main"], { cwd: tempDir });
  await execFile("git", ["config", "user.name", "Codex Test"], { cwd: tempDir });
  await execFile("git", ["config", "user.email", "codex@example.com"], { cwd: tempDir });
  await fs.writeFile(path.join(tempDir, "README.md"), "# temp\n", "utf8");
  await execFile("git", ["add", "README.md"], { cwd: tempDir });
  await execFile("git", ["commit", "-m", "init"], { cwd: tempDir });
}

async function createCompletedRun(input: {
  tempDir: string;
  runId: string;
  requestHeading: string;
  recommendedNextGate: string;
  formalState: string;
  result: string;
}): Promise<void> {
  const [timestampPart, randomHex] = input.runId.split("-");
  if (!timestampPart || !randomHex) {
    throw new Error(`Invalid test run id: ${input.runId}`);
  }

  const runArtifacts = await createOrchestratorRunArtifacts({
    baseDir: path.join(input.tempDir, ".orchestrator", "runs"),
    now: () =>
      new Date(
        `${timestampPart.slice(0, 4)}-${timestampPart.slice(4, 6)}-${timestampPart.slice(6, 8)}T${timestampPart.slice(9, 11)}:${timestampPart.slice(11, 13)}:${timestampPart.slice(13, 15)}.000Z`,
      ),
    randomHex: () => randomHex,
    requestMarkdown: [
      `# ${input.requestHeading}`,
      "",
      ...UNSAFE_VALUES,
      "",
    ].join("\n"),
    repoContextPackMarkdown: "# Repo Context\n\nCurrent orchestrator chain exists.\n",
    planDraftMarkdown: "# Plan Draft\n\n1. Prepare readonly viewer evidence.\n",
  });

  const runDir = runArtifacts.runDir;
  await createCodexPlanReviewRequest({ runDir });

  const reviewPath = path.join(input.tempDir, `${input.runId}-codex-review.md`);
  await fs.writeFile(
    reviewPath,
    "# Codex Review\n\nPASS. Proceed with readonly viewer preparation.\n",
    "utf8",
  );

  await importCodexPlanReview({
    runDir,
    reviewPath,
    reviewResult: "PASS",
    safeToProceed: true,
    recommendedNextGate: input.recommendedNextGate,
  });
  await normalizeCodexPlanReviewDecision({ runDir });
  await routeDecisionToHandoff({ runDir });
  await consumeHandoffToDownstreamArtifact({ runDir });

  await fs.appendFile(
    path.join(runDir, "execution-prep-handoff.md"),
    `\n${UNSAFE_VALUES.join("\n")}\n`,
    "utf8",
  );

  const finalReportPath = path.join(input.tempDir, `${input.runId}-closure.md`);
  await fs.writeFile(
    finalReportPath,
    [
      `result: ${input.result}`,
      `formal_state: ${input.formalState}`,
      "",
      ...UNSAFE_VALUES,
      "",
    ].join("\n"),
    "utf8",
  );

  await createReviewPackExport({
    rootPath: input.tempDir,
    runDir,
    finalReportPath,
    outputDir: path.join(input.tempDir, ".orchestrator", "review-packs", input.runId),
  });

  await fs.appendFile(
    path.join(input.tempDir, ".orchestrator", "review-packs", input.runId, "gate-summary.md"),
    `\n${UNSAFE_VALUES.join("\n")}\n`,
    "utf8",
  );
  await fs.appendFile(
    path.join(input.tempDir, ".orchestrator", "review-packs", input.runId, "final-report-reference.md"),
    `\n${UNSAFE_VALUES.join("\n")}\n`,
    "utf8",
  );
}

async function createUnresolvedRun(input: {
  tempDir: string;
  runId: string;
  requestHeading: string;
  reviewResult: "BLOCKED" | "NEEDS_REVISION" | "REJECTED" | "PASS";
  safeToProceed: boolean;
  recommendedNextGate: string | null;
}): Promise<void> {
  const [timestampPart, randomHex] = input.runId.split("-");
  if (!timestampPart || !randomHex) {
    throw new Error(`Invalid test run id: ${input.runId}`);
  }

  const runArtifacts = await createOrchestratorRunArtifacts({
    baseDir: path.join(input.tempDir, ".orchestrator", "runs"),
    now: () =>
      new Date(
        `${timestampPart.slice(0, 4)}-${timestampPart.slice(4, 6)}-${timestampPart.slice(6, 8)}T${timestampPart.slice(9, 11)}:${timestampPart.slice(11, 13)}:${timestampPart.slice(13, 15)}.000Z`,
      ),
    randomHex: () => randomHex,
    requestMarkdown: [
      `# ${input.requestHeading}`,
      "",
      ...UNSAFE_VALUES,
      "",
    ].join("\n"),
    repoContextPackMarkdown: "# Repo Context\n\nCurrent unresolved route chain exists.\n",
    planDraftMarkdown: "# Plan Draft\n\n1. Prepare unresolved route visibility evidence.\n",
  });

  const runDir = runArtifacts.runDir;
  await createCodexPlanReviewRequest({ runDir });

  const reviewPath = path.join(input.tempDir, `${input.runId}-codex-review.md`);
  await fs.writeFile(
    reviewPath,
    `# Codex Review\n\n${input.reviewResult}. Preserve unresolved route visibility.\n`,
    "utf8",
  );

  await importCodexPlanReview({
    runDir,
    reviewPath,
    reviewResult: input.reviewResult,
    safeToProceed: input.safeToProceed,
    recommendedNextGate: input.recommendedNextGate,
  });
  await normalizeCodexPlanReviewDecision({ runDir });
  await routeDecisionToHandoff({ runDir });
  await consumeHandoffToDownstreamArtifact({ runDir });
}

async function withViewerApp<T>(
  run: (input: {
    port: number;
    newerRunId: string;
    olderRunId: string;
  }) => Promise<T>,
): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-level1-viewer-"));
  const originalCwd = process.cwd();

  try {
    await initGitRepo(tempDir);
    process.chdir(tempDir);

    const workspaceRoot = path.join(tempDir, "workspace-root");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.writeFile(path.join(workspaceRoot, "hello.txt"), "hello\n", "utf8");

    const newerRunId = "20260710T120000Z-deadbeef";
    const olderRunId = "20260709T120000Z-beadfeed";

    await createCompletedRun({
      tempDir,
      runId: olderRunId,
      requestHeading: "Older readonly run",
      recommendedNextGate: "PLANLOOP_REVIEW_PACK_EXPORT_MVP_GATE",
      formalState: "OLDER_GATE_CLOSED_REMOTE_ALIGNED",
      result: "PASS",
    });
    await createCompletedRun({
      tempDir,
      runId: newerRunId,
      requestHeading: "Newest readonly run",
      recommendedNextGate: "PLANLOOP_IMPLEMENTATION_GATE",
      formalState: "NEWER_GATE_CLOSED_REMOTE_ALIGNED",
      result: "PASS",
    });

    const config = parseConfig(["--root", workspaceRoot, "--allowed-host", "console.example.test"]);
    const policyContext = await createPolicyContext(config);
    const app = createReadonlyApp(policyContext);
    const server = await new Promise<http.Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Server did not provide a TCP address.");
      }

      return await run({
        port: address.port,
        newerRunId,
        olderRunId,
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  } finally {
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function withEmptyViewerApp<T>(
  run: (input: {
    port: number;
  }) => Promise<T>,
): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-level1-viewer-empty-"));
  const originalCwd = process.cwd();

  try {
    await initGitRepo(tempDir);
    process.chdir(tempDir);

    const workspaceRoot = path.join(tempDir, "workspace-root");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.writeFile(path.join(workspaceRoot, "hello.txt"), "hello\n", "utf8");

    const config = parseConfig(["--root", workspaceRoot, "--allowed-host", "console.example.test"]);
    const policyContext = await createPolicyContext(config);
    const app = createReadonlyApp(policyContext);
    const server = await new Promise<http.Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Server did not provide a TCP address.");
      }

      return await run({
        port: address.port,
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  } finally {
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function withDecisionDebtViewerApp<T>(
  run: (input: {
    port: number;
    holdRunId: string;
    blockedRunId: string;
    revisionRunId: string;
    rejectedRunId: string;
    skippedRunId: string;
    completedRunId: string;
  }) => Promise<T>,
): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-level1-decision-debt-"));
  const originalCwd = process.cwd();

  try {
    await initGitRepo(tempDir);
    process.chdir(tempDir);

    const workspaceRoot = path.join(tempDir, "workspace-root");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.writeFile(path.join(workspaceRoot, "hello.txt"), "hello\n", "utf8");

    const completedRunId = "20260710T120000Z-deadbeef";
    const holdRunId = "20260711T120000Z-aa11aa11";
    const blockedRunId = "20260712T120000Z-bb22bb22";
    const revisionRunId = "20260713T120000Z-cc33cc33";
    const rejectedRunId = "20260714T120000Z-dd44dd44";
    const skippedRunId = "20260715T120000Z-ee55ee55";

    await createCompletedRun({
      tempDir,
      runId: completedRunId,
      requestHeading: "Completed execution handoff run",
      recommendedNextGate: "PLANLOOP_IMPLEMENTATION_GATE",
      formalState: "COMPLETED_GATE_CLOSED_REMOTE_ALIGNED",
      result: "PASS",
    });
    await createUnresolvedRun({
      tempDir,
      runId: holdRunId,
      requestHeading: "Hold unresolved run",
      reviewResult: "PASS",
      safeToProceed: false,
      recommendedNextGate: null,
    });
    await createUnresolvedRun({
      tempDir,
      runId: blockedRunId,
      requestHeading: "Blocked unresolved run",
      reviewResult: "BLOCKED",
      safeToProceed: false,
      recommendedNextGate: null,
    });
    await createUnresolvedRun({
      tempDir,
      runId: revisionRunId,
      requestHeading: "Revision unresolved run",
      reviewResult: "NEEDS_REVISION",
      safeToProceed: false,
      recommendedNextGate: null,
    });
    await createUnresolvedRun({
      tempDir,
      runId: rejectedRunId,
      requestHeading: "Rejected unresolved run",
      reviewResult: "REJECTED",
      safeToProceed: false,
      recommendedNextGate: "PLANLOOP_REJECTION_REVIEW_GATE",
    });
    await createUnresolvedRun({
      tempDir,
      runId: skippedRunId,
      requestHeading: "Skipped unresolved run",
      reviewResult: "BLOCKED",
      safeToProceed: false,
      recommendedNextGate: null,
    });
    await fs.rm(
      path.join(tempDir, ".orchestrator", "runs", skippedRunId, "blocked-path.md"),
      { force: true },
    );

    const config = parseConfig(["--root", workspaceRoot, "--allowed-host", "console.example.test"]);
    const policyContext = await createPolicyContext(config);
    const app = createReadonlyApp(policyContext);
    const server = await new Promise<http.Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Server did not provide a TCP address.");
      }

      return await run({
        port: address.port,
        holdRunId,
        blockedRunId,
        revisionRunId,
        rejectedRunId,
        skippedRunId,
        completedRunId,
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  } finally {
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function assertNoUnsafeValues(body: string): void {
  for (const value of UNSAFE_VALUES) {
    assert.equal(body.includes(value), false, `Response leaked unsafe value: ${value}`);
  }
}

function assertSharedReviewChain(body: string, roleLabel: string): void {
  assert.match(body, /Review Chain Navigation/);
  assert.match(body, new RegExp(`Current role:</strong>\\s*${roleLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"));
  assert.match(body, /reviewer-orientation affordance only/i);
  assert.match(body, /Runs/);
  assert.match(body, /Run Detail/);
  assert.match(body, /Gates/);
  assert.match(body, /Artifacts/);
  assert.match(body, /Evidence/);
  assert.match(body, /Decision Debt/);
}

test(
  "GET /console/runs exposes a bounded readonly run summary list",
  { concurrency: false },
  async () => {
    await withViewerApp(async ({ port, newerRunId, olderRunId }) => {
      const response = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/runs",
        hostHeader: "127.0.0.1",
      });

      assert.equal(response.statusCode, 200);
      assert.match(response.contentType, /^text\/html;\s*charset=utf-8/i);
      assert.match(response.body, /Level 1 Readonly Runs/);
      assert.match(response.body, /This is a readonly artifact summary\./);
      assert.match(response.body, /It does not authorize execution, approval, or repo-truth certification\./);
      assert.match(response.body, /PLANLOOP_IMPLEMENTATION_GATE/);
      assert.match(response.body, /5\/5 artifacts available/);
      assertSharedReviewChain(response.body, "chain entry / run inventory");
      assert.equal(response.body.includes("execute"), false);
      assert.equal(response.body.includes("approve"), false);
      assert.equal(response.body.includes("retry"), false);
      assert.equal(response.body.includes("rerun"), false);
      assertNoUnsafeValues(response.body);

      const newerIndex = response.body.indexOf(newerRunId);
      const olderIndex = response.body.indexOf(olderRunId);
      assert.notEqual(newerIndex, -1);
      assert.notEqual(olderIndex, -1);
      assert.equal(newerIndex < olderIndex, true);
    });
  },
);

test(
  "GET /console/runs/:id exposes bounded detail and safe not-found behavior",
  { concurrency: false },
  async () => {
    await withViewerApp(async ({ port, newerRunId }) => {
      const detailResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: `/console/runs/${newerRunId}`,
        hostHeader: "127.0.0.1",
      });

      assert.equal(detailResponse.statusCode, 200);
      assert.match(detailResponse.contentType, /^text\/html;\s*charset=utf-8/i);
      assert.match(detailResponse.body, /Level 1 Readonly Run Detail/);
      assert.match(detailResponse.body, /This is a reference-only run detail view\./);
      assert.match(detailResponse.body, /It does not certify live repo truth\./);
      assert.match(detailResponse.body, /It does not authorize execution, approval, or write\/control actions\./);
      assert.match(detailResponse.body, /Newest readonly run/);
      assert.match(detailResponse.body, /PLANLOOP_IMPLEMENTATION_GATE/);
      assertSharedReviewChain(detailResponse.body, "active run context");
      assert.match(detailResponse.body, /href="\/console\/gates"/);
      assert.match(detailResponse.body, /href="\/console\/artifacts"/);
      assert.match(detailResponse.body, /href="\/console\/evidence"/);
      assert.match(detailResponse.body, /href="\/console\/decision-debt"/);
      assert.equal(detailResponse.body.includes("# Newest readonly run"), false);
      assertNoUnsafeValues(detailResponse.body);

      const unknownResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/runs/20260701T000000Z-aaaaaaaa",
        hostHeader: "127.0.0.1",
      });
      assert.equal(unknownResponse.statusCode, 404);
      assert.match(unknownResponse.contentType, /^text\/html;\s*charset=utf-8/i);
      assert.match(unknownResponse.body, /Run Not Found/);

      for (const traversalPath of [
        "/console/runs/..",
        "/console/runs/%2e%2e",
        "/console/runs/..%2Fsecret",
        "/console/runs/%2Fetc%2Fpasswd",
        "/console/runs/%5Cwindows",
      ]) {
        const traversalResponse = await requestWithHostHeader({
          host: "127.0.0.1",
          port,
          path: traversalPath,
          hostHeader: "127.0.0.1",
        });
        assert.equal(traversalResponse.statusCode, 404, `Expected safe 404 for ${traversalPath}`);
      }
    });
  },
);

test(
  "GET /console/gates exposes bounded gate summaries with deterministic ordering",
  { concurrency: false },
  async () => {
    await withViewerApp(async ({ port, newerRunId, olderRunId }) => {
      const response = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/gates",
        hostHeader: "127.0.0.1",
      });

      assert.equal(response.statusCode, 200);
      assert.match(response.contentType, /^text\/html;\s*charset=utf-8/i);
      assert.match(response.body, /Level 1 Readonly Gates/);
      assert.match(response.body, /This is status review only\./);
      assert.match(response.body, /It does not mutate governance state\./);
      assert.match(response.body, /It does not approve, reopen, or override gates\./);
      assert.match(response.body, /PLANLOOP_IMPLEMENTATION_GATE/);
      assert.match(response.body, /NEWER_GATE_CLOSED_REMOTE_ALIGNED/);
      assert.match(response.body, /PASS/);
      assertSharedReviewChain(response.body, "governance status layer");
      assert.equal(response.body.includes("commit"), false);
      assert.equal(response.body.includes("push"), false);
      assertNoUnsafeValues(response.body);

      const newerIndex = response.body.indexOf(newerRunId);
      const olderIndex = response.body.indexOf(olderRunId);
      assert.notEqual(newerIndex, -1);
      assert.notEqual(olderIndex, -1);
      assert.equal(newerIndex < olderIndex, true);
    });
  },
);

test(
  "GET /console/artifacts exposes bounded readonly artifact references",
  { concurrency: false },
  async () => {
    await withViewerApp(async ({ port, newerRunId, olderRunId }) => {
      const response = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/artifacts",
        hostHeader: "127.0.0.1",
      });

      assert.equal(response.statusCode, 200);
      assert.match(response.contentType, /^text\/html;\s*charset=utf-8/i);
      assert.match(response.body, /Level 1 Readonly Artifacts/);
      assert.match(response.body, /This is a readonly artifact reference view\./);
      assert.match(response.body, /It does not edit, regenerate, delete, or authorize artifacts\./);
      assert.match(response.body, /review-pack export/);
      assert.match(response.body, /source artifact/);
      assert.match(response.body, /derived summary/);
      assert.match(response.body, /non-authorizing handoff/);
      assert.match(response.body, /PASS \/ NEWER_GATE_CLOSED_REMOTE_ALIGNED/);
      assertSharedReviewChain(response.body, "source/derived reference layer");
      assert.equal(response.body.includes("filesystem browse"), false);
      assert.equal(response.body.includes("approve"), false);
      assert.equal(response.body.includes("commit"), false);
      assertNoUnsafeValues(response.body);

      const newerIndex = response.body.indexOf(newerRunId);
      const olderIndex = response.body.indexOf(olderRunId);
      assert.notEqual(newerIndex, -1);
      assert.notEqual(olderIndex, -1);
      assert.equal(newerIndex < olderIndex, true);
    });
  },
);

test(
  "GET /console/evidence exposes bounded recorded evidence summaries",
  { concurrency: false },
  async () => {
    await withViewerApp(async ({ port, newerRunId, olderRunId }) => {
      const response = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/evidence",
        hostHeader: "127.0.0.1",
      });

      assert.equal(response.statusCode, 200);
      assert.match(response.contentType, /^text\/html;\s*charset=utf-8/i);
      assert.match(response.body, /Level 1 Readonly Evidence/);
      assert.match(response.body, /This is recorded evidence review only\./);
      assert.match(response.body, /It does not synthesize PASS, certify live repo truth, or authorize gate changes\./);
      assert.match(response.body, />PASS</);
      assert.match(response.body, /recorded evidence references only/);
      assert.match(response.body, /artifact_presence/);
      assert.match(response.body, /execution_boundary/);
      assert.match(response.body, /recorded closeout scope/);
      assertSharedReviewChain(response.body, "verification/closeout evidence layer");
      assert.equal(response.body.includes("reopen"), false);
      assert.equal(response.body.includes("gate reopening"), false);
      assertNoUnsafeValues(response.body);

      const newerIndex = response.body.indexOf(newerRunId);
      const olderIndex = response.body.indexOf(olderRunId);
      assert.notEqual(newerIndex, -1);
      assert.notEqual(olderIndex, -1);
      assert.equal(newerIndex < olderIndex, true);
    });
  },
);

test(
  "GET /console/decision-debt exposes unresolved-route visibility only",
  { concurrency: false },
  async () => {
    await withDecisionDebtViewerApp(
      async ({ port, holdRunId, blockedRunId, revisionRunId, rejectedRunId, skippedRunId, completedRunId }) => {
        const response = await requestWithHostHeader({
          host: "127.0.0.1",
          port,
          path: "/console/decision-debt",
          hostHeader: "127.0.0.1",
        });

        assert.equal(response.statusCode, 200);
        assert.match(response.contentType, /^text\/html;\s*charset=utf-8/i);
        assert.match(response.body, /Level 1 Readonly Decision Debt/);
        assert.match(response.body, /readonly visibility surface over existing unresolved route artifacts/i);
        assert.match(response.body, /does not authorize execution, mutation, dismissal, resolution, queue processing, or continuation of any gate/i);
        assert.match(response.body, /does not create or formalize a decision-debt artifact schema/i);
        assertSharedReviewChain(response.body, "unresolved-route visibility layer");
        assert.match(response.body, />hold</);
        assert.match(response.body, />blocked</);
        assert.match(response.body, />revision</);
        assert.match(response.body, />rejected</);
        assert.match(response.body, /PLANLOOP_REJECTION_REVIEW_GATE/);
        assert.match(response.body, /<dd>unavailable<\/dd>/);
        assert.match(response.body, /Some unresolved runs were skipped because required readonly artifacts were unavailable\./);
        assert.equal(response.body.includes(completedRunId), false);
        assert.equal(response.body.includes(skippedRunId), false);
        assert.equal(response.body.includes("EXECUTION_HANDOFF"), false);
        assertNoUnsafeValues(response.body);

        const rejectedIndex = response.body.indexOf(rejectedRunId);
        const revisionIndex = response.body.indexOf(revisionRunId);
        const blockedIndex = response.body.indexOf(blockedRunId);
        const holdIndex = response.body.indexOf(holdRunId);
        assert.notEqual(rejectedIndex, -1);
        assert.notEqual(revisionIndex, -1);
        assert.notEqual(blockedIndex, -1);
        assert.notEqual(holdIndex, -1);
        assert.equal(rejectedIndex < revisionIndex, true);
        assert.equal(revisionIndex < blockedIndex, true);
        assert.equal(blockedIndex < holdIndex, true);
      },
    );
  },
);

test(
  "artifacts, evidence, and decision-debt routes return safe empty states when no review-pack artifacts exist",
  { concurrency: false },
  async () => {
    await withEmptyViewerApp(async ({ port }) => {
      const artifactsResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/artifacts",
        hostHeader: "127.0.0.1",
      });
      assert.equal(artifactsResponse.statusCode, 200);
      assert.match(artifactsResponse.body, /No bounded artifact references are currently available\./);
      assertSharedReviewChain(artifactsResponse.body, "source/derived reference layer");

      const evidenceResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/evidence",
        hostHeader: "127.0.0.1",
      });
      assert.equal(evidenceResponse.statusCode, 200);
      assert.match(evidenceResponse.body, /No recorded evidence references are currently available\./);
      assertSharedReviewChain(evidenceResponse.body, "verification/closeout evidence layer");

      const decisionDebtResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console/decision-debt",
        hostHeader: "127.0.0.1",
      });
      assert.equal(decisionDebtResponse.statusCode, 200);
      assert.match(decisionDebtResponse.body, /No unresolved route artifacts are currently available for readonly visibility\./);
      assertSharedReviewChain(decisionDebtResponse.body, "unresolved-route visibility layer");
    });
  },
);

test(
  "new Level 1 routes reuse the existing localhost-only boundary and do not regress /console",
  { concurrency: false },
  async () => {
    await withViewerApp(async ({ port }) => {
      for (const route of ["/console", "/console/runs", "/console/gates", "/console/artifacts", "/console/evidence", "/console/decision-debt"]) {
        const nonLocalResponse = await requestWithHostHeader({
          host: "127.0.0.1",
          port,
          path: route,
          hostHeader: "console.example.test",
        });
        assert.equal(nonLocalResponse.statusCode, 404);
        assert.match(nonLocalResponse.contentType, /^text\/plain/i);
        assert.equal(nonLocalResponse.body.trim(), "Not found.");
      }

      const consoleResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port,
        path: "/console",
        hostHeader: "127.0.0.1",
      });
      assert.equal(consoleResponse.statusCode, 200);
      assert.match(consoleResponse.body, /Readonly Operator Console/);
      assert.match(consoleResponse.body, /Level 0 personal local console/);
    });
  },
);
