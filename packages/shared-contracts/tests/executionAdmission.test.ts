import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalExecutionAdmissionObservationV1Bytes,
  EXECUTION_ADMISSION_OBSERVATION_V1_DOMAIN,
  EXECUTION_ADMISSION_OBSERVATION_V1_PATH,
  EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE,
  parseExecutionAdmissionRequestV1,
  type ExecutionAdmissionObservationV1ProofPayload,
} from "../src/executionAdmission.js";

interface Fixture {
  payload: ExecutionAdmissionObservationV1ProofPayload;
  canonicalBase64: string;
}

const fixture = JSON.parse(readFileSync(new URL("../fixtures/executionAdmissionObservationV1.json", import.meta.url), "utf8")) as Fixture;
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe("Execution Admission Observation V1 canonical contract", () => {
  it("matches the shared cross-language golden vector", () => {
    expect(Buffer.from(canonicalExecutionAdmissionObservationV1Bytes(fixture.payload)).toString("base64")).toBe(fixture.canonicalBase64);
  });

  it("uses its own exact purpose, domain, and POST path", () => {
    const canonical = decode(canonicalExecutionAdmissionObservationV1Bytes(fixture.payload));
    expect(canonical.startsWith(`${EXECUTION_ADMISSION_OBSERVATION_V1_DOMAIN}\n`)).toBe(true);
    expect(canonical).toContain(`7:purpose${EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE.length}:${EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE}`);
    expect(canonical).toContain("11:http_method4:POST");
    expect(canonical).toContain(`12:request_path${EXECUTION_ADMISSION_OBSERVATION_V1_PATH.length}:${EXECUTION_ADMISSION_OBSERVATION_V1_PATH}`);
    expect(canonical).not.toContain("ENGINEERING_WORK_STATUS_OBSERVATION");
  });

  it("binds all observation identities and freshness inputs", () => {
    const original = decode(canonicalExecutionAdmissionObservationV1Bytes(fixture.payload));
    const changes: Array<[string, (payload: ExecutionAdmissionObservationV1ProofPayload) => void]> = [
      ["organization", payload => { payload.organizationId = "org-2"; }],
      ["workspace", payload => { payload.workspaceId = "workspace-2"; }],
      ["session", payload => { payload.sessionId = "session-2"; }],
      ["signing device", payload => { payload.deviceId = "signing-device-2"; }],
      ["repository", payload => { payload.repositoryId = "repository-2"; }],
      ["Goal", payload => { payload.goalId = "goal-2"; }],
      ["GoalVersion", payload => { payload.goalVersionId = "goal-version-2"; }],
      ["RepoBinding", payload => { payload.repositoryBindingId = "binding-2"; }],
      ["HEAD", payload => { payload.head = "d".repeat(40); }],
      ["worktree inode", payload => { payload.worktreeIdentity.inode = "9002"; }],
      ["request id", payload => { payload.requestId = "request-2"; }],
      ["nonce", payload => { payload.nonce = "nonce-22345678"; }],
      ["issued at", payload => { payload.issuedAt = "2026-09-16T00:00:01.000Z"; }],
    ];
    for (const [name, change] of changes) {
      const payload = structuredClone(fixture.payload);
      change(payload);
      expect(decode(canonicalExecutionAdmissionObservationV1Bytes(payload)), name).not.toBe(original);
    }
  });

  it("accepts only the exact bounded admission observation envelope", () => {
    const request = {
      requestVersion: 1,
      purpose: "EXECUTION_ADMISSION",
      facts: fixture.payload,
      signature: "A".repeat(86),
    };
    expect(parseExecutionAdmissionRequestV1(request)).toEqual(request);
    expect(() => parseExecutionAdmissionRequestV1({ ...request, allowedRelativePaths: ["src/**"] })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
    expect(() => parseExecutionAdmissionRequestV1({ ...request, bearerToken: "secret" })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
  });

  it("rejects unknown or missing top-level, facts, and nested worktree fields", () => {
    const request = {
      requestVersion: 1,
      purpose: "EXECUTION_ADMISSION",
      facts: fixture.payload,
      signature: "A".repeat(86),
    };
    expect(() => parseExecutionAdmissionRequestV1({ ...request, requestId: "outside-envelope" })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
    expect(() => parseExecutionAdmissionRequestV1({ ...request, facts: { ...fixture.payload, head: undefined } })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
    expect(() => parseExecutionAdmissionRequestV1({ ...request, facts: { ...fixture.payload, unexpected: true } })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
    expect(() => parseExecutionAdmissionRequestV1({ ...request, facts: { ...fixture.payload, worktreeIdentity: { ...fixture.payload.worktreeIdentity, bearer: "secret" } } })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
    expect(() => parseExecutionAdmissionRequestV1({ ...request, facts: { ...fixture.payload, worktreeIdentity: { pathDigest: fixture.payload.worktreeIdentity.pathDigest } } })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
  });

  it("rejects an unsupported purpose/version and incomplete worktree observations", () => {
    const request = {
      requestVersion: 1,
      purpose: "EXECUTION_ADMISSION",
      facts: fixture.payload,
      signature: "A".repeat(86),
    };
    expect(() => parseExecutionAdmissionRequestV1({ ...request, purpose: "ENGINEERING_WORK_STATUS_OBSERVATION" })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
    expect(() => parseExecutionAdmissionRequestV1({ ...request, requestVersion: 2 })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
    expect(() => parseExecutionAdmissionRequestV1({ ...request, facts: { ...fixture.payload, worktreeIdentity: { ...fixture.payload.worktreeIdentity, inode: "../escape" } } })).toThrow("EXECUTION_ADMISSION_REQUEST_INVALID");
  });
});
