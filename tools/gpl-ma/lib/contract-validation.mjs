import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canonicalStringify, contentAddressedDigest, sha256Buffer, sha256Text } from "./canonical-json.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_DIR = path.resolve(HERE, "../../../docs/gpl-ma/schemas");
const REPO_ROOT = path.resolve(HERE, "../../..");
const CONTRACT_PATH = path.join(REPO_ROOT, "docs/gpl-ma/PL_GPL_MA_FOUNDATION_CONTRACT_V1.json");
const FOUNDATION_ROOTS = ["docs/gpl-ma", "tools/gpl-ma"];
const VOLATILE_CACHE_ENTRIES = [
  ".codebase-memory/.gitattributes",
  ".codebase-memory/artifact.json",
  ".codebase-memory/graph.db.zst"
];
const REQUIRED_COMMAND_REFS = ["REPO_IDENTITY", "GIT_STATUS", "NODE_SYNTAX", "NODE_TESTS", "GIT_DIFF_CHECK"];
const FINAL_CLOSEOUT_AUTHORIZATION_ID = "PL_GPL_MA_FOUNDATION_FINAL_EVIDENCE_PROVENANCE_CLOSEOUT_V1";
const FINAL_CLOSEOUT_FORMAL_SLICE_NAME = "PL_GPL_MA_FOUNDATION_FINAL_EVIDENCE_PROVENANCE_CLOSEOUT_V1";
const FINAL_CLOSEOUT_SUCCESS_RESULT = "PASS_PL_GPL_MA_FOUNDATION_FINAL_EVIDENCE_PROVENANCE_CLOSEOUT_V1_READY_FOR_PM_ACCEPTANCE";
const FINAL_CLOSEOUT_BLOCKED_RESULT = "BLOCKED_PL_GPL_MA_FOUNDATION_FINAL_EVIDENCE_PROVENANCE_CLOSEOUT_V1";
const COMMAND_REF_MARKERS = {
  REPO_IDENTITY: ["git", "rev-parse", "show-toplevel", "show-current", "remote"],
  GIT_STATUS: ["git", "status", "porcelain=v1"],
  NODE_SYNTAX: ["node", "--check"],
  NODE_TESTS: ["node", "--test"],
  GIT_DIFF_CHECK: ["git", "diff", "--check"]
};

export const CANONICAL_OPERATION_CLASSES = new Set([
  "read_only_preflight",
  "bounded_new_docs_and_tool_files_write",
  "local_node_syntax_check",
  "local_node_tests",
  "git_diff_check",
  "content_digest_generation"
]);

export class ContractValidationError extends Error {
  constructor(code, message, location = "$") {
    super(`${code} at ${location}: ${message}`);
    this.name = "ContractValidationError";
    this.code = code;
    this.location = location;
  }
}

function fail(code, message, location) {
  throw new ContractValidationError(code, message, location);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function typeMatches(value, type) {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isObject(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

function schemaForRef(ref) {
  if (!ref || ref.startsWith("#")) fail("UNSUPPORTED_SCHEMA_REF", `Unsupported schema reference ${ref}`);
  const file = path.resolve(SCHEMA_DIR, ref);
  if (!file.startsWith(`${SCHEMA_DIR}${path.sep}`)) fail("SCHEMA_PATH_ESCAPE", `Schema reference escapes schema directory: ${ref}`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function validateSchema(value, schema, location = "$", seen = new Set()) {
  if (schema.$ref) return validateSchema(value, schemaForRef(schema.$ref), location, seen);
  if (schema.allOf) for (const child of schema.allOf) validateSchema(value, child, location, seen);
  if (schema.anyOf) {
    const errors = [];
    for (const child of schema.anyOf) {
      try { validateSchema(value, child, location, seen); return; } catch (error) { errors.push(error); }
    }
    fail("SCHEMA_ANY_OF", errors.map((error) => error.message).join(" | "), location);
  }
  if (schema.oneOf) {
    let matches = 0;
    for (const child of schema.oneOf) {
      try { validateSchema(value, child, location, seen); matches += 1; } catch { /* expected branch failure */ }
    }
    if (matches !== 1) fail("SCHEMA_ONE_OF", `Expected exactly one matching schema, got ${matches}`, location);
  }
  if (schema.const !== undefined && !deepEqual(value, schema.const)) fail("SCHEMA_CONST", `Expected ${JSON.stringify(schema.const)}`, location);
  if (schema.enum && !schema.enum.some((candidate) => Object.is(candidate, value))) fail("SCHEMA_ENUM", `Expected one of ${schema.enum.join(", ")}`, location);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(value, type))) fail("SCHEMA_TYPE", `Expected ${types.join(" or ")}`, location);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) fail("SCHEMA_MIN_LENGTH", "String is too short", location);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail("SCHEMA_MAX_LENGTH", "String is too long", location);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail("SCHEMA_PATTERN", `Value does not match ${schema.pattern}`, location);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) fail("SCHEMA_MINIMUM", "Number is below minimum", location);
    if (schema.maximum !== undefined && value > schema.maximum) fail("SCHEMA_MAXIMUM", "Number is above maximum", location);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail("SCHEMA_MIN_ITEMS", "Array has too few items", location);
    if (schema.uniqueItems) {
      const serialized = value.map((item) => JSON.stringify(item));
      if (new Set(serialized).size !== serialized.length) fail("SCHEMA_UNIQUE_ITEMS", "Array items must be unique", location);
    }
    if (schema.items) value.forEach((item, index) => validateSchema(item, schema.items, `${location}[${index}]`, seen));
  }
  if (isObject(value)) {
    for (const required of schema.required ?? []) if (!(required in value)) fail("SCHEMA_REQUIRED", `Missing required property ${required}`, `${location}.${required}`);
    const properties = schema.properties ?? {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!(key in properties)) fail("SCHEMA_ADDITIONAL_PROPERTY", `Unexpected property ${key}`, `${location}.${key}`);
    }
    for (const [key, child] of Object.entries(properties)) if (key in value) validateSchema(value[key], child, `${location}.${key}`, seen);
  }
}

function clone(value) {
  return structuredClone(value);
}

function getAt(root, dottedPath) {
  return dottedPath.split(".").reduce((current, key) => current?.[key], root);
}

function setAt(root, dottedPath, value) {
  const parts = dottedPath.split(".");
  const leaf = parts.pop();
  const parent = parts.reduce((current, key) => current[key], root);
  parent[leaf] = value;
}

export function loadJsonDocument(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function loadFoundationFixture(filePath, seen = new Set()) {
  const absolute = path.resolve(filePath);
  if (seen.has(absolute)) fail("FIXTURE_CYCLE", `Fixture cycle at ${absolute}`);
  const document = loadJsonDocument(absolute);
  if (!document.fixtureType) return document;
  if (document.fixtureType !== "NEGATIVE_FOUNDATION_BUNDLE") fail("FIXTURE_TYPE", "Unsupported fixture type", absolute);
  const base = loadFoundationFixture(path.resolve(path.dirname(absolute), document.baseBundle), new Set([...seen, absolute]));
  const output = clone(base);
  for (const mutation of document.mutations ?? []) {
    const current = getAt(output, mutation.path);
    if (mutation.op === "append") {
      if (!Array.isArray(current)) fail("FIXTURE_MUTATION", `Append target is not an array: ${mutation.path}`);
      current.push(clone(mutation.value));
    } else if (mutation.op === "replace") {
      setAt(output, mutation.path, clone(mutation.value));
    } else if (mutation.op === "delete") {
      const parts = mutation.path.split(".");
      const leaf = parts.pop();
      const parent = parts.reduce((value, key) => value[key], output);
      delete parent[leaf];
    } else {
      fail("FIXTURE_MUTATION", `Unsupported mutation operation ${mutation.op}`);
    }
  }
  return output;
}

function deepEqual(left, right) {
  return canonicalStringify(left) === canonicalStringify(right);
}

function parseStatusManifest(text) {
  return text.split(/\r?\n/).filter(Boolean).map((line) => ({
    status: line.slice(0, 2).trim(),
    path: line.slice(3)
  }));
}

function readCurrentStatus(repoRoot) {
  return parseStatusManifest(execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd: repoRoot, encoding: "utf8" }));
}

function sortedByPath(entries) {
  return [...entries].sort((left, right) => left.path.localeCompare(right.path));
}

function statusManifestDigest(entries) {
  return sha256Text(canonicalStringify(sortedByPath(entries).map(({ status, path: entryPath }) => ({ status, path: entryPath }))));
}

function readLiveGitIdentity(repoRoot) {
  const run = (args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  return {
    canonicalPath: run(["rev-parse", "--show-toplevel"]),
    gitRoot: run(["rev-parse", "--show-toplevel"]),
    branch: run(["branch", "--show-current"]),
    head: run(["rev-parse", "HEAD"]),
    remote: run(["remote", "get-url", "origin"])
  };
}

function snapshotDigest(sourceIdentity) {
  return sha256Text(canonicalStringify({
    canonicalPath: sourceIdentity.canonicalPath,
    gitRoot: sourceIdentity.gitRoot,
    branch: sourceIdentity.branch,
    head: sourceIdentity.head,
    remote: sourceIdentity.remote,
    preExecutionStatusDigest: sourceIdentity.gitStatusDigest,
    dirtyFileContentHashes: sortedByPath(sourceIdentity.dirtyFileContentHashes).filter(({ path: entryPath }) => !isVolatileCachePath(entryPath)),
    volatileAdvisoryRuntimeCache: sourceIdentity.volatileAdvisoryRuntimeCache
  }));
}

function isVolatileCachePath(entryPath) {
  return entryPath === ".codebase-memory" || entryPath.startsWith(".codebase-memory/");
}

function listFilesRecursively(root, relative = "") {
  const directory = path.join(root, relative);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) return listFilesRecursively(root, child);
    return [child.replaceAll(path.sep, "/")];
  });
}

function listEntriesRecursively(root, relative = "") {
  const directory = path.join(root, relative);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(relative, entry.name).replaceAll(path.sep, "/");
    if (entry.isDirectory()) return [child, ...listEntriesRecursively(root, child)];
    return [child];
  });
}

function foundationFileList(repoRoot) {
  return FOUNDATION_ROOTS.flatMap((root) => listFilesRecursively(path.join(repoRoot, root)).map((file) => `${root}/${file}`)).sort();
}

function fileDigest(repoRoot, relativePath) {
  const absolutePath = path.resolve(repoRoot, relativePath);
  if (!absolutePath.startsWith(`${path.resolve(repoRoot)}${path.sep}`)) fail("INVALID_REPO_PATH", `Path escapes repo root: ${relativePath}`);
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) fail("SOURCE_FILE_MISSING", `Expected file is missing: ${relativePath}`);
  return sha256Buffer(fs.readFileSync(absolutePath));
}

function normalizePath(value) {
  if (typeof value !== "string" || value.length === 0) fail("INVALID_REPO_PATH", "Path must be a non-empty string");
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.split("/").includes("..")) fail("INVALID_REPO_PATH", `Path must be repo-relative: ${value}`);
  return normalized.replace(/^\.\//, "");
}

function gitPaths(repoRoot, args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).split(/\r?\n/).filter(Boolean).map(normalizePath);
}

function isPlaceholderDigest(value) {
  return !/^[0-9a-f]{64}$/.test(value ?? "") || /^(0+|([0-9a-f])\2{63})$/.test(value);
}

function validateCommandRecords(records, requiredRefs, location) {
  if (!Array.isArray(records)) fail("COMMAND_RECORDS_MISSING", "Command records must be an array", location);
  const refs = new Set();
  for (const record of records) {
    if (refs.has(record.commandRef)) fail("COMMAND_REF_DUPLICATE", `Duplicate command reference: ${record.commandRef}`, location);
    refs.add(record.commandRef);
    if (record.exitCode !== 0) fail("COMMAND_FAILED", `Command did not succeed: ${record.commandRef}`, location);
    if (isPlaceholderDigest(record.stdoutDigest) || isPlaceholderDigest(record.stderrDigest)) fail("COMMAND_DIGEST_PLACEHOLDER", `Placeholder command digest: ${record.commandRef}`, location);
    if (record.cwd !== REPO_ROOT) fail("COMMAND_CWD_MISMATCH", `Command cwd must be the target repo: ${record.commandRef}`, location);
    if (Date.parse(record.completedAt) < Date.parse(record.startedAt)) fail("COMMAND_TIME_ORDER_INVALID", `Command completion precedes start: ${record.commandRef}`, location);
    const markers = COMMAND_REF_MARKERS[record.commandRef];
    if (markers && !markers.every((marker) => record.command.includes(marker))) fail("COMMAND_REF_COMMAND_MISMATCH", `Command does not match its reference: ${record.commandRef}`, location);
  }
  for (const requiredRef of requiredRefs) if (!refs.has(requiredRef)) fail("COMMAND_REF_MISSING", `Required command reference is missing: ${requiredRef}`, location);
  return records;
}

function validateLiveRepoIdentity(repoRoot, source) {
  const live = readLiveGitIdentity(repoRoot);
  for (const field of ["canonicalPath", "gitRoot", "branch", "head", "remote"]) {
    if (live[field] !== source[field]) fail("LIVE_REPO_IDENTITY_MISMATCH", `Live Git ${field} does not match source identity`, `$.sourceIdentity.${field}`);
  }
}

function validateVolatileAdvisoryRuntimeCache(repoRoot, source, currentStatus) {
  const policy = source.volatileAdvisoryRuntimeCache;
  const cacheRoot = path.join(repoRoot, ".codebase-memory");
  if (!fs.existsSync(cacheRoot) || !fs.statSync(cacheRoot).isDirectory()) fail("VOLATILE_CACHE_MISSING", "The advisory runtime cache directory is missing", "$.sourceIdentity.volatileAdvisoryRuntimeCache");
  const entries = listEntriesRecursively(cacheRoot).map((entry) => `.codebase-memory/${entry}`).sort();
  if (!deepEqual(entries, [...VOLATILE_CACHE_ENTRIES].sort())) fail("VOLATILE_CACHE_ALLOWLIST_MISMATCH", "The advisory runtime cache must contain exactly the three approved files", "$.sourceIdentity.volatileAdvisoryRuntimeCache");
  if (!deepEqual(policy.exactEntries, [...VOLATILE_CACHE_ENTRIES].sort())) fail("VOLATILE_CACHE_POLICY_MISMATCH", "The declared cache allowlist does not match the validator policy", "$.sourceIdentity.volatileAdvisoryRuntimeCache.exactEntries");
  const cacheStatus = currentStatus.filter(({ path: entryPath }) => isVolatileCachePath(entryPath));
  if (!deepEqual(cacheStatus.map(({ path: entryPath, status }) => ({ path: entryPath, status })).sort((left, right) => left.path.localeCompare(right.path)), VOLATILE_CACHE_ENTRIES.map((entryPath) => ({ path: entryPath, status: "??" })))) fail("VOLATILE_CACHE_STATUS_MISMATCH", "The advisory runtime cache must remain exact and untracked/unstaged", "$.sourceIdentity.dirtyFiles");
  if (gitPaths(repoRoot, ["ls-files", "--cached", "--", ".codebase-memory"]).length) fail("VOLATILE_CACHE_TRACKED", "The advisory runtime cache must not be tracked or staged", "$.sourceIdentity.volatileAdvisoryRuntimeCache");
  if (gitPaths(repoRoot, ["ls-tree", "-r", "--name-only", "HEAD", "--", ".codebase-memory"]).length) fail("VOLATILE_CACHE_COMMITTED", "The advisory runtime cache must not be committed", "$.sourceIdentity.volatileAdvisoryRuntimeCache");
  if (gitPaths(repoRoot, ["diff", "--cached", "--name-only", "--", ".codebase-memory"]).length) fail("VOLATILE_CACHE_STAGED", "The advisory runtime cache must not be staged", "$.sourceIdentity.volatileAdvisoryRuntimeCache");
  const artifactPath = path.join(repoRoot, ".codebase-memory/artifact.json");
  let artifact;
  try { artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8")); } catch (error) { fail("VOLATILE_CACHE_INVALID_ARTIFACT", `artifact.json is not valid JSON: ${error.message}`, "$.sourceIdentity.volatileAdvisoryRuntimeCache"); }
  const executionHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  if (artifact?.commit !== executionHead) fail("VOLATILE_CACHE_ARTIFACT_HEAD_MISMATCH", "artifact.json.commit must equal execution HEAD", "$.sourceIdentity.volatileAdvisoryRuntimeCache");
  const graphPath = path.join(repoRoot, ".codebase-memory/graph.db.zst");
  if (fs.statSync(graphPath).size <= 0) fail("VOLATILE_CACHE_GRAPH_EMPTY", "graph.db.zst must be non-empty", "$.sourceIdentity.volatileAdvisoryRuntimeCache");
}

function pathPatternMatches(pattern, candidate) {
  const p = normalizePath(pattern);
  const c = normalizePath(candidate);
  if (p.endsWith("/**")) return c === p.slice(0, -3) || c.startsWith(`${p.slice(0, -3)}/`);
  if (p.startsWith("**/")) return c.endsWith(p.slice(3));
  if (!p.includes("*")) return p === c;
  const expression = new RegExp(`^${p.split("*").map((part) => part.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")).join(".*")}$`);
  return expression.test(c);
}

function pathPatternsOverlap(left, right) {
  const a = normalizePath(left);
  const b = normalizePath(right);
  if (a === b) return true;
  const prefix = (value) => value.endsWith("/**") ? value.slice(0, -3) : value;
  if (a.endsWith("/**") && (b === prefix(a) || b.startsWith(`${prefix(a)}/`))) return true;
  if (b.endsWith("/**") && (a === prefix(b) || a.startsWith(`${prefix(b)}/`))) return true;
  if (a.startsWith("**/") && b.endsWith(a.slice(3))) return true;
  if (b.startsWith("**/") && a.endsWith(b.slice(3))) return true;
  return false;
}

export function validateAuthorizedPathSet(paths, allowedWritePaths, forbiddenWritePaths) {
  for (const entry of paths) {
    const allowed = allowedWritePaths.some((pattern) => pathPatternMatches(pattern, entry));
    const forbidden = forbiddenWritePaths.some((pattern) => pathPatternMatches(pattern, entry));
    if (!allowed || forbidden) fail("UNDECLARED_SCOPE_EXPANSION", `Path is outside authorized scope: ${entry}`, "$.authorizedPaths");
  }
  return true;
}

function validateSourceIdentity(bundle, { repoRoot, verifyFilesystem }) {
  const source = bundle.sourceIdentity;
  const contentEntries = sortedByPath(source.dirtyFileContentHashes);
  const dirtyEntries = sortedByPath(source.dirtyFiles);
  if (contentEntries.some(({ path: entryPath }) => isVolatileCachePath(entryPath))) fail("VOLATILE_CACHE_HASH_IN_SOURCE_MANIFEST", "Volatile advisory runtime cache must not be frozen by source content hash", "$.sourceIdentity.dirtyFileContentHashes");
  const frozenDirtyEntries = dirtyEntries.filter(({ path: entryPath }) => !isVolatileCachePath(entryPath));
  if (!deepEqual(contentEntries.map(({ path: entryPath, status }) => ({ path: entryPath, status })), frozenDirtyEntries)) fail("SOURCE_MANIFEST_PATH_MISMATCH", "Frozen dirty file paths/statuses and content hash manifest differ", "$.sourceIdentity");
  if (statusManifestDigest(dirtyEntries) !== source.gitStatusDigest) fail("GIT_STATUS_DIGEST_MISMATCH", "gitStatusDigest does not match the canonical dirty-status manifest", "$.sourceIdentity.gitStatusDigest");
  validateCommandRecords(source.commandRecords, ["REPO_IDENTITY", "GIT_STATUS"], "$.sourceIdentity.commandRecords");
  if (snapshotDigest(source) !== source.snapshotDigest) fail("SOURCE_SNAPSHOT_DIGEST_MISMATCH", "Source snapshot digest does not cover repo identity and dirty file contents", "$.sourceIdentity.snapshotDigest");
  if (!verifyFilesystem) return;
  const currentStatus = sortedByPath(readCurrentStatus(repoRoot));
  if (!deepEqual(currentStatus, dirtyEntries)) fail("SOURCE_STATUS_MANIFEST_MISMATCH", "Current Git status differs from the frozen repair baseline", "$.sourceIdentity.dirtyFiles");
  if (statusManifestDigest(currentStatus) !== source.gitStatusDigest) fail("LIVE_GIT_STATUS_DIGEST_MISMATCH", "Live canonical Git status digest differs from source identity", "$.sourceIdentity.gitStatusDigest");
  validateLiveRepoIdentity(repoRoot, source);
  validateVolatileAdvisoryRuntimeCache(repoRoot, source, currentStatus);
  const packageValue = bundle.executionPackage;
  for (const entry of contentEntries) {
    const isAllowedRepairPath = packageValue.allowedWritePaths.some((pattern) => pathPatternMatches(pattern, entry.path));
    if (!isAllowedRepairPath && fileDigest(repoRoot, entry.path) !== entry.sha256) fail("FORBIDDEN_DIRTY_FILE_CONTENT_CHANGED", `Pre-existing forbidden dirty file content changed: ${entry.path}`, "$.sourceIdentity.dirtyFileContentHashes");
  }
}

function validateExecutionEvidenceProvenance(bundle) {
  const evidence = bundle.executionEvidence;
  validateCommandRecords(evidence.commandRecords, REQUIRED_COMMAND_REFS, "$.executionEvidence.commandRecords");
  const sourceRefs = new Map(bundle.sourceIdentity.commandRecords.map((record) => [record.commandRef, record]));
  for (const ref of ["REPO_IDENTITY", "GIT_STATUS"]) {
    const evidenceRecord = evidence.commandRecords.find((record) => record.commandRef === ref);
    if (!deepEqual(sourceRefs.get(ref), evidenceRecord)) fail("COMMAND_RECORD_CROSS_DOCUMENT_MISMATCH", `Source and execution evidence command records differ: ${ref}`, "$.executionEvidence.commandRecords");
  }
  const recordByRef = new Map(evidence.commandRecords.map((record) => [record.commandRef, record]));
  const verificationRequirements = [["nodeCheck", "NODE_SYNTAX"], ["nodeTests", "NODE_TESTS"], ["gitDiffCheck", "GIT_DIFF_CHECK"]];
  for (const [field, ref] of verificationRequirements) if (evidence.verification[field] === "PASS" && recordByRef.get(ref)?.exitCode !== 0) fail("VERIFICATION_COMMAND_NOT_PASS", `Verification claim lacks a successful command record: ${field}`, `$.executionEvidence.verification.${field}`);
  const finalReadback = evidence.finalLiveValidator;
  if (finalReadback.embeddedCommandRecord !== false) fail("FINAL_VALIDATOR_SELF_REFERENCE", "Final live validator must not be represented as an embedded command record", "$.executionEvidence.finalLiveValidator");
  if (finalReadback.result !== "PASS") fail("FINAL_VALIDATOR_NOT_PASS", "Post-finalization live validator readback did not pass", "$.executionEvidence.finalLiveValidator.result");
  if (isPlaceholderDigest(finalReadback.readbackOutputDigest) || isPlaceholderDigest(finalReadback.readbackErrorDigest)) fail("FINAL_VALIDATOR_DIGEST_PLACEHOLDER", "Final live validator output digest is a placeholder", "$.executionEvidence.finalLiveValidator");
}

function validateChangedFileManifest(bundle, { repoRoot, verifyFilesystem }) {
  const evidence = bundle.executionEvidence;
  const manifest = evidence.changedFiles;
  const selfPath = evidence.selfAddressedEvidence.path;
  const paths = manifest.map((entry) => normalizePath(entry.path));
  if (new Set(paths).size !== paths.length) fail("CHANGED_FILE_MANIFEST_DUPLICATE", "Changed file manifest contains duplicate paths", "$.executionEvidence.changedFiles");
  if (paths.includes(selfPath)) fail("SELF_ADDRESSED_EVIDENCE_INCLUDED", "Evidence artifact must be excluded from its own changed-file manifest", "$.executionEvidence.changedFiles");
  validateAuthorizedPathSet(paths, bundle.executionPackage.allowedWritePaths, bundle.executionPackage.forbiddenWritePaths);
  const aggregateInput = sortedByPath(manifest).map(({ path: entryPath, sha256 }) => ({ path: normalizePath(entryPath), sha256 }));
  const aggregate = sha256Text(canonicalStringify(aggregateInput));
  if (aggregate !== evidence.aggregateScopeDigest) fail("AGGREGATE_SCOPE_DIGEST_MISMATCH", "Aggregate scope digest does not match changed file manifest", "$.executionEvidence.aggregateScopeDigest");
  if (!verifyFilesystem) return;
  const expected = foundationFileList(repoRoot).filter((entryPath) => entryPath !== selfPath);
  if (!deepEqual(expected, [...paths].sort())) fail("CHANGED_FILE_MANIFEST_INCOMPLETE", "Changed file manifest is not the complete authorized foundation file set excluding self", "$.executionEvidence.changedFiles");
  for (const entry of manifest) {
    if (fileDigest(repoRoot, entry.path) !== entry.sha256) fail("CHANGED_FILE_DIGEST_MISMATCH", `Changed file digest mismatch: ${entry.path}`, "$.executionEvidence.changedFiles");
  }
  if (fileDigest(repoRoot, selfPath) === "") fail("SELF_EVIDENCE_MISSING", "Self-addressed evidence file is missing", "$.executionEvidence.selfAddressedEvidence.path");
}

function validateCanonicalVocabulary(bundle) {
  const contract = loadJsonDocument(CONTRACT_PATH);
  const vocabulary = contract.canonicalVocabulary;
  if (!vocabulary.executionModes.includes("MULTI_AGENT")) fail("CANONICAL_VOCABULARY_CONFLICT", "MULTI_AGENT is missing from canonical execution modes", "$.canonicalVocabulary.executionModes");
  if (vocabulary.terminalResults.includes("PENDING_PM_READ_ONLY_REVIEW")) fail("CANONICAL_VOCABULARY_CONFLICT", "Acceptance decision must not be a terminal result", "$.canonicalVocabulary.terminalResults");
  for (const terminalResult of [bundle.executionEvidence.terminalResult]) if (!vocabulary.terminalResults.includes(terminalResult)) fail("CANONICAL_VOCABULARY_CONFLICT", `Unknown terminal result: ${terminalResult}`, "$.executionEvidence.terminalResult");
  for (const executionResult of [bundle.executionPackage.successResult, bundle.executionPackage.blockedResult]) if (!vocabulary.executionResults.includes(executionResult)) fail("CANONICAL_VOCABULARY_CONFLICT", `Unknown execution result: ${executionResult}`, "$.executionPackage");
}

function ensureKnownOperations(packageValue) {
  for (const operation of packageValue.allowedOperationClasses) {
    if (!CANONICAL_OPERATION_CLASSES.has(operation)) fail("UNAUTHORIZED_OPERATION_CLASS", `Operation class is not authorized: ${operation}`, "$.executionPackage.allowedOperationClasses");
  }
  const overlap = packageValue.allowedOperationClasses.filter((operation) => packageValue.forbiddenOperationClasses.includes(operation));
  if (overlap.length) fail("UNAUTHORIZED_OPERATION_CLASS", `Operation class appears in both allowed and forbidden lists: ${overlap.join(", ")}`, "$.executionPackage");
}

function validateTopology(bundle) {
  const topology = bundle.agentTopology;
  const phases = new Map(topology.phases.map((phase) => [phase.phaseId, phase]));
  if (phases.size !== topology.phases.length) fail("TOPOLOGY_DUPLICATE_PHASE", "Phase ids must be unique", "$.agentTopology.phases");
  for (const phase of topology.phases) for (const dependency of phase.dependsOn) if (!phases.has(dependency)) fail("TOPOLOGY_UNKNOWN_DEPENDENCY", `Unknown phase dependency ${dependency}`, `$.agentTopology.phases.${phase.phaseId}`);
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) fail("TOPOLOGY_CYCLE", `Cycle includes ${id}`, "$.agentTopology.phases");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of phases.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of phases.keys()) visit(id);
  const agents = new Map(topology.agents.map((agent) => [agent.agentId, agent]));
  if (agents.size !== topology.agents.length) fail("TOPOLOGY_DUPLICATE_AGENT", "Agent ids must be unique", "$.agentTopology.agents");
  for (const agent of topology.agents) {
    if (!phases.has(agent.phaseId)) fail("TOPOLOGY_UNKNOWN_PHASE", `Agent references unknown phase ${agent.phaseId}`, "$.agentTopology.agents");
    for (const operation of agent.operations) if (!bundle.executionPackage.allowedOperationClasses.includes(operation)) fail("TOPOLOGY_UNAUTHORIZED_OPERATION", `Agent operation is not allowed by package: ${operation}`, "$.agentTopology.agents");
  }
  const reservations = topology.writerReservations;
  for (let i = 0; i < reservations.length; i += 1) {
    for (let j = i + 1; j < reservations.length; j += 1) {
      if (reservations[i].writerKey === reservations[j].writerKey) continue;
      for (const left of reservations[i].paths) for (const right of reservations[j].paths) if (pathPatternsOverlap(left, right)) fail("WRITER_PATH_OVERLAP", `${reservations[i].writerKey} overlaps ${reservations[j].writerKey}`, "$.agentTopology.writerReservations");
    }
  }
  const shared = reservations.flatMap((reservation) => reservation.paths.filter((entry) => /shared-contracts|schema\.prisma|migrations/i.test(entry)).map(() => reservation.writerKey));
  if (new Set(shared).size > 1) fail("SHARED_PATH_MULTI_WRITER", "Shared contracts, schema, and migration paths require one writer", "$.agentTopology.writerReservations");
  const roles = topology.authorityRoles;
  for (const reviewerId of roles.reviewerIds) if (!agents.has(reviewerId) || agents.get(reviewerId).role !== "REVIEWER") fail("TOPOLOGY_INVALID_ROLE_REFERENCE", `Reviewer id is missing or has the wrong role: ${reviewerId}`, "$.agentTopology.authorityRoles.reviewerIds");
  const roleReferenceChecks = [[roles.writerAgentId, ["WRITER", "EXECUTION_COORDINATOR"], "writerAgentId"], [roles.verifierAgentId, ["VERIFIER"], "verifierAgentId"], [roles.evidenceWriterAgentId, ["EVIDENCE_WRITER", "EXECUTION_COORDINATOR"], "evidenceWriterAgentId"]];
  for (const [agentId, acceptedRoles, field] of roleReferenceChecks) if (!agents.has(agentId) || !acceptedRoles.includes(agents.get(agentId).role)) fail("TOPOLOGY_INVALID_ROLE_REFERENCE", `Role reference is missing or incompatible: ${agentId}`, `$.agentTopology.authorityRoles.${field}`);
  for (const reservation of reservations) {
    if (!reservation.singleWriter) fail("WRITER_RESERVATION_NOT_SINGLE", `Reservation is not single-writer: ${reservation.writerKey}`, "$.agentTopology.writerReservations");
    if (!agents.has(reservation.agentId) || !["WRITER", "EXECUTION_COORDINATOR"].includes(agents.get(reservation.agentId).role)) fail("TOPOLOGY_UNKNOWN_AGENT", `Writer reservation references an invalid agent: ${reservation.agentId}`, "$.agentTopology.writerReservations");
  }
  const packageWriterKey = bundle.executionPackage.executionTopology.writePhase.writerKey;
  if (reservations.filter((reservation) => reservation.writerKey === packageWriterKey).length !== 1) fail("WRITER_RESERVATION_MISMATCH", `Package writer key must map to exactly one reservation: ${packageWriterKey}`, "$.agentTopology.writerReservations");
  if (roles.pmAcceptanceAuthorityId === roles.executionCoordinatorId || roles.pmAcceptanceAuthorityId === roles.writerAgentId || roles.pmAcceptanceAuthorityId === roles.evidenceWriterAgentId) fail("SELF_APPROVAL_FORBIDDEN", "PM decision authority cannot be the execution or artifact writer", "$.agentTopology.authorityRoles");
}

function validateScope(bundle) {
  const packageValue = bundle.executionPackage;
  for (const entry of [...packageValue.allowedWritePaths, ...packageValue.forbiddenWritePaths]) normalizePath(entry);
  for (const file of bundle.executionEvidence.changedFiles) {
    const allowed = packageValue.allowedWritePaths.some((pattern) => pathPatternMatches(pattern, file.path));
    const forbidden = packageValue.forbiddenWritePaths.some((pattern) => pathPatternMatches(pattern, file.path));
    if (!allowed || forbidden) fail("UNDECLARED_SCOPE_EXPANSION", `Changed path is outside allowed scope: ${file.path}`, "$.executionEvidence.changedFiles");
  }
}

function validateAuthority(bundle) {
  const packageAuthority = bundle.executionPackage.authority;
  const acceptance = bundle.acceptanceRecord;
  if (acceptance.acceptanceArtifactWriterId === acceptance.acceptanceDecisionAuthorityId) fail("SELF_APPROVAL_FORBIDDEN", "Acceptance artifact writer cannot decide acceptance", "$.acceptanceRecord");
  if (acceptance.formalAcceptanceDecision !== "PENDING_PM_READ_ONLY_REVIEW") fail("ACCEPTANCE_DECISION_NOT_PENDING", "Foundation evidence must remain pending PM read-only review", "$.acceptanceRecord.formalAcceptanceDecision");
  if (packageAuthority.acceptanceDecisionAuthorityId !== acceptance.acceptanceDecisionAuthorityId) fail("AUTHORITY_MISMATCH", "Package and acceptance record decision authorities differ", "$.acceptanceRecord");
  if (bundle.executionEvidence.formalAcceptanceDecision !== "PENDING_PM_READ_ONLY_REVIEW") fail("ACCEPTANCE_DECISION_NOT_PENDING", "Execution evidence must remain pending PM read-only review", "$.executionEvidence.formalAcceptanceDecision");
}

function validateCrossDocumentIntegrity(bundle, legacyManifest) {
  if (!deepEqual(bundle.sourceIdentity, bundle.executionEvidence.sourceIdentity)) fail("CROSS_DOCUMENT_SOURCE_IDENTITY_MISMATCH", "Top-level and execution evidence source identities differ", "$.sourceIdentity");
  if (!deepEqual(bundle.stopConditions, bundle.executionEvidence.stopConditions)) fail("CROSS_DOCUMENT_STOP_CONDITIONS_MISMATCH", "Top-level and execution evidence stop conditions differ", "$.stopConditions");
  if (bundle.acceptanceRecord.evidenceDigest !== bundle.executionEvidence.contentDigest) fail("CROSS_DOCUMENT_ACCEPTANCE_DIGEST_MISMATCH", "Acceptance record does not point to execution evidence content digest", "$.acceptanceRecord.evidenceDigest");
  const packageValue = bundle.executionPackage;
  const evidence = bundle.executionEvidence;
  const isFinalCloseout = evidence.authorizationId === FINAL_CLOSEOUT_AUTHORIZATION_ID && evidence.formalSliceName === FINAL_CLOSEOUT_FORMAL_SLICE_NAME;
  if (evidence.goalId !== packageValue.goalId || (!isFinalCloseout && (evidence.authorizationId !== packageValue.authorizationId || evidence.formalSliceName !== packageValue.formalSliceName))) fail("CROSS_DOCUMENT_PACKAGE_MISMATCH", "Execution evidence identity does not match execution package or declared final closeout", "$.executionEvidence");
  if (isFinalCloseout) {
    if (evidence.closeout.baseAuthorizationId !== packageValue.authorizationId || evidence.closeout.baseFormalSliceName !== packageValue.formalSliceName) fail("CLOSEOUT_BASE_PACKAGE_MISMATCH", "Final closeout does not identify the base execution package", "$.executionEvidence.closeout");
  }
  const declaredResults = [packageValue.successResult, packageValue.blockedResult, FINAL_CLOSEOUT_SUCCESS_RESULT, FINAL_CLOSEOUT_BLOCKED_RESULT, "NOT_REACHED"];
  if (!declaredResults.includes(evidence.result)) fail("CROSS_DOCUMENT_RESULT_MISMATCH", "Execution evidence result is not declared by execution package or final closeout", "$.executionEvidence.result");
  if (legacyManifest) {
    const manifestHashes = legacyManifest.legacyArtifacts.map(({ path: entryPath, beforeSha256, afterSha256, unchanged }) => ({ path: entryPath, beforeSha256, afterSha256, unchanged }));
    const evidenceHashes = bundle.executionEvidence.legacyArtifactHashes.map(({ path: entryPath, beforeSha256, afterSha256, unchanged }) => ({ path: entryPath, beforeSha256, afterSha256, unchanged }));
    if (!deepEqual(sortedByPath(manifestHashes), sortedByPath(evidenceHashes))) fail("CROSS_DOCUMENT_LEGACY_HASH_MISMATCH", "Legacy reconciliation and execution evidence hash manifests differ", "$.executionEvidence.legacyArtifactHashes");
  }
}

export function validateFoundationBundle(bundle, { verifyDigest = false, verifyFilesystem = false, repoRoot = REPO_ROOT, legacyManifest } = {}) {
  validateSchema(bundle, loadJsonDocument(path.join(SCHEMA_DIR, "foundation-bundle.schema.json")));
  validateCanonicalVocabulary(bundle);
  ensureKnownOperations(bundle.executionPackage);
  validateTopology(bundle);
  validateScope(bundle);
  validateAuthority(bundle);
  validateSourceIdentity(bundle, { repoRoot, verifyFilesystem });
  validateExecutionEvidenceProvenance(bundle);
  validateChangedFileManifest(bundle, { repoRoot, verifyFilesystem });
  validateCrossDocumentIntegrity(bundle, legacyManifest);
  for (const condition of bundle.stopConditions) {
    if (!condition.triggered && condition.terminalResult !== "NOT_APPLICABLE") fail("INVALID_STOP_STATE", "Non-triggered stop conditions must be NOT_APPLICABLE", "$.stopConditions");
    if (condition.triggered && condition.requiredStopState === "CONTINUE") fail("INVALID_STOP_STATE", "Triggered stop conditions must stop execution", "$.stopConditions");
  }
  if (verifyDigest && contentAddressedDigest(bundle.executionEvidence) !== bundle.executionEvidence.contentDigest) fail("CONTENT_DIGEST_MISMATCH", "Execution evidence content digest does not match canonical content", "$.executionEvidence.contentDigest");
  return bundle;
}

export function validateLegacyManifest(manifest) {
  if (manifest.manifestVersion !== "PL_GPL_MA_FOUNDATION_LEGACY_RECONCILIATION_V1") fail("LEGACY_MANIFEST_VERSION", "Unexpected reconciliation manifest version");
  if (!Array.isArray(manifest.legacyArtifacts) || manifest.legacyArtifacts.length !== 10) fail("LEGACY_MANIFEST_INCOMPLETE", "Expected exactly 10 reconciled legacy artifacts", "$.legacyArtifacts");
  const paths = new Set(manifest.legacyArtifacts.map((entry) => entry.path));
  if (paths.size !== manifest.legacyArtifacts.length) fail("LEGACY_MANIFEST_DUPLICATE", "Legacy artifact paths must be unique", "$.legacyArtifacts");
  if (manifest.immutabilityCheck?.historicalArtifactsBeforeAfter !== "REQUIRED_EQUAL") fail("LEGACY_IMMUTABILITY_POLICY", "Historical before/after hash equality is required");
  if (manifest.immutabilityCheck?.rewrittenAsPass !== false) fail("LEGACY_IMMUTABILITY_POLICY", "Historical artifacts must not be rewritten as pass");
  for (const entry of manifest.legacyArtifacts) {
    if (!/^[0-9a-f]{64}$/.test(entry.beforeSha256 ?? "") || !/^[0-9a-f]{64}$/.test(entry.afterSha256 ?? "")) fail("LEGACY_HASH_MISSING", `Legacy artifact hash is missing: ${entry.path}`, "$.legacyArtifacts");
    if (entry.beforeSha256 !== entry.afterSha256 || entry.unchanged !== true) fail("LEGACY_IMMUTABILITY_HASH_MISMATCH", `Historical artifact changed: ${entry.path}`, "$.legacyArtifacts");
  }
  return manifest;
}

export function readAndValidateFixture(filePath, options = {}) {
  return validateFoundationBundle(loadFoundationFixture(filePath), options);
}
