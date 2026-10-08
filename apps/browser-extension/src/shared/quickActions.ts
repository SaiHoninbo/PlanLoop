export type QuickActionClickMode = "fill" | "send";

export interface QuickAction {
  id: string;
  /** Complete action name shown in the tooltip and settings. */
  label: string;
  /** Short, explicit name shown in the toolbar. Older settings are migrated on read. */
  displayLabel?: string;
  prompt: string;
  enabled: boolean;
  clickMode: QuickActionClickMode;
}

export interface QuickActionToolbarCollapse {
  /** Legacy persisted value retained for compatibility; no runtime surface reads it. */
  reply: boolean;
  composer: boolean;
}

export interface PinnedAssistantMessage {
  conversationKey: string;
  messageId: string;
  preview?: string;
}

const MAX_QUICK_ACTIONS = 24;
const MAX_LABEL_LENGTH = 32;
export const QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH = 20;
const MAX_PROMPT_LENGTH = 4000;
export const MAX_PINNED_MESSAGES = 10;

const LEGACY_QUICK_ACTION_DISPLAY_LABEL_MIGRATIONS: readonly [RegExp, string][] = [
  [/^比對本地\s*repo/i, "比對 Repo"],
  [/^以上面討論[，,]?\s*細/, "開發下一步"],
  [/^簡易\s*客觀\s*收斂/, "客觀收斂"],
  [/^深度\s*收斂/, "深度收斂"],
  [/^這改動的效果是[?？]?$/, "改動效果"],
  [/^完成了[?？]?\s*下一步[?？]?$/, "下一步"],
];

function migratedQuickActionDisplayLabel(label: string): string {
  const normalized = label.normalize("NFKC").trim();
  return LEGACY_QUICK_ACTION_DISPLAY_LABEL_MIGRATIONS.find(([pattern]) => pattern.test(normalized))?.[1] ?? label;
}

export const DEFAULT_QUICK_ACTIONS: readonly QuickAction[] = [
  {
    id: "note",
    label: "記事",
    prompt: "請將上一則回答整理成結構清楚的筆記，包含標題、核心重點、重要結論與後續待辦。保留必要細節，刪除重複內容。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "continue",
    label: "繼續",
    prompt: "請從上一則回答最後尚未完成的步驟繼續處理，不要重複已經完成的內容。若上一則回答已完成，請提出最合理的下一步並直接執行。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "quality",
    label: "品質",
    prompt: "請檢查上一則回答的品質，依序評估正確性、完整性、依據充分性、邏輯一致性、風險與可執行性。列出發現的問題、嚴重程度及具體修改建議；不要直接重寫完整答案。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "summary",
    label: "總結",
    prompt: "請將上一則回答整理成清楚的條列摘要，包含核心重點、最終結論與後續待辦。避免重複與不必要的背景敘述。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "reflect",
    label: "反思",
    prompt: "請反思上一則回答，檢查其中的隱含假設、可能盲點、反例、遺漏、風險與可改進方向。請具體說明，不要只給抽象評語。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "retry",
    label: "重答",
    prompt: "請重新檢視上一則回答的推理、事實正確性、遺漏、風險與可執行性，直接輸出一版修正後、更完整且品質更好的答案。不要只評論原回答，也不要進行語言翻譯。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "translate-zh-tw",
    label: "翻中",
    prompt: "請將上一則回答完整翻譯成自然、準確的繁體中文，保留原意、專有名詞、程式碼、Markdown 結構與原有格式。只輸出翻譯結果。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "translate-en",
    label: "翻英",
    prompt: "請將上一則回答完整翻譯成自然、準確的英文，保留原意、專有名詞、程式碼、Markdown 結構與原有格式。只輸出翻譯結果。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "facebook",
    label: "臉書",
    prompt: "請將上一則回答改寫成適合 Facebook 發布的貼文，使用清楚易讀的段落、自然口吻與明確重點。保留核心事實，不要加入未經提供的資訊。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "shorter",
    label: "短點",
    prompt: "請保留上一則回答的核心資訊、結論與必要條件，刪除重複、枝節與過度說明，輸出更精簡的版本。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "longer",
    label: "長點",
    prompt: "請在不改變上一則回答核心結論的前提下，補充必要背景、推理過程、細節、例子、限制與風險，輸出更完整的版本。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "rewrite",
    label: "重寫",
    prompt: "請保留上一則回答的事實、原意與必要資訊，重新組織內容，使結構更清楚、語句更易讀、重點更明確。不要自行加入未經提供的事實。",
    enabled: true,
    clickMode: "fill",
  },
  {
    id: "markmap",
    label: "心智圖",
    prompt: "請將上一則回答整理成可直接貼入 Markmap 使用的 Markdown 心智圖。只輸出一個 fenced markdown code block，使用 #、##、### 建立清楚的階層與縮排，不要輸出 Mermaid，也不要在 code block 前後加入說明文字。",
    enabled: true,
    clickMode: "fill",
  },
] as const;

export const DEFAULT_QUICK_ACTION_CLICK_MODE: QuickActionClickMode = "fill";

export const DEFAULT_QUICK_ACTION_TOOLBAR_COLLAPSE: QuickActionToolbarCollapse = {
  reply: false,
  composer: false,
};

export function createQuickActionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `quick-action-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value.trim() : null;
}

export function normalizeQuickActions(
  input: unknown,
  fallback: readonly QuickAction[] = DEFAULT_QUICK_ACTIONS,
  legacyClickMode: QuickActionClickMode = DEFAULT_QUICK_ACTION_CLICK_MODE,
): QuickAction[] {
  if (!Array.isArray(input)) return fallback.map(action => ({ ...action }));

  const seen = new Set<string>();
  const normalized: QuickAction[] = [];
  for (const candidate of input) {
    if (!candidate || typeof candidate !== "object") continue;
    const record = candidate as Record<string, unknown>;
    const label = stringValue(record.label)?.slice(0, MAX_LABEL_LENGTH) ?? "";
    if (!label) continue;
    const displayLabel = stringValue(record.displayLabel)?.slice(0, QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH)
      || (Object.prototype.hasOwnProperty.call(record, "displayLabel")
        ? label
        : migratedQuickActionDisplayLabel(label).slice(0, QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH));
    const prompt = stringValue(record.prompt)?.slice(0, MAX_PROMPT_LENGTH) ?? "";
    const rawId = stringValue(record.id);
    if (rawId && seen.has(rawId)) continue;
    const id = rawId ?? createQuickActionId();
    if (seen.has(id)) continue;
    seen.add(id);
    normalized.push({
      id,
      label,
      displayLabel,
      prompt,
      enabled: prompt.length > 0 && record.enabled === true,
      clickMode: normalizeQuickActionClickMode(record.clickMode ?? legacyClickMode),
    });
    if (normalized.length >= MAX_QUICK_ACTIONS) break;
  }
  return normalized;
}

export function normalizeQuickActionClickMode(value: unknown): QuickActionClickMode {
  return value === "send" ? "send" : DEFAULT_QUICK_ACTION_CLICK_MODE;
}

/**
 * Formats the configured quick actions for a user-initiated clipboard copy.
 *
 * Keep the editor order and the prompt's own line breaks so the pasted
 * settings can be reviewed or shared without losing structure. Disabled
 * actions are intentionally included because this is an export of all
 * configured settings, not only the actions currently shown in a toolbar.
 */
export function formatQuickActionsForClipboard(actions: readonly QuickAction[]): string {
  return actions.map((action, index) => {
    const label = action.label.trim();
    const prompt = action.prompt.trim().replace(/\r\n?/g, "\n");
    const contentLines = prompt.length > 0
      ? ["   指令內容：", ...prompt.split("\n").map(line => `   ${line}`)]
      : ["   指令內容：（未填寫）"];
    return [
      `${index + 1}. 快捷鈕名稱：${label}`,
      ...contentLines,
    ].join("\n");
  }).join("\n\n");
}

export function normalizeQuickActionToolbarCollapse(input: unknown): QuickActionToolbarCollapse {
  if (!input || typeof input !== "object") return { ...DEFAULT_QUICK_ACTION_TOOLBAR_COLLAPSE };
  const record = input as Record<string, unknown>;
  return {
    reply: record.reply === true,
    composer: record.composer === true,
  };
}

export function normalizePinnedAssistantMessages(input: unknown): PinnedAssistantMessage[] {
  if (!Array.isArray(input)) return [];
  const normalizedByIdentity = new Map<string, PinnedAssistantMessage>();
  for (const candidate of input) {
    if (!candidate || typeof candidate !== "object") continue;
    const record = candidate as Record<string, unknown>;
    const conversationKey = stringValue(record.conversationKey);
    const messageId = stringValue(record.messageId);
    if (!conversationKey || !messageId) continue;
    const key = `${conversationKey}\u0000${messageId}`;
    const preview = stringValue(record.preview)?.replace(/\s+/g, " ").slice(0, 300);
    const normalized: PinnedAssistantMessage = {
      conversationKey,
      messageId,
      ...(preview ? { preview } : {}),
    };
    // Move duplicates to the end so the latest occurrence owns both its
    // preview and its position in the oldest-to-newest ordering.
    normalizedByIdentity.delete(key);
    normalizedByIdentity.set(key, normalized);
  }
  return [...normalizedByIdentity.values()].slice(-MAX_PINNED_MESSAGES);
}
