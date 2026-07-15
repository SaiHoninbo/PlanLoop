declare module "*?options" {
  export type QuickActionClickMode = "fill" | "send";
  export interface QuickAction { id: string; label: string; prompt: string; enabled: boolean; clickMode: QuickActionClickMode; }
  export interface QuickActionToolbarCollapse { reply: boolean; composer: boolean; }
  export interface PinnedAssistantMessage { conversationKey: string; messageId: string; }
  export const DEFAULT_QUICK_ACTIONS: readonly QuickAction[];
  export const DEFAULT_QUICK_ACTION_CLICK_MODE: QuickActionClickMode;
  export const DEFAULT_QUICK_ACTION_TOOLBAR_COLLAPSE: QuickActionToolbarCollapse;
  export function createQuickActionId(): string;
  export function normalizeQuickActions(input: unknown, fallback?: readonly QuickAction[], legacyClickMode?: QuickActionClickMode): QuickAction[];
  export function normalizeQuickActionClickMode(value: unknown): QuickActionClickMode;
  export function normalizeQuickActionToolbarCollapse(input: unknown): QuickActionToolbarCollapse;
  export function normalizePinnedAssistantMessages(input: unknown): PinnedAssistantMessage[];
}
