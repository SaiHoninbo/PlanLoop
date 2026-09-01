import { isDiscussionId, isVerifiedDiscussionRoute } from "./discussionProtocol.js";

export const DISCUSSION_RECENT_TEMPLATES_KEY = "planloop.discussion.recent.v1";
const MAX_RECENT_TEMPLATES = 20;

export interface RecentDiscussionTemplate {
  id: string;
  route: string;
  title?: string;
  tabHint?: number;
  updatedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isRecentDiscussionTemplate(value: unknown): value is RecentDiscussionTemplate {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.some(key => !["id", "route", "title", "tabHint", "updatedAt"].includes(key))) return false;
  return isDiscussionId(value.id)
    && isVerifiedDiscussionRoute(value.route)
    && (value.title === undefined || (typeof value.title === "string" && value.title.length <= 160))
    && (value.tabHint === undefined || (typeof value.tabHint === "number" && Number.isSafeInteger(value.tabHint) && value.tabHint >= 0))
    && typeof value.updatedAt === "number" && Number.isSafeInteger(value.updatedAt) && value.updatedAt >= 0;
}

export interface DiscussionCatalogStorage {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
}

export async function listRecentDiscussionTemplates(storage: DiscussionCatalogStorage): Promise<RecentDiscussionTemplate[]> {
  const values = await storage.get([DISCUSSION_RECENT_TEMPLATES_KEY]);
  const raw = values[DISCUSSION_RECENT_TEMPLATES_KEY];
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecentDiscussionTemplate).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_RECENT_TEMPLATES);
}

export async function rememberDiscussionTemplate(storage: DiscussionCatalogStorage, template: RecentDiscussionTemplate): Promise<void> {
  if (!isRecentDiscussionTemplate(template)) throw new Error("Invalid discussion template.");
  const previous = await listRecentDiscussionTemplates(storage);
  const next = [template, ...previous.filter(item => item.id !== template.id)].slice(0, MAX_RECENT_TEMPLATES);
  await storage.set({ [DISCUSSION_RECENT_TEMPLATES_KEY]: next });
}

export async function removeDiscussionTemplate(storage: DiscussionCatalogStorage, id: string): Promise<void> {
  if (!isDiscussionId(id)) return;
  const previous = await listRecentDiscussionTemplates(storage);
  await storage.set({ [DISCUSSION_RECENT_TEMPLATES_KEY]: previous.filter(item => item.id !== id) });
}

