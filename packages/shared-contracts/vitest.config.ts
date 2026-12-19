import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const eligibleImporterRoots = [path.join(packageRoot, "src"), path.join(packageRoot, "tests")];

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Shared-contract tests use NodeNext-style `.js` specifiers in TypeScript
 * source. Prefer the corresponding `.ts` input when it exists so generated
 * or stale untracked JavaScript sidecars cannot silently become test inputs.
 * Runtime package consumers continue to resolve the built `dist` exports.
 */
export function resolveSharedContractTypeScriptSource(source: string, importer?: string): string | null {
  if (!importer || !source.startsWith(".") || !source.endsWith(".js")) return null;
  const importerId = importer.split("?")[0];
  const importerPath = importerId.startsWith("file:")
    ? fileURLToPath(importerId)
    : path.isAbsolute(importerId) ? path.resolve(importerId) : null;
  if (!importerPath || !eligibleImporterRoots.some((root) => isWithin(root, importerPath))) return null;
  const sourcePath = path.resolve(path.dirname(importerPath), `${source.slice(0, -3)}.ts`);
  if (!isWithin(packageRoot, sourcePath)) return null;
  return existsSync(sourcePath) ? sourcePath : null;
}

export default {
  plugins: [{
    name: "planloop-shared-contract-typescript-source",
    enforce: "pre" as const,
    resolveId(source: string, importer?: string) {
      return resolveSharedContractTypeScriptSource(source, importer);
    },
  }],
};
