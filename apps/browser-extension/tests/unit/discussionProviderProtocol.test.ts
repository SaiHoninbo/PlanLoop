import { describe, expect, it } from "vitest";
import {
  discussionConversationIdentity,
  discussionProviderForRoute,
  discussionProviderForUrl,
  discussionRouteMatchesUrl,
  isCanonicalConversationSnapshot,
  isDiscussionBinding,
  isDiscussionDestinationBaseline,
  isDiscussionRouteCandidate,
} from "../../src/shared/discussionProtocol.js";

describe("provider-neutral discussion identity", () => {
  it("namespaces local conversation identifiers by provider", () => {
    expect(discussionProviderForRoute("/c/shared_123")).toBe("chatgpt");
    expect(discussionProviderForRoute("/app/shared_123")).toBe("gemini");
    expect(discussionConversationIdentity("/c/shared_123")).toBe("chatgpt:shared_123");
    expect(discussionConversationIdentity("/app/shared_123")).toBe("gemini:shared_123");
  });

  it("matches route and exact supported origin together", () => {
    expect(discussionProviderForUrl("https://gemini.google.com/app/shared_123")).toBe("gemini");
    expect(discussionRouteMatchesUrl("/app/shared_123", "https://gemini.google.com/app/shared_123")).toBe(true);
    expect(discussionRouteMatchesUrl("/app/shared_123", "https://chatgpt.com/app/shared_123")).toBe(false);
    expect(discussionRouteMatchesUrl("/c/shared_123", "https://gemini.google.com/c/shared_123")).toBe(false);
  });

  it("requires explicit Gemini identity on candidates and bindings", () => {
    expect(isDiscussionRouteCandidate({ providerId: "gemini", conversationIdentity: "gemini:shared_123", route: "/app/shared_123" })).toBe(true);
    expect(isDiscussionRouteCandidate({ route: "/app/shared_123" })).toBe(false);
    expect(isDiscussionBinding({ tabId: 2, providerId: "gemini", conversationIdentity: "gemini:shared_123", route: "/app/shared_123", contentRuntimeId: "runtime-123456", bindingGeneration: 0 })).toBe(true);
    expect(isDiscussionBinding({ tabId: 2, route: "/app/shared_123", contentRuntimeId: "runtime-123456", bindingGeneration: 0 })).toBe(false);
    expect(isDiscussionBinding({ tabId: 2, providerId: "chatgpt", conversationIdentity: "gemini:shared_123", route: "/app/shared_123", contentRuntimeId: "runtime-123456", bindingGeneration: 0 })).toBe(false);
    expect(isDiscussionDestinationBaseline({ tabId: 2, providerId: "gemini", conversationIdentity: "gemini:shared_123", route: "/app/shared_123", runtimeId: "runtime-123456", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 0 })).toBe(true);
    expect(isDiscussionDestinationBaseline({ tabId: 2, route: "/app/shared_123", runtimeId: "runtime-123456", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 0 })).toBe(false);
  });

  it("bounds canonical transcripts and marks message identity quality", () => {
    const snapshot = {
      providerId: "gemini",
      conversationIdentity: "gemini:shared_123",
      capturedAt: 10,
      messages: [{
        id: "message-123456",
        role: "assistant",
        ordinal: 0,
        identityQuality: "stable",
        text: "A response",
        streaming: false,
        attachmentMetadata: [],
      }],
    };
    expect(isCanonicalConversationSnapshot(snapshot)).toBe(true);
    expect(isCanonicalConversationSnapshot({ ...snapshot, conversationIdentity: "chatgpt:shared_123" })).toBe(false);
    expect(isCanonicalConversationSnapshot({ ...snapshot, messages: Array.from({ length: 201 }, (_, ordinal) => ({ ...snapshot.messages[0], id: `message-${ordinal.toString().padStart(6, "0")}`, ordinal })) })).toBe(false);
  });
});
