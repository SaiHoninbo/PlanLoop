import test from "node:test";
import assert from "node:assert/strict";
import { PolicyError } from "../src/policy.js";
import {
  assertSourceAvailable,
  sourceAuthorityFor,
  type SourceAuthorityEnvelope,
} from "../src/repositorySourceAuthority.js";

function context(serverMode: "readonly" | "controlled_readonly" = "readonly") {
  return {
    serverMode,
    repositoryAlias: serverMode === "controlled_readonly" ? "planloop" : undefined,
    authority: serverMode === "controlled_readonly" ? {
      activeGoalRef: "goal-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
    } : undefined,
  } as never;
}

test("filesystem compatibility resolves omitted scope to local-only", () => {
  const envelope = sourceAuthorityFor(context());
  assert.deepEqual(envelope, {
    requested_source: "UNSPECIFIED",
    resolved_source: "LOCAL_REPOSITORY",
    scope_origin: "LEGACY_COMPAT",
    resolution: "LEGACY_COMPAT_LOCAL_ONLY",
    authority_class: "LOCAL_FILESYSTEM_OBSERVATION",
    cloud_authoritative: false,
    goal_binding_proven: false,
    fallback_used: false,
    cross_source_substitution: false,
    requested_sources_satisfied: true,
    available_sources: ["LOCAL_REPOSITORY"],
  } satisfies SourceAuthorityEnvelope);
});

test("controlled omitted scope remains local but records bound authority", () => {
  const envelope = sourceAuthorityFor(context("controlled_readonly"));
  assert.equal(envelope.scope_origin, "CONTROLLED_BOUND_CONTEXT");
  assert.equal(envelope.authority_class, "CONTROLLED_BOUND_AUTHORITY");
  assert.equal(envelope.cloud_authoritative, true);
  assert.equal(envelope.goal_binding_proven, true);
});

test("remote-only is fail-closed and never substitutes local", () => {
  const envelope = sourceAuthorityFor(context(), { requestedScope: "REMOTE_ONLY" });
  assert.equal(envelope.resolved_source, "UNRESOLVED");
  assert.equal(envelope.resolution, "SOURCE_UNAVAILABLE");
  assert.equal(envelope.authority_class, "NONE");
  assert.equal(envelope.cross_source_substitution, false);
  assert.throws(() => assertSourceAvailable(envelope), (error: unknown) =>
    error instanceof PolicyError && error.code === "REMOTE_PROVIDER_UNAVAILABLE",
  );
});

test("local-and-remote reports partial local availability", () => {
  const envelope = sourceAuthorityFor(context(), { requestedScope: "LOCAL_AND_REMOTE" });
  assert.equal(envelope.resolved_source, "LOCAL_REPOSITORY");
  assert.equal(envelope.resolution, "PARTIAL");
  assert.equal(envelope.requested_sources_satisfied, false);
  assert.deepEqual(envelope.available_sources, ["LOCAL_REPOSITORY"]);
  assert.equal(envelope.fallback_used, false);
});

test("invalid source scope is rejected strictly", () => {
  assert.throws(() => sourceAuthorityFor(context(), { requestedScope: "local" }), (error: unknown) =>
    error instanceof PolicyError && error.code === "SOURCE_SCOPE_INVALID",
  );
});

test("legacy repository discovery is distinct from local source authority", () => {
  const envelope = sourceAuthorityFor(context(), { legacyDiscovery: true });
  assert.equal(envelope.scope_origin, "LEGACY_DISCOVERY_COMPAT");
  assert.equal(envelope.resolution, "LEGACY_DISCOVERY");
  assert.equal(envelope.authority_class, "REMOTE_OBSERVATION");
  assert.equal(envelope.cloud_authoritative, true);
});
