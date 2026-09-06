import test from "node:test";
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { genesisAdmissionIntentDigest } from "@planloop/shared-contracts";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { registerGenesisAdmissionIntentTool } from "../src/tools/genesisAdmissionIntent.js";

const execFile = promisify(execFileCallback);

type Handler = (input: Record<string, unknown>) => Promise<{
  structuredContent: Record<string, any>;
  isError?: boolean;
}>;

function captureHandler(context: Awaited<ReturnType<typeof createPolicyContext>>): Handler {
  let handler: Handler | undefined;
  const server = {
    registerTool(_name: string, _definition: unknown, callback: Handler) {
      handler = callback;
    },
  };
  registerGenesisAdmissionIntentTool(server as never, context);
  assert.ok(handler);
  return handler;
}

async function git(root: string, args: string[]): Promise<void> {
  await execFile("git", ["-C", root, ...args]);
}

async function makeRepository(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-genesis-intent-"));
  await git(root, ["init", "-q", "-b", "main"]);
  await git(root, ["config", "user.name", "PlanLoop Test"]);
  await git(root, ["config", "user.email", "test@example.invalid"]);
  await fs.writeFile(path.join(root, "README.md"), "genesis fixture\n", "utf8");
  await git(root, ["add", "README.md"]);
  await git(root, ["commit", "-q", "-m", "fixture"]);
  await git(root, ["remote", "add", "origin", "https://github.com/example/planloop.git"]);
  await git(root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  return root;
}

function contract() {
  return {
    objective: "Create the first Goal",
    acceptanceCriteria: [{
      criterionId: "criterion-1",
      description: "The explicit Desktop confirmation remains mandatory",
      required: true,
      verification: {
        verifierId: "desktop.genesis",
        verifierVersion: "1.0.0",
        verifierPolicyVersion: "policy-1",
        typedParameters: { threshold: 1e-7 },
        expectedResult: { status: "ACTIVE" },
        freeFormCommand: false,
      },
    }],
    constraints: ["readonly-source-evidence"],
    nonGoals: ["provider-adoption"],
    stopConditions: ["authority-mismatch"],
    verificationPolicy: { mode: "strict" },
  };
}

test("readonly Genesis intent producer emits a fresh, non-authoritative typed intent", async () => {
  const root = await makeRepository();
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const handler = captureHandler(context);
    const result = await handler({
      repository_alias: "planloop",
      goal_ref: "goal/genesis-1",
      goal_contract_payload: contract(),
      contract_schema_version: 1,
    });
    assert.equal(result.isError, undefined);
    const output = result.structuredContent;
    assert.equal(output.tool, "planloop_genesis_admission_intent_prepare");
    assert.equal(output.source, "local_readonly");
    assert.equal(output.authority, "NOT_PROVEN");
    assert.equal(output.handoff.origin, "https://mcp.foodiebro.tech");
    assert.equal(output.handoff.path, "/genesis/handoff");
    assert.equal(output.genesisAdmissionIntent.repositoryClaim.repositoryAlias, "planloop");
    assert.equal(output.genesisAdmissionIntent.repositoryClaim.canonicalRemoteIdentity, "https://github.com/example/planloop");
    assert.equal(output.genesisAdmissionIntent.repositoryClaim.branch, "main");
    assert.match(output.genesisAdmissionIntent.repositoryClaim.inheritedHead, /^[a-f0-9]{40}$/);
    assert.match(output.genesisAdmissionIntent.repositoryClaim.inheritedStatusDigest, /^[a-f0-9]{64}$/);
    assert.equal(output.genesisAdmissionIntentDigest, genesisAdmissionIntentDigest(output.genesisAdmissionIntent));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("malformed Goal contract is rejected without a Genesis intent", async () => {
  const root = await makeRepository();
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const handler = captureHandler(context);
    const result = await handler({
      repository_alias: "planloop",
      goal_ref: "goal/genesis-1",
      goal_contract_payload: { objective: "not a complete contract" },
      contract_schema_version: 1,
    });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.genesisAdmissionIntent, null);
    assert.equal(result.structuredContent.authority, "NOT_PROVEN");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
