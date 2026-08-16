import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolve } from "node:path";

describe("0009 repository registry migration", () => {
  it("uses one alias authority and persists only path hashes", () => {
    const sql = readFileSync(resolve(process.cwd(), "prisma/migrations/0009_repository_registry_persistence/migration.sql"), "utf8");
    expect(sql).toContain('CREATE TYPE "RepositoryAliasKind"');
    expect(sql).toContain('CREATE TABLE "RepositoryAlias"');
    expect(sql).toContain('CREATE TABLE "DeviceRepositoryLocation"');
    expect(sql).toContain('RepositoryAlias_one_canonical_per_repository');
    expect(sql).toContain('canonicalRepoPathHash');
    expect(sql).toContain('ADD COLUMN "defaultBranch" TEXT;');
    expect(sql).not.toContain("DEFAULT 'main'");
    expect(sql).not.toMatch(/absolutePath|repoPath\"\s+TEXT/);
  });
});
