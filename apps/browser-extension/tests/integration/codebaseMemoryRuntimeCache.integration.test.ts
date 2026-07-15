import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  classifyDirtyBaseline,
  parseGitStatusPorcelain,
  validateRuntimeCache,
} from "../../scripts/codebaseMemoryRuntimeCache.mts";

describe("codebase memory runtime cache repository contract", () => {
  it("validates the real cache through filesystem and Git boundaries", () => {
    const repoRoot = process.cwd();
    const validation = validateRuntimeCache(repoRoot);

    expect(validation.valid).toBe(true);
    expect(validation.entries).toEqual([".gitattributes", "artifact.json", "graph.db.zst"]);
    expect(validation.gitState.trackedPaths).toEqual([]);
    expect(validation.gitState.stagedPaths).toEqual([]);
    expect(validation.gitState.ignored).toBe(true);
    expect(validation.graphSizeBytes).toBeGreaterThan(0);
    expect(validation.artifact?.project).toBe("Users-md-Antigravity-MD-PlanLoopExtension");
  });

  it("keeps the validated cache out of the classified feature baseline", () => {
    const repoRoot = process.cwd();
    const validation = validateRuntimeCache(repoRoot);
    const status = execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const result = classifyDirtyBaseline({
      statusEntries: parseGitStatusPorcelain(status),
      cacheValidation: validation,
    });

    expect(result.nonBlockingRuntimeCache).toBe(true);
    expect(result.blockingPaths.some(path => path.startsWith(".codebase-memory"))).toBe(false);
  });
});
