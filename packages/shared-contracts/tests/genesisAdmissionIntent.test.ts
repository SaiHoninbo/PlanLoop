import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GENESIS_ADMISSION_INTENT_MAX_BYTES,
  canonicalGenesisAdmissionIntent,
  decodeGenesisAdmissionIntent,
  encodeGenesisAdmissionIntent,
  genesisAdmissionIntentDigest,
  parseGenesisAdmissionIntent,
  type GenesisAdmissionIntent,
} from "../src/genesisAdmissionIntent.js";

const payload = {
  objective: "Create the first Goal",
  acceptanceCriteria: [{
    criterionId: "criterion-1",
    description: "Desktop confirmation remains mandatory",
    required: true,
    verification: {
      verifierId: "desktop.genesis",
      verifierVersion: "1.0.0",
      verifierPolicyVersion: "policy-1",
      typedParameters: { threshold: 1e-7 },
      expectedResult: { status: "ACTIVE" },
      freeFormCommand: false,
    },
  }],
  constraints: ["readonly-source-evidence"],
  nonGoals: ["provider-adoption"],
  stopConditions: ["authority-mismatch"],
  verificationPolicy: { mode: "strict" },
} as const;

const intent = (): GenesisAdmissionIntent => parseGenesisAdmissionIntent({
  version: 1,
  kind: "planloop.genesis-admission-intent",
  messageId: "message-1",
  correlationId: "correlation-1",
  idempotencyKey: "idem-1",
  issuedAt: "2026-09-05T00:00:00.000Z",
  expiresAt: "2026-09-05T00:10:00.000Z",
  goalRef: "goal/genesis-1",
  goalContractPayload: payload,
  contractSchemaVersion: 1,
  repositoryClaim: {
    repositoryAlias: "planloop",
    canonicalRemoteIdentity: "https://github.com/example/planloop",
    branch: "main",
    inheritedHead: "a".repeat(40),
    inheritedStatusDigest: "b".repeat(64),
  },
}, { now: new Date("2026-09-05T00:01:00.000Z") });

describe("GenesisAdmissionIntent", () => {
  it("round-trips through the measured base64url carrier without secrets", () => {
    const value = intent();
    const encoded = encodeGenesisAdmissionIntent(value);
    const decoded = decodeGenesisAdmissionIntent(encoded, { now: new Date("2026-09-05T00:01:00.000Z") });
    expect(decoded).toEqual(value);
    expect(encoded).not.toMatch(/[+/=]/u);
    expect(canonicalGenesisAdmissionIntent(decoded)).not.toMatch(/accessToken|capability|privateKey|absolutePath|authorityRevision/u);
    expect(new TextEncoder().encode(canonicalGenesisAdmissionIntent(value)).byteLength).toBeLessThanOrEqual(GENESIS_ADMISSION_INTENT_MAX_BYTES);
  });

  it("is deterministic when object insertion order changes", () => {
    const value = intent();
    const reordered = JSON.parse(JSON.stringify(value)) as GenesisAdmissionIntent;
    reordered.repositoryClaim = {
      inheritedStatusDigest: value.repositoryClaim.inheritedStatusDigest,
      inheritedHead: value.repositoryClaim.inheritedHead,
      branch: value.repositoryClaim.branch,
      canonicalRemoteIdentity: value.repositoryClaim.canonicalRemoteIdentity,
      repositoryAlias: value.repositoryClaim.repositoryAlias,
    };
    expect(genesisAdmissionIntentDigest(value)).toBe(genesisAdmissionIntentDigest(reordered));
    expect(genesisAdmissionIntentDigest(value)).toBe(createHash("sha256").update(canonicalGenesisAdmissionIntent(value)).digest("hex"));
    expect(genesisAdmissionIntentDigest(value)).toBe("0a6932c18a5bff01970f21244fbb8339f68211c4b07efe749a361804dfdfb16a");
  });

  it("preserves the declared V2 Goal contract and rejects a version mismatch", () => {
    const now = new Date("2026-09-05T00:01:00.000Z");
    const v1 = intent();
    const goalContractPayload = {
      objective: payload.objective,
      acceptanceClaims: [],
      proofObligations: [],
      constraints: payload.constraints,
      nonGoals: payload.nonGoals,
      stopConditions: payload.stopConditions,
      verificationPolicy: { source: "planloop.engineering-intent", intentId: "existing-intent", intentRevisionId: "revision-2" },
    };
    const v2 = parseGenesisAdmissionIntent({ ...v1, contractSchemaVersion: 2, goalContractPayload }, { now });
    expect(decodeGenesisAdmissionIntent(encodeGenesisAdmissionIntent(v2), { now })).toEqual(v2);
    expect(v2.goalContractPayload).toEqual(goalContractPayload);
    expect(() => parseGenesisAdmissionIntent({ ...v1, contractSchemaVersion: 2 }, { now })).toThrow();
    expect(() => parseGenesisAdmissionIntent({ ...v2, contractSchemaVersion: 1 }, { now })).toThrow();
    expect(() => parseGenesisAdmissionIntent({ ...v2, contractSchemaVersion: 3 }, { now })).toThrow(/unsupported Goal contract/u);
  });

  it("fails closed for unknown, expired, malformed, and conflicting fields", () => {
    const value = intent();
    expect(() => parseGenesisAdmissionIntent({ ...value, extra: true }, { now: new Date("2026-09-05T00:01:00.000Z") })).toThrow(/unknown field/u);
    expect(() => parseGenesisAdmissionIntent(value, { now: new Date("2026-09-05T00:11:00.000Z") })).toThrow(/expired/u);
    expect(() => parseGenesisAdmissionIntent({ ...value, repositoryClaim: { ...value.repositoryClaim, inheritedStatusDigest: "not-a-digest" } }, { now: new Date("2026-09-05T00:01:00.000Z") })).toThrow();
    expect(() => decodeGenesisAdmissionIntent("not-base64!", { now: new Date("2026-09-05T00:01:00.000Z") })).toThrow();
    expect(() => parseGenesisAdmissionIntent({ ...value, expiresAt: "2026-09-06T00:01:00.000Z" }, { now: new Date("2026-09-05T00:01:00.000Z") })).toThrow(/lifetime/u);
  });
});
