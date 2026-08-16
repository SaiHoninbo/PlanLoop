import { describe, expect, it } from "vitest";
import {
  VIDEO_UNDERSTANDING_CAPABILITY_SCOPE,
  parseVideoAuthoritySnapshot,
} from "../src/videoAuthorization.js";

const snapshot = () => ({
  snapshotVersion: 1,
  authorityId: "capability-1",
  organizationId: "org-1",
  workspaceId: "workspace-1",
  membershipId: "membership-1",
  deviceId: "device-1",
  sessionId: "session-1",
  repositoryId: "repo-1",
  goalRepoBindingId: "binding-1",
  goalId: "goal-1",
  goalVersionId: "goal-version-1",
  activeGoalRef: "goal-1",
  authorityRevision: 3,
  scope: [VIDEO_UNDERSTANDING_CAPABILITY_SCOPE],
  expiresAt: "2099-01-01T00:00:00.000Z",
});

describe("video authorization contract", () => {
  it("parses the exact video scope and authority binding", () => {
    expect(parseVideoAuthoritySnapshot(snapshot())).toEqual(snapshot());
  });

  it("rejects filesystem, multi-scope, unknown-field, and malformed authority drift", () => {
    expect(() => parseVideoAuthoritySnapshot({ ...snapshot(), scope: ["readonly_filesystem"] })).toThrow();
    expect(() => parseVideoAuthoritySnapshot({ ...snapshot(), scope: [VIDEO_UNDERSTANDING_CAPABILITY_SCOPE, "other"] })).toThrow();
    expect(() => parseVideoAuthoritySnapshot({ ...snapshot(), token: "must-not-cross-boundary" })).toThrow();
    expect(() => parseVideoAuthoritySnapshot({ ...snapshot(), authorityRevision: 0 })).toThrow();
    expect(() => parseVideoAuthoritySnapshot({ ...snapshot(), expiresAt: "not-a-date" })).toThrow();
  });
});
