import { describe, expect, it } from "vitest";
import {
  buildRelayEnvelope,
  isDiscussionRuntimeMessage,
  isDiscussionState,
  parseRelayMarker,
  type DiscussionBinding,
  type DiscussionState,
} from "../../src/shared/discussionProtocol.js";
import {
  canStartDiscussion,
  createIdleDiscussionState,
  isSameConversation,
  newDiscussionSession,
  transitionDiscussionState,
} from "../../src/shared/discussionStateMachine.js";

const A: DiscussionBinding = { tabId: 1, route: "/c/alpha", contentRuntimeId: "runtime-a-123", bindingGeneration: 0 };
const B: DiscussionBinding = { tabId: 2, route: "/c/beta", contentRuntimeId: "runtime-b-123", bindingGeneration: 0 };
const SNAPSHOT = { originalA: { windowId: 10 }, originalB: { windowId: 11 }, originalBTabId: 2, bWasOpen: true, capturedAt: 1 };

function readyState(): DiscussionState {
  let state = newDiscussionSession(createIdleDiscussionState("discussion-root-1"), "discussion-session-1", 2);
  state = transitionDiscussionState(state, { type: "SELECT_B", binding: B, operationId: "op-select-1" }).state;
  state.a = A;
  state = transitionDiscussionState(state, { type: "LAYOUT_STARTED", operationId: "op-layout-1" }).state;
  state = transitionDiscussionState(state, { type: "LAYOUT_COMPLETED", operationId: "op-layout-1", snapshot: SNAPSHOT }).state;
  state = transitionDiscussionState(state, { type: "REPROBE_COMPLETED", operationId: "op-probe-1", binding: A }).state;
  state = transitionDiscussionState(state, { type: "REPROBE_COMPLETED", operationId: "op-probe-1", binding: B }).state;
  return transitionDiscussionState(state, { type: "FINAL_FREEZE", operationId: "op-probe-1", a: A, b: B }).state;
}

describe("discussion state machine", () => {
  it("rejects unknown protocol fields and bounds relay envelopes", () => {
    const valid = { type: "DISCUSSION_NEW_SESSION", maxRounds: 6 };
    expect(isDiscussionRuntimeMessage(valid)).toBe(true);
    expect(isDiscussionRuntimeMessage({ ...valid, extra: true })).toBe(false);
    expect(isDiscussionRuntimeMessage({ type: "DISCUSSION_SELECT_B_ROUTE", sessionId: "discussion-session-1", sessionGeneration: 1, operationId: "op-select-b-route", route: "/c/beta", catalogId: "catalog-entry-1", tabHint: 42 })).toBe(true);
    expect(isDiscussionRuntimeMessage({ type: "DISCUSSION_SELECT_B_ROUTE", sessionId: "discussion-session-1", sessionGeneration: 1, operationId: "op-select-b-route", route: "/c/beta", extra: true })).toBe(false);
    expect(parseRelayMarker("[PlanLoop Relay: short]\nbody")).toBeNull();
    expect(() => buildRelayEnvelope("relay-protocol-1", "x".repeat(40_000))).toThrow("PAUSED_RESPONSE_TOO_LARGE");
  });

  it("uses separate session and binding generations for a legal promotion", () => {
    const frozen = readyState();
    const ready = { ...frozen, b: { ...frozen.b!, route: "/" } };
    const started = transitionDiscussionState(ready, {
      type: "START", operationId: "op-start-1", sourceMessageId: "message-source-1",
      sourceSignature: "a".repeat(64), destinationBaseline: {
        tabId: 2, route: "/", runtimeId: "runtime-b-123", lastUserMessageOrdinal: 2, lastAssistantMessageOrdinal: 3,
      }, responseDeadlineAt: Date.now() + 300_000,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const intent = transitionDiscussionState(started.state, {
      type: "SUBMIT_INTENT", operationId: "op-start-1", relayId: "relay-0001", direction: "A_TO_B", sourceBindingGeneration: 0,
      destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "b".repeat(64), responseDeadlineAt: Date.now() + 300_000,
    });
    expect(intent.state.phase).toBe("WAITING_RESPONSE");
    const ack = transitionDiscussionState(intent.state, { type: "SUBMIT_ACK", operationId: "op-start-1", relayId: "relay-0001", destinationBindingGeneration: 0 });
    const promotion = transitionDiscussionState({ ...ack.state, promotionRouteTransitionCount: 1, promotionCandidateRoute: "/c/promoted" }, { type: "PROMOTION_REPROBE_STARTED", operationId: "op-promote-1", relayId: "relay-0001" });
    expect(promotion.state.phase).toBe("PROMOTION_REPROBE_PENDING");
    const promoted = transitionDiscussionState(promotion.state, {
      type: "PROMOTION_REPROBE_COMPLETED", operationId: "op-promote-1", relayId: "relay-0001",
      binding: { ...B, route: "/c/promoted" }, exactReceipt: true,
    });
    expect(promoted.ok).toBe(true);
    if (!promoted.ok) return;
    expect(promoted.state.sessionGeneration).toBe(1);
    expect(promoted.state.b?.bindingGeneration).toBe(1);
    expect(promoted.state.phase).toBe("WAITING_RESPONSE");
    expect(promoted.state.destinationBaseline?.route).toBe("/c/promoted");
    expect(isDiscussionState(promoted.state)).toBe(true);

    const conflictingPromotion = transitionDiscussionState(
      { ...promotion.state, promotionCandidateRoute: A.route },
      {
        type: "PROMOTION_REPROBE_COMPLETED", operationId: "op-promote-1", relayId: "relay-0001",
        binding: { ...A, tabId: B.tabId, bindingGeneration: 0 }, exactReceipt: true,
      },
    );
    expect(conflictingPromotion.ok).toBe(false);
    expect(conflictingPromotion.code).toBe("BINDING_CONFLICT");
    expect(conflictingPromotion.state.phase).toBe("PAUSED");
  });

  it("keeps the START pre-submit crash window as a valid recoverable state", () => {
    const ready = readyState();
    const started = transitionDiscussionState(ready, {
      type: "START", operationId: "op-start-pre-submit", sourceMessageId: "message-source-pre-submit",
      sourceSignature: "c".repeat(64), destinationBaseline: {
        tabId: B.tabId, route: B.route, runtimeId: B.contentRuntimeId,
        lastUserMessageOrdinal: 3, lastAssistantMessageOrdinal: 4, destinationSide: "B",
      }, responseDeadlineAt: Date.now() + 300_000,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.state.phase).toBe("RUNNING");
    expect(started.state.relayId).toBeUndefined();
    expect(started.state.relayDirection).toBeUndefined();
    expect(started.state.submitCommit).toBeUndefined();
    expect(isDiscussionState(started.state)).toBe(true);
  });

  it("allows an expired pre-submit START window to pause with a timeout reason", () => {
    const ready = readyState();
    const started = transitionDiscussionState(ready, {
      type: "START", operationId: "op-start-expired", sourceMessageId: "message-source-expired",
      sourceSignature: "d".repeat(64), destinationBaseline: {
        tabId: B.tabId, route: B.route, runtimeId: B.contentRuntimeId,
        lastUserMessageOrdinal: 3, lastAssistantMessageOrdinal: 4, destinationSide: "B",
      }, responseDeadlineAt: Date.now() + 300_000,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const expired = { ...started.state, responseDeadlineAt: Date.now() - 1 };
    expect(isDiscussionState(expired)).toBe(true);
    const timedOut = transitionDiscussionState(expired, {
      type: "PAUSE", operationId: "op-start-expired", reason: "PAUSED_RESPONSE_TIMEOUT",
    });
    expect(timedOut.ok).toBe(true);
    if (!timedOut.ok) return;
    expect(timedOut.state.phase).toBe("PAUSED");
    expect(timedOut.state.pauseReason).toBe("PAUSED_RESPONSE_TIMEOUT");
    expect(isDiscussionState(timedOut.state)).toBe(true);
  });

  it("rejects same tab and same conversation bindings", () => {
    const session = newDiscussionSession(createIdleDiscussionState("discussion-root-2"), "discussion-session-2");
    const sameTab = transitionDiscussionState(session, { type: "SELECT_B", binding: { ...B, tabId: A.tabId }, operationId: "op-select-2" });
    expect(sameTab.ok).toBe(true);
    const state = { ...sameTab.state, a: A, phase: "PROVISIONAL_BINDING" as const };
    const sameConversation = transitionDiscussionState(state, { type: "SELECT_B", binding: { ...B, route: A.route }, operationId: "op-select-3" });
    expect(sameConversation.ok).toBe(false);
    expect(isSameConversation(A, { ...B, route: A.route })).toBe(true);
  });

  it("runs one ChatGPT to Gemini to ChatGPT receipt cycle with provider-scoped identity", () => {
    const chatGpt: DiscussionBinding = {
      tabId: 31,
      providerId: "chatgpt",
      conversationIdentity: "chatgpt:shared_123",
      route: "/c/shared_123",
      contentRuntimeId: "runtime-chatgpt-31",
      bindingGeneration: 0,
    };
    const gemini: DiscussionBinding = {
      tabId: 32,
      providerId: "gemini",
      conversationIdentity: "gemini:shared_123",
      route: "/app/shared_123",
      contentRuntimeId: "runtime-gemini-32",
      bindingGeneration: 0,
    };
    expect(isSameConversation(chatGpt, gemini)).toBe(false);

    let state = newDiscussionSession(createIdleDiscussionState("discussion-cross-provider-root"), "discussion-cross-provider-session", 2);
    state = transitionDiscussionState(state, { type: "SELECT_A", binding: chatGpt, operationId: "op-cross-select-a" }).state;
    state = transitionDiscussionState(state, { type: "SELECT_B", binding: gemini, operationId: "op-cross-select-b" }).state;
    state = transitionDiscussionState(state, { type: "LAYOUT_STARTED", operationId: "op-cross-layout" }).state;
    state = transitionDiscussionState(state, { type: "LAYOUT_COMPLETED", operationId: "op-cross-layout", snapshot: { ...SNAPSHOT, originalBTabId: gemini.tabId } }).state;
    state = transitionDiscussionState(state, { type: "REPROBE_COMPLETED", operationId: "op-cross-reprobe", binding: chatGpt }).state;
    state = transitionDiscussionState(state, { type: "REPROBE_COMPLETED", operationId: "op-cross-reprobe", binding: gemini }).state;
    state = transitionDiscussionState(state, { type: "FINAL_FREEZE", operationId: "op-cross-reprobe", a: chatGpt, b: gemini }).state;

    let result = transitionDiscussionState(state, {
      type: "START", operationId: "op-cross-round-one", sourceMessageId: "message-chatgpt-source",
      sourceSignature: "a".repeat(64), responseDeadlineAt: Date.now() + 300_000,
      destinationBaseline: {
        tabId: gemini.tabId, providerId: "gemini", conversationIdentity: "gemini:shared_123", route: gemini.route,
        runtimeId: gemini.contentRuntimeId, destinationSide: "B", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 0,
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const firstRelayIntent = transitionDiscussionState(result.state, {
      type: "SUBMIT_INTENT", operationId: "op-cross-round-one", relayId: "relay-cross-round-one",
      direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0,
      finalPayloadHash: "b".repeat(64), responseDeadlineAt: Date.now() + 300_000,
    });
    expect(firstRelayIntent.ok).toBe(true);
    if (!firstRelayIntent.ok) return;
    state = firstRelayIntent.state;
    const wakeRetry = transitionDiscussionState(state, {
      type: "SUBMIT_INTENT", operationId: "op-cross-round-one", relayId: "relay-cross-round-one-after-wake",
      direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0,
      finalPayloadHash: "b".repeat(64), responseDeadlineAt: state.responseDeadlineAt ?? Date.now() + 300_000,
    });
    expect(wakeRetry.ok).toBe(false);
    expect(wakeRetry.state).toEqual(state);
    state = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-cross-round-one", relayId: "relay-cross-round-one", destinationBindingGeneration: 0 }).state;
    state = transitionDiscussionState(state, {
      type: "USER_RECEIPT", operationId: "op-cross-round-one", relayId: "relay-cross-round-one", destinationSide: "B",
      route: gemini.route, contentRuntimeId: gemini.contentRuntimeId, bindingGeneration: 0,
      messageId: "message-gemini-user-1", ordinal: 1, markerPresent: true, payloadSignatureCompatible: true,
    }).state;
    result = transitionDiscussionState(state, {
      type: "ASSISTANT_RECEIPT", operationId: "op-cross-round-one", relayId: "relay-cross-round-one", destinationSide: "B",
      route: gemini.route, contentRuntimeId: gemini.contentRuntimeId, bindingGeneration: 0,
      messageId: "message-gemini-assistant-1", ordinal: 2, streaming: false, quietWindowMs: 600, interveningUserMessage: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    state = transitionDiscussionState(result.state, { type: "NEXT_ROUND", operationId: "op-cross-round-two" }).state;
    state.destinationBaseline = {
      tabId: chatGpt.tabId, providerId: "chatgpt", conversationIdentity: "chatgpt:shared_123", route: chatGpt.route,
      runtimeId: chatGpt.contentRuntimeId, destinationSide: "A", lastUserMessageOrdinal: 2, lastAssistantMessageOrdinal: 2,
    };
    state.relayDirection = "B_TO_A";
    state.nextRoundPending = false;
    state = transitionDiscussionState(state, {
      type: "SUBMIT_INTENT", operationId: "op-cross-round-two", relayId: "relay-cross-round-two",
      direction: "B_TO_A", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0,
      finalPayloadHash: "c".repeat(64), responseDeadlineAt: Date.now() + 300_000,
    }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-cross-round-two", relayId: "relay-cross-round-two", destinationBindingGeneration: 0 }).state;
    state = transitionDiscussionState(state, {
      type: "USER_RECEIPT", operationId: "op-cross-round-two", relayId: "relay-cross-round-two", destinationSide: "A",
      route: chatGpt.route, contentRuntimeId: chatGpt.contentRuntimeId, bindingGeneration: 0,
      messageId: "message-chatgpt-user-1", ordinal: 3, markerPresent: true, payloadSignatureCompatible: true,
    }).state;
    const completed = transitionDiscussionState(state, {
      type: "ASSISTANT_RECEIPT", operationId: "op-cross-round-two", relayId: "relay-cross-round-two", destinationSide: "A",
      route: chatGpt.route, contentRuntimeId: chatGpt.contentRuntimeId, bindingGeneration: 0,
      messageId: "message-chatgpt-assistant-2", ordinal: 4, streaming: false, quietWindowMs: 600, interveningUserMessage: false,
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;
    expect(completed.state.phase).toBe("RUNNING");
    expect(completed.state.round).toBe(1);
    expect(completed.state.assistantReceipt?.destinationSide).toBe("A");
  });

  it("admits a verified catalog route without fabricating a tab/runtime binding", () => {
    let state = newDiscussionSession(createIdleDiscussionState("discussion-root-route"), "discussion-session-route");
    state = transitionDiscussionState(state, { type: "SELECT_A", binding: A, operationId: "op-select-a-route" }).state;
    const selected = transitionDiscussionState(state, {
      type: "SELECT_B_ROUTE", candidate: { route: "/c/catalog-beta", catalogId: "catalog-entry-1" }, operationId: "op-select-b-route",
    });
    expect(selected.ok).toBe(true);
    expect(selected.state.b).toBeUndefined();
    expect(selected.state.bRouteCandidate).toEqual({ route: "/c/catalog-beta", catalogId: "catalog-entry-1" });
    expect(selected.state.phase).toBe("PROVISIONAL_BINDING");
    expect(isDiscussionState(selected.state)).toBe(true);

    const layout = transitionDiscussionState(selected.state, { type: "LAYOUT_STARTED", operationId: "op-layout-route" });
    expect(layout.ok).toBe(true);
    expect(layout.state.b).toBeUndefined();
    expect(isDiscussionState(layout.state)).toBe(true);

    const assigned = transitionDiscussionState(layout.state, {
      type: "ASSIGN_B_BINDING", operationId: "op-layout-route",
      binding: { tabId: 22, route: "/c/catalog-beta", contentRuntimeId: "runtime-created-1", bindingGeneration: 0 },
    });
    expect(assigned.ok).toBe(true);
    expect(assigned.state.b?.tabId).toBe(22);
    expect(assigned.state.bRouteCandidate).toBeUndefined();
  });

  it("rejects a catalog route that aliases A", () => {
    let state = newDiscussionSession(createIdleDiscussionState("discussion-root-route-2"), "discussion-session-route-2");
    state = transitionDiscussionState(state, { type: "SELECT_A", binding: A, operationId: "op-select-a-route-2" }).state;
    const selected = transitionDiscussionState(state, {
      type: "SELECT_B_ROUTE", candidate: { route: A.route }, operationId: "op-select-b-route-2",
    });
    expect(selected.ok).toBe(false);
    expect(selected.code).toBe("BINDING_CONFLICT");
  });

  it("binds a reprobe operation to both current binding generations", () => {
    const ready = readyState();
    const started = transitionDiscussionState(ready, {
      type: "REPROBE_STARTED", operationId: "op-reprobe-gens", aBindingGeneration: 0, bBindingGeneration: 0,
    });
    expect(started.ok).toBe(false);
    expect(started.code).toBe("INVALID_PHASE");
    const reprobeReady = { ...ready, phase: "REPROBE" as const, activeOperationId: undefined };
    const valid = transitionDiscussionState(reprobeReady, {
      type: "REPROBE_STARTED", operationId: "op-reprobe-gens", aBindingGeneration: 0, bBindingGeneration: 0,
    });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const stale = transitionDiscussionState({ ...reprobeReady, phase: "REPROBE" as const, activeOperationId: undefined }, {
      type: "REPROBE_STARTED", operationId: "op-reprobe-gens-2", aBindingGeneration: 1, bBindingGeneration: 0,
    });
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe("STALE_BINDING");
  });

  it("enforces exactly-once commit ordering and never resubmits", () => {
    let state = readyState();
    const started = transitionDiscussionState(state, {
      type: "START", operationId: "op-start-2", sourceMessageId: "message-source-2", sourceSignature: "c".repeat(64),
      destinationBaseline: { tabId: 2, route: B.route, runtimeId: B.contentRuntimeId, destinationSide: "B", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 1 }, responseDeadlineAt: Date.now() + 300_000,
    });
    state = started.state;
    const envelope = buildRelayEnvelope("relay-0002", "hello");
    expect(envelope).toContain("relay-0002");
    state = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-start-2", relayId: "relay-0002", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "d".repeat(64), responseDeadlineAt: Date.now() + 300_000 }).state;
    const duplicate = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-start-2", relayId: "relay-0002", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "d".repeat(64), responseDeadlineAt: Date.now() + 300_000 });
    expect(duplicate.ok).toBe(false);
    const staleAck = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-start-2", relayId: "relay-0002", destinationBindingGeneration: 1 });
    expect(staleAck.ok).toBe(false);
    expect(staleAck.code).toBe("STALE_BINDING");
    const outOfOrder = transitionDiscussionState(state, { type: "USER_RECEIPT", operationId: "op-start-2", relayId: "relay-0002", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-user-2", ordinal: 1, markerPresent: true, payloadSignatureCompatible: true });
    expect(outOfOrder.ok).toBe(false);
  });

  it("requires a durable assistant receipt before arming the next round", () => {
    let state = transitionDiscussionState(readyState(), {
      type: "START", operationId: "op-assistant-gate", sourceMessageId: "message-assistant-source", sourceSignature: "a".repeat(64),
      destinationBaseline: { tabId: 2, route: B.route, runtimeId: B.contentRuntimeId, destinationSide: "B", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 0 }, responseDeadlineAt: Date.now() + 300_000,
    }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-assistant-gate", relayId: "relay-assistant-gate", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "b".repeat(64), responseDeadlineAt: Date.now() + 300_000 }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-assistant-gate", relayId: "relay-assistant-gate", destinationBindingGeneration: 0 }).state;
    state = transitionDiscussionState(state, { type: "USER_RECEIPT", operationId: "op-assistant-gate", relayId: "relay-assistant-gate", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-assistant-user", ordinal: 1, markerPresent: true, payloadSignatureCompatible: true }).state;
    const earlyNext = transitionDiscussionState(state, { type: "NEXT_ROUND", operationId: "op-assistant-early" });
    expect(earlyNext.ok).toBe(false);
    expect(earlyNext.code).toBe("INVALID_PHASE");

    const received = transitionDiscussionState(state, { type: "ASSISTANT_RECEIPT", operationId: "op-assistant-gate", relayId: "relay-assistant-gate", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-assistant-reply", ordinal: 2, streaming: false, quietWindowMs: 600, interveningUserMessage: false });
    expect(received.ok).toBe(true);
    if (!received.ok) return;
    expect(received.state.assistantReceipt).toEqual({ destinationSide: "B", bindingGeneration: 0, messageId: "message-assistant-reply", ordinal: 2 });
    expect(isDiscussionState(received.state)).toBe(true);
    expect(isDiscussionState({ ...received.state, assistantReceipt: undefined })).toBe(false);
  });

  it("rejects a start baseline that is not the frozen B identity", () => {
    const ready = readyState();
    const result = transitionDiscussionState(ready, {
      type: "START", operationId: "op-start-mismatch", sourceMessageId: "message-source-mismatch",
      sourceSignature: "a".repeat(64),
      destinationBaseline: {
        tabId: 99, route: "/", runtimeId: "runtime-b-123", lastUserMessageOrdinal: -1, lastAssistantMessageOrdinal: -1,
      }, responseDeadlineAt: Date.now() + 300_000,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe("DESTINATION_MISMATCH");
  });

  it("counts the final assistant receipt as the final completed round", () => {
    let state = { ...readyState(), maxRounds: 1 };
    state = transitionDiscussionState(state, {
      type: "START", operationId: "op-start-rounds", sourceMessageId: "message-source-rounds", sourceSignature: "a".repeat(64),
      destinationBaseline: { tabId: 2, route: B.route, runtimeId: B.contentRuntimeId, destinationSide: "B", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 1 }, responseDeadlineAt: Date.now() + 300_000,
    }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-start-rounds", relayId: "relay-round-1", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "b".repeat(64), responseDeadlineAt: Date.now() + 300_000 }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-start-rounds", relayId: "relay-round-1", destinationBindingGeneration: 0 }).state;
    state = transitionDiscussionState(state, { type: "USER_RECEIPT", operationId: "op-start-rounds", relayId: "relay-round-1", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-user-round-1", ordinal: 1, markerPresent: true, payloadSignatureCompatible: true }).state;
    const firstAssistant = transitionDiscussionState(state, { type: "ASSISTANT_RECEIPT", operationId: "op-start-rounds", relayId: "relay-round-1", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-assistant-round-1", ordinal: 2, streaming: false, quietWindowMs: 600, interveningUserMessage: false });
    expect(firstAssistant.ok).toBe(true);
    state = firstAssistant.state;
    state = transitionDiscussionState(state, { type: "NEXT_ROUND", operationId: "op-round-2" }).state;
    state.destinationBaseline = { tabId: A.tabId, route: A.route, runtimeId: A.contentRuntimeId, destinationSide: "A", lastUserMessageOrdinal: 2, lastAssistantMessageOrdinal: 2 };
    state.relayDirection = "B_TO_A";
    state.nextRoundPending = false;
    const secondIntent = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-round-2", relayId: "relay-round-2", direction: "B_TO_A", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "c".repeat(64), responseDeadlineAt: Date.now() + 300_000 });
    state = secondIntent.state;
    const secondAck = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-round-2", relayId: "relay-round-2", destinationBindingGeneration: 0 });
    state = secondAck.state;
    const secondReceipt = transitionDiscussionState(state, { type: "USER_RECEIPT", operationId: "op-round-2", relayId: "relay-round-2", destinationSide: "A", route: A.route, contentRuntimeId: A.contentRuntimeId, bindingGeneration: 0, messageId: "message-user-round-2", ordinal: 3, markerPresent: true, payloadSignatureCompatible: true });
    state = secondReceipt.state;
    const completed = transitionDiscussionState(state, { type: "ASSISTANT_RECEIPT", operationId: "op-round-2", relayId: "relay-round-2", destinationSide: "A", route: A.route, contentRuntimeId: A.contentRuntimeId, bindingGeneration: 0, messageId: "message-assistant-round-2", ordinal: 4, streaming: false, quietWindowMs: 600, interveningUserMessage: false });
    expect(completed.ok).toBe(true);
    expect(completed.state.phase).toBe("COMPLETED");
    expect(completed.state.round).toBe(1);
  });

  it("rejects unproven or causally contaminated receipts", () => {
    let state = readyState();
    state = transitionDiscussionState(state, {
      type: "START", operationId: "op-start-3", sourceMessageId: "message-source-3", sourceSignature: "e".repeat(64),
      destinationBaseline: { tabId: 2, route: B.route, runtimeId: B.contentRuntimeId, destinationSide: "B", lastUserMessageOrdinal: 3, lastAssistantMessageOrdinal: 4 }, responseDeadlineAt: Date.now() + 300_000,
    }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-start-3", relayId: "relay-0003", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "f".repeat(64), responseDeadlineAt: Date.now() + 300_000 }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-start-3", relayId: "relay-0003", destinationBindingGeneration: 0 }).state;
    const badReceipt = transitionDiscussionState(state, { type: "USER_RECEIPT", operationId: "op-start-3", relayId: "relay-0003", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-user-3", ordinal: 4, markerPresent: false, payloadSignatureCompatible: true });
    expect(badReceipt.ok).toBe(false);
    const receipt = transitionDiscussionState(state, { type: "USER_RECEIPT", operationId: "op-start-3", relayId: "relay-0003", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-user-3", ordinal: 5, markerPresent: true, payloadSignatureCompatible: true });
    state = receipt.state;
    const contaminated = transitionDiscussionState(state, { type: "ASSISTANT_RECEIPT", operationId: "op-start-3", relayId: "relay-0003", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-assistant-3", ordinal: 6, streaming: false, quietWindowMs: 600, interveningUserMessage: true });
    expect(contaminated.ok).toBe(false);
  });

  it("increments sessionGeneration on STOP and drops the old operation", () => {
    const state = readyState();
    const stopped = transitionDiscussionState(state, { type: "STOP" });
    expect(stopped.state.phase).toBe("IDLE");
    expect(stopped.state.sessionGeneration).toBe(state.sessionGeneration + 1);
    expect(canStartDiscussion(stopped.state)).toBe(false);
  });

  it("rejects impossible persisted phases and stale relay operations", () => {
    const ready = readyState();
    expect(isDiscussionState({ ...ready, phase: "READY", a: undefined, b: undefined })).toBe(false);
    expect(isDiscussionState({ ...ready, phase: "REPROBE", activeOperationId: undefined })).toBe(false);
    let state = transitionDiscussionState(ready, {
      type: "START", operationId: "op-start-stale", sourceMessageId: "message-source-stale", sourceSignature: "a".repeat(64),
      destinationBaseline: { tabId: 2, route: B.route, runtimeId: B.contentRuntimeId, destinationSide: "B", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 0 }, responseDeadlineAt: Date.now() + 300_000,
    }).state;
    const rogue = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-rogue-stale", relayId: "relay-rogue", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "b".repeat(64), responseDeadlineAt: Date.now() + 300_000 });
    expect(rogue.ok).toBe(false);
    const armed = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-start-stale", relayId: "relay-real", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "b".repeat(64), responseDeadlineAt: Date.now() + 300_000 });
    expect(armed.ok).toBe(true);
    state = armed.state;
    const mismatch = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-start-stale", relayId: "relay-real", destinationBindingGeneration: 0 });
    expect(mismatch.ok).toBe(true);
  });

  it("treats payload hash mismatch as secondary receipt evidence", () => {
    let state = transitionDiscussionState(readyState(), {
      type: "START", operationId: "op-start-secondary", sourceMessageId: "message-source-secondary", sourceSignature: "a".repeat(64),
      destinationBaseline: { tabId: 2, route: B.route, runtimeId: B.contentRuntimeId, destinationSide: "B", lastUserMessageOrdinal: 0, lastAssistantMessageOrdinal: 0 }, responseDeadlineAt: Date.now() + 300_000,
    }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_INTENT", operationId: "op-start-secondary", relayId: "relay-secondary", direction: "A_TO_B", sourceBindingGeneration: 0, destinationBindingGenerationAtSubmit: 0, finalPayloadHash: "b".repeat(64), responseDeadlineAt: Date.now() + 300_000 }).state;
    state = transitionDiscussionState(state, { type: "SUBMIT_ACK", operationId: "op-start-secondary", relayId: "relay-secondary", destinationBindingGeneration: 0 }).state;
    const receipt = transitionDiscussionState(state, { type: "USER_RECEIPT", operationId: "op-start-secondary", relayId: "relay-secondary", destinationSide: "B", route: B.route, contentRuntimeId: B.contentRuntimeId, bindingGeneration: 0, messageId: "message-user-secondary", ordinal: 1, markerPresent: true, payloadSignatureCompatible: false });
    expect(receipt.ok).toBe(true);
  });
});
