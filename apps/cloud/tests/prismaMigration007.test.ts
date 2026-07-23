import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration0006 = readFileSync(new URL("../prisma/migrations/0006_membership_device_authority/migration.sql", import.meta.url), "utf8");
const migration0007 = readFileSync(new URL("../prisma/migrations/0007_membership_authority_fk_restrict/migration.sql", import.meta.url), "utf8");
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

const membershipForeignKeys = [
  {
    constraint: "ControlSession_membershipId_workspaceId_fkey",
    table: "ControlSession",
    schemaRelation: 'membership        Membership?         @relation(fields: [membershipId, workspaceId], references: [id, workspaceId], onDelete: Restrict)',
  },
  {
    constraint: "ReadonlyCapability_membershipId_workspaceId_fkey",
    table: "ReadonlyCapability",
    schemaRelation: 'membership        Membership?       @relation(fields: [membershipId, workspaceId], references: [id, workspaceId], onDelete: Restrict)',
  },
] as const;

describe("Prisma migration 0007 membership authority repair", () => {
  it("preserves migration 0006's historical SET NULL constraints", () => {
    for (const { constraint } of membershipForeignKeys) {
      expect(migration0006).toContain(`CONSTRAINT "${constraint}"`);
    }
    expect(migration0006).toContain('ON DELETE SET NULL ON UPDATE CASCADE;');
  });

  it("rebuilds both membership authority foreign keys with RESTRICT", () => {
    expect(migration0007).not.toContain("ON DELETE SET NULL");
    expect(migration0007).not.toMatch(/ADD COLUMN|CREATE TABLE|CREATE INDEX|CREATE CONSTRAINT|DROP TABLE/);
    expect([...migration0007.matchAll(/ALTER TABLE "([^"]+)"/g)].map(match => match[1])).toEqual([
      "ControlSession",
      "ControlSession",
      "ReadonlyCapability",
      "ReadonlyCapability",
    ]);
    expect([...migration0007.matchAll(/(?:DROP|ADD) CONSTRAINT "([^"]+)"/g)].map(match => match[1])).toEqual([
      membershipForeignKeys[0].constraint,
      membershipForeignKeys[0].constraint,
      membershipForeignKeys[1].constraint,
      membershipForeignKeys[1].constraint,
    ]);
    for (const { constraint, table } of membershipForeignKeys) {
      const foreignKey = `ALTER TABLE "${table}"\n  ADD CONSTRAINT "${constraint}"\n    FOREIGN KEY ("membershipId", "workspaceId")\n    REFERENCES "Membership"("id", "workspaceId")\n    ON DELETE RESTRICT ON UPDATE CASCADE;`;
      expect(migration0007).toContain(`ALTER TABLE "${table}"\n  DROP CONSTRAINT "${constraint}";`);
      expect(migration0007).toContain(foreignKey);
    }
  });

  it("keeps the Prisma schema relations canonical", () => {
    for (const { schemaRelation } of membershipForeignKeys) {
      expect(schema).toContain(schemaRelation);
    }
  });
});
