#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import {
  COMPONENTS,
  MANIFEST_SCHEMA_VERSION,
  RELEASE_CONTRACT,
  RELEASE_UNIT_ID,
  assertSafeRelativePath,
  canonicalJson,
  gitValue,
  listFiles,
  manifestDigest,
  parseArgs,
  sha256File,
  usage,
} from "./release-common.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(usage("verify-mainline-runtime-bundle.mjs"));
  process.exit(0);
}

const outputRoot = path.resolve(args.output ?? process.cwd());
const manifestPath = path.join(outputRoot, "manifest", "release-manifest.json");
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) throw new Error("unsupported release manifest schema");
if (manifest.releaseUnitId !== RELEASE_UNIT_ID) throw new Error("release unit identity mismatch");
if (canonicalJson(manifest.releaseContract) !== canonicalJson(RELEASE_CONTRACT)) throw new Error("release contract mismatch");
if (manifest.version !== null || manifest.tag !== null) throw new Error("version/tag must remain unset until release gate");
if (!/^[0-9a-f]{40}$/.test(manifest.source?.commit) || !/^[0-9a-f]{40}$/.test(manifest.source?.tree)) throw new Error("invalid source identity");
if (!Array.isArray(manifest.source.scopedPaths) || manifest.source.scopedPaths.length === 0) throw new Error("missing exact source scope");
for (const scopedPath of manifest.source.scopedPaths) {
  const safePath = assertSafeRelativePath(scopedPath);
  if (!COMPONENTS.some((component) => safePath === component.root || safePath.startsWith(`${component.root}/`))) {
    throw new Error(`source scope escapes release unit: ${safePath}`);
  }
}
if (!Array.isArray(manifest.components) || manifest.components.length !== COMPONENTS.length) throw new Error("component coverage mismatch");
for (const [index, component] of COMPONENTS.entries()) {
  const record = manifest.components[index];
  if (!record || record.id !== component.id || record.root !== component.root || record.packagePath !== `${component.root}/${component.packageFile}` || record.lockPath !== `${component.root}/${component.lockFile}`) {
    throw new Error(`component identity mismatch: ${component.id}`);
  }
}
if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) throw new Error("missing artifact entries");
if (manifest.manifestDigest !== manifestDigest(manifest)) throw new Error("release manifest digest mismatch");

if (args["source-root"]) {
  const sourceRoot = path.resolve(args["source-root"]);
  if (await gitValue(sourceRoot, ["rev-parse", "HEAD"]) !== manifest.source.commit) throw new Error("source commit drift");
  if (await gitValue(sourceRoot, ["rev-parse", "HEAD^{tree}"]) !== manifest.source.tree) throw new Error("source tree drift");
}

const expectedArtifacts = new Set();
for (const artifact of manifest.artifacts) {
  const relativePath = assertSafeRelativePath(artifact.path);
  if (expectedArtifacts.has(relativePath)) throw new Error(`duplicate artifact entry: ${relativePath}`);
  expectedArtifacts.add(relativePath);
  const filePath = path.join(outputRoot, relativePath);
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error(`artifact is not a file: ${relativePath}`);
  if (stat.size !== artifact.bytes) throw new Error(`artifact byte mismatch: ${relativePath}`);
  if (await sha256File(filePath) !== artifact.sha256) throw new Error(`artifact hash mismatch: ${relativePath}`);
}

const actualFiles = new Set((await listFiles(outputRoot)).filter((file) => file !== "manifest/release-manifest.json"));
if (actualFiles.size !== expectedArtifacts.size || [...actualFiles].some((file) => !expectedArtifacts.has(file))) {
  throw new Error("artifact directory contains unmanifested or missing files");
}

for (const component of COMPONENTS) {
  const packageArtifact = manifest.artifacts.find((artifact) => artifact.path === `${component.root}/package.json`);
  const lockArtifact = manifest.artifacts.find((artifact) => artifact.path === `${component.root}/package-lock.json`);
  const distArtifact = manifest.artifacts.find((artifact) => artifact.path.startsWith(`${component.root}/dist/`));
  if (!packageArtifact || !lockArtifact || !distArtifact) throw new Error(`incomplete component artifact coverage: ${component.id}`);
}

console.log(JSON.stringify({ verified: true, releaseUnitId: manifest.releaseUnitId, sourceCommit: manifest.source.commit, sourceTree: manifest.source.tree, artifactCount: manifest.artifacts.length, manifestDigest: manifest.manifestDigest }, null, 2));
