import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  OWNER_CAPABILITY_FALLBACK_OPERATION,
  OWNER_CAPABILITY_FALLBACK_REQUEST_ID,
  OwnerCapabilityProtocolV1Error,
  parseOwnerCapabilityRequest,
  parseOwnerCapabilityResponse,
} from "../src/ownerCapabilityProtocolV1.js";

interface FixtureCase {
  readonly name: string;
  readonly expected: "ACCEPT" | string;
  readonly json: unknown;
}

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/ownerCapabilityProtocolV1.json", import.meta.url), "utf8")) as {
  readonly now: string;
  readonly requests: readonly FixtureCase[];
  readonly responses: readonly FixtureCase[];
};
const now = new Date(fixtures.now);

function expectClassification(run: () => unknown, expected: string): void {
  try {
    run();
    expect(expected).toBe("ACCEPT");
  } catch (error) {
    if (expected === "ACCEPT") throw error;
    expect(error).toBeInstanceOf(OwnerCapabilityProtocolV1Error);
    expect((error as OwnerCapabilityProtocolV1Error).code).toBe(expected);
  }
}

describe("Owner Capability Protocol V1 shared fixtures", () => {
  it.each(fixtures.requests.map((testCase) => [testCase.name, testCase] as const))("classifies request fixture %s", (_name, testCase) => {
    expectClassification(() => parseOwnerCapabilityRequest(testCase.json, now), testCase.expected);
  });

  it.each(fixtures.responses.map((testCase) => [testCase.name, testCase] as const))("classifies response fixture %s", (_name, testCase) => {
    expectClassification(() => parseOwnerCapabilityResponse(testCase.json), testCase.expected);
  });

  it("uses the fixed fallback identity in uncorrelated transport rejection fixtures", () => {
    const uncorrelatedFixtures = fixtures.responses.filter((testCase) => testCase.name.startsWith("uncorrelated-"));
    expect(uncorrelatedFixtures.map((testCase) => testCase.name)).toEqual([
      "uncorrelated-frame-too-large-rejection",
      "uncorrelated-handler-unavailable-rejection",
    ]);

    for (const testCase of uncorrelatedFixtures) {
      const response = testCase.json as Record<string, unknown>;
      expect(response.requestId).toBe(OWNER_CAPABILITY_FALLBACK_REQUEST_ID);
      expect(response.operation).toBe(OWNER_CAPABILITY_FALLBACK_OPERATION);
    }
  });
});
