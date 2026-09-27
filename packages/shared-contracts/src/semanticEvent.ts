export const SEMANTIC_EVENT_ENVELOPE_VERSION = 1 as const;

export interface SemanticObjectReference {
  objectType: string;
  objectId: string;
  scope?: { organizationId?: string; workspaceId?: string; goalId?: string };
}

export interface SemanticActorReference {
  actorType: string;
  actorId: string;
}

export interface SemanticEventProvenance {
  source: string;
  sourceVersion?: string;
  evidenceRefs?: readonly string[];
}

export interface SemanticEventEnvelope {
  envelopeVersion: typeof SEMANTIC_EVENT_ENVELOPE_VERSION;
  eventId: string;
  objectReference: SemanticObjectReference;
  eventType: string;
  actorReference: SemanticActorReference;
  causedByReference: string | null;
  occurredAt: string;
  provenance: SemanticEventProvenance;
  payload?: Record<string, unknown>;
  payloadReference?: string;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}
function text(value: unknown, name: string, max = 1024): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const result = value.trim();
  if (!result || result.length > max || /[\u0000-\u001f\u007f]/u.test(result)) throw new Error(`${name} must be bounded and non-empty`);
  return result;
}
function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`${name} contains unknown field ${key}`);
}

function parseObjectReference(value: unknown): SemanticObjectReference {
  const root = record(value, "objectReference");
  exact(root, ["objectType", "objectId", "scope"], "objectReference");
  const scope = root.scope === undefined ? undefined : record(root.scope, "objectReference.scope");
  if (scope) {
    exact(scope, ["organizationId", "workspaceId", "goalId"], "objectReference.scope");
    for (const field of ["organizationId", "workspaceId", "goalId"] as const) if (scope[field] !== undefined) text(scope[field], `objectReference.scope.${field}`, 256);
  }
  return { objectType: text(root.objectType, "objectReference.objectType", 128), objectId: text(root.objectId, "objectReference.objectId", 256), ...(scope ? { scope: scope as SemanticObjectReference["scope"] } : {}) };
}

function parseActorReference(value: unknown): SemanticActorReference {
  const root = record(value, "actorReference");
  exact(root, ["actorType", "actorId"], "actorReference");
  return { actorType: text(root.actorType, "actorReference.actorType", 128), actorId: text(root.actorId, "actorReference.actorId", 256) };
}

export function parseSemanticEventEnvelope(input: unknown): SemanticEventEnvelope {
  const root = record(input, "semanticEventEnvelope");
  exact(root, ["envelopeVersion", "eventId", "objectReference", "eventType", "actorReference", "causedByReference", "occurredAt", "provenance", "payload", "payloadReference"], "semanticEventEnvelope");
  if (root.envelopeVersion !== SEMANTIC_EVENT_ENVELOPE_VERSION) throw new Error("unsupported semantic event envelope version");
  const provenance = record(root.provenance, "provenance");
  exact(provenance, ["source", "sourceVersion", "evidenceRefs"], "provenance");
  const hasPayload = root.payload !== undefined;
  const hasPayloadReference = root.payloadReference !== undefined;
  if (hasPayload === hasPayloadReference) throw new Error("semantic event requires exactly one payload or payloadReference");
  const occurredAt = text(root.occurredAt, "occurredAt", 64);
  if (!Number.isFinite(Date.parse(occurredAt))) throw new Error("occurredAt must be an ISO timestamp");
  const evidenceRefs = provenance.evidenceRefs === undefined ? undefined : Array.isArray(provenance.evidenceRefs) ? provenance.evidenceRefs.map((value, index) => text(value, `provenance.evidenceRefs[${index}]`, 256)) : (() => { throw new Error("provenance.evidenceRefs must be an array"); })();
  return {
    envelopeVersion: SEMANTIC_EVENT_ENVELOPE_VERSION,
    eventId: text(root.eventId, "eventId", 256),
    objectReference: parseObjectReference(root.objectReference),
    eventType: text(root.eventType, "eventType", 256),
    actorReference: parseActorReference(root.actorReference),
    causedByReference: root.causedByReference === null ? null : text(root.causedByReference, "causedByReference", 256),
    occurredAt: new Date(occurredAt).toISOString(),
    provenance: { source: text(provenance.source, "provenance.source", 256), ...(provenance.sourceVersion === undefined ? {} : { sourceVersion: text(provenance.sourceVersion, "provenance.sourceVersion", 128) }), ...(evidenceRefs ? { evidenceRefs } : {}) },
    ...(hasPayload ? { payload: record(root.payload, "payload") } : { payloadReference: text(root.payloadReference, "payloadReference", 512) }),
  };
}

/** Project an existing append-only AuditEvent without copying raw provider logs. */
export function projectAuditEventToSemanticEnvelope(event: {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string;
  actorUserId?: string | null;
  occurredAt?: Date | string | null;
  metadata?: unknown;
  organizationId?: string;
  workspaceId?: string;
}, options: { causedByReference?: string | null; provenance?: SemanticEventProvenance } = {}): SemanticEventEnvelope {
  const occurredAt = event.occurredAt instanceof Date ? event.occurredAt.toISOString() : new Date(event.occurredAt ?? Date.now()).toISOString();
  const actorId = event.actorUserId ?? "SYSTEM";
  const metadata = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata as Record<string, unknown> : {};
  return parseSemanticEventEnvelope({
    envelopeVersion: SEMANTIC_EVENT_ENVELOPE_VERSION,
    eventId: event.id,
    objectReference: { objectType: event.resourceType, objectId: event.resourceId, scope: { ...(event.organizationId ? { organizationId: event.organizationId } : {}), ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}) } },
    eventType: event.action,
    actorReference: { actorType: event.actorUserId ? "USER" : "SYSTEM", actorId },
    causedByReference: options.causedByReference ?? null,
    occurredAt,
    provenance: options.provenance ?? { source: "AUDIT_EVENT" },
    payload: metadata,
  });
}

export const toSemanticEventEnvelope = projectAuditEventToSemanticEnvelope;
