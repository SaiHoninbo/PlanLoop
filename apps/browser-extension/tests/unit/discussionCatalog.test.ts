import { describe, expect, it } from "vitest";
import {
  DISCUSSION_RECENT_TEMPLATES_KEY,
  listRecentDiscussionTemplates,
  rememberDiscussionTemplate,
  removeDiscussionTemplate,
  type DiscussionCatalogStorage,
  type RecentDiscussionTemplate,
} from "../../src/shared/discussionCatalog.js";

function storage(initial: unknown[] = []): DiscussionCatalogStorage & { value: unknown[] } {
  const state = { value: initial };
  return {
    get: async keys => ({ [keys[0] ?? DISCUSSION_RECENT_TEMPLATES_KEY]: state.value }),
    set: async values => { state.value = values[DISCUSSION_RECENT_TEMPLATES_KEY] as unknown[]; },
    ...state,
  };
}

const template: RecentDiscussionTemplate = { id: "template-0001", route: "/c/demo", title: "Demo", updatedAt: 10 };

describe("discussion catalog", () => {
  it("stores only validated recent templates and keeps newest first", async () => {
    const store = storage();
    await rememberDiscussionTemplate(store, template);
    await rememberDiscussionTemplate(store, { ...template, title: "Updated", updatedAt: 20 });
    expect(await listRecentDiscussionTemplates(store)).toEqual([{
      ...template,
      providerId: "chatgpt",
      conversationIdentity: "chatgpt:demo",
      title: "Updated",
      updatedAt: 20,
    }]);
  });

  it("never treats recent templates as an automatic active session", async () => {
    const store = storage([{ ...template, updatedAt: 1 }, { id: "bad", route: "/c/x", updatedAt: 2 }]);
    const templates = await listRecentDiscussionTemplates(store);
    expect(templates).toHaveLength(1);
    expect(templates[0]?.id).toBe(template.id);
  });

  it("removes a template without affecting others", async () => {
    const store = storage([template, { ...template, id: "template-0002", updatedAt: 9 }]);
    await removeDiscussionTemplate(store, template.id);
    expect((await listRecentDiscussionTemplates(store)).map(item => item.id)).toEqual(["template-0002"]);
  });

  it("stores provider and namespaced identity for Gemini without mixing ChatGPT routes", async () => {
    const store = storage();
    const geminiTemplate: RecentDiscussionTemplate = {
      id: "gemini-template-1",
      providerId: "gemini",
      conversationIdentity: "gemini:conversation_123",
      route: "/app/conversation_123",
      updatedAt: 30,
    };
    await rememberDiscussionTemplate(store, geminiTemplate);
    expect(await listRecentDiscussionTemplates(store)).toEqual([geminiTemplate]);
    expect(await listRecentDiscussionTemplates(storage([{ ...geminiTemplate, providerId: undefined, conversationIdentity: undefined }]))).toEqual([]);
  });
});
