import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Shared Contracts is the producer for the generated dist import. Keep this
// explicit so a fixture run cannot accidentally pass against a stale/missing
// build; the build must precede the adapter tests.
const sharedContractsDistUrl = new URL("../../packages/shared-contracts/dist/index.js", import.meta.url);
const sharedContractsDistPath = fileURLToPath(sharedContractsDistUrl);
assert.ok(
  existsSync(sharedContractsDistPath),
  `Shared Contracts dist is missing at ${sharedContractsDistPath}; run npm --prefix packages/shared-contracts run build first`,
);
const { DisposableCodexAppServerAdapter } = await import("./adapter.mjs");
const { computePayloadDigest } = await import(sharedContractsDistUrl.href);

const now = Date.parse("2099-01-01T00:01:00.000Z");
const issuedAt = "2099-01-01T00:00:00.000Z";
const expiresAt = "2099-01-01T00:10:00.000Z";
const digest = (value) => computePayloadDigest({ value });
const head = digest("head");

const capabilities = (nodeId, role, features, requiredFeatures = [], endpointExpiresAt = expiresAt) => ({
  contractVersion: 1, messageType: "capability.hello", nodeId, role, supportedVersions: [1], features, requiredFeatures, issuedAt, expiresAt: endpointExpiresAt,
});
const lease = {
  contractVersion: 1, messageType: "writer.lease", leaseId: "lease-1", ownerId: "companion-1", repositoryBindingId: "repo-binding-1", executionRunId: "run-1",
  scopeDigest: digest("scope"), expectedHead: head, allowedRelativePaths: ["packages/shared-contracts"], issuedAt, expiresAt, renewBy: "2099-01-01T00:05:00.000Z", epoch: 1, fencingToken: 1,
};
const directive = {
  contractVersion: 1, messageType: "directive.request", messageId: "message-1", correlationId: "correlation-1", idempotencyKey: "request-1", issuedAt, expiresAt, timeoutMs: 30_000,
  identity: { workspaceId: "workspace-1", sessionId: "session-1", executionRunId: "run-1", goalVersionId: "goal-version-1", planVersionId: "plan-version-1", sliceVersionId: "slice-version-1", repositoryBindingId: "repo-binding-1", authorityRevision: 1 },
  directive: "EXECUTE", operationClass: "TEST", allowedRelativePaths: ["packages/shared-contracts"], expectedHead: head, requiredCapabilities: ["event.sequence"], parameters: { testName: "adapter" },
};

const evidenceEnvelope = (overrides = {}) => ({
  contractVersion: 1, messageType: "evidence.envelope", evidenceId: "evidence-helper-1", correlationId: "correlation-1", executionRunId: "run-1", kind: "test-result", relativePath: "evidence/result.json", sha256: digest("evidence-helper"), byteLength: 1, capturedAt: issuedAt,
  commandMetadata: { executable: "node", args: ["--test"], redacted: true },
  g2Reference: { schemaVersion: 1, workspaceId: "workspace-1", sessionId: "session-1", goalVersionId: "goal-version-1", planVersionId: "plan-version-1", executionRunId: "run-1", repositoryBindingId: "repo-binding-1", criterionId: "criterion-1", subjectDigest: digest("subject"), producedAt: issuedAt, verifierId: "verifier-1", verifierVersion: "1.0.0", evidenceType: "test-result", payloadDigest: digest("evidence-helper"), artifactRefs: [{ artifactId: "artifact-1", artifactType: "json", artifactDigest: digest("artifact") }], authorityRevision: 1, idempotencyKey: "evidence-helper-1" },
  exitCode: 0, baselineDigest: digest("baseline"), canonicalHead: head, connectorVisible: true, verificationStatus: "UNVERIFIED", verifierIds: [],
  ...overrides,
});

test("disposable adapter negotiates, deduplicates directives, and rejects conflicts", () => {
  const adapter = new DisposableCodexAppServerAdapter({ localCapabilities: capabilities("companion-1", "EXECUTION_COMPANION", ["directive.execute", "event.sequence", "evidence.collection", "lease.fencing", "thread.resume"]), lease, now });
  assert.deepEqual(adapter.negotiate(capabilities("codex-1", "CODEX_APP_SERVER_ADAPTER", ["event.sequence"])).acceptedFeatures, ["event.sequence"]);
  assert.equal(adapter.sendDirective(directive).duplicate, false);
  assert.equal(adapter.sendDirective(directive).duplicate, true);
  assert.throws(() => adapter.sendDirective({ ...directive, parameters: { testName: "different" } }), /idempotency conflict/);
});

test("capability negotiation rejects either expired endpoint and expires at the earlier endpoint", () => {
  const features = ["event.sequence"];
  const expiredLocal = new DisposableCodexAppServerAdapter({ localCapabilities: capabilities("companion-expired", "EXECUTION_COMPANION", features, [], "2099-01-01T00:00:30.000Z"), lease, now });
  assert.throws(() => expiredLocal.negotiate(capabilities("adapter-1", "CODEX_APP_SERVER_ADAPTER", features)), /Local capability hello expired/);
  const adapter = new DisposableCodexAppServerAdapter({ localCapabilities: capabilities("companion-1", "EXECUTION_COMPANION", features, [], "2099-01-01T00:05:00.000Z"), lease, now });
  assert.equal(adapter.negotiate(capabilities("adapter-1", "CODEX_APP_SERVER_ADAPTER", features)).expiresAt, "2099-01-01T00:05:00.000Z");
  assert.throws(() => adapter.negotiate(capabilities("adapter-expired", "CODEX_APP_SERVER_ADAPTER", features, [], "2099-01-01T00:00:30.000Z")), /Peer capability hello expired/);
});

test("disposable adapter enforces monotonic event sequence and lease fencing", () => {
  const adapter = new DisposableCodexAppServerAdapter({ localCapabilities: capabilities("companion-1", "EXECUTION_COMPANION", ["event.sequence"]), lease, now });
  const event = (sequence, payload = `event-${sequence}`) => ({
    contractVersion: 1, messageType: "execution.event", eventId: `event-${sequence}`, parentRequestId: "message-1", correlationId: "correlation-1", idempotencyKey: `event-key-${sequence}`, issuedAt, expiresAt, executionRunId: "run-1", sequence,
    eventType: sequence === 0 ? "STARTED" : "PROGRESS", status: "RUNNING", leaseId: "lease-1", fencingToken: 1, payloadDigest: digest(payload), summary: "safe progress", evidenceRefs: [], safeError: null,
  });
  assert.equal(adapter.emitEvent(event(0)).duplicate, false);
  assert.equal(adapter.emitEvent(event(0)).duplicate, true);
  assert.throws(() => adapter.emitEvent(event(2)), /sequence gap/);
  assert.throws(() => adapter.emitEvent({ ...event(1), fencingToken: 2 }), /fencing/);
  assert.throws(() => adapter.emitEvent({ ...event(0), summary: "changed but digest reused" }), /replay conflict/);
  assert.throws(() => adapter.emitEvent({ ...event(1), issuedAt: "2099-01-01T00:02:00.000Z", expiresAt: "2099-01-01T00:01:00.000Z", sequence: 1 }), /expiry precedes/);
  assert.throws(() => adapter.emitEvent({ ...event(1), issuedAt: "2099-01-01T01:00:00.000Z", expiresAt: "2099-01-01T01:10:00.000Z", sequence: 1 }), /future/);
});

test("disposable adapter binds/resumes threads and maps evidence to frozen G2 identity", () => {
  const adapter = new DisposableCodexAppServerAdapter({ localCapabilities: capabilities("companion-1", "EXECUTION_COMPANION", ["evidence.collection", "thread.resume"]), lease, now });
  adapter.negotiate(capabilities("codex-1", "CODEX_APP_SERVER_ADAPTER", ["evidence.collection", "thread.resume"]));
  adapter.bindThread({
    contractVersion: 1, messageType: "thread.binding", bindingId: "binding-1", provider: "codex-app-server", threadId: "thread-1", executionRunId: "run-1", repositoryBindingId: "repo-binding-1", expectedHead: head, authorityRevision: 1, lastEventSequence: 0, resumeCursor: 0,
    boundAt: issuedAt, expiresAt, bindingDigest: digest("binding"),
  });
  assert.deepEqual(adapter.resumeThread({
    contractVersion: 1, messageType: "thread.resume", messageId: "resume-message-1", correlationId: "correlation-1", bindingId: "binding-1", idempotencyKey: "resume-1", executionRunId: "run-1", repositoryBindingId: "repo-binding-1", expectedHead: head, authorityRevision: 1, lastEventSequence: 0, expiresAt, requestedAt: "2099-01-01T00:01:00.000Z",
  }), { resumed: true, bindingId: "binding-1", threadId: "thread-1", resumeCursor: 0 });
  const evidenceDigest = digest("evidence");
  assert.equal(adapter.collectEvidence({
    contractVersion: 1, messageType: "evidence.envelope", evidenceId: "evidence-1", correlationId: "correlation-1", executionRunId: "run-1", kind: "test-result", relativePath: "evidence/result.json", sha256: evidenceDigest, byteLength: 1, capturedAt: issuedAt,
    commandMetadata: { executable: "node", args: ["--test"], redacted: true },
    g2Reference: { schemaVersion: 1, workspaceId: "workspace-1", sessionId: "session-1", goalVersionId: "goal-version-1", planVersionId: "plan-version-1", executionRunId: "run-1", repositoryBindingId: "repo-binding-1", criterionId: "criterion-1", subjectDigest: digest("subject"), producedAt: issuedAt, verifierId: "verifier-1", verifierVersion: "1.0.0", evidenceType: "test-result", payloadDigest: evidenceDigest, artifactRefs: [{ artifactId: "artifact-1", artifactType: "json", artifactDigest: digest("artifact") }], authorityRevision: 1, idempotencyKey: "evidence-1" },
    exitCode: 0, baselineDigest: digest("baseline"), canonicalHead: head, connectorVisible: true, verificationStatus: "UNVERIFIED", verifierIds: [],
  }).accepted, true);
  assert.throws(() => adapter.resumeThread({
    contractVersion: 1, messageType: "thread.resume", messageId: "resume-message-2", correlationId: "correlation-1", bindingId: "binding-1", idempotencyKey: "resume-2", executionRunId: "other-run", repositoryBindingId: "repo-binding-1", expectedHead: head, authorityRevision: 1, lastEventSequence: 0, expiresAt, requestedAt: "2099-01-01T00:01:00.000Z",
  }), /identity mismatch/);
  adapter.bindThread({
    contractVersion: 1, messageType: "thread.binding", bindingId: "binding-seq-3", provider: "codex-app-server", threadId: "thread-3", executionRunId: "run-1", repositoryBindingId: "repo-binding-1", expectedHead: head, authorityRevision: 1, lastEventSequence: 3, resumeCursor: 3,
    boundAt: issuedAt, expiresAt, bindingDigest: digest("binding-seq-3"),
  });
  const resumeWithCursor = (cursor) => ({ contractVersion: 1, messageType: "thread.resume", messageId: `resume-${cursor}`, correlationId: "correlation-1", bindingId: "binding-seq-3", idempotencyKey: `resume-key-${cursor}`, executionRunId: "run-1", repositoryBindingId: "repo-binding-1", expectedHead: head, authorityRevision: 1, lastEventSequence: cursor, expiresAt, requestedAt: "2099-01-01T00:01:00.000Z" });
  assert.throws(() => adapter.resumeThread(resumeWithCursor(2)), /cursor mismatch/);
  assert.throws(() => adapter.resumeThread(resumeWithCursor(4)), /cursor mismatch/);
  assert.equal(adapter.resumeThread(resumeWithCursor(3)).resumed, true);
});

test("expired writer leases block both thread bind and resume", () => {
  const expiredLease = { ...lease, expiresAt: "2099-01-01T00:00:30.000Z", renewBy: "2099-01-01T00:00:20.000Z" };
  const adapter = new DisposableCodexAppServerAdapter({ localCapabilities: capabilities("companion-1", "EXECUTION_COMPANION", ["thread.resume"]), lease: expiredLease, now });
  const binding = { contractVersion: 1, messageType: "thread.binding", bindingId: "expired-binding", provider: "codex-app-server", threadId: "thread-expired", executionRunId: "run-1", repositoryBindingId: "repo-binding-1", expectedHead: head, authorityRevision: 1, lastEventSequence: 0, resumeCursor: 0, boundAt: issuedAt, expiresAt, bindingDigest: digest("expired-binding") };
  assert.throws(() => adapter.bindThread(binding), /expired/);
});

test("collection lane fail-closes G2 identity and verification projection", () => {
  const adapter = new DisposableCodexAppServerAdapter({ localCapabilities: capabilities("companion-1", "EXECUTION_COMPANION", ["evidence.collection"]), lease, now });
  const base = evidenceEnvelope();
  assert.equal(adapter.collectEvidence(base).duplicate, false);
  assert.equal(adapter.collectEvidence(base).duplicate, true);
  assert.throws(() => adapter.collectEvidence(evidenceEnvelope({ g2Reference: { ...base.g2Reference, repositoryBindingId: "other-repository" } })), /identity mismatch/);
  assert.throws(() => adapter.collectEvidence(evidenceEnvelope({ canonicalHead: digest("other-head") })), /identity mismatch/);
  assert.throws(() => adapter.collectEvidence(evidenceEnvelope({ g2Reference: { ...base.g2Reference, payloadDigest: digest("other-payload") } })), /identity mismatch/);
  assert.throws(() => adapter.collectEvidence(evidenceEnvelope({ verificationStatus: "VERIFIED", verifierIds: ["verifier-1"] })), /self-verify/);
  assert.throws(() => adapter.collectEvidence(evidenceEnvelope({ g2Reference: { ...base.g2Reference, authorityRevision: 2 } })), /replay conflict/);
});
