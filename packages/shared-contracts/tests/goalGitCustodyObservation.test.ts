import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalGoalGitCustodyObservationV1Bytes,
  parseGoalGitCustodyObservationV1,
} from "../src/goalGitCustodyObservation.js";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as {
  payload: Record<string, unknown>;
  canonicalBase64: string;
};

function envelope(facts: Record<string, unknown>) {
  return { requestVersion: 1, purpose: "GOAL_GIT_CUSTODY_OBSERVATION", facts, signature: "A".repeat(86) };
}

describe("Goal Git custody observation V1", () => {
  it("locks the purpose-bound canonical bytes to the shared Desktop fixture", () => {
    const parsed = parseGoalGitCustodyObservationV1(envelope(fixture.payload));
    expect(parsed.facts.head).toBe("a".repeat(40));
    expect(Buffer.from(canonicalGoalGitCustodyObservationV1Bytes(parsed.facts)).toString("base64")).toBe(fixture.canonicalBase64);
  });

  it("canonicalizes UUID text case before signing and request-path binding", () => {
    const uppercase = structuredClone(fixture.payload) as Record<string, any>;
    for (const field of ["organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId", "goalVersionId", "repositoryBindingId", "engineeringExecutionJobId", "executionRunId"]) {
      uppercase[field] = uppercase[field].toUpperCase();
    }
    const parsed = parseGoalGitCustodyObservationV1(envelope(uppercase));
    expect(parsed.facts.goalId).toBe(String(fixture.payload.goalId).toLowerCase());
    expect(Buffer.from(canonicalGoalGitCustodyObservationV1Bytes(parsed.facts)).toString("base64")).toBe(fixture.canonicalBase64);
  });

  it("rejects caller-computed proof booleans and unknown envelope fields", () => {
    expect(() => parseGoalGitCustodyObservationV1(envelope({ ...fixture.payload, pushEligible: true }))).toThrow(/facts\.keys/);
    expect(() => parseGoalGitCustodyObservationV1({ ...envelope(fixture.payload), verified: true })).toThrow(/envelope\.keys/);
  });

  it("rejects traversal paths and a changed-path digest mismatch", () => {
    const facts = structuredClone(fixture.payload) as Record<string, any>;
    facts.observation.changedPaths = ["../outside.txt"];
    expect(() => parseGoalGitCustodyObservationV1(envelope(facts))).toThrow(/changedPaths/);

    const mismatched = structuredClone(fixture.payload) as Record<string, any>;
    mismatched.observation.changedPathsDigest = "9".repeat(64);
    expect(() => parseGoalGitCustodyObservationV1(envelope(mismatched))).toThrow(/changedPathsDigest_mismatch/);
  });
});
