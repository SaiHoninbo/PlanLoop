import {
  assertLeaseUsable,
  assertThreadResume,
  computePayloadDigest,
  computeExecutionEventEnvelopeDigest,
  computeEvidenceIdentityDigest,
  negotiateCapabilities,
  parseCapabilityHello,
  parseDirectiveRequest,
  parseEvidenceEnvelope,
  parseExecutionEvent,
  parseThreadBinding,
  parseThreadResumeRequest,
  parseWriterLease,
} from "../../packages/shared-contracts/dist/index.js";

/**
 * Disposable, in-memory Codex App Server adapter fixture.
 * It deliberately has no MCP import, network, shell runner, filesystem writer,
 * or production registration. It models only transport/idempotency/sequence
 * boundaries so host integration can be tested without granting authority.
 */
export class DisposableCodexAppServerAdapter {
  constructor({ localCapabilities, lease, now = Date.now() }) {
    this.localCapabilities = parseCapabilityHello(localCapabilities);
    this.lease = parseWriterLease(lease);
    this.now = now;
    this.negotiation = null;
    this.directives = new Map();
    this.events = new Map();
    this.evidence = new Map();
    this.bindings = new Map();
  }

  negotiate(peerCapabilities) {
    this.negotiation = negotiateCapabilities(this.localCapabilities, parseCapabilityHello(peerCapabilities), this.now);
    return this.negotiation;
  }

  sendDirective(raw) {
    const request = parseDirectiveRequest(raw);
    if (Date.parse(request.expiresAt) <= this.now) throw new Error("Bridge directive expired");
    assertLeaseUsable(this.lease, this.now);
    if (request.identity.repositoryBindingId !== this.lease.repositoryBindingId || request.identity.executionRunId !== this.lease.executionRunId || request.expectedHead !== this.lease.expectedHead) {
      throw new Error("Bridge directive identity mismatch");
    }
    if (request.allowedRelativePaths.some((path) => !this.lease.allowedRelativePaths.some((allowed) => path === allowed || path.startsWith(`${allowed}/`)))) {
      throw new Error("Bridge directive scope exceeds writer lease");
    }
    if (request.requiredCapabilities.length > 0 && !this.negotiation) throw new Error("Capability negotiation is required before directive");
    if (this.negotiation) {
      const missing = request.requiredCapabilities.filter((feature) => !this.negotiation.acceptedFeatures.includes(feature));
      if (missing.length > 0) throw new Error(`Required bridge capability unavailable: ${missing.join(",")}`);
    }
    const payloadDigest = computePayloadDigest(request);
    const existing = this.directives.get(request.idempotencyKey);
    if (existing) {
      if (existing.payloadDigest !== payloadDigest) throw new Error("Bridge idempotency conflict");
      return { ...existing, duplicate: true };
    }
    const result = { requestId: request.messageId, correlationId: request.correlationId, payloadDigest, accepted: true, duplicate: false };
    this.directives.set(request.idempotencyKey, result);
    return result;
  }

  emitEvent(raw) {
    const event = parseExecutionEvent(raw, this.now);
    if (Date.parse(event.expiresAt) <= this.now) throw new Error("Bridge event expired");
    assertLeaseUsable(this.lease, this.now, event.fencingToken);
    if (event.executionRunId !== this.lease.executionRunId || event.leaseId !== this.lease.leaseId) throw new Error("Bridge event identity mismatch");
    const runEvents = this.events.get(event.executionRunId) ?? new Map();
    const existing = runEvents.get(event.sequence);
    if (existing) {
      if (existing.envelopeDigest !== computeExecutionEventEnvelopeDigest(event)) throw new Error("Bridge event replay conflict");
      return { accepted: true, duplicate: true, sequence: event.sequence };
    }
    const last = Math.max(-1, ...runEvents.keys());
    if (event.sequence !== last + 1) throw new Error(event.sequence > last + 1 ? "Bridge event sequence gap" : "Bridge event sequence replay");
    runEvents.set(event.sequence, { event, envelopeDigest: computeExecutionEventEnvelopeDigest(event) });
    this.events.set(event.executionRunId, runEvents);
    return { accepted: true, duplicate: false, sequence: event.sequence };
  }

  collectEvidence(raw) {
    const evidence = parseEvidenceEnvelope(raw);
    assertLeaseUsable(this.lease, this.now);
    if (evidence.executionRunId !== this.lease.executionRunId || evidence.g2Reference.executionRunId !== evidence.executionRunId || evidence.g2Reference.repositoryBindingId !== this.lease.repositoryBindingId || evidence.canonicalHead !== this.lease.expectedHead || evidence.g2Reference.payloadDigest !== evidence.sha256) {
      throw new Error("Bridge evidence identity mismatch");
    }
    if (evidence.verificationStatus !== "UNVERIFIED" || evidence.verifierIds.length !== 0) throw new Error("Bridge collection lane cannot self-verify evidence");
    const identityDigest = computeEvidenceIdentityDigest(evidence);
    const existing = this.evidence.get(evidence.evidenceId);
    if (existing && existing.identityDigest !== identityDigest) throw new Error("Bridge evidence replay conflict");
    this.evidence.set(evidence.evidenceId, { evidence, identityDigest });
    return { accepted: true, evidenceId: evidence.evidenceId, duplicate: Boolean(existing) };
  }

  bindThread(raw) {
    const binding = parseThreadBinding(raw);
    assertLeaseUsable(this.lease, this.now);
    if (binding.executionRunId !== this.lease.executionRunId || binding.repositoryBindingId !== this.lease.repositoryBindingId || binding.expectedHead !== this.lease.expectedHead) throw new Error("Bridge thread identity mismatch");
    this.bindings.set(binding.bindingId, binding);
    return binding;
  }

  resumeThread(raw) {
    const request = parseThreadResumeRequest(raw);
    assertLeaseUsable(this.lease, this.now);
    const binding = this.bindings.get(request.bindingId);
    if (!binding) throw new Error("Unknown bridge thread binding");
    assertThreadResume(binding, request, this.now);
    return { resumed: true, bindingId: binding.bindingId, threadId: binding.threadId, resumeCursor: binding.resumeCursor };
  }
}
