import {
  discussionConversationId,
  discussionConversationIdentity,
  discussionProviderForRoute,
  isDiscussionId,
  isVerifiedDiscussionRoute,
  type DiscussionProviderId,
} from "./discussionProtocol.js";

export const DISCUSSION_RECENT_TEMPLATES_KEY = "planloop.discussion.recent.v1";
const MAX_RECENT_TEMPLATES = 20;

export interface RecentDiscussionTemplate {
  id: string;
  providerId?: DiscussionProviderId;
  conversationIdentity?: string;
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
  if (keys.some(key => !["id", "providerId", "conversationIdentity", "route", "title", "tabHint", "updatedAt"].includes(key))) return false;
  const routeProvider = typeof value.route === "string" ? discussionProviderForRoute(value.route) : null;
  const routeIdentity = typeof value.route === "string" ? discussionConversationId(value.route) : null;
  return isDiscussionId(value.id)
    && isVerifiedDiscussionRoute(value.route)
    && routeProvider !== null && routeIdentity !== null
    && (value.providerId === undefined || value.providerId === routeProvider)
    && (value.conversationIdentity === undefined || value.conversationIdentity === discussionConversationIdentity(value.route))
    && (routeProvider !== "gemini" || (value.providerId === "gemini" && value.conversationIdentity === discussionConversationIdentity(value.route)))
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
  return raw.filter(isRecentDiscussionTemplate).map(template => ({
    ...template,
    providerId: template.providerId ?? discussionProviderForRoute(template.route) ?? undefined,
    conversationIdentity: template.conversationIdentity ?? discussionConversationIdentity(template.route),
  })).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_RECENT_TEMPLATES);
}

export async function rememberDiscussionTemplate(storage: DiscussionCatalogStorage, template: RecentDiscussionTemplate): Promise<void> {
  if (!isRecentDiscussionTemplate(template)) throw new Error("Invalid discussion template.");
  const previous = await listRecentDiscussionTemplates(storage);
  const routeProvider = discussionProviderForRoute(template.route);
  const routeIdentity = discussionConversationId(template.route);
  if (!routeProvider || !routeIdentity) throw new Error("Discussion template identity is not verified.");
  const next = [{ ...template, providerId: routeProvider, conversationIdentity: discussionConversationIdentity(template.route) }, ...previous.filter(item => item.id !== template.id)].slice(0, MAX_RECENT_TEMPLATES);
  await storage.set({ [DISCUSSION_RECENT_TEMPLATES_KEY]: next });
}

export async function removeDiscussionTemplate(storage: DiscussionCatalogStorage, id: string): Promise<void> {
  if (!isDiscussionId(id)) return;
  const previous = await listRecentDiscussionTemplates(storage);
  await storage.set({ [DISCUSSION_RECENT_TEMPLATES_KEY]: previous.filter(item => item.id !== id) });
}
