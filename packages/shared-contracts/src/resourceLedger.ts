export const RESOURCE_LEDGER_OPERATIONS = ["RESERVE", "CONSUME", "RELEASE", "ADJUST"] as const;
export type ResourceLedgerOperation = typeof RESOURCE_LEDGER_OPERATIONS[number];

/** MONEY is accepted as a legacy input alias; COST_ATTRIBUTION is canonical and non-settlement. */
export const RESOURCE_TYPES = ["COMPUTE", "TOKEN", "COST_ATTRIBUTION", "TOOL_CALL", "HUMAN_ATTENTION", "VERIFICATION"] as const;
export type ResourceType = typeof RESOURCE_TYPES[number];

export interface ResourceLedgerEntry {
  id: string;
  organizationId: string;
  workspaceId: string;
  goalId: string;
  operation: ResourceLedgerOperation;
  resourceType: ResourceType;
  quantity: number;
  unit: string;
  attributionRef: string;
  occurredAt: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}

export interface ResourceBalance {
  goalId: string;
  resourceType: ResourceType;
  reserved: number;
  consumed: number;
  adjusted: number;
  available: number;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}
function text(value: unknown, name: string, max = 256): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const result = value.trim();
  if (!result || result.length > max) throw new Error(`${name} must be bounded and non-empty`);
  return result;
}
function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`${name} contains unknown field ${key}`);
}
function positive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive and finite`);
  return value;
}
function finiteNonZero(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0) throw new Error(`${name} must be non-zero and finite`);
  return value;
}
function timestamp(value: unknown, name: string): string {
  const result = text(value, name, 64);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`${name} must be an ISO timestamp`);
  return new Date(result).toISOString();
}

export function parseResourceLedgerEntry(input: unknown): ResourceLedgerEntry {
  const root = record(input, "resourceLedgerEntry");
  exact(root, ["id", "organizationId", "workspaceId", "goalId", "operation", "resourceType", "quantity", "unit", "attributionRef", "occurredAt", "idempotencyKey", "metadata"], "resourceLedgerEntry");
  const operation = text(root.operation, "operation").toUpperCase() as ResourceLedgerOperation;
  const rawResourceType = text(root.resourceType, "resourceType").toUpperCase();
  const resourceType = (rawResourceType === "MONEY" ? "COST_ATTRIBUTION" : rawResourceType) as ResourceType;
  if (!(RESOURCE_LEDGER_OPERATIONS as readonly string[]).includes(operation)) throw new Error("resourceLedgerEntry.operation is invalid");
  if (!(RESOURCE_TYPES as readonly string[]).includes(resourceType)) throw new Error("resourceLedgerEntry.resourceType is invalid");
  const quantity = operation === "ADJUST" ? finiteNonZero(root.quantity, "quantity") : positive(root.quantity, "quantity");
  const entry: ResourceLedgerEntry = {
    id: text(root.id, "id"), organizationId: text(root.organizationId, "organizationId"), workspaceId: text(root.workspaceId, "workspaceId"), goalId: text(root.goalId, "goalId"), operation, resourceType,
    quantity, unit: text(root.unit, "unit", 64), attributionRef: text(root.attributionRef, "attributionRef"), occurredAt: timestamp(root.occurredAt, "occurredAt"), idempotencyKey: text(root.idempotencyKey, "idempotencyKey"),
    metadata: root.metadata === undefined ? {} : record(root.metadata, "metadata"),
  };
  return entry;
}

function key(goalId: string, resourceType: ResourceType): string {
  return `${goalId}\u0000${resourceType}`;
}

function emptyBalance(goalId: string, resourceType: ResourceType): ResourceBalance {
  return { goalId, resourceType, reserved: 0, consumed: 0, adjusted: 0, available: 0 };
}

/** Apply one append-only ledger entry while keeping each Goal's attribution isolated. */
export function applyResourceLedgerEntry(balances: ReadonlyMap<string, ResourceBalance>, entry: ResourceLedgerEntry): Map<string, ResourceBalance> {
  const next = new Map(balances);
  const balance = { ...(next.get(key(entry.goalId, entry.resourceType)) ?? emptyBalance(entry.goalId, entry.resourceType)) };
  if (entry.operation === "RESERVE") {
    if (balance.available < entry.quantity) throw new Error("resource reserve exceeds available envelope");
    balance.reserved += entry.quantity;
    balance.available -= entry.quantity;
  } else if (entry.operation === "CONSUME") {
    if (balance.reserved < entry.quantity) throw new Error("resource consume exceeds reserved quantity");
    balance.reserved -= entry.quantity;
    balance.consumed += entry.quantity;
  } else if (entry.operation === "RELEASE") {
    if (balance.reserved < entry.quantity) throw new Error("resource release exceeds reserved quantity");
    balance.reserved -= entry.quantity;
    balance.available += entry.quantity;
  } else {
    if (balance.available + entry.quantity < 0) throw new Error("resource adjustment exceeds available envelope");
    balance.adjusted += entry.quantity;
    balance.available += entry.quantity;
  }
  next.set(key(entry.goalId, entry.resourceType), balance);
  return next;
}

export function projectResourceLedger(entries: readonly ResourceLedgerEntry[]): readonly ResourceBalance[] {
  let balances = new Map<string, ResourceBalance>();
  const seen = new Set<string>();
  for (const entry of entries) {
    const idempotencyScope = `${entry.goalId}\u0000${entry.idempotencyKey}`;
    if (seen.has(idempotencyScope)) continue;
    seen.add(idempotencyScope);
    balances = applyResourceLedgerEntry(balances, entry);
  }
  return [...balances.values()];
}

export function resourceLedgerKey(goalId: string, resourceType: ResourceType): string {
  return key(goalId, resourceType);
}

export const applyLedgerEntry = applyResourceLedgerEntry;
export const projectGoalResources = projectResourceLedger;
