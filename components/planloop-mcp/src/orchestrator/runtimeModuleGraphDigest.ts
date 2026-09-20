import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Deterministic identity for the local module closure of a runtime entrypoint.
 *
 * This is intentionally independent from runtime-manifest.json.  Phase 1 may
 * record a null module-graph digest until a caller explicitly opts into this
 * proof.  The function only follows relative module edges; package and Node
 * built-ins are external runtime inputs and are therefore not silently folded
 * into the local graph.
 */
export const RUNTIME_MODULE_GRAPH_DIGEST_SCHEMA_VERSION = 1 as const;
export const RUNTIME_MODULE_GRAPH_DIGEST_ALGORITHM = "PLANLOOP_RUNTIME_MODULE_GRAPH_SHA256_V1" as const;

export interface RuntimeModuleGraphModule {
  readonly path: string;
  readonly sha256: string;
  readonly imports: readonly string[];
}

export interface RuntimeModuleGraphDigest {
  readonly schemaVersion: typeof RUNTIME_MODULE_GRAPH_DIGEST_SCHEMA_VERSION;
  readonly algorithm: typeof RUNTIME_MODULE_GRAPH_DIGEST_ALGORITHM;
  readonly entrypoint: string;
  readonly modules: readonly RuntimeModuleGraphModule[];
  readonly digest: string;
}

export interface RuntimeModuleGraphDigestOptions {
  /** Directory that contains the entrypoint and all local runtime modules. */
  readonly rootDir: string;
  /** POSIX-style path relative to rootDir, for example dist/index.js. */
  readonly entrypoint: string;
}

const MODULE_SPECIFIER = /\b(?:from|import|require)\s*(?:\(\s*)?["']([^"']+)["']/gu;
const NON_LITERAL_DYNAMIC_IMPORT = /\bimport\s*\(\s*(?!["'])/u;
const RUNTIME_EXTENSIONS = ["", ".js", ".mjs", ".cjs", ".json"] as const;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeRelative(value: string): string {
  const normalized = path.posix.normalize(value.replaceAll(path.sep, "/"));
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) {
    throw new Error(`Runtime module path escapes graph root: ${value}`);
  }
  return normalized;
}

function ensureInside(root: string, candidate: string): void {
  const relative = path.relative(root, candidate);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Runtime module import escapes graph root: ${candidate}`);
  }
}

async function assertRegularFile(candidate: string, relative: string): Promise<void> {
  const stat = await fs.lstat(candidate).catch(() => null);
  if (!stat) throw new Error(`Runtime module is missing: ${relative}`);
  if (stat.isSymbolicLink()) throw new Error(`Runtime module graph rejects symlink input: ${relative}`);
  if (!stat.isFile()) throw new Error(`Runtime module is not a regular file: ${relative}`);
}

async function resolveLocalImport(root: string, importer: string, specifier: string): Promise<string | null> {
  if (!specifier.startsWith(".")) return null;
  const importerDirectory = path.posix.dirname(importer);
  const requested = normalizeRelative(path.posix.join(importerDirectory, specifier));
  for (const extension of RUNTIME_EXTENSIONS) {
    const relative = extension === "" ? requested : `${requested}${extension}`;
    const candidate = path.resolve(root, relative);
    ensureInside(root, candidate);
    try {
      await assertRegularFile(candidate, relative);
      return normalizeRelative(relative);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Runtime module is missing:")) continue;
      throw error;
    }
  }
  for (const extension of RUNTIME_EXTENSIONS.slice(1)) {
    const relative = `${requested}/index${extension}`;
    const candidate = path.resolve(root, relative);
    ensureInside(root, candidate);
    try {
      await assertRegularFile(candidate, relative);
      return normalizeRelative(relative);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Runtime module is missing:")) continue;
      throw error;
    }
  }
  throw new Error(`Runtime module import is missing: ${importer} -> ${specifier}`);
}

function importedSpecifiers(source: string): string[] {
  if (NON_LITERAL_DYNAMIC_IMPORT.test(source)) {
    throw new Error("Runtime module graph cannot prove a non-literal dynamic import.");
  }
  const values = new Set<string>();
  for (const match of source.matchAll(MODULE_SPECIFIER)) {
    const specifier = match[1];
    if (specifier) values.add(specifier);
  }
  return [...values].sort();
}

/** Compute a stable digest over an entrypoint and its relative local imports. */
export async function computeRuntimeModuleGraphDigest(
  options: RuntimeModuleGraphDigestOptions,
): Promise<RuntimeModuleGraphDigest> {
  const root = path.resolve(options.rootDir);
  const rootStat = await fs.lstat(root).catch(() => null);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("Runtime module graph root must be a real directory.");
  }

  const entrypoint = normalizeRelative(options.entrypoint);
  const modules = new Map<string, RuntimeModuleGraphModule>();
  const pending = [entrypoint];

  while (pending.length > 0) {
    const current = pending.pop()!;
    if (modules.has(current)) continue;
    const absolute = path.resolve(root, current);
    ensureInside(root, absolute);
    await assertRegularFile(absolute, current);
    const bytes = await fs.readFile(absolute);
    const imports = importedSpecifiers(bytes.toString("utf8"));
    const localImports: string[] = [];
    for (const specifier of imports) {
      const resolved = await resolveLocalImport(root, current, specifier);
      if (resolved !== null) {
        localImports.push(resolved);
        if (!modules.has(resolved)) pending.push(resolved);
      }
    }
    modules.set(current, { path: current, sha256: sha256(bytes), imports: [...new Set(localImports)].sort() });
  }

  const orderedModules = [...modules.values()].sort((left, right) => left.path.localeCompare(right.path));
  const unsigned = {
    schemaVersion: RUNTIME_MODULE_GRAPH_DIGEST_SCHEMA_VERSION,
    algorithm: RUNTIME_MODULE_GRAPH_DIGEST_ALGORITHM,
    entrypoint,
    modules: orderedModules,
  };
  return { ...unsigned, digest: sha256(Buffer.from(JSON.stringify(unsigned), "utf8")) };
}
