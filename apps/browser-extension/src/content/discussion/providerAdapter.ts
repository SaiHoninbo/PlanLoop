import type {
  CanonicalConversationSnapshot,
  DiscussionProviderId,
} from "../../shared/discussionProtocol.js";

export interface DiscussionContentProbe {
  providerId: DiscussionProviderId;
  conversationIdentity: string | null;
  tabId?: number;
  /** Provider-specific route/locator, used only for exact page lifecycle checks. */
  route: string;
  /** Kept for ChatGPT provisional-route compatibility; provider identity is authoritative. */
  verifiedRoute: string | null;
  contentRuntimeId: string;
  displayGeometry?: { availLeft: number; availTop: number; availWidth: number; availHeight: number };
  destinationReadiness?: {
    composerReady: boolean;
    composerEmpty: boolean;
    attachmentPresent: boolean;
    uploadInProgress: boolean;
    historicalEdit: boolean;
    assistantStreaming: boolean;
  };
}

export interface DiscussionAssistantSnapshot {
  messageId: string;
  ordinal: number;
  text: string;
  signature: string;
  streaming: boolean;
  tooLarge?: boolean;
  unsupportedContent?: boolean;
}

export interface DiscussionReceiptObservation {
  messageId: string;
  ordinal: number;
  markerPresent: boolean;
  payloadSignatureCompatible: boolean;
}

export interface DiscussionAssistantObservation {
  messageId: string;
  ordinal: number;
  streaming: boolean;
  quietWindowMs: number;
  interveningUserMessage: boolean;
  tooLarge?: boolean;
  unsupportedContent?: boolean;
}

export interface DiscussionMessageBaseline {
  lastUserMessageOrdinal: number;
  lastAssistantMessageOrdinal: number;
}

/** Provider-specific DOM work behind the one existing background Discussion runtime. */
export interface DiscussionContentBridge {
  readonly providerId: DiscussionProviderId;
  probe(): DiscussionContentProbe;
  reprobe(restricted?: boolean): DiscussionContentProbe;
  snapshot(): CanonicalConversationSnapshot | null;
  latestAssistant(sourceMessageId?: string): Promise<DiscussionAssistantSnapshot | null>;
  baseline(): DiscussionMessageBaseline;
  submit(envelope: string, expectedComposer?: HTMLElement, deadlineAt?: number): Promise<boolean>;
  observeUserReceipt(relayId: string, baselineOrdinal: number, finalPayloadHash?: string, inclusiveOrdinal?: boolean): Promise<DiscussionReceiptObservation | null>;
  observeAssistantReceipt(relayId: string, userOrdinal: number, startedAt?: number): Promise<DiscussionAssistantObservation | null>;
}
