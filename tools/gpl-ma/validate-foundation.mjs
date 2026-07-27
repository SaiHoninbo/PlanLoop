#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadJsonDocument, loadFoundationFixture, readAndValidateFixture, validateLegacyManifest, validateFoundationBundle } from "./lib/contract-validation.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixturePath = process.argv.find((argument) => argument.startsWith("--fixture="))?.slice("--fixture=".length) ?? path.join(repoRoot, "docs/gpl-ma/examples/valid-foundation-bundle.json");
const legacyPath = process.argv.find((argument) => argument.startsWith("--legacy="))?.slice("--legacy=".length) ?? path.join(repoRoot, "docs/gpl-ma/PL_GPL_MA_FOUNDATION_LEGACY_RECONCILIATION_V1.yaml");
const evidencePath = process.argv.find((argument) => argument.startsWith("--evidence="))?.slice("--evidence=".length);
const verifyDigest = process.argv.includes("--verify-digest");

try {
  const legacyManifest = loadJsonDocument(path.resolve(legacyPath));
  validateLegacyManifest(legacyManifest);
  const bundle = evidencePath
    ? loadJsonDocument(path.resolve(evidencePath))
    : loadFoundationFixture(path.resolve(fixturePath));
  if (evidencePath) {
    validateFoundationBundle(bundle, { verifyDigest: true, verifyFilesystem: true, repoRoot, legacyManifest });
  } else {
    validateFoundationBundle(bundle, { verifyDigest });
  }
  console.log(JSON.stringify({ valid: true, fixture: path.resolve(fixturePath), evidence: evidencePath ? path.resolve(evidencePath) : null, legacyManifest: path.resolve(legacyPath), verifyDigest: evidencePath ? true : verifyDigest, verifyFilesystem: Boolean(evidencePath) }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ valid: false, code: error.code ?? "VALIDATION_ERROR", message: error.message }, null, 2));
  process.exitCode = 1;
}
