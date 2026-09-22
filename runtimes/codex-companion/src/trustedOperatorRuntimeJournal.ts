import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { MATERIAL_OPERATIONS, type MaterialOperation } from "./continuationEngine.js";
import type {
  TrustedOperatorRuntimeCompletedReconciliation,
  TrustedOperatorRuntimeExecutionIdentity,
  TrustedOperatorRuntimeExecutionIntent,
  TrustedOperatorRuntimeExecutionJournal,
  TrustedOperatorRuntimeExecutionReadback,
  TrustedOperatorRuntimeProvenNotAppliedReconciliation,
  TrustedOperatorRuntimeReconciliation,
  TrustedOperatorRuntimeUnknownReconciliation,
} from "./trustedOperatorRuntime.js";

/** File-backed journal contract. Records contain redacted identity only. */
export const TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_VERSION = 1 as const;

type StoredRecord = {
  readonly intent: TrustedOperatorRuntimeExecutionIntent;
  readonly outcome: TrustedOperatorRuntimeReconciliation | null;
};

type JournalDocument = {
  readonly contractVersion: typeof TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_VERSION;
  readonly records: readonly StoredRecord[];
};

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/#?=-]{0,511}$/u;

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) corrupt(`${field} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const expected = new Set(keys);
  const actual = Object.keys(value);
  if (actual.length !== expected.size || actual.some(key => !expected.has(key))) corrupt(`${field} contains unknown or missing fields`);
}

function corrupt(message: string): never {
  throw new Error(`TRUSTED_OPERATOR_RUNTIME_JOURNAL_CORRUPT: ${message}`);
}

function conflict(message: string): never {
  throw new Error(`TRUSTED_OPERATOR_RUNTIME_JOURNAL_CONFLICT: ${message}`);
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) corrupt(`${field} is invalid`);
  return value;
}

function digest(value: unknown, field: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) corrupt(`${field} is invalid`);
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) corrupt(`${field} is invalid`);
  return new Date(value).toISOString();
}

function reference(value: unknown, field: string): string {
  if (typeof value !== "string" || !REFERENCE.test(value) || /(token|bearer|secret|password|private.?key)/iu.test(value)) corrupt(`${field} is not a redacted reference`);
  return value;
}

function reasonText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > 512 || /(token|bearer|secret|password|private.?key)/iu.test(value)) corrupt(`${field} is not redacted text`);
  return value;
}

function operation(value: unknown, field: string): MaterialOperation {
  if (typeof value !== "string" || !MATERIAL_OPERATIONS.includes(value as MaterialOperation)) corrupt(`${field} is not a material operation`);
  return value as MaterialOperation;
}

function nullableDigest(value: unknown, field: string): string | null {
  if (value === null) return null;
  return digest(value, field);
}

function revision(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) corrupt(`${field} is invalid`);
  return value as number;
}

function sameIdentity(left: TrustedOperatorRuntimeExecutionIdentity, right: TrustedOperatorRuntimeExecutionIdentity): boolean {
  return left.executionOperationId === right.executionOperationId
    && left.operationDigest === right.operationDigest
    && left.dispatchRef === right.dispatchRef
    && left.runtimeId === right.runtimeId
    && left.leaseId === right.leaseId
    && left.goalId === right.goalId
    && left.operation === right.operation
    && left.scopeDigest === right.scopeDigest
    && left.targetDigest === right.targetDigest
    && left.planDigest === right.planDigest
    && left.authorityRevision === right.authorityRevision
    && left.leaseIssuedAt === right.leaseIssuedAt
    && left.leaseExpiresAt === right.leaseExpiresAt;
}

function normalizeIdentity(value: unknown): TrustedOperatorRuntimeExecutionIdentity {
  const raw = object(value, "identity");
  exactKeys(raw, ["executionOperationId", "operationDigest", "dispatchRef", "runtimeId", "leaseId", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision", "leaseIssuedAt", "leaseExpiresAt"], "identity");
  const issuedAt = timestamp(raw.leaseIssuedAt, "identity.leaseIssuedAt");
  const expiresAt = timestamp(raw.leaseExpiresAt, "identity.leaseExpiresAt");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) corrupt("identity lease expiry must follow issuance");
  return {
    executionOperationId: identifier(raw.executionOperationId, "identity.executionOperationId"),
    operationDigest: digest(raw.operationDigest, "identity.operationDigest"),
    dispatchRef: identifier(raw.dispatchRef, "identity.dispatchRef"),
    runtimeId: identifier(raw.runtimeId, "identity.runtimeId"),
    leaseId: identifier(raw.leaseId, "identity.leaseId"),
    goalId: identifier(raw.goalId, "identity.goalId"),
    operation: operation(raw.operation, "identity.operation"),
    scopeDigest: digest(raw.scopeDigest, "identity.scopeDigest"),
    targetDigest: nullableDigest(raw.targetDigest, "identity.targetDigest"),
    planDigest: nullableDigest(raw.planDigest, "identity.planDigest"),
    authorityRevision: revision(raw.authorityRevision, "identity.authorityRevision"),
    leaseIssuedAt: issuedAt,
    leaseExpiresAt: expiresAt,
  };
}

function normalizeReadback(value: unknown): TrustedOperatorRuntimeExecutionReadback {
  const raw = object(value, "reconciliation.readback");
  exactKeys(raw, ["executionId", "executionOperationId", "operationDigest", "dispatchRef", "leaseId", "operation", "goalId", "scopeDigest", "targetDigest", "planDigest", "authorityRevision", "status", "completedAt", "evidenceRef"], "reconciliation.readback");
  if (raw.status !== "PASS") corrupt("completed readback status is invalid");
  return {
    executionId: identifier(raw.executionId, "readback.executionId"),
    executionOperationId: identifier(raw.executionOperationId, "readback.executionOperationId"),
    operationDigest: digest(raw.operationDigest, "readback.operationDigest"),
    dispatchRef: identifier(raw.dispatchRef, "readback.dispatchRef"),
    leaseId: identifier(raw.leaseId, "readback.leaseId"),
    operation: operation(raw.operation, "readback.operation"),
    goalId: identifier(raw.goalId, "readback.goalId"),
    scopeDigest: digest(raw.scopeDigest, "readback.scopeDigest"),
    targetDigest: nullableDigest(raw.targetDigest, "readback.targetDigest"),
    planDigest: nullableDigest(raw.planDigest, "readback.planDigest"),
    authorityRevision: revision(raw.authorityRevision, "readback.authorityRevision"),
    status: "PASS",
    completedAt: timestamp(raw.completedAt, "readback.completedAt"),
    evidenceRef: reference(raw.evidenceRef, "readback.evidenceRef"),
  };
}

function normalizeReconciliation(value: unknown): TrustedOperatorRuntimeReconciliation {
  const raw = object(value, "reconciliation");
  if (raw.status === "COMPLETED") {
    exactKeys(raw, ["status", "readback"], "completed reconciliation");
    const result: TrustedOperatorRuntimeCompletedReconciliation = { status: "COMPLETED", readback: normalizeReadback(raw.readback) };
    return result;
  }
  if (raw.status === "PROVEN_NOT_APPLIED") {
    exactKeys(raw, ["status", "authoritativeEvidenceRef"], "non-applied reconciliation");
    const result: TrustedOperatorRuntimeProvenNotAppliedReconciliation = { status: "PROVEN_NOT_APPLIED", authoritativeEvidenceRef: reference(raw.authoritativeEvidenceRef, "reconciliation.authoritativeEvidenceRef") };
    return result;
  }
  if (raw.status === "UNKNOWN") {
    if (Object.keys(raw).some(key => key !== "status" && key !== "reason")) corrupt("unknown reconciliation contains unknown fields");
    const reason = raw.reason === undefined ? undefined : reasonText(raw.reason, "reconciliation.reason");
    const result: TrustedOperatorRuntimeUnknownReconciliation = reason === undefined ? { status: "UNKNOWN" } : { status: "UNKNOWN", reason };
    return result;
  }
  corrupt("reconciliation status is invalid");
}

function normalizeIntent(value: unknown): TrustedOperatorRuntimeExecutionIntent {
  const raw = object(value, "intent");
  exactKeys(raw, ["identity", "authorizationRef", "consumptionRef"], "intent");
  return {
    identity: normalizeIdentity(raw.identity),
    authorizationRef: reference(raw.authorizationRef, "intent.authorizationRef"),
    consumptionRef: reference(raw.consumptionRef, "intent.consumptionRef"),
  };
}

function normalizeDocument(value: unknown): JournalDocument {
  const raw = object(value, "journal");
  exactKeys(raw, ["contractVersion", "records"], "journal");
  if (raw.contractVersion !== TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_VERSION || !Array.isArray(raw.records)) corrupt("journal version or records is invalid");
  const seen = new Set<string>();
  const records = raw.records.map((recordValue, index) => {
    const record = object(recordValue, `records[${index}]`);
    exactKeys(record, ["intent", "outcome"], `records[${index}]`);
    const intent = normalizeIntent(record.intent);
    if (seen.has(intent.identity.dispatchRef)) corrupt("duplicate dispatchRef");
    seen.add(intent.identity.dispatchRef);
    const outcome = record.outcome === null ? null : normalizeReconciliation(record.outcome);
    if (outcome?.status === "COMPLETED") {
      const readback = outcome.readback;
      if (readback.dispatchRef !== intent.identity.dispatchRef || readback.executionOperationId !== intent.identity.executionOperationId || readback.operationDigest !== intent.identity.operationDigest || readback.leaseId !== intent.identity.leaseId || readback.goalId !== intent.identity.goalId || readback.operation !== intent.identity.operation || readback.scopeDigest !== intent.identity.scopeDigest || readback.targetDigest !== intent.identity.targetDigest || readback.planDigest !== intent.identity.planDigest || readback.authorityRevision !== intent.identity.authorityRevision) corrupt("completed outcome identity mismatch");
    }
    return { intent, outcome };
  });
  return { contractVersion: TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_VERSION, records };
}

function normalizeRequestIdentity(input: { readonly executionOperationId: string; readonly operationDigest: string }): { readonly executionOperationId: string; readonly operationDigest: string } {
  return { executionOperationId: identifier(input.executionOperationId, "lookup.executionOperationId"), operationDigest: digest(input.operationDigest, "lookup.operationDigest") };
}

/**
 * Crash-safe append/update journal. It intentionally stores no grant body,
 * credentials, or capability token—only redacted identity and evidence refs.
 */
export class FileTrustedOperatorRuntimeExecutionJournal implements TrustedOperatorRuntimeExecutionJournal {
  constructor(private readonly filePath: string) {}

  async persistIntent(input: TrustedOperatorRuntimeExecutionIntent): Promise<void> {
    const intent = normalizeIntent(input);
    const document = await this.readDocument();
    if (document.records.some(record => record.intent.identity.dispatchRef === intent.identity.dispatchRef)) throw new Error("TRUSTED_OPERATOR_RUNTIME_DISPATCH_REF_REPLAY");
    await this.writeDocument({ contractVersion: TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_VERSION, records: [...document.records, { intent, outcome: null }] });
  }

  async recordOutcome(input: { readonly identity: TrustedOperatorRuntimeExecutionIdentity; readonly reconciliation: TrustedOperatorRuntimeReconciliation }): Promise<void> {
    const identity = normalizeIdentity(input.identity);
    const reconciliation = normalizeReconciliation(input.reconciliation);
    const document = await this.readDocument();
    const index = document.records.findIndex(record => record.intent.identity.dispatchRef === identity.dispatchRef);
    if (index < 0 || !sameIdentity(document.records[index]!.intent.identity, identity)) throw new Error("TRUSTED_OPERATOR_RUNTIME_EXECUTION_INTENT_MISSING");
    if (document.records[index]!.outcome !== null) throw new Error("TRUSTED_OPERATOR_RUNTIME_EXECUTION_OUTCOME_REPLAY");
    if (reconciliation.status === "COMPLETED") {
      const readback = reconciliation.readback;
      const intent = document.records[index]!.intent.identity;
      if (readback.dispatchRef !== intent.dispatchRef || readback.executionOperationId !== intent.executionOperationId || readback.operationDigest !== intent.operationDigest || readback.leaseId !== intent.leaseId || readback.goalId !== intent.goalId || readback.operation !== intent.operation || readback.scopeDigest !== intent.scopeDigest || readback.targetDigest !== intent.targetDigest || readback.planDigest !== intent.planDigest || readback.authorityRevision !== intent.authorityRevision) throw new Error("TRUSTED_OPERATOR_RUNTIME_EXECUTION_OUTCOME_IDENTITY_MISMATCH");
    }
    const records = document.records.slice();
    records[index] = { intent: document.records[index]!.intent, outcome: reconciliation };
    await this.writeDocument({ contractVersion: TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_VERSION, records });
  }

  async readPendingExecution(input: { readonly executionOperationId: string; readonly operationDigest: string }): Promise<TrustedOperatorRuntimeExecutionIntent | null> {
    const lookup = normalizeRequestIdentity(input);
    const pending = (await this.readDocument()).records.filter(record => record.outcome === null && record.intent.identity.executionOperationId === lookup.executionOperationId && record.intent.identity.operationDigest === lookup.operationDigest);
    if (pending.length > 1) conflict("multiple unresolved executions share one logical operation identity");
    return pending[0]?.intent ?? null;
  }

  async readOutcome(dispatchRef: string): Promise<TrustedOperatorRuntimeReconciliation | null> {
    const ref = identifier(dispatchRef, "dispatchRef");
    const record = (await this.readDocument()).records.find(candidate => candidate.intent.identity.dispatchRef === ref);
    return record?.outcome ?? null;
  }

  private async readDocument(): Promise<JournalDocument> {
    try {
      return normalizeDocument(JSON.parse(await fs.readFile(this.filePath, "utf8")) as unknown);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { contractVersion: TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_VERSION, records: [] };
      if (error instanceof Error && error.message.startsWith("TRUSTED_OPERATOR_RUNTIME_JOURNAL_CORRUPT:")) throw error;
      throw new Error(`TRUSTED_OPERATOR_RUNTIME_JOURNAL_CORRUPT: ${error instanceof Error ? error.message : "journal could not be read"}`);
    }
  }

  private async writeDocument(document: JournalDocument): Promise<void> {
    const normalized = normalizeDocument(document);
    const directory = path.dirname(this.filePath);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
    const handle = await fs.open(temporaryPath, "w", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporaryPath, this.filePath);
    const directoryHandle = await fs.open(directory, "r");
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  }
}
