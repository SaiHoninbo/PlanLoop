import { describe, expect, it } from "vitest";
import {
  applySnapshotEvent,
  createEmptySnapshotState,
  type ConversationSnapshot,
} from "../../src/shared/snapshotProtocol.js";

const snapshot = (revision: number): ConversationSnapshot => ({
  tabId: 7,
  conversationKey: "/c/demo",
  supportedChatGptPage: true,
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
      snapshotRevision: 2,
      nodeKey: "a1",
    });
    expect(stale.accepted).toBe(false);
    expect(stale.state.activeNodeKey).toBeUndefined();

    const next = applySnapshotEvent(state, {
      type: "ACTIVE_MESSAGE_CHANGED",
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
      snapshotRevision: 6,
      nodeKey: "a1",
    });

    expect(result.accepted).toBe(false);
    expect(result.requestFullResync).toBe(true);
    expect(result.state.snapshotRevision).toBe(4);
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
      tabId: 8,
      snapshotRevision: 2,
      nodeKey: "other",
    });
    expect(otherActive.accepted).toBe(false);
    expect(otherActive.state.activeNodeKey).toBeUndefined();
  });
});
