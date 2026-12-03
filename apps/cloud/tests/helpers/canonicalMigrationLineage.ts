import { expect } from "vitest";

export const LEGACY_CONTROL_SESSION_BINDING_MIGRATION = "0007_zz_legacy_control_session_binding";

/** Preserve the one published exception while rejecting gaps and other duplicates. */
export function expectCanonicalMigrationLineage(names: readonly string[]): void {
  expect(names.filter(name => name.startsWith("0007_"))).toEqual([
    "0007_membership_authority_fk_restrict",
    LEGACY_CONTROL_SESSION_BINDING_MIGRATION,
  ]);
  const versions = names.filter(name => name !== LEGACY_CONTROL_SESSION_BINDING_MIGRATION)
    .map(name => Number(name.slice(0, 4)));
  expect(versions).toEqual(Array.from({ length: versions.length }, (_, index) => index + 1));
}
