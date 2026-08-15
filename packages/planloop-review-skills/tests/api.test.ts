import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  detectRepoLanguage,
  detectTaskType,
  getCompatibility,
  listProfiles,
  listSkills,
  resolveReviewRequest,
  validateRegistry,
  validateReviewRequest,
  validateReviewResolution,
} from "../src/index.js";
import { getBuiltInRegistry } from "../src/registry.js";
import type { ReviewRequest } from "../src/contracts.js";

const fixtureRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures");

async function readFixture(name: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(path.join(fixtureRoot, name), "utf8"));
}

test("public registry API exposes the fixed five skills and five profiles", () => {
  assert.deepEqual(listSkills().map(skill => skill.skillId), [
    "repo-first-review",
    "plan-review",
    "execution-package-review",
    "acceptance-closeout-review",
    "gpl-ma-review",
  ]);
  assert.deepEqual(listProfiles().map(profile => profile.profileId), ["typescript", "php", "python", "swift", "generic"]);
  assert.equal(getCompatibility().targets.mcp, "DEFERRED");
});

test("targetPaths scope polyglot signals before choosing a profile", async () => {
  const request = await readFixture("valid-request.json") as ReviewRequest;
  const result = resolveReviewRequest(request);
  assert.equal(result.status, "PASS");
  assert.equal(result.selectedSkill?.skillId, "plan-review");
  assert.equal(result.selectedProfile?.profileId, "typescript");
  assert.equal(result.languageDetection.status, "PASS");
});

test("governance references union and sort all schema paths from skill and profile", async () => {
  const request = await readFixture("valid-request.json") as ReviewRequest;
  request.explicitTaskType = "ACCEPTANCE_CLOSEOUT";
  const result = resolveReviewRequest(request);
  assert.equal(result.status, "PASS");
  assert.deepEqual(result.governanceRefs[0]?.schemaPaths, [
    "docs/gpl-ma/schemas/acceptance-record.schema.json",
    "docs/gpl-ma/schemas/execution-evidence.schema.json",
    "docs/gpl-ma/schemas/stop-condition.schema.json",
  ]);
});

test("explicit profile overrides scoped ambiguity", () => {
  const result = detectRepoLanguage({
    targetPaths: ["src"],
    manifests: [],
    fileExtensions: [
      {path: "src/main.ts", extension: "ts", language: "typescript"},
      {path: "src/main.swift", extension: "swift", language: "swift"},
    ],
    declaredLanguages: [],
  });
  assert.equal(result.status, "BLOCKED");

  const request: ReviewRequest = {
    documentType: "review-request",
    documentVersion: 1,
    targetPaths: ["src"],
    explicitTaskType: "PLAN",
    explicitProfileId: "swift",
    taskSignals: {tags: []},
    repoSignals: {
      manifests: [],
      fileExtensions: [
        {path: "src/main.ts", extension: "ts", language: "typescript"},
        {path: "src/main.swift", extension: "swift", language: "swift"},
      ],
      declaredLanguages: [],
    },
    capabilityInventory: [{capabilityId: "ripgrep", status: "AVAILABLE"}],
  };
  const resolved = resolveReviewRequest(request);
  assert.equal(resolved.status, "PASS");
  assert.equal(resolved.selectedProfile?.profileId, "swift");
});

test("normalizes and deduplicates repo signals before scoring", () => {
  const result = detectRepoLanguage({
    targetPaths: ["src"],
    manifests: [],
    fileExtensions: [
      {path: "src\\main.ts", extension: ".TS", language: "typescript"},
      {path: "src/main.ts", extension: "ts", language: "typescript"},
      {path: "src/main.swift", extension: "swift", language: "swift"},
    ],
    declaredLanguages: [],
  });
  assert.equal(result.status, "BLOCKED");
  assert.deepEqual(result.candidates, [
    {value: "swift", score: 1},
    {value: "typescript", score: 1},
  ]);
});

test("ambiguous task signals block deterministic routing", () => {
  const result = detectTaskType({tags: ["PLAN", "GPL_MA"]});
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.findings[0]?.code, "TASK_AMBIGUOUS");
});

test("capability UNKNOWN does not block but reports a required check", async () => {
  const request = await readFixture("valid-request.json") as ReviewRequest;
  request.capabilityInventory = [{capabilityId: "ripgrep", status: "UNKNOWN"}];
  const result = resolveReviewRequest(request);
  assert.equal(result.status, "PASS");
  assert.equal(result.capabilityCheckRequired, true);
  assert.equal(result.requiredCapabilities.find(item => item.capabilityId === "ripgrep")?.status, "UNKNOWN");
  assert.equal(result.findings.filter(item => item.code === "RECOMMENDED_CAPABILITY_NOT_AVAILABLE").length, 2);
  assert.equal(result.findings.every(item => item.severity !== "ERROR"), true);
});

test("required forbidden capability blocks routing", async () => {
  const request = await readFixture("valid-request.json") as ReviewRequest;
  request.capabilityInventory = [{capabilityId: "ripgrep", status: "FORBIDDEN"}];
  const result = resolveReviewRequest(request);
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.findings.some(item => item.code === "REQUIRED_CAPABILITY_UNAVAILABLE"), true);
});

test("validation rejects invalid paths and duplicate capability IDs", async () => {
  const input = await readFixture("invalid-request.json");
  const result = validateReviewRequest(input);
  assert.equal(result.status, "FAIL");
  assert.equal(result.errors.some(error => error.code === "INVALID_REPO_PATH"), true);
  assert.equal(result.errors.some(error => error.code === "DUPLICATE_ID"), true);
});

test("registry validation enforces fixed mappings and governance references", () => {
  const result = validateRegistry(getBuiltInRegistry());
  assert.equal(result.status, "PASS");
  assert.equal(result.governanceIntegrity?.status, "NOT_CHECKED");
});

test("resolution validation rejects acceptance and authorization fields", async () => {
  const input = await readFixture("invalid-resolution.json");
  const result = validateReviewResolution(input);
  assert.equal(result.status, "FAIL");
  assert.equal(result.errors.some(error => error.code === "FORBIDDEN_OUTPUT_FIELD" || error.code.startsWith("SCHEMA_")), true);
});
