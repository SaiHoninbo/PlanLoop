import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { resolveSharedContractTypeScriptSource } from "../vitest.config.js";
import {
  BRIDGE_FEATURES,
  computePayloadDigest,
  negotiateCapabilities,
  parseCapabilityHello,
  parseCompanionOwnerBinding,
  parseDirectiveRequest,
  parseExecutionAdmissionBinding,
  parseEvidenceEnvelope,
  parseExecutionEvent,
  parseThreadBinding,
  parseThreadResumeRequest,
  parseWriterLease,
  assertLeaseUsable,
  assertThreadResume,
  assertNoArbitraryShell,
} from "../src/executionCompanionBridge.js";

const digest = (value: string) => computePayloadDigest({ value });
const head = digest("head");
const now = "2099-01-01T00:00:00.000Z";
const later = "2099-01-01T00:10:00.000Z";

function identity() {
  return {
    workspaceId: "workspace-1",
    sessionId: "session-1",
    executionRunId: "run-1",
    goalVersionId: "goal-version-1",
    planVersionId: "plan-version-1",
    sliceVersionId: "slice-version-1",
    repositoryBindingId: "repo-binding-1",
    authorityRevision: 1,
  };
}

function directive() {
  return {
    contractVersion: 1,
    messageType: "directive.request",
    messageId: "message-1",
    correlationId: "correlation-1",
    idempotencyKey: "idempotency-1",
    issuedAt: now,
    expiresAt: later,
    timeoutMs: 30_000,
    identity: identity(),
    directive: "EXECUTE",
    operationClass: "TEST",
    allowedRelativePaths: ["packages/shared-contracts/src", "packages/shared-contracts/tests"],
    expectedHead: head,
    requiredCapabilities: ["event.sequence", "evidence.collection"],
    parameters: { testName: "executionCompanionBridge" },
  };
}

function lease() {
  return {
    contractVersion: 1,
    messageType: "writer.lease",
    leaseId: "lease-1",
    ownerId: "companion-1",
    repositoryBindingId: "repo-binding-1",
    executionRunId: "run-1",
    scopeDigest: digest("scope"),
    expectedHead: head,
    allowedRelativePaths: ["packages/shared-contracts"],
    issuedAt: now,
    expiresAt: later,
    renewBy: "2099-01-01T00:05:00.000Z",
    epoch: 1,
    fencingToken: 1,
  };
}

function executionAdmissionBinding(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: 1,
    messageType: "execution.admission.binding",
    requestId: "request-1",
    ownerBindingId: "owner-binding-1",
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    sessionId: "session-1",
    deviceId: "device-1",
    repositoryId: "repository-1",
    goalId: "goal-1",
    goalVersionId: "goal-version-1",
    repositoryBindingId: "repo-binding-1",
    authorityRevision: 1,
    scopeApprovalId: "scope-approval-1",
    writerLease: { ...lease(), ownerId: "device-1" },
    ...overrides,
  };
}

describe("execution companion bridge contracts", () => {
  it("configures Vitest to resolve relative JavaScript specifiers to current TypeScript inputs", () => {
    const importer = fileURLToPath(new URL("./executionCompanionBridge.test.ts", import.meta.url));
    const resolved = resolveSharedContractTypeScriptSource("../src/executionCompanionBridge.js", importer);
    expect(resolved).toBe(fileURLToPath(new URL("../src/executionCompanionBridge.ts", import.meta.url)));

    const configImporter = fileURLToPath(new URL("../vitest.config.ts", import.meta.url));
    expect(resolveSharedContractTypeScriptSource("./src/executionCompanionBridge.js", configImporter)).toBeNull();
    expect(resolveSharedContractTypeScriptSource("../../../runtimes/codex-companion/src/codexExecutionHost.js", importer)).toBeNull();
  });

  it("parses a token-free Desktop owner binding and rejects drift or unknown capability references", () => {
    const binding = {
      contractVersion: 1,
      messageType: "owner.binding",
      bindingId: "owner-binding-1",
      ownerRole: "DESKTOP_AUTHENTICATED_CLOUD_OWNER",
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      sessionId: "session-1",
      deviceId: "device-1",
      repositoryId: "repository-1",
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      goalRepoBindingId: "repo-binding-1",
      expectedHead: head,
      authorityRevision: 1,
      writerLeaseId: "lease-1",
      writerEpoch: 1,
      writerFencingToken: 1,
      capabilityReferences: {
        workContextReader: "cloud.work-context.reader",
        writerAdmission: "cloud.writer.admission",
        runtimeChannels: "cloud.trusted-runtime.channels",
        materialAuthorization: "cloud.material-authorization",
      },
      issuedAt: now,
      expiresAt: later,
    };
    expect(parseCompanionOwnerBinding(binding, Date.parse("2099-01-01T00:01:00.000Z")).goalRepoBindingId).toBe("repo-binding-1");
    expect(() => parseCompanionOwnerBinding({ ...binding, authorization: "Bearer secret" })).toThrow(/unknown field/);
    expect(() => parseCompanionOwnerBinding({ ...binding, expectedHead: "not-a-head" })).toThrow(/HEAD/);
    expect(() => parseCompanionOwnerBinding({ ...binding, capabilityReferences: { ...binding.capabilityReferences, writerAdmission: "authority.sock" } })).toThrow(/capability reference/);
    expect(() => parseCompanionOwnerBinding(binding, Date.parse("2100-01-01T00:00:00.000Z"))).toThrow(/expired/);
  });

  it("parses a strict typed directive and rejects arbitrary shell fields", () => {
    expect(parseDirectiveRequest(directive()).operationClass).toBe("TEST");
    expect(parseDirectiveRequest({ ...directive(), expectedHead: "a".repeat(40) }).expectedHead).toHaveLength(40);
    expect(() => parseDirectiveRequest({ ...directive(), command: "npm test" })).toThrow(/unknown field/);
    expect(() => parseDirectiveRequest({ ...directive(), allowedRelativePaths: ["../outside"] })).toThrow(/relative path/);
    expect(() => parseDirectiveRequest({ ...directive(), timeoutMs: 1 })).toThrow(/timeout/);
  });

  it("pins idempotency digests and deterministic canonical payloads", () => {
    expect(computePayloadDigest({ b: 2, a: 1 })).toBe(computePayloadDigest({ a: 1, b: 2 }));
    expect(computePayloadDigest({ a: 1 })).not.toBe(computePayloadDigest({ a: 2 }));
  });

  it("parses lease fencing and rejects stale or expired leases", () => {
    const parsed = parseWriterLease(lease());
    expect(() => assertLeaseUsable(parsed, Date.parse("2099-01-01T00:01:00.000Z"), 1)).not.toThrow();
    expect(() => assertLeaseUsable(parsed, Date.parse(later), 1)).toThrow(/expired/);
    expect(() => assertLeaseUsable(parsed, Date.parse("2099-01-01T00:01:00.000Z"), 2)).toThrow(/fencing/);
  });

  it("parses a separate per-run admission binding and rejects drift at both envelope levels", () => {
    const parsed = parseExecutionAdmissionBinding(
      executionAdmissionBinding(),
      Date.parse("2099-01-01T00:01:00.000Z"),
    );
    expect(parsed.writerLease.executionRunId).toBe("run-1");
    expect(parsed.writerLease.allowedRelativePaths).toEqual(["packages/shared-contracts"]);
    const exactJobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    expect(parseExecutionAdmissionBinding(
      executionAdmissionBinding({ engineeringExecutionJobId: exactJobId }),
      Date.parse("2099-01-01T00:01:00.000Z"),
    ).engineeringExecutionJobId).toBe(exactJobId);
    expect(() => parseExecutionAdmissionBinding(
      executionAdmissionBinding({ engineeringExecutionJobId: "" }),
      Date.parse("2099-01-01T00:01:00.000Z"),
    )).toThrow(/engineeringExecutionJobId/);
    expect(() => parseExecutionAdmissionBinding(
      { ...executionAdmissionBinding(), bearerToken: "must-not-cross" },
      Date.parse("2099-01-01T00:01:00.000Z"),
    )).toThrow(/unknown field/);
    expect(() => parseExecutionAdmissionBinding(
      executionAdmissionBinding({ writerLease: { ...lease(), ownerId: "device-1", token: "must-not-cross" } }),
      Date.parse("2099-01-01T00:01:00.000Z"),
    )).toThrow(/unknown field/);
    expect(() => parseExecutionAdmissionBinding(
      executionAdmissionBinding({ repositoryBindingId: "other-repo-binding" }),
      Date.parse("2099-01-01T00:01:00.000Z"),
    )).toThrow(/active WriterLease/);
    expect(() => parseExecutionAdmissionBinding(
      executionAdmissionBinding(),
      Date.parse("2099-01-01T00:10:00.000Z"),
    )).toThrow(/expired/);
  });

  it("requires a bounded same-Run recovery scope when Desktop requests recovery-only admission", () => {
    const exactJobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const recovery = {
      ...executionAdmissionBinding({
        engineeringExecutionJobId: exactJobId,
        recoveryRequired: true,
        recoveryRequestedPaths: ["packages/shared-contracts"],
      }),
    };
    expect(parseExecutionAdmissionBinding(recovery, Date.parse("2099-01-01T00:01:00.000Z")))
      .toMatchObject({ recoveryRequired: true, recoveryRequestedPaths: ["packages/shared-contracts"] });
    expect(() => parseExecutionAdmissionBinding({ ...recovery, recoveryRequestedPaths: ["apps/cloud"] }, Date.parse("2099-01-01T00:01:00.000Z")))
      .toThrow(/exceeds its WriterLease/);
    expect(() => parseExecutionAdmissionBinding({ ...recovery, recoveryRequestedPaths: undefined }, Date.parse("2099-01-01T00:01:00.000Z")))
      .toThrow(/recovery scope is incomplete/);
    expect(() => parseExecutionAdmissionBinding({ ...recovery, recoveryRequired: false }, Date.parse("2099-01-01T00:01:00.000Z")))
      .toThrow(/recovery flag/);
  });

  it("negotiates capabilities fail-closed when a required feature is absent", () => {
    const hello = parseCapabilityHello({
      contractVersion: 1,
      messageType: "capability.hello",
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
      supportedVersions: [1],
      features: [...BRIDGE_FEATURES],
      requiredFeatures: [],
      issuedAt: now,
      expiresAt: later,
    });
    const peer = parseCapabilityHello({ ...hello, nodeId: "adapter-1", role: "CODEX_APP_SERVER_ADAPTER", features: ["event.sequence"], requiredFeatures: [] });
    expect(negotiateCapabilities(hello, peer, Date.parse(now)).acceptedFeatures).toEqual(["event.sequence"]);
    expect(() => negotiateCapabilities({ ...hello, requiredFeatures: ["semantic.progress.read"] }, peer, Date.parse(now))).toThrow(/unavailable/);
    expect(() => negotiateCapabilities({ ...hello, expiresAt: "2098-12-31T23:59:00.000Z" }, peer, Date.parse(now))).toThrow(/Local capability hello expired/);
    expect(() => negotiateCapabilities(hello, { ...peer, expiresAt: "2098-12-31T23:59:00.000Z" }, Date.parse(now))).toThrow(/Peer capability hello expired/);
    expect(negotiateCapabilities({ ...hello, expiresAt: "2099-01-01T00:05:00.000Z" }, peer, Date.parse(now)).expiresAt).toBe("2099-01-01T00:05:00.000Z");
  });

  it("accepts the deprecated optional thread.resume token from old peers without negotiating it", () => {
    const local = parseCapabilityHello({
      contractVersion: 1,
      messageType: "capability.hello",
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
      supportedVersions: [1, 2],
      features: [...BRIDGE_FEATURES],
      requiredFeatures: [],
      issuedAt: now,
      expiresAt: later,
    });
    const oldPeer = parseCapabilityHello({
      ...local,
      nodeId: "old-control-plane",
      role: "PLANLOOP_CONTROL_PLANE",
      features: [...BRIDGE_FEATURES, "thread.resume"],
      requiredFeatures: [],
    });
    expect(oldPeer.features).toContain("thread.resume");
    expect(negotiateCapabilities(local, oldPeer, Date.parse(now)).acceptedFeatures).not.toContain("thread.resume");
    expect(local.features).not.toContain("thread.resume");
  });

  it("preserves V1 capability hello while advertising the independently versioned directive V2", () => {
    const hello = parseCapabilityHello({
      contractVersion: 1,
      messageType: "capability.hello",
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
      supportedVersions: [1, 2],
      features: [...BRIDGE_FEATURES],
      requiredFeatures: [],
      issuedAt: now,
      expiresAt: later,
    });
    const peer = parseCapabilityHello({ ...hello, nodeId: "adapter-1", role: "CODEX_APP_SERVER_ADAPTER" });
    expect(hello.contractVersion).toBe(1);
    expect(hello.supportedVersions).toEqual([1, 2]);
    expect(negotiateCapabilities(hello, peer, Date.parse(now)).contractVersion).toBe(1);
    expect(() => parseCapabilityHello({ ...hello, supportedVersions: [1, 2, 2] })).toThrow(/version/);
    expect(() => parseCapabilityHello({ ...hello, supportedVersions: [1, 3] })).toThrow(/version/);
  });

  it("parses sequenced events with safe errors and no secret text", () => {
    const event = parseExecutionEvent({
      contractVersion: 1,
      messageType: "execution.event",
      eventId: "event-1",
      parentRequestId: "message-1",
      correlationId: "correlation-1",
      idempotencyKey: "event-idempotency-1",
      issuedAt: now,
      expiresAt: later,
      executionRunId: "run-1",
      sequence: 1,
      eventType: "STARTED",
      status: "RUNNING",
      leaseId: "lease-1",
      fencingToken: 1,
      payloadDigest: digest("event"),
      summary: "started test",
      evidenceRefs: [],
      safeError: null,
    });
    expect(event.sequence).toBe(1);
    const capacityEvent = parseExecutionEvent({
      ...event,
      safeError: {
        code: "USAGE_LIMIT_EXHAUSTED",
        retryable: true,
        retryAfterMs: 86_400_000,
        resetAt: "2099-01-02T00:00:00.000Z",
        message: "provider capacity is temporarily unavailable",
      },
    });
    expect(capacityEvent.safeError?.resetAt).toBe("2099-01-02T00:00:00.000Z");
    expect(() => parseExecutionEvent({ ...event, summary: "token=abc" })).toThrow(/Unsafe/);
    expect(() => parseExecutionEvent({ ...event, issuedAt: "2099-01-01T00:02:00.000Z", expiresAt: "2099-01-01T00:01:00.000Z" }, Date.parse(now))).toThrow(/expiry precedes/);
    expect(() => parseExecutionEvent({ ...event, issuedAt: "2099-01-01T01:00:00.000Z", expiresAt: "2099-01-01T01:10:00.000Z" }, Date.parse(now))).toThrow(/future/);
  });

  it("rejects unredacted evidence command metadata and path escape", () => {
    const evidence = {
      contractVersion: 1,
      messageType: "evidence.envelope",
      evidenceId: "evidence-1",
      correlationId: "correlation-1",
      executionRunId: "run-1",
      kind: "test-result",
      relativePath: "evidence/result.json",
      sha256: digest("result"),
      byteLength: 42,
      capturedAt: now,
      commandMetadata: { executable: "node", args: ["--test"], redacted: true },
      g2Reference: {
        schemaVersion: 1,
        workspaceId: "workspace-1",
        sessionId: "session-1",
        goalVersionId: "goal-version-1",
        planVersionId: "plan-version-1",
        executionRunId: "run-1",
        repositoryBindingId: "repo-binding-1",
        criterionId: "criterion-1",
        subjectDigest: digest("subject"),
        producedAt: now,
        verifierId: "verifier-1",
        verifierVersion: "1.0.0",
        evidenceType: "test-result",
        payloadDigest: digest("result"),
        artifactRefs: [{ artifactId: "artifact-1", artifactType: "json", artifactDigest: digest("artifact") }],
        authorityRevision: 1,
        idempotencyKey: "evidence-idempotency-1",
      },
      exitCode: 0,
      baselineDigest: digest("baseline"),
      canonicalHead: head,
      connectorVisible: true,
      verificationStatus: "UNVERIFIED",
      verifierIds: ["verifier-1"],
    };
    expect(parseEvidenceEnvelope(evidence).connectorVisible).toBe(true);
    expect(() => parseEvidenceEnvelope({ ...evidence, commandMetadata: { ...evidence.commandMetadata, redacted: false } })).toThrow(/redacted/);
    expect(() => parseEvidenceEnvelope({ ...evidence, relativePath: "/tmp/secret" })).toThrow(/relative path/);
  });

  it("requires identity and sequence checks when resuming a Codex thread", () => {
    const binding = parseThreadBinding({
      contractVersion: 1,
      messageType: "thread.binding",
      bindingId: "binding-1",
      provider: "codex-app-server",
      threadId: "thread-1",
      executionRunId: "run-1",
      repositoryBindingId: "repo-binding-1",
      expectedHead: head,
      authorityRevision: 1,
      lastEventSequence: 3,
      resumeCursor: 3,
      boundAt: now,
      expiresAt: later,
      bindingDigest: digest("binding"),
    });
    const request = parseThreadResumeRequest({
      contractVersion: 1,
      messageType: "thread.resume",
      messageId: "resume-message-1",
      correlationId: "correlation-1",
      bindingId: "binding-1",
      idempotencyKey: "resume-idempotency-1",
      executionRunId: "run-1",
      repositoryBindingId: "repo-binding-1",
      expectedHead: head,
      authorityRevision: 1,
      lastEventSequence: 3,
      expiresAt: later,
      requestedAt: "2099-01-01T00:01:00.000Z",
    });
    expect(binding.threadId).toBe("thread-1");
    expect(request.lastEventSequence).toBe(3);
    expect(() => assertThreadResume(binding, { ...request, lastEventSequence: 2 }, Date.parse("2099-01-01T00:01:00.000Z"))).toThrow(/cursor mismatch/);
    expect(() => assertThreadResume(binding, { ...request, lastEventSequence: 4 }, Date.parse("2099-01-01T00:01:00.000Z"))).toThrow(/cursor mismatch/);
    expect(() => assertThreadResume(binding, request, Date.parse("2099-01-01T00:01:00.000Z"))).not.toThrow();
  });

  it("keeps shell and secret keys outside the contract", () => {
    expect(() => assertNoArbitraryShell({ operationClass: "TEST", shell: "npm test" })).toThrow(/Arbitrary shell/);
    expect(() => assertNoArbitraryShell({ authorization: "Bearer secret" })).toThrow(/Secrets/);
    expect(() => assertNoArbitraryShell({ nested: [{ command: "npm test" }] })).toThrow(/Arbitrary shell/);
  });
});
