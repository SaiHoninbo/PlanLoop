import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadFoundationFixture, loadJsonDocument, validateAuthorizedPathSet, validateFoundationBundle, validateLegacyManifest, ContractValidationError } from "../lib/contract-validation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const examples = path.join(root, "docs/gpl-ma/examples");
const validPath = path.join(examples, "valid-foundation-bundle.json");
const evidencePath = path.join(root, "docs/gpl-ma/PL_GPL_MA_FOUNDATION_EXECUTION_EVIDENCE_V1.json");
const legacyPath = path.join(root, "docs/gpl-ma/PL_GPL_MA_FOUNDATION_LEGACY_RECONCILIATION_V1.yaml");

function expectFailure(action, code) {
  assert.throws(action, (error) => error instanceof ContractValidationError && error.code === code);
}

test("valid foundation bundle passes schema and semantic validation", () => {
  assert.doesNotThrow(() => validateFoundationBundle(loadFoundationFixture(validPath)));
});

test("live execution evidence passes filesystem and digest verification", () => {
  assert.doesNotThrow(() => validateFoundationBundle(loadJsonDocument(evidencePath), {
    verifyDigest: true,
    verifyFilesystem: true,
    repoRoot: root,
    legacyManifest: loadJsonDocument(legacyPath)
  }));
});

test("legacy reconciliation covers ten immutable historical profiles", () => {
  const manifest = loadJsonDocument(path.join(root, "docs/gpl-ma/PL_GPL_MA_FOUNDATION_LEGACY_RECONCILIATION_V1.yaml"));
  assert.doesNotThrow(() => validateLegacyManifest(manifest));
});

test("overlapping writer paths fail closed", () => {
  expectFailure(() => validateFoundationBundle(loadFoundationFixture(path.join(examples, "invalid-overlapping-writers.json"))), "WRITER_PATH_OVERLAP");
});

test("self approval fails closed", () => {
  expectFailure(() => validateFoundationBundle(loadFoundationFixture(path.join(examples, "invalid-self-approval.json"))), "SELF_APPROVAL_FORBIDDEN");
});

test("undeclared scope expansion fails closed", () => {
  expectFailure(() => validateFoundationBundle(loadFoundationFixture(path.join(examples, "invalid-scope-expansion.json"))), "UNDECLARED_SCOPE_EXPANSION");
});

test("missing source identity fails closed", () => {
  const bundle = loadFoundationFixture(validPath);
  delete bundle.sourceIdentity.head;
  expectFailure(() => validateFoundationBundle(bundle), "SCHEMA_REQUIRED");
});

test("new unauthorized operation class fails closed", () => {
  const bundle = loadFoundationFixture(validPath);
  bundle.executionPackage.allowedOperationClasses.push("deploy");
  expectFailure(() => validateFoundationBundle(bundle), "UNAUTHORIZED_OPERATION_CLASS");
});

test("invalid terminal result fails closed", () => {
  const bundle = loadFoundationFixture(validPath);
  bundle.executionEvidence.terminalResult = "ACCEPTED_BY_CODEX";
  expectFailure(() => validateFoundationBundle(bundle), "SCHEMA_ENUM");
});

test("volatile cache content cannot enter the frozen source hash manifest", () => {
  const bundle = loadFoundationFixture(validPath);
  bundle.sourceIdentity.dirtyFileContentHashes.push({
    status: "??",
    path: ".codebase-memory/artifact.json",
    sha256: "b".repeat(64)
  });
  expectFailure(() => validateFoundationBundle(bundle), "VOLATILE_CACHE_HASH_IN_SOURCE_MANIFEST");
});

test("schemas and fixtures are isolated to the authorized paths", () => {
  const authorizedRoots = [path.join(root, "docs/gpl-ma/schemas"), examples];
  const files = authorizedRoots.flatMap((directory) => fs.readdirSync(directory).map((entry) => path.relative(root, path.join(directory, entry))));
  assert.ok(files.length > 0);
  assert.deepEqual(files.filter((file) => !file.startsWith("docs/gpl-ma/schemas/") && !file.startsWith("docs/gpl-ma/examples/")), []);
  expectFailure(() => validateAuthorizedPathSet(["apps/cloud/src/app.ts"], ["docs/gpl-ma/**", "tools/gpl-ma/**"], ["apps/**"]), "UNDECLARED_SCOPE_EXPANSION");
});

test("placeholder command digests fail closed", () => {
  const bundle = loadFoundationFixture(validPath);
  bundle.executionEvidence.commandRecords[0].stdoutDigest = "0".repeat(64);
  expectFailure(() => validateFoundationBundle(bundle), "COMMAND_DIGEST_PLACEHOLDER");
});

test("git status digest must match the canonical status manifest", () => {
  const bundle = loadFoundationFixture(validPath);
  bundle.sourceIdentity.gitStatusDigest = "a".repeat(64);
  expectFailure(() => validateFoundationBundle(bundle), "GIT_STATUS_DIGEST_MISMATCH");
});
