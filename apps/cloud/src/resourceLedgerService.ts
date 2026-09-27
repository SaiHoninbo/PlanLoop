import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { canonicalJson, parseResourceLedgerEntry, projectResourceLedger, type ResourceBalance, type ResourceLedgerEntry } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;

function domain(code: string, message: string, status = 400): CloudDomainError {
  return new CloudDomainError(code, message, status);
}

export interface AppendResourceLedgerInput extends Omit<ResourceLedgerEntry, "id"> {
  id?: string;
}

export async function appendResourceLedgerEntry(prisma: PrismaClient, input: AppendResourceLedgerInput): Promise<ResourceLedgerEntry> {
  const { id, ...entryInput } = input;
  const parsed = parseResourceLedgerEntry({ ...entryInput, id: id ?? randomUUID() });
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    const goal = await tx.goal.findUnique({ where: { id: parsed.goalId } });
    if (!goal || goal.organizationId !== parsed.organizationId || goal.workspaceId !== parsed.workspaceId) throw domain("GOAL_NOT_FOUND", "resource ledger Goal scope is invalid", 404);
    if (goal.status !== undefined && goal.status !== "ACTIVE") throw domain("GOAL_NOT_ACTIVE", "resource ledger entries can only be appended to an ACTIVE Goal", 409);
    const existing = tx.resourceLedgerEntry?.findUnique ? await tx.resourceLedgerEntry.findUnique({ where: { goalId_idempotencyKey: { goalId: parsed.goalId, idempotencyKey: parsed.idempotencyKey } } }) : null;
    if (existing) {
      const existingEntry = parseResourceLedgerEntry({ ...existing, occurredAt: existing.occurredAt instanceof Date ? existing.occurredAt.toISOString() : existing.occurredAt });
      if (canonicalJson(existingEntry) !== canonicalJson(parsed)) throw domain("RESOURCE_LEDGER_IDEMPOTENCY_CONFLICT", "resource idempotency key was reused for a different entry", 409);
      return existingEntry;
    }
    // Validate the candidate against the Goal-scoped projection before the
    // append.  Readback-only validation would allow an invalid CONSUME or
    // RELEASE to become durable and fail much later.
    if (tx.resourceLedgerEntry?.findMany) {
      const rows = await tx.resourceLedgerEntry.findMany({ where: { goalId: parsed.goalId, organizationId: parsed.organizationId, workspaceId: parsed.workspaceId }, orderBy: { occurredAt: "asc" } });
      const existingEntries = rows.map((row: any) => parseResourceLedgerEntry({ ...row, occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : row.occurredAt }));
      try { projectResourceLedger([...existingEntries, parsed]); } catch (error) { throw domain("RESOURCE_LEDGER_INVARIANT", error instanceof Error ? error.message : "resource ledger invariant rejected", 409); }
    }
    // Lock/touch the existing Goal head before inserting the append-only row;
    // a closure CAS can then never commit over a concurrent resource append.
    if (tx.goal?.updateMany) {
      const touched = await tx.goal.updateMany({ where: { id: parsed.goalId, organizationId: parsed.organizationId, workspaceId: parsed.workspaceId, status: "ACTIVE" }, data: { semanticRevision: { increment: 1 }, updatedAt: new Date() } });
      if (typeof touched?.count === "number" && touched.count !== 1) throw domain("GOAL_NOT_ACTIVE", "resource ledger entries can only be appended to an ACTIVE Goal", 409);
    } else {
      throw domain("GOAL_SEMANTIC_REVISION_UNAVAILABLE", "Goal semanticRevision CAS is required before resource append", 409);
    }
    const created = await tx.resourceLedgerEntry.create({ data: { id: parsed.id, organizationId: parsed.organizationId, workspaceId: parsed.workspaceId, goalId: parsed.goalId, operation: parsed.operation, resourceType: parsed.resourceType, quantity: parsed.quantity, unit: parsed.unit, attributionRef: parsed.attributionRef, occurredAt: new Date(parsed.occurredAt), idempotencyKey: parsed.idempotencyKey, metadata: parsed.metadata ?? {} } });
    return parseResourceLedgerEntry({ ...created, occurredAt: created.occurredAt instanceof Date ? created.occurredAt.toISOString() : created.occurredAt });
  });
}

export async function readGoalResourceBalances(prisma: PrismaClient, input: { organizationId: string; workspaceId: string; goalId: string }): Promise<readonly ResourceBalance[]> {
  const db = prisma as Db;
  const goal = await db.goal?.findUnique?.({ where: { id: input.goalId } });
  if (!goal || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId) throw domain("GOAL_NOT_FOUND", "resource ledger Goal scope is invalid", 404);
  const entries = await db.resourceLedgerEntry.findMany({ where: input, orderBy: { occurredAt: "asc" } });
  return projectResourceLedger(entries.map((row: any) => parseResourceLedgerEntry({ ...row, occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : row.occurredAt })));
}
