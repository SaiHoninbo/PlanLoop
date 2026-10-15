import { expect } from "vitest";

export function expectMigrationPrefix(actual: readonly string[], expected: readonly string[]): void {
  expect(actual.slice(0, expected.length)).toEqual(expected);
}

export function expectMigrationSequence(actual: readonly string[], expected: readonly string[]): void {
  const start = actual.indexOf(expected[0] ?? "");
  expect(start).toBeGreaterThanOrEqual(0);
  expect(actual.slice(start, start + expected.length)).toEqual(expected);
}
