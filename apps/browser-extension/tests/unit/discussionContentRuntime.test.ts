import { describe, expect, it, vi } from "vitest";
import type { RuntimeMessage } from "../../src/shared/panelProtocol.js";
import type { DiscussionContentBridge } from "../../src/content/discussion/providerAdapter.js";
import { installDiscussionContentRuntime } from "../../src/content/discussion/runtime.js";

describe("shared discussion content runtime", () => {
  it("reserves relay identity before provider submit so racing duplicates cannot click twice", async () => {
    let messageListener: ((message: RuntimeMessage, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void) => boolean | void) | undefined;
    let resolveSubmit: ((accepted: boolean) => void) | undefined;
    const submitPromise = new Promise<boolean>(resolve => { resolveSubmit = resolve; });
    const probe = {
      providerId: "gemini" as const,
      conversationIdentity: "gemini:conversation_123456",
      route: "/app/conversation_123456",
      verifiedRoute: "conversation_123456",
      contentRuntimeId: "content-runtime-gemini",
    };
    const bridge = {
      providerId: "gemini" as const,
      probe: vi.fn(() => probe),
      reprobe: vi.fn(() => probe),
      snapshot: vi.fn(() => null),
      latestAssistant: vi.fn(async () => null),
      baseline: vi.fn(() => ({ lastUserMessageOrdinal: -1, lastAssistantMessageOrdinal: -1 })),
      submit: vi.fn(() => submitPromise),
      observeUserReceipt: vi.fn(async () => null),
      observeAssistantReceipt: vi.fn(async () => null),
    } satisfies DiscussionContentBridge;
    const runtime = {
      id: "extension-runtime-id",
      getURL: (path: string) => `chrome-extension://extension-runtime-id/${path}`,
      sendMessage: vi.fn(async () => ({ type: "DISCUSSION_OPERATION_RESULT", ok: true })),
      onMessage: {
        addListener: (listener: typeof messageListener) => { messageListener = listener; },
        removeListener: vi.fn(),
      },
    } as unknown as Pick<typeof chrome.runtime, "id" | "getURL" | "sendMessage" | "onMessage">;
    const dispose = installDiscussionContentRuntime(bridge, runtime);
    const message: RuntimeMessage = {
      type: "DISCUSSION_RELAY_SUBMIT",
      sessionId: "discussion-session-runtime",
      sessionGeneration: 1,
      operationId: "operation-runtime-1",
      relayId: "relay-runtime-0001",
      envelope: "[PlanLoop Relay: relay-runtime-0001]\nhello",
      finalPayloadHash: "a".repeat(64),
      sourceSide: "A",
      destinationSide: "B",
      destinationRoute: probe.route,
      destinationContentRuntimeId: probe.contentRuntimeId,
      baselineUserOrdinal: -1,
      sourceBindingGeneration: 0,
      destinationBindingGenerationAtSubmit: 0,
      responseDeadlineAt: Date.now() + 10_000,
    };
    const sender = {
      id: runtime.id,
      url: runtime.getURL("background.js"),
      tab: undefined,
    } as chrome.runtime.MessageSender;

    const firstResponse = new Promise<unknown>(resolve => {
      expect(messageListener?.(message, sender, resolve)).toBe(true);
    });
    let duplicateResponse: unknown;
    const duplicateHandledAsync = messageListener?.(message, sender, response => { duplicateResponse = response; });
    expect(duplicateHandledAsync).toBe(false);
    expect(duplicateResponse).toMatchObject({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", accepted: false, relayId: message.relayId });
    expect(bridge.submit).toHaveBeenCalledTimes(1);

    resolveSubmit?.(true);
    await expect(firstResponse).resolves.toMatchObject({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", accepted: true, relayId: message.relayId });
    expect(bridge.submit).toHaveBeenCalledTimes(1);
    dispose();
  });
});
