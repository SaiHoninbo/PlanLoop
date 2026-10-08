import { describe, expect, it } from "vitest";
import {
  createExecutionCommandObservationBatchV1,
  observeCommandExecutionCompletionV1,
  parseExecutionCommandObservationBatchV1,
} from "../src/executionCommandObservationV1.js";

describe("execution command observation V1", () => {
it("hashes the exact command representation and never promotes test-like commands", () => {
  const observed = observeCommandExecutionCompletionV1({ id: "item-1", type: "commandExecution", command: ["pnpm", "test"], status: "completed", exitCode: 0, aggregatedOutput: "private output" }, "2026-09-24T01:02:03.000Z");
  expect(observed.commandCategory).toBe("TEST_LIKE");
  expect(observed.exitDisposition).toBe("EXIT_ZERO");
  expect(JSON.stringify(observed)).not.toContain("private output");
  const wrapped = observeCommandExecutionCompletionV1({ id: "item-2", type: "commandExecution", command: "npm test || true", status: "completed", exitCode: 0 }, "2026-09-24T01:02:03.000Z");
  expect(wrapped.commandCategory).toBe("OTHER");
  expect(wrapped.exitDisposition).toBe("EXIT_ZERO");
});

it("keeps missing/failed exits unproven and hashes argv spelling exactly", () => {
  const unknown = observeCommandExecutionCompletionV1({ id: "item-1", type: "commandExecution", command: ["pnpm", "test"], status: "completed" }, "2026-09-24T01:02:03.000Z");
  const failed = observeCommandExecutionCompletionV1({ id: "item-2", type: "commandExecution", command: ["pnpm", "test"], status: "failed", exitCode: 1 }, "2026-09-24T01:02:03.000Z");
  const spacing = observeCommandExecutionCompletionV1({ id: "item-3", type: "commandExecution", command: "pnpm  test", status: "completed", exitCode: 0 }, "2026-09-24T01:02:03.000Z");
  const normal = observeCommandExecutionCompletionV1({ id: "item-4", type: "commandExecution", command: "pnpm test", status: "completed", exitCode: 0 }, "2026-09-24T01:02:03.000Z");
  expect(unknown.exitDisposition).toBe("NOT_PROVEN");
  expect(failed.exitDisposition).toBe("EXIT_NONZERO");
  expect(spacing.commandDigest).not.toBe(normal.commandDigest);
});

it("creates exact-bound deterministic batches that stay NOT_PROVEN as TEST evidence", () => {
  const first = observeCommandExecutionCompletionV1({ id: "item-b", type: "commandExecution", command: ["pnpm", "test"], status: "completed", exitCode: 0 }, "2026-09-24T01:02:03.000Z");
  const second = observeCommandExecutionCompletionV1({ id: "item-a", type: "commandExecution", command: ["pnpm", "run", "build"], status: "completed", exitCode: 0 }, "2026-09-24T01:02:04.000Z");
  const input = { goalVersionId: "goal-v1", repositoryBindingId: "binding-1", executionRunId: "run-1", writerLeaseId: "lease-1", writerEpoch: 2, writerFencingToken: 7, executionBindingDigest: "a".repeat(64), threadId: "thread-1", turnId: "turn-1", observations: [first, second], discardedCount: 1, truncated: false };
  const batch = createExecutionCommandObservationBatchV1(input);
  const reversed = createExecutionCommandObservationBatchV1({ ...input, observations: [second, first] });
  expect(batch.contentDigest).toBe(reversed.contentDigest);
  expect(batch.testEvidenceDisposition).toBe("NOT_PROVEN");
  expect(batch.observations.map(item => item.itemId)).toEqual(["item-a", "item-b"]);
  expect(parseExecutionCommandObservationBatchV1(JSON.parse(JSON.stringify(batch))).contentDigest).toBe(batch.contentDigest);
  expect(() => createExecutionCommandObservationBatchV1({ ...input, observations: [first, first] })).toThrow(/unique/);
  expect(() => parseExecutionCommandObservationBatchV1({ ...batch, testEvidenceDisposition: "PROVEN" })).toThrow(/invalid/);
});
});
