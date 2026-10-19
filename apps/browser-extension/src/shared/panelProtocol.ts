import type { ConversationNode } from "./navigationTypes.js";
import type { PinnedAssistantMessage } from "./quickActions.js";
import type { DiscussionProviderId } from "./discussionProtocol.js";
import type { PerformanceProfile } from "./performanceProfiles.js";
import type {
  WorkflowHandoffDraft,
  WorkflowStatusCard,
  WorkflowStatusCardDraft,
  WorkflowStatusCardPatch,
} from "./workflowStatus.js";
import type { DiscussionRuntimeMessage } from "./discussionProtocol.js";
import type { QuickActionMutation } from "./quickActionMutations.js";

export interface PanelContext {
  tabId: number;
  providerId?: DiscussionProviderId;
  conversationIdentity?: string;
  conversationKey?: string;
  supportedChatGptPage: boolean;
  syncState?: "loading" | "ready";
  contentRuntimeId?: string;
  panelOpen?: boolean;
}

export interface PanelSnapshot {
  tabId: number;
  providerId?: DiscussionProviderId;
  conversationIdentity?: string;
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

export type ClipboardDiagnosticTransportPhase =
  | "acquisition_start"
  | "acquisition_complete"
  | "classification_complete"
  | "representation_materialization"
  | "read_result";

/** Content-free, bounded diagnostics emitted by the extension-owned offscreen document. */
export interface ClipboardDiagnosticTransportEvent {
  context: "OFFSCREEN";
  phase: ClipboardDiagnosticTransportPhase;
  at: number;
  durationMs?: number;
  mimeCategory?: "plain" | "rich" | "image" | "file" | "empty" | "unknown";
  byteSize?: number;
  chunkCount?: number;
  itemCount?: number;
  mimeTypes?: string[];
  mimeTypesPerItem?: string[][];
  selectedImageMime?: "image/png" | "image/jpeg" | "image/webp";
  unsupportedReason?: "FILE" | "IMAGE";
  getTypeAttempted?: boolean;
  representationMime?: string;
  blobType?: string;
  signatureValidationResult?: boolean;
  resultCode?: string;
}

const clipboardDiagnosticPhases = new Set<ClipboardDiagnosticTransportPhase>([
  "acquisition_start",
  "acquisition_complete",
  "classification_complete",
  "representation_materialization",
  "read_result",
]);
const clipboardDiagnosticMimePattern = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u;
const clipboardDiagnosticTokenPattern = /^[A-Z0-9:_-]{1,64}$/u;

function validDiagnosticString(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && pattern.test(value);
}

function validDiagnosticMimeList(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.length <= 32
    && value.every(item => validDiagnosticString(item, clipboardDiagnosticMimePattern));
}

function validDiagnosticMimeListPerItem(value: unknown): value is string[][] {
  return Array.isArray(value)
    && value.length <= 32
    && value.every(item => validDiagnosticMimeList(item));
}

/** Runtime validator used at the service-worker boundary; TypeScript types are not a trust boundary. */
export function isValidClipboardDiagnosticTransportEvent(value: unknown): value is ClipboardDiagnosticTransportEvent {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "context", "phase", "at", "durationMs", "mimeCategory", "byteSize", "chunkCount", "itemCount",
    "mimeTypes", "mimeTypesPerItem", "selectedImageMime", "unsupportedReason", "getTypeAttempted",
    "representationMime", "blobType", "signatureValidationResult", "resultCode",
  ]);
  if (Object.keys(candidate).some(key => !allowedKeys.has(key))) return false;
  if (candidate.context !== "OFFSCREEN" || !clipboardDiagnosticPhases.has(candidate.phase as ClipboardDiagnosticTransportPhase)) return false;
  if (typeof candidate.at !== "number" || !Number.isFinite(candidate.at) || candidate.at < 0) return false;
  for (const key of ["durationMs", "byteSize", "chunkCount", "itemCount"] as const) {
    if (candidate[key] !== undefined
      && (typeof candidate[key] !== "number" || !Number.isFinite(candidate[key]) || candidate[key] < 0 || candidate[key] > Number.MAX_SAFE_INTEGER)) return false;
  }
  if (candidate.mimeCategory !== undefined
    && !["plain", "rich", "image", "file", "empty", "unknown"].includes(candidate.mimeCategory as string)) return false;
  if (candidate.mimeTypes !== undefined && !validDiagnosticMimeList(candidate.mimeTypes)) return false;
  if (candidate.mimeTypesPerItem !== undefined && !validDiagnosticMimeListPerItem(candidate.mimeTypesPerItem)) return false;
  if (candidate.selectedImageMime !== undefined
    && !["image/png", "image/jpeg", "image/webp"].includes(candidate.selectedImageMime as string)) return false;
  if (candidate.unsupportedReason !== undefined && !["FILE", "IMAGE"].includes(candidate.unsupportedReason as string)) return false;
  for (const key of ["getTypeAttempted", "signatureValidationResult"] as const) {
    if (candidate[key] !== undefined && typeof candidate[key] !== "boolean") return false;
  }
  for (const key of ["representationMime", "blobType"] as const) {
    if (candidate[key] !== undefined && !validDiagnosticString(candidate[key], clipboardDiagnosticMimePattern)) return false;
  }
  if (candidate.resultCode !== undefined && !validDiagnosticString(candidate.resultCode, clipboardDiagnosticTokenPattern)) return false;
  return true;
}

export function isWorkflowStatusStateMessage(value: unknown): value is WorkflowStatusStateMessage {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { type?: unknown; cards?: unknown; invalidCount?: unknown };
  return candidate.type === "WORKFLOW_STATUS_STATE" && Array.isArray(candidate.cards) && typeof candidate.invalidCount === "number";
}

export type RuntimeMessage =
  | DiscussionRuntimeMessage
  | { type: "QUICK_ACTION_MUTATION"; mutation: QuickActionMutation }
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
  | { type: "CLIPBOARD_DIAGNOSTIC_EVENT"; requestId: string; event: ClipboardDiagnosticTransportEvent }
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
  | { type: "OPEN_SIDE_PANEL_REQUEST"; action?: "panel" | "two-window-discussion" | "recent-discussions" }
  | { type: "PANEL_ACTION"; action: "panel" | "two-window-discussion" | "recent-discussions" }
  | { type: "PANEL_VISIBILITY_CHANGED"; tabId: number; open: boolean; generation: number }
  | { type: "PANEL_CONTEXT"; context: PanelContext }
  | { type: "PANEL_CONTEXT_CHANGED"; context: PanelContext }
  | { type: "PANEL_SNAPSHOT"; snapshot: PanelSnapshot }
  | { type: "PERFORMANCE_SNAPSHOT_CLEARED"; tabId?: number }
  | { type: "PIN_RESULT"; pinned: PinnedAssistantMessage[] };
