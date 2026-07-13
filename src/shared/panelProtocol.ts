import type { ConversationNode } from "./navigationTypes.js";
import type { PinnedAssistantMessage } from "./quickActions.js";

export interface PanelContext {
  tabId: number;
  conversationKey?: string;
  supportedChatGptPage: boolean;
}

export interface PanelSnapshot {
  tabId: number;
  conversationKey: string;
  supportedChatGptPage: boolean;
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

export type PanelPortMessage = { type: "PANEL_PORT_READY" } | RuntimeMessage;

export type RuntimeMessage =
  | { type: "PANEL_READY" }
  | { type: "PANEL_REQUEST_CONTEXT" }
  | { type: "PANEL_REQUEST_SNAPSHOT"; tabId?: number }
  | { type: "PANEL_REQUESTED_RESYNC"; tabId?: number }
  | { type: "CONTENT_READY"; snapshot: PanelSnapshot }
  | { type: "FULL_SNAPSHOT"; snapshot: PanelSnapshot }
  | { type: "ACTIVE_MESSAGE_CHANGED"; snapshotRevision: number; nodeKey: string; tabId?: number }
  | { type: "PIN_CHANGED"; pinned: PinnedAssistantMessage[]; tabId?: number }
  | { type: "SET_PIN"; request: PinRequest }
  | { type: "REMOVE_PIN"; request: PinRequest }
  | { type: "CLEAR_PINS" }
  | { type: "NAVIGATE_TO_NODE"; tabId?: number; nodeKey: string }
  | { type: "NAVIGATE_TO_MESSAGE"; messageId: string; requestId?: string }
  | { type: "NAVIGATE_TO_PIN"; request: PinRequest }
  | { type: "OPEN_SIDE_PANEL_REQUEST" }
  | { type: "PANEL_CONTEXT"; context: PanelContext }
  | { type: "PANEL_CONTEXT_CHANGED"; context: PanelContext }
  | { type: "PANEL_SNAPSHOT"; snapshot: PanelSnapshot }
  | { type: "PIN_RESULT"; pinned: PinnedAssistantMessage[] };
