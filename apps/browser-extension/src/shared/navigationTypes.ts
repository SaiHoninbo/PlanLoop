export interface ConversationNode {
  nodeKey: string;
  messageId?: string;
  role: "user" | "assistant";
  preview: string;
  ordinal: number;
  identityQuality: "stable" | "ephemeral";
  canScroll: boolean;
  canPin: boolean;
  canNavigateAcrossConversation: boolean;
}
