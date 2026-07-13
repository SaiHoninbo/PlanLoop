import type { ConversationNode } from "./navigationTypes.js";
import type { PinnedAssistantMessage } from "./quickActions.js";

export interface ConversationSnapshot {
  tabId: number;
  conversationKey: string;
  supportedChatGptPage: boolean;
  snapshotRevision: number;
  nodes: ConversationNode[];
  pinned: PinnedAssistantMessage[];
}

export type SnapshotEvent =
  | { type: "FULL_SNAPSHOT"; snapshot: ConversationSnapshot }
  | { type: "ACTIVE_MESSAGE_CHANGED"; tabId?: number; snapshotRevision: number; nodeKey: string }
  | { type: "PIN_CHANGED"; tabId?: number; snapshotRevision: number; pinned: PinnedAssistantMessage[] };

export interface SnapshotState {
  snapshotRevision: number;
  snapshot?: ConversationSnapshot;
  activeNodeKey?: string;
  pinned: PinnedAssistantMessage[];
}

export interface SnapshotEventResult {
  state: SnapshotState;
  accepted: boolean;
  requestFullResync: boolean;
}

export function createEmptySnapshotState(): SnapshotState {
  return { snapshotRevision: 0, pinned: [] };
}

export function applySnapshotEvent(state: SnapshotState, event: SnapshotEvent): SnapshotEventResult {
  if (event.type === "FULL_SNAPSHOT") {
    if (state.snapshot && event.snapshot.tabId !== state.snapshot.tabId) {
      return { state, accepted: false, requestFullResync: false };
    }
    if (event.snapshot.snapshotRevision <= state.snapshotRevision) {
      return { state, accepted: false, requestFullResync: false };
    }
    return {
      state: {
        snapshotRevision: event.snapshot.snapshotRevision,
        snapshot: event.snapshot,
        activeNodeKey: state.activeNodeKey,
        pinned: event.snapshot.pinned,
      },
      accepted: true,
      requestFullResync: false,
    };
  }

  if (state.snapshot && typeof event.tabId === "number" && event.tabId !== state.snapshot.tabId) {
    return { state, accepted: false, requestFullResync: false };
  }

  if (event.snapshotRevision <= state.snapshotRevision) {
    return { state, accepted: false, requestFullResync: false };
  }
  if (event.snapshotRevision > state.snapshotRevision + 1) {
    return { state, accepted: false, requestFullResync: true };
  }
  if (event.type === "ACTIVE_MESSAGE_CHANGED") {
    return {
      state: { ...state, snapshotRevision: event.snapshotRevision, activeNodeKey: event.nodeKey },
      accepted: true,
      requestFullResync: false,
    };
  }
  return {
    state: { ...state, snapshotRevision: event.snapshotRevision, pinned: event.pinned },
    accepted: true,
    requestFullResync: false,
  };
}
