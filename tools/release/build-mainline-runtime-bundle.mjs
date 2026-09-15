#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  COMPONENTS,
  MANIFEST_SCHEMA_VERSION,
  RELEASE_CONTRACT,
  RELEASE_UNIT_ID,
  canonicalJson,
  copyTree,
  gitScopedPaths,
  gitValue,
  listFiles,
  manifestDigest,
  parseArgs,
  sha256File,
  usage,
} from "./release-common.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(usage("build-mainline-runtime-bundle.mjs"));
  process.exit(0);
}

const sourceRoot = path.resolve(args["source-root"] ?? process.cwd());
const outputRoot = path.resolve(args.output ?? path.join(os.tmpdir(), "planloop-mainline-runtime-unit-v1"));
const manifestDirectory = path.join(outputRoot, "manifest");
const manifestPath = path.join(manifestDirectory, "release-manifest.json");

const status = await gitValue(sourceRoot, ["status", "--porcelain=v1", "--untracked-files=all"]);
if (status) throw new Error("release bundle requires a clean source worktree");

const sourceCommit = await gitValue(sourceRoot, ["rev-parse", "HEAD"]);
const sourceTree = await gitValue(sourceRoot, ["rev-parse", "HEAD^{tree}"]);
if (!/^[0-9a-f]{40}$/.test(sourceCommit) || !/^[0-9a-f]{40}$/.test(sourceTree)) {
  throw new Error("source identity is not a full Git SHA");
}

await fs.rm(outputRoot, { recursive: true, force: true });
await fs.mkdir(outputRoot, { recursive: true });

const componentRecords = [];
for (const component of COMPONENTS) {
  const packagePath = path.join(sourceRoot, component.root, component.packageFile);
  const lockPath = path.join(sourceRoot, component.root, component.lockFile);
  const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
  await fs.access(lockPath);
  for (const artifactRoot of component.artifactRoots) {
    const rootPath = path.join(sourceRoot, component.root, artifactRoot);
    await fs.access(rootPath);
    await copyTree(sourceRoot, outputRoot, path.join(component.root, artifactRoot));
  }
  await copyTree(sourceRoot, outputRoot, path.join(component.root, component.packageFile));
  await copyTree(sourceRoot, outputRoot, path.join(component.root, component.lockFile));
  componentRecords.push({
    id: component.id,
    root: component.root,
    packageName: packageJson.name,
    packageVersion: packageJson.version,
    private: packageJson.private === true,
    packagePath: path.join(component.root, component.packageFile).split(path.sep).join("/"),
    lockPath: path.join(component.root, component.lockFile).split(path.sep).join("/"),
  });
}

const artifactFiles = (await listFiles(outputRoot)).filter((file) => file !== "manifest/release-manifest.json").sort();
const artifacts = [];
for (const relativePath of artifactFiles) {
  const absolutePath = path.join(outputRoot, relativePath);
  const stat = await fs.stat(absolutePath);
  artifacts.push({
    path: relativePath.split(path.sep).join("/"),
    bytes: stat.size,
    sha256: await sha256File(absolutePath),
    kind: relativePath.includes("/dist/") ? "built-output" : relativePath.endsWith("package-lock.json") ? "lockfile" : relativePath.endsWith("package.json") ? "package-manifest" : "source",
  });
}

const evidence = args["evidence-file"]
  ? JSON.parse(await fs.readFile(path.resolve(args["evidence-file"]), "utf8"))
  : {
      ci: { status: "NOT_ATTACHED", required: true },
      independentVerifier: { status: "NOT_ATTACHED", required: true },
      limitations: ["Release identity/version/tag remain PM-defined and are intentionally unset."],
      rollbackReference: null,
    };

const manifest = {
  schemaVersion: MANIFEST_SCHEMA_VERSION,
  releaseUnitId: RELEASE_UNIT_ID,
  releaseContract: RELEASE_CONTRACT,
  version: null,
  tag: null,
  source: {
    commit: sourceCommit,
    tree: sourceTree,
    scopedPaths: await gitScopedPaths(sourceRoot),
  },
  components: componentRecords,
  artifacts,
  toolchain: {
    node: process.version,
  },
  evidence,
  builtAt: new Date().toISOString(),
};
manifest.manifestDigest = manifestDigest(manifest);
await fs.mkdir(manifestDirectory, { recursive: true });
await fs.writeFile(manifestPath, canonicalJson(manifest), { mode: 0o644 });
console.log(JSON.stringify({ output: outputRoot, manifest: manifestPath, releaseUnitId: RELEASE_UNIT_ID, sourceCommit, sourceTree, artifactCount: artifacts.length, manifestDigest: manifest.manifestDigest }, null, 2));
