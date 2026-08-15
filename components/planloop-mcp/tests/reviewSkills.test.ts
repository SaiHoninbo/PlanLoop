import test from "node:test";
import assert from "node:assert/strict";
import { registerReviewSkillsTools } from "../src/tools/reviewSkills.js";

type ToolHandler = (input: Record<string, unknown>) => Promise<{
  isError?: boolean;
  structuredContent: {
    tool: string;
    warnings: Array<{code: string; message: string}>;
    errors: Array<{code: string; message: string}>;
    data: any;
  };
}>;

function captureTools(): {
  handlers: Map<string, ToolHandler>;
  definitions: Map<string, unknown>;
} {
  const handlers = new Map<string, ToolHandler>();
  const definitions = new Map<string, unknown>();
  const server = {
    registerTool(name: string, definition: unknown, handler: ToolHandler): void {
      definitions.set(name, definition);
      handlers.set(name, handler);
    },
  };
  registerReviewSkillsTools(server as never);
  return {handlers, definitions};
}

function reviewRequest() {
  return {
    documentType: "review-request",
    documentVersion: 1,
    targetPaths: ["src"],
    explicitTaskType: "PLAN",
    taskSignals: {tags: []},
    repoSignals: {
      manifests: [],
      fileExtensions: [{path: "src/index.ts", extension: "ts", language: "typescript"}],
      declaredLanguages: [],
    },
    capabilityInventory: [
      {capabilityId: "ripgrep", status: "AVAILABLE"},
      {capabilityId: "language_server", status: "AVAILABLE"},
      {capabilityId: "ast_grep", status: "AVAILABLE"},
    ],
  };
}

test("registers exactly the three read-only Review Skills tools", () => {
  const {handlers, definitions} = captureTools();
  assert.deepEqual([...handlers.keys()], [
    "review_skills_list",
    "review_skills_validate",
    "review_skills_resolve",
  ]);
  assert.equal(definitions.size, 3);
});

test("list and resolve consume the frozen package public API", async () => {
  const {handlers} = captureTools();
  const list = await handlers.get("review_skills_list")?.({kind: "skill"});
  assert.ok(list);
  assert.equal(list.structuredContent.tool, "review_skills_list");
  assert.equal(list.structuredContent.errors.length, 0);
  assert.equal(list.structuredContent.data.length, 5);

  const resolved = await handlers.get("review_skills_resolve")?.({request: reviewRequest()});
  assert.ok(resolved);
  assert.equal(resolved.structuredContent.tool, "review_skills_resolve");
  assert.equal(resolved.structuredContent.data.status, "PASS");
  assert.equal(resolved.structuredContent.data.selectedSkill.skillId, "plan-review");
  assert.equal(resolved.structuredContent.data.selectedProfile.profileId, "typescript");
  assert.doesNotMatch(JSON.stringify(resolved.structuredContent), /safe_to_proceed|execution_authorized|human_approval|formalAcceptanceDecision|PM_ACCEPTED|PM_REJECTED/);
});

test("validate returns package validation results and never an acceptance decision", async () => {
  const {handlers} = captureTools();
  const validated = await handlers.get("review_skills_validate")?.({
    kind: "resolution",
    document: {
      documentType: "review-resolution",
      documentVersion: 1,
      safe_to_proceed: true,
    },
  });
  assert.ok(validated);
  assert.equal(validated.structuredContent.tool, "review_skills_validate");
  assert.equal(validated.structuredContent.data.status, "FAIL");
  assert.equal(validated.structuredContent.data.errors.length > 0, true);
  assert.equal("safe_to_proceed" in validated.structuredContent.data, false);
  assert.equal("execution_authorized" in validated.structuredContent.data, false);
  assert.equal("formalAcceptanceDecision" in validated.structuredContent.data, false);
});

test("required capability failure remains routing-only and does not invoke execution", async () => {
  const {handlers} = captureTools();
  const request = reviewRequest();
  request.capabilityInventory = [{capabilityId: "ripgrep", status: "FORBIDDEN"}];
  const resolved = await handlers.get("review_skills_resolve")?.({request});
  assert.ok(resolved);
  assert.equal(resolved.structuredContent.data.status, "BLOCKED");
  assert.equal(resolved.structuredContent.data.findings.some((finding: {code: string}) => finding.code === "REQUIRED_CAPABILITY_UNAVAILABLE"), true);
  assert.equal(resolved.isError, undefined);
});
