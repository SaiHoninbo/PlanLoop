import { describe, expect, it } from "vitest";
import {
  applySnapshotEvent,
  createEmptySnapshotState,
  type ConversationSnapshot,
} from "../../src/shared/snapshotProtocol.js";

const snapshot = (revision: number, contentRuntimeId = "runtime-a"): ConversationSnapshot => ({
  tabId: 7,
  conversationKey: "/c/demo",
  supportedChatGptPage: true,
  contentRuntimeId,
  snapshotRevision: revision,
  nodes: [],
  pinned: [],
});

describe("tab-scoped snapshot protocol", () => {
  it("drops stale events and accepts the next incremental revision", () => {
    let state = createEmptySnapshotState();
    state = applySnapshotEvent(state, { type: "FULL_SNAPSHOT", snapshot: snapshot(2) }).state;

    const stale = applySnapshotEvent(state, {
      type: "ACTIVE_MESSAGE_CHANGED",
      contentRuntimeId: "runtime-a",
      snapshotRevision: 2,
      nodeKey: "a1",
    });
    expect(stale.accepted).toBe(false);
    expect(stale.state.activeNodeKey).toBeUndefined();

    const next = applySnapshotEvent(state, {
      type: "ACTIVE_MESSAGE_CHANGED",
      contentRuntimeId: "runtime-a",
      snapshotRevision: 3,
      nodeKey: "a1",
    });
    expect(next.accepted).toBe(true);
    expect(next.state.activeNodeKey).toBe("a1");
    expect(next.requestFullResync).toBe(false);
  });

  it("requests a full resync when an incremental revision gap is detected", () => {
    let state = createEmptySnapshotState();
    state = applySnapshotEvent(state, { type: "FULL_SNAPSHOT", snapshot: snapshot(4) }).state;

    const result = applySnapshotEvent(state, {
      type: "ACTIVE_MESSAGE_CHANGED",
      contentRuntimeId: "runtime-a",
      snapshotRevision: 6,
      nodeKey: "a1",
    });

    expect(result.accepted).toBe(false);
    expect(result.requestFullResync).toBe(true);
    expect(result.state.snapshotRevision).toBe(4);
  });

  it("accepts a lower revision when a refreshed content runtime replaces the old one", () => {
    let state = applySnapshotEvent(
      createEmptySnapshotState(),
      { type: "FULL_SNAPSHOT", snapshot: snapshot(5, "runtime-a") },
    ).state;
    state = applySnapshotEvent(state, {
      type: "ACTIVE_MESSAGE_CHANGED",
      contentRuntimeId: "runtime-a",
      snapshotRevision: 6,
      nodeKey: "old-node",
    }).state;

    const refreshed = applySnapshotEvent(state, {
      type: "FULL_SNAPSHOT",
      snapshot: snapshot(1, "runtime-b"),
    });

    expect(refreshed.accepted).toBe(true);
    expect(refreshed.requestFullResync).toBe(false);
    expect(refreshed.state.contentRuntimeId).toBe("runtime-b");
    expect(refreshed.state.snapshotRevision).toBe(1);
    expect(refreshed.state.activeNodeKey).toBeUndefined();
  });

  it("rejects a lower revision from the same content runtime", () => {
    let state = applySnapshotEvent(
      createEmptySnapshotState(),
      { type: "FULL_SNAPSHOT", snapshot: snapshot(5, "runtime-a") },
    ).state;

    const stale = applySnapshotEvent(state, {
      type: "FULL_SNAPSHOT",
      snapshot: snapshot(4, "runtime-a"),
    });

    expect(stale.accepted).toBe(false);
    expect(stale.state.snapshotRevision).toBe(5);
    expect(stale.state.contentRuntimeId).toBe("runtime-a");
  });

  it("rejects snapshots and incremental events from another tab", () => {
    let state = createEmptySnapshotState();
    state = applySnapshotEvent(state, { type: "FULL_SNAPSHOT", snapshot: snapshot(1) }).state;

    const otherSnapshot = applySnapshotEvent(state, {
      type: "FULL_SNAPSHOT",
      snapshot: { ...snapshot(2), tabId: 8 },
    });
    expect(otherSnapshot.accepted).toBe(false);
    expect(otherSnapshot.state.snapshot?.tabId).toBe(7);

    const otherActive = applySnapshotEvent(state, {
      type: "ACTIVE_MESSAGE_CHANGED",
      contentRuntimeId: "runtime-a",
      tabId: 8,
      snapshotRevision: 2,
      nodeKey: "other",
    });
    expect(otherActive.accepted).toBe(false);
    expect(otherActive.state.activeNodeKey).toBeUndefined();
  });
});
