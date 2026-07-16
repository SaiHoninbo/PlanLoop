export interface QuickActionEditorPatch {
  label: string;
  prompt: string;
  enabled: boolean;
}

export const QUICK_ACTION_LABEL_MAX_LENGTH = 32;
export const QUICK_ACTION_PROMPT_MAX_LENGTH = 4000;

export function normalizeQuickActionEditorPatch(input: Partial<QuickActionEditorPatch>): QuickActionEditorPatch | null {
  const label = typeof input.label === "string" ? input.label.trim().slice(0, QUICK_ACTION_LABEL_MAX_LENGTH) : "";
  const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, QUICK_ACTION_PROMPT_MAX_LENGTH) : "";
  if (!label || !prompt) return null;
  return {
    label,
    prompt,
    enabled: input.enabled === true,
  };
}

export const QUICK_ACTION_PROMPT_HELP = "這段文字會實際填入 ChatGPT 輸入框，不是僅供備註的說明。";
