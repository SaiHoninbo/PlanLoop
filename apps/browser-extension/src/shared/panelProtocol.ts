import type { ConversationNode } from "./navigationTypes.js";
import type { PinnedAssistantMessage } from "./quickActions.js";
import type { PerformanceProfile } from "./performanceProfiles.js";
import type {
  WorkflowHandoffDraft,
  WorkflowStatusCard,
  WorkflowStatusCardDraft,
  WorkflowStatusCardPatch,
} from "./workflowStatus.js";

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

export interface PerformanceSnapshot {
  tabId: number;
  conversationKey: string;
  profile: PerformanceProfile;
  messageCount: number;
  collapsedCount: number;
  observerCallbackCount: number;
  observerWorkTotalMs: number;
  lastReconcileMs: number;
  streaming: boolean;
  updatedAt: number;
  contentRuntimeId: string;
  snapshotRevision: number;
}

export interface PerformanceSnapshotPayload extends Omit<PerformanceSnapshot, "tabId"> {
  tabId?: never;
}

export interface PinRequest {
  role: "assistant" | "user";
  conversationKey: string;
  messageId: string;
  preview?: string;
}

export type ToggleSidePanelResponse =
  | { ok: true; open: boolean; generation?: number }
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

export type PinMutationResponse =
  | {
      ok: true;
      type: "PIN_RESULT";
      operation: "added" | "removed" | "cleared";
      pinned: PinnedAssistantMessage[];
      evictedCount: number;
    }
  | { ok: false; type: "PIN_RESULT"; code: string; message: string };

export type PanelPortMessage = { type: "PANEL_PORT_READY"; windowId?: number } | RuntimeMessage;
export type SelectedContextCaptureErrorCode =
  | "UNSUPPORTED_PAGE"
  | "EMPTY_SELECTION"
  | "SELECTION_TOO_LARGE"
  | "CAPTURE_UNAVAILABLE";

export type SelectedContextCaptureResponse =
  | { type: "SELECTED_CONTEXT_CAPTURE_RESULT"; ok: true; text: string }
  | {
      type: "SELECTED_CONTEXT_CAPTURE_RESULT";
      ok: false;
      code: SelectedContextCaptureErrorCode;
      message: string;
    };

export function isSelectedContextCaptureResponse(value: unknown): value is SelectedContextCaptureResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { type?: unknown; ok?: unknown; text?: unknown; code?: unknown; message?: unknown };
  if (candidate.type !== "SELECTED_CONTEXT_CAPTURE_RESULT" || typeof candidate.ok !== "boolean") return false;
  if (candidate.ok) return typeof candidate.text === "string";
  return typeof candidate.code === "string" && typeof candidate.message === "string";
}

export type WorkflowStatusMutationResponse =
  | { type: "WORKFLOW_STATUS_RESULT"; ok: true; cards: WorkflowStatusCard[] }
  | { type: "WORKFLOW_STATUS_RESULT"; ok: false; code: string; message: string };

export function isWorkflowStatusMutationResponse(value: unknown): value is WorkflowStatusMutationResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { type?: unknown; ok?: unknown; cards?: unknown; code?: unknown; message?: unknown };
  if (candidate.type !== "WORKFLOW_STATUS_RESULT" || typeof candidate.ok !== "boolean") return false;
  return candidate.ok
    ? Array.isArray(candidate.cards)
    : typeof candidate.code === "string" && typeof candidate.message === "string";
}

export type WorkflowStatusStateMessage = {
  type: "WORKFLOW_STATUS_STATE";
  cards: WorkflowStatusCard[];
  invalidCount: number;
};

export function isWorkflowStatusStateMessage(value: unknown): value is WorkflowStatusStateMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { type?: unknown; cards?: unknown; invalidCount?: unknown };
  return candidate.type === "WORKFLOW_STATUS_STATE" && Array.isArray(candidate.cards) && typeof candidate.invalidCount === "number";
}

export type RuntimeMessage =
  | { type: "CLIPBOARD_PERMISSION_STATE_REQUEST" }
  | { type: "CLIPBOARD_PERMISSION_STATE_RESULT"; granted: boolean }
  | {
      type: "CLIPBOARD_PERMISSION_REQUEST";
      activation: { eventTrusted: boolean; userActivationActive: boolean };
  }
  | { type: "CLIPBOARD_PERMISSION_RESULT"; granted: boolean; requiresFreshActivation: boolean }
  | {
      type: "CLIPBOARD_BRIDGE_REQUEST";
      requestId: string;
      activation: { eventTrusted: boolean; userActivationActive: boolean };
    }
  | { type: "CLIPBOARD_BRIDGE_REQUEST_RESULT"; requestId: string; accepted: boolean }
  | { type: "CLIPBOARD_BRIDGE_OFFSCREEN_READ"; requestId: string }
  | {
      type: "CLIPBOARD_BRIDGE_CHUNK";
      requestId: string;
      index: number;
      total: number;
      mimeType: "image/png" | "image/jpeg" | "image/webp";
      bytes: number[];
    }
  | {
      type: "CLIPBOARD_BRIDGE_RESULT";
      requestId: string;
      status: "OK" | "EMPTY" | "UNSUPPORTED" | "DENIED" | "FAILED";
      reason?: "FILE" | "IMAGE";
      text?: string;
      html?: string;
      image?: { mimeType: "image/png" | "image/jpeg" | "image/webp"; size: number; chunkCount: number };
    }
  | { type: "PANEL_READY"; windowId?: number }
  | { type: "PANEL_REQUEST_CONTEXT"; windowId?: number }
  | { type: "PANEL_REQUEST_SNAPSHOT"; tabId?: number; windowId?: number }
  | { type: "PANEL_REQUESTED_RESYNC"; tabId?: number; windowId?: number }
  | { type: "CONTENT_READY"; snapshot: PanelSnapshot }
  | { type: "FULL_SNAPSHOT"; snapshot: PanelSnapshot }
  | { type: "PERFORMANCE_SNAPSHOT"; snapshot: PerformanceSnapshot | PerformanceSnapshotPayload }
  | { type: "PANEL_REQUEST_PERFORMANCE"; tabId?: number; windowId?: number }
  | { type: "ACTIVE_MESSAGE_CHANGED"; contentRuntimeId: string; snapshotRevision: number; nodeKey: string; tabId?: number }
  | { type: "PIN_CHANGED"; pinned: PinnedAssistantMessage[]; tabId?: number }
  | { type: "SET_PIN"; request: PinRequest; windowId?: number }
  | { type: "REMOVE_PIN"; request: PinRequest; windowId?: number }
  | { type: "CLEAR_PINS"; windowId?: number }
  | { type: "NAVIGATE_TO_NODE"; tabId?: number; nodeKey: string; windowId?: number }
  | { type: "NAVIGATE_TO_MESSAGE"; messageId: string; requestId?: string }
  | { type: "NAVIGATE_TO_PIN"; request: PinRequest; windowId?: number }
  | { type: "TOGGLE_SIDE_PANEL_REQUEST" }
  | { type: "PANEL_PREPARE" }
  | { type: "CAPTURE_SELECTED_CONTEXT_REQUEST" }
  | { type: "CAPTURE_SELECTED_CONTEXT" }
  | { type: "WORKFLOW_STATUS_REQUEST_LIST" }
  | { type: "WORKFLOW_STATUS_CREATE"; draft: WorkflowStatusCardDraft }
  | { type: "WORKFLOW_STATUS_CREATE_FROM_HANDOFF"; draft: WorkflowHandoffDraft }
  | { type: "WORKFLOW_STATUS_UPDATE"; cardId: string; patch: WorkflowStatusCardPatch }
  | { type: "WORKFLOW_STATUS_DELETE"; cardId: string }
  | { type: "WORKFLOW_STATUS_CLEAR_ALL" }
  | WorkflowStatusStateMessage
  | { type: "OPEN_SIDE_PANEL_REQUEST" }
  | { type: "PANEL_VISIBILITY_CHANGED"; tabId: number; open: boolean; generation: number }
  | { type: "PANEL_CONTEXT"; context: PanelContext }
  | { type: "PANEL_CONTEXT_CHANGED"; context: PanelContext }
  | { type: "PANEL_SNAPSHOT"; snapshot: PanelSnapshot }
  | { type: "PERFORMANCE_SNAPSHOT_CLEARED"; tabId?: number }
  | { type: "PIN_RESULT"; pinned: PinnedAssistantMessage[] };
