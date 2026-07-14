import type { ConversationNode } from "./navigationTypes.js";
import type { PinnedAssistantMessage } from "./quickActions.js";

export interface PanelContext {
  tabId: number;
  conversationKey?: string;
  supportedChatGptPage: boolean;
  syncState?: "loading" | "ready";
  contentRuntimeId?: string;
  panelOpen?: boolean;
}

export interface PanelSnapshot {
  tabId: number;
  conversationKey: string;
  supportedChatGptPage: boolean;
  contentRuntimeId: string;
  snapshotRevision: number;
  nodes: ConversationNode[];
  pinned: PinnedAssistantMessage[];
}

export interface PinRequest {
  role: "assistant" | "user";
  conversationKey: string;
  messageId: string;
  preview?: string;
}

export type ToggleSidePanelResponse =
  | { ok: true; open: boolean }
  | {
      ok: false;
      code:
        | "TAB_UNAVAILABLE"
        | "UNSUPPORTED_PAGE"
        | "PANEL_NOT_ENABLED"
        | "OPEN_REJECTED"
        | "CLOSE_REJECTED"
        | "TOGGLE_IN_FLIGHT";
      message: string;
    };

export type PanelDestination = "overview" | "quick_actions" | "performance";

export type OpenPanelDestinationResponse =
  | { ok: true; requestId: string; open: true }
  | {
      ok: false;
      requestId: string;
      code: "TAB_UNAVAILABLE" | "UNSUPPORTED_PAGE" | "PANEL_NOT_ENABLED" | "OPEN_REJECTED";
      message: string;
    };

export type PinMutationResponse =
  | {
      ok: true;
      type: "PIN_RESULT";
      operation: "added" | "removed" | "cleared";
      pinned: PinnedAssistantMessage[];
      evictedCount: number;
    }
  | { ok: false; type: "PIN_RESULT"; code: string; message: string };

export type PanelPortMessage = { type: "PANEL_PORT_READY" } | RuntimeMessage;

export type RuntimeMessage =
  | { type: "PANEL_READY" }
  | { type: "PANEL_REQUEST_CONTEXT" }
  | { type: "PANEL_REQUEST_SNAPSHOT"; tabId?: number }
  | { type: "PANEL_REQUESTED_RESYNC"; tabId?: number }
  | { type: "CONTENT_READY"; snapshot: PanelSnapshot }
  | { type: "FULL_SNAPSHOT"; snapshot: PanelSnapshot }
  | { type: "ACTIVE_MESSAGE_CHANGED"; contentRuntimeId: string; snapshotRevision: number; nodeKey: string; tabId?: number }
  | { type: "PIN_CHANGED"; pinned: PinnedAssistantMessage[]; tabId?: number }
  | { type: "SET_PIN"; request: PinRequest }
  | { type: "REMOVE_PIN"; request: PinRequest }
  | { type: "CLEAR_PINS" }
  | { type: "NAVIGATE_TO_NODE"; tabId?: number; nodeKey: string }
  | { type: "NAVIGATE_TO_MESSAGE"; messageId: string; requestId?: string }
  | { type: "NAVIGATE_TO_PIN"; request: PinRequest }
  | { type: "TOGGLE_SIDE_PANEL_REQUEST" }
  | { type: "OPEN_SIDE_PANEL_REQUEST"; requestId: string; destination: PanelDestination }
  | { type: "PANEL_DESTINATION_REQUEST"; requestId: string; tabId: number; destination: PanelDestination }
  | { type: "PANEL_DESTINATION_ACK"; requestId: string; tabId: number; destination: PanelDestination; applied: true }
  | { type: "PANEL_VISIBILITY_CHANGED"; tabId: number; open: boolean }
  | { type: "PANEL_CONTEXT"; context: PanelContext }
  | { type: "PANEL_CONTEXT_CHANGED"; context: PanelContext }
  | { type: "PANEL_SNAPSHOT"; snapshot: PanelSnapshot }
  | { type: "PIN_RESULT"; pinned: PinnedAssistantMessage[] };
