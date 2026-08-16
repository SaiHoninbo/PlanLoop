import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolve } from "node:path";

describe("0008 Goal binding migration", () => {
  it("creates immutable binding tables and scoped current pointer", () => {
    const sql = readFileSync(resolve(process.cwd(), "prisma/migrations/0008_goal_binding_authority/migration.sql"), "utf8");
    expect(sql).toContain('CREATE TABLE "Goal"');
    expect(sql).toContain('CREATE TABLE "GoalVersion"');
    expect(sql).toContain('CREATE TABLE "GoalRepoBinding"');
    expect(sql).toContain('ControlSession_currentGoalRepoBinding_scope_key');
    expect(sql).toContain('ControlSession_id_organizationId_workspaceId_key');
    expect(sql.match(/CREATE UNIQUE INDEX "GoalVersion_one_active_per_goal"/g)).toHaveLength(1);
    expect(sql).toContain('WHERE "status" = \'ACTIVE\'');
    expect(sql).toContain("ON DELETE SET NULL");
  });
});
