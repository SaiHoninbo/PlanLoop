import {
  DISCUSSION_DEFAULT_MAX_ROUNDS,
  DISCUSSION_MAX_ROUNDS,
  type DiscussionBinding,
  type DiscussionRouteCandidate,
  type DiscussionRelayDirection,
  type DiscussionOperationContext,
  type DiscussionPhase,
  type DiscussionState,
  createDiscussionId,
  isDiscussionBinding,
  isDiscussionDestinationBaseline,
  isDiscussionId,
  isDiscussionRouteCandidate,
  discussionConversationIdentity,
  discussionProviderForRoute,
  isVerifiedDiscussionRoute,
  operationMatchesState,
} from "./discussionProtocol.js";

/** Events accepted by the discussion reducer.  The reducer has no browser side effects. */
export type DiscussionEvent =
  | { type: "NEW_SESSION"; sessionId?: string; maxRounds?: number }
  | { type: "SELECT_A"; binding: DiscussionBinding; operationId: string }
  | { type: "SELECT_B"; binding: DiscussionBinding; operationId: string }
  | { type: "SELECT_B_ROUTE"; candidate: DiscussionRouteCandidate; operationId: string }
  | { type: "LAYOUT_STARTED"; operationId: string }
  | { type: "LAYOUT_COMPLETED"; operationId: string; snapshot: NonNullable<DiscussionState["layoutSnapshot"]> }
  | { type: "REASSIGN_B_TAB"; operationId: string; tabId: number; bindingGeneration: number }
  | { type: "ASSIGN_B_BINDING"; operationId: string; binding: DiscussionBinding }
  | { type: "REPROBE_STARTED"; operationId: string; aBindingGeneration: number; bBindingGeneration: number; restricted?: boolean }
  | { type: "REPROBE_COMPLETED"; operationId: string; binding: DiscussionBinding; restricted?: boolean; relayId?: string }
  | { type: "FINAL_FREEZE"; operationId: string; a: DiscussionBinding; b: DiscussionBinding }
  | { type: "START"; operationId: string; sourceMessageId: string; sourceSignature: string; destinationBaseline: NonNullable<DiscussionState["destinationBaseline"]>; responseDeadlineAt: number }
  | { type: "SUBMIT_INTENT"; operationId: string; relayId: string; direction: DiscussionRelayDirection; sourceBindingGeneration: number; destinationBindingGenerationAtSubmit: number; finalPayloadHash: string; responseDeadlineAt: number }
  | { type: "SUBMIT_ACK"; operationId: string; relayId: string; destinationBindingGeneration: number }
  | { type: "USER_RECEIPT"; operationId: string; relayId: string; destinationSide: "A" | "B"; route: string; contentRuntimeId: string; bindingGeneration: number; messageId: string; ordinal: number; markerPresent: boolean; payloadSignatureCompatible: boolean }
  | { type: "ASSISTANT_RECEIPT"; operationId: string; relayId: string; destinationSide: "A" | "B"; route: string; contentRuntimeId: string; bindingGeneration: number; messageId: string; ordinal: number; streaming: boolean; quietWindowMs: number; interveningUserMessage: boolean }
  | { type: "PROMOTION_REPROBE_STARTED"; operationId: string; relayId: string }
  | { type: "PROMOTION_REPROBE_COMPLETED"; operationId: string; relayId: string; binding: DiscussionBinding; exactReceipt: boolean; destinationBaseline?: NonNullable<DiscussionState["destinationBaseline"]> }
  | { type: "NEXT_ROUND"; operationId: string }
  | { type: "PAUSE"; reason: string; operationId?: string }
  | { type: "RESUME"; operationId: string }
  | { type: "STOP" }
  | { type: "TIMEOUT"; operationId: string }
  | { type: "FAIL"; reason: string; operationId?: string }
  | { type: "COMPLETE"; operationId: string };

export type DiscussionTransitionResult =
  | { ok: true; state: DiscussionState }
  | { ok: false; code: string; message: string; state: DiscussionState };

const VALID_OPERATION_ID = /^[A-Za-z0-9._:-]{8,128}$/u;
const VALID_HASH = /^[A-Fa-f0-9]{8,128}$/u;

function validOperationId(value: string): boolean {
  return VALID_OPERATION_ID.test(value);
}

function validHash(value: string): boolean {
  return VALID_HASH.test(value);
}

function cloneState(state: DiscussionState): DiscussionState {
  return structuredClone(state);
}

function failure(state: DiscussionState, code: string, message: string): DiscussionTransitionResult {
  return { ok: false, code, message, state };
}

function pausedFailure(state: DiscussionState, code: string, message: string): DiscussionTransitionResult {
  state.phase = "PAUSED";
  state.pauseReason = code.slice(0, 256);
  return failure(state, code, message);
}

function isSameConversation(a: DiscussionBinding, b: DiscussionBinding): boolean {
  return discussionConversationIdentity(a.route) === discussionConversationIdentity(b.route);
}

function operationIsCurrent(state: DiscussionState, operationId: string): boolean {
  return validOperationId(operationId) && state.activeOperationId === operationId;
}

function ensureOperation(state: DiscussionState, operationId: string): DiscussionTransitionResult | null {
  if (!operationIsCurrent(state, operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
  return null;
}

export function createIdleDiscussionState(sessionId = createDiscussionId("discussion"), maxRounds = DISCUSSION_DEFAULT_MAX_ROUNDS): DiscussionState {
  if (!isDiscussionId(sessionId)) throw new Error("Invalid discussion session id.");
  if (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > DISCUSSION_MAX_ROUNDS) {
    throw new Error("Invalid maxRounds.");
  }
  return {
    sessionId,
    sessionGeneration: 0,
    phase: "IDLE",
    round: 0,
    maxRounds,
    promotionRouteTransitions: 0,
    promotionRouteTransitionCount: 0,
    promotionCandidateRoute: undefined,
    nextRoundPending: false,
  };
}

export function newDiscussionSession(state: DiscussionState, sessionId = createDiscussionId("discussion"), maxRounds = state.maxRounds): DiscussionState {
  if (!isDiscussionId(sessionId)) throw new Error("Invalid discussion session id.");
  if (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > DISCUSSION_MAX_ROUNDS) throw new Error("Invalid maxRounds.");
  return {
    sessionId,
    sessionGeneration: state.sessionGeneration + 1,
    phase: "SELECT",
    round: 0,
    maxRounds,
    promotionRouteTransitions: 0,
    promotionRouteTransitionCount: 0,
    promotionCandidateRoute: undefined,
    nextRoundPending: false,
  };
}

export function canStartDiscussion(state: DiscussionState): boolean {
  if (state.phase !== "READY" || !state.a || !state.b) return false;
  if (state.a.tabId === state.b.tabId || isSameConversation(state.a, state.b)) return false;
  // A destination at "/" is a permitted provisional new-chat route. It is
  // promoted exactly once after the first relay receipt; A must always be a
  // verified conversation route.
  if (state.a.route === "/") return false;
  return true;
}

export function isStaleOperation(state: DiscussionState, operation: DiscussionOperationContext): boolean {
  return !operationMatchesState(state, operation);
}

export function transitionDiscussionState(current: DiscussionState, event: DiscussionEvent): DiscussionTransitionResult {
  const state = cloneState(current);
  if (!event || typeof event.type !== "string") return failure(state, "INVALID_EVENT", "Unknown discussion event.");

  if (event.type === "NEW_SESSION") {
    if (!["IDLE", "COMPLETED", "FAILED"].includes(state.phase) || state.layoutSnapshot !== undefined) {
      return failure(state, "ACTIVE_SESSION", "先停止並明確還原目前 discussion layout，才能建立新 session。");
    }
    return { ok: true, state: newDiscussionSession(state, event.sessionId, event.maxRounds ?? state.maxRounds) };
  }
  if (event.type === "STOP") {
    return {
      ok: true,
      state: {
        sessionId: state.sessionId,
        sessionGeneration: state.sessionGeneration + 1,
        phase: "IDLE",
        a: state.a,
        b: state.b,
        bRouteCandidate: undefined,
        round: 0,
        maxRounds: state.maxRounds,
        layoutSnapshot: state.layoutSnapshot,
        promotionRouteTransitions: 0,
        promotionRouteTransitionCount: 0,
        promotionCandidateRoute: undefined,
        nextRoundPending: false,
      },
    };
  }
  if (event.type === "PAUSE") {
    if (!["LAYOUT", "REPROBE", "FINAL_FREEZE", "READY", "RUNNING", "WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(state.phase)) {
      return failure(state, "INVALID_PHASE", `Cannot pause during ${state.phase}.`);
    }
    if (event.operationId !== undefined && !operationIsCurrent(state, event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    state.phase = "PAUSED";
    state.pauseReason = event.reason.slice(0, 256);
    return { ok: true, state };
  }
  if (event.type === "FAIL") {
    if (event.operationId !== undefined && !operationIsCurrent(state, event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    state.phase = "FAILED";
    state.pauseReason = event.reason.slice(0, 256);
    return { ok: true, state };
  }
  if (event.type === "RESUME") {
    if (state.phase !== "PAUSED") return failure(state, "INVALID_PHASE", "Only a paused discussion can resume.");
    if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    // An in-flight submit is resumed as a receipt reconciliation, never as a
    // fresh layout/reprobe that could accidentally submit twice.
    const inFlightSubmit = state.submitCommit?.point === "SUBMIT_INTENT_PERSISTED"
      || state.submitCommit?.point === "SUBMIT_ACKNOWLEDGED"
      || (state.submitCommit?.point === "USER_RECEIPT_VERIFIED" && state.assistantReceipt === undefined);
    state.phase = state.a && state.b
      ? (inFlightSubmit ? "WAITING_RESPONSE" : state.assistantReceipt !== undefined ? "RUNNING" : "REPROBE")
      : state.a && state.bRouteCandidate !== undefined ? "PROVISIONAL_BINDING" : "SELECT";
    if (state.a && state.b) state.activeOperationId = event.operationId;
    else delete state.activeOperationId;
    delete state.pauseReason;
    return { ok: true, state };
  }

  if (event.type === "SELECT_B") {
    if (state.phase !== "SELECT" && state.phase !== "PROVISIONAL_BINDING") return failure(state, "INVALID_PHASE", "B can only be selected before layout.");
    if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    if (!isDiscussionBinding(event.binding)) return failure(state, "INVALID_BINDING", "B binding is invalid.");
    if (state.a && (state.a.tabId === event.binding.tabId || isSameConversation(state.a, event.binding))) return failure(state, "BINDING_CONFLICT", "A and B must be different tabs and conversations.");
    state.b = { ...event.binding, bindingGeneration: 0 };
    delete state.bRouteCandidate;
    state.phase = "PROVISIONAL_BINDING";
    return { ok: true, state };
  }
  if (event.type === "SELECT_B_ROUTE") {
    if (state.phase !== "SELECT" && state.phase !== "PROVISIONAL_BINDING") return failure(state, "INVALID_PHASE", "B can only be selected before layout.");
    if (!validOperationId(event.operationId) || !isDiscussionRouteCandidate(event.candidate)) return failure(state, "INVALID_BINDING", "B route candidate is invalid.");
    if (state.a && isSameConversation(state.a, { tabId: Number.MAX_SAFE_INTEGER, route: event.candidate.route, contentRuntimeId: "candidate-runtime", bindingGeneration: 0 })) {
      return failure(state, "BINDING_CONFLICT", "A and B must be different conversations.");
    }
    delete state.b;
    state.bRouteCandidate = { ...event.candidate };
    state.phase = "PROVISIONAL_BINDING";
    return { ok: true, state };
  }
  if (event.type === "SELECT_A") {
    if (state.phase !== "SELECT" && state.phase !== "PROVISIONAL_BINDING") return failure(state, "INVALID_PHASE", "A can only be selected before layout.");
    if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    if (!isDiscussionBinding(event.binding)) return failure(state, "INVALID_BINDING", "A binding is invalid.");
    if (state.b && (state.b.tabId === event.binding.tabId || isSameConversation(state.b, event.binding))) return failure(state, "BINDING_CONFLICT", "A and B must be different tabs and conversations.");
    if (state.bRouteCandidate && isSameConversation(event.binding, { tabId: Number.MAX_SAFE_INTEGER, route: state.bRouteCandidate.route, contentRuntimeId: "candidate-runtime", bindingGeneration: 0 })) return failure(state, "BINDING_CONFLICT", "A and B must be different conversations.");
    state.a = { ...event.binding, bindingGeneration: 0 };
    state.phase = "PROVISIONAL_BINDING";
    return { ok: true, state };
  }
  if (event.type === "LAYOUT_STARTED") {
    if (state.phase !== "PROVISIONAL_BINDING" || !state.a || (!state.b && !state.bRouteCandidate)) return failure(state, "INVALID_PHASE", "Layout requires provisional A/B bindings.");
    if (state.activeOperationId === undefined) {
      if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    } else {
      const invalid = ensureOperation(state, event.operationId);
      if (invalid) return invalid;
    }
    state.phase = "LAYOUT";
    state.activeOperationId = event.operationId;
    return { ok: true, state };
  }
  if (event.type === "LAYOUT_COMPLETED") {
    if (state.phase !== "LAYOUT") return failure(state, "INVALID_PHASE", "Layout completion is not expected now.");
    if (state.activeOperationId === undefined) {
      if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    } else {
      const invalid = ensureOperation(state, event.operationId);
      if (invalid) return invalid;
    }
    state.layoutSnapshot = event.snapshot;
    delete state.activeOperationId;
    state.phase = "REPROBE";
    return { ok: true, state };
  }
  if (event.type === "REASSIGN_B_TAB") {
    if (state.phase !== "LAYOUT" || !state.b || !Number.isSafeInteger(event.tabId) || event.tabId < 0
      || !Number.isSafeInteger(event.bindingGeneration) || event.bindingGeneration !== state.b.bindingGeneration + 1) return failure(state, "INVALID_PHASE", "B tab reassignment is only valid during layout.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    if (state.a?.tabId === event.tabId) return failure(state, "BINDING_CONFLICT", "A and B must remain distinct.");
    state.b = { ...state.b, tabId: event.tabId, bindingGeneration: event.bindingGeneration };
    return { ok: true, state };
  }
  if (event.type === "ASSIGN_B_BINDING") {
    if (state.phase !== "LAYOUT" || state.b !== undefined || state.bRouteCandidate === undefined || !isDiscussionBinding(event.binding)
      || event.binding.route !== state.bRouteCandidate.route || event.binding.bindingGeneration !== 0) return failure(state, "INVALID_PHASE", "B route assignment is only valid after creating and probing a catalog tab.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    if (state.a?.tabId === event.binding.tabId || (state.a && isSameConversation(state.a, event.binding))) return failure(state, "BINDING_CONFLICT", "A and B must remain distinct.");
    state.b = event.binding;
    delete state.bRouteCandidate;
    return { ok: true, state };
  }
  if (event.type === "REPROBE_STARTED") {
    if (state.phase !== "REPROBE" && state.phase !== "PROVISIONAL_BINDING") return failure(state, "INVALID_PHASE", "Reprobe is not expected now.");
    if (state.activeOperationId === undefined) {
      if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    } else {
      const invalid = ensureOperation(state, event.operationId);
      if (invalid) return invalid;
    }
    if (!state.a || !state.b
      || event.aBindingGeneration !== state.a.bindingGeneration
      || event.bBindingGeneration !== state.b.bindingGeneration) {
      return failure(state, "STALE_BINDING", "Reprobe binding generations do not match the current revisions.");
    }
    state.phase = "REPROBE";
    state.activeOperationId = event.operationId;
    return { ok: true, state };
  }
  if (event.type === "REPROBE_COMPLETED") {
    if (state.phase !== "REPROBE") return failure(state, "INVALID_PHASE", "Reprobe completion is not expected now.");
    if (state.activeOperationId === undefined) {
      if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
      state.activeOperationId = event.operationId;
    } else {
      const invalid = ensureOperation(state, event.operationId);
      if (invalid) return invalid;
    }
    if (!isDiscussionBinding(event.binding)) return failure(state, "INVALID_BINDING", "Reprobe binding is invalid.");
    const side = state.a?.tabId === event.binding.tabId ? "a" : state.b?.tabId === event.binding.tabId ? "b" : null;
    if (!side) return failure(state, "UNKNOWN_BINDING", "Reprobe does not match A or B.");
    const currentBinding = state[side];
    if (!currentBinding) return failure(state, "UNKNOWN_BINDING", "Reprobe binding is unavailable.");
    const identityChanged = currentBinding.route !== event.binding.route || currentBinding.contentRuntimeId !== event.binding.contentRuntimeId;
    const expectedGeneration = currentBinding.bindingGeneration + (identityChanged ? 1 : 0);
    if (event.binding.bindingGeneration !== expectedGeneration) return failure(state, "STALE_BINDING", "Reprobe binding generation is not the expected revision.");
    state[side] = { ...event.binding, bindingGeneration: expectedGeneration };
    if (state.a && state.b && (state.a.tabId === state.b.tabId || isSameConversation(state.a, state.b))) return failure(state, "BINDING_CONFLICT", "A and B must remain distinct.");
    return { ok: true, state };
  }
  if (event.type === "FINAL_FREEZE") {
    if (state.phase !== "REPROBE" && state.phase !== "FINAL_FREEZE" && state.phase !== "READY") return failure(state, "INVALID_PHASE", "Final freeze requires successful reprobes or a verified refreeze.");
    if (state.activeOperationId === undefined) {
      if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    } else {
      const invalid = ensureOperation(state, event.operationId);
      if (invalid) return invalid;
    }
    if (!isDiscussionBinding(event.a) || !isDiscussionBinding(event.b)) return failure(state, "INVALID_BINDING", "Final bindings are invalid.");
    if ((state.a && event.a.bindingGeneration !== state.a.bindingGeneration)
      || (state.b && event.b.bindingGeneration !== state.b.bindingGeneration)) return failure(state, "STALE_BINDING", "Final freeze binding generations do not match the current revision.");
    if (event.a.tabId === event.b.tabId || isSameConversation(event.a, event.b)) return failure(state, "BINDING_CONFLICT", "A and B must remain distinct.");
    if (event.a.route === "/" || (state.promotionRouteTransitions === 1 && event.b.route === "/")) return failure(state, "PROVISIONAL_ROUTE", "Final freeze cannot retain a provisional route.");
    state.a = event.a;
    state.b = event.b;
    state.phase = "READY";
    delete state.activeOperationId;
    return { ok: true, state };
  }
  if (event.type === "START") {
    if (state.phase !== "READY" || !canStartDiscussion(state)) return failure(state, "START_NOT_READY", "Discussion start preconditions are not met.");
    const destination = state.b;
    if (!destination) return failure(state, "START_NOT_READY", "Destination B binding is missing.");
    if (state.activeOperationId === undefined) {
      if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
    } else {
      const invalid = ensureOperation(state, event.operationId);
      if (invalid) return invalid;
    }
    if (!isDiscussionId(event.sourceMessageId) || !validHash(event.sourceSignature) || !Number.isSafeInteger(event.responseDeadlineAt) || event.responseDeadlineAt <= Date.now()) return failure(state, "INVALID_SOURCE", "Source or deadline is invalid.");
    const destinationProvider = destination.providerId ?? (destination.route === "/" ? "chatgpt" : discussionProviderForRoute(destination.route));
    const destinationIdentity = destination.conversationIdentity
      ?? (destination.route === "/" ? undefined : discussionConversationIdentity(destination.route));
    if (!isDiscussionDestinationBaseline(event.destinationBaseline)
      || event.destinationBaseline.tabId !== destination.tabId
      || event.destinationBaseline.route !== destination.route
      || event.destinationBaseline.runtimeId !== destination.contentRuntimeId
      || (event.destinationBaseline.providerId !== undefined && event.destinationBaseline.providerId !== destinationProvider)
      || (event.destinationBaseline.conversationIdentity !== undefined && event.destinationBaseline.conversationIdentity !== destinationIdentity)
      || (destinationProvider === "gemini" && (event.destinationBaseline.providerId !== "gemini" || event.destinationBaseline.conversationIdentity !== destinationIdentity))
      || (event.destinationBaseline.destinationSide !== undefined && event.destinationBaseline.destinationSide !== "B")
      || (event.destinationBaseline.route === "/" && (state.promotionRouteTransitions !== 0 || state.round !== 0 || state.relayId !== undefined))) {
      return failure(state, "DESTINATION_MISMATCH", "Destination baseline does not match the frozen B binding.");
    }
    state.sourceMessageId = event.sourceMessageId;
    state.sourceSignature = event.sourceSignature;
    state.destinationBaseline = { ...event.destinationBaseline, destinationSide: "B" };
    state.responseDeadlineAt = event.responseDeadlineAt;
    state.phase = "RUNNING";
    state.activeOperationId = event.operationId;
    return { ok: true, state };
  }
  if (event.type === "SUBMIT_INTENT") {
    if ((state.phase !== "RUNNING" && state.phase !== "WAITING_RESPONSE") || state.nextRoundPending === true || state.assistantReceipt !== undefined) return failure(state, "INVALID_PHASE", "Submit intent is not expected now.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    if (!isDiscussionId(event.relayId) || (event.direction !== "A_TO_B" && event.direction !== "B_TO_A") || !validHash(event.finalPayloadHash) || !Number.isSafeInteger(event.responseDeadlineAt)
      || event.responseDeadlineAt <= Date.now()
      || !state.a || !state.b
      || event.sourceBindingGeneration !== (event.direction === "A_TO_B" ? state.a.bindingGeneration : state.b.bindingGeneration)
      || event.destinationBindingGenerationAtSubmit !== (event.direction === "A_TO_B" ? state.b.bindingGeneration : state.a.bindingGeneration)) {
      return failure(state, "INVALID_RELAY", "Relay intent is invalid or binding generations are stale.");
    }
    if (state.submitCommit) return failure(state, "DUPLICATE_SUBMIT", "A relay already has a submit commit.");
    state.relayId = event.relayId;
    state.relayDirection = event.direction;
    state.responseDeadlineAt = event.responseDeadlineAt;
    state.submitCommit = {
      point: "SUBMIT_INTENT_PERSISTED",
      sessionId: state.sessionId,
      sessionGeneration: state.sessionGeneration,
      relayId: event.relayId,
      sourceBindingGeneration: event.sourceBindingGeneration,
      destinationBindingGenerationAtSubmit: event.destinationBindingGenerationAtSubmit,
      finalPayloadHash: event.finalPayloadHash,
      responseDeadlineAt: event.responseDeadlineAt,
      sourceSide: event.direction === "A_TO_B" ? "A" : "B",
      destinationSide: event.direction === "A_TO_B" ? "B" : "A",
    };
    state.phase = "WAITING_RESPONSE";
    state.nextRoundPending = false;
    return { ok: true, state };
  }
  if (event.type === "SUBMIT_ACK") {
    if (state.phase !== "WAITING_RESPONSE" || state.submitCommit?.point !== "SUBMIT_INTENT_PERSISTED") return failure(state, "INVALID_COMMIT_POINT", "Submit acknowledgement is out of order.");
    if (state.relayId !== event.relayId) return failure(state, "RELAY_MISMATCH", "Relay identity does not match.");
    if (event.destinationBindingGeneration !== state.submitCommit.destinationBindingGenerationAtSubmit) {
      return failure(state, "STALE_BINDING", "Submit acknowledgement binding generation is stale.");
    }
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    state.submitCommit = { ...state.submitCommit, point: "SUBMIT_ACKNOWLEDGED" };
    return { ok: true, state };
  }
  if (event.type === "USER_RECEIPT") {
    if (state.phase !== "WAITING_RESPONSE" || state.submitCommit?.point !== "SUBMIT_ACKNOWLEDGED") return failure(state, "INVALID_COMMIT_POINT", "User receipt is out of order.");
    // The visible relay marker, stable message id, and ordinal are the
    // receipt authority.  Payload hashing is secondary evidence because the
    // host may render Markdown/whitespace differently from the submitted
    // envelope; a mismatch must not turn a proven receipt into a resubmit.
    if (state.relayId !== event.relayId || !event.markerPresent) return pausedFailure(state, "PAUSED_USER_RECEIPT_UNPROVEN", "Exact relay receipt could not be proven.");
    const baseline = state.destinationBaseline;
    const expectedDestinationSide = state.relayDirection === "A_TO_B" ? "B" : "A";
    const expectedDestination = expectedDestinationSide === "A" ? state.a : state.b;
    const legalPromotionRoute = expectedDestinationSide === "B" && state.b?.route === "/"
      && (state.promotionRouteTransitions ?? 0) === 0 && state.round === 0 && state.relayDirection === "A_TO_B"
      && isVerifiedDiscussionRoute(event.route)
      && ((state.promotionRouteTransitionCount ?? 0) === 0 || event.route === state.promotionCandidateRoute);
    if (!baseline || (baseline.destinationSide !== undefined && baseline.destinationSide !== expectedDestinationSide)
      || event.destinationSide !== expectedDestinationSide
      || !expectedDestination || (!legalPromotionRoute && event.route !== expectedDestination.route)
      || (!legalPromotionRoute && event.contentRuntimeId !== expectedDestination.contentRuntimeId)
      || event.bindingGeneration !== state.submitCommit.destinationBindingGenerationAtSubmit
      || event.ordinal < baseline.lastUserMessageOrdinal || !isDiscussionId(event.messageId)) return pausedFailure(state, "PAUSED_USER_RECEIPT_UNPROVEN", "User receipt identity or ordinal is invalid.");
    if (event.ordinal <= baseline.lastUserMessageOrdinal) return pausedFailure(state, "PAUSED_USER_RECEIPT_UNPROVEN", "User receipt must advance beyond the destination baseline.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    state.submitCommit = { ...state.submitCommit, point: "USER_RECEIPT_VERIFIED", userMessageId: event.messageId, userMessageOrdinal: event.ordinal };
    return { ok: true, state };
  }
  if (event.type === "ASSISTANT_RECEIPT") {
    if (state.phase !== "WAITING_RESPONSE" || state.submitCommit?.point !== "USER_RECEIPT_VERIFIED") return failure(state, "INVALID_COMMIT_POINT", "Assistant receipt is out of order.");
    if (state.assistantReceipt !== undefined) return failure(state, "DUPLICATE_ASSISTANT_RECEIPT", "Assistant receipt has already been verified for this relay.");
    if (state.relayId !== event.relayId || event.streaming || event.interveningUserMessage || event.quietWindowMs < 600) return pausedFailure(state, event.interveningUserMessage ? "PAUSED_INTERVENING_USER_ACTIVITY" : "ASSISTANT_NOT_STABLE", "Assistant causality is not proven.");
    const expectedDestinationSide = state.relayDirection === "A_TO_B" ? "B" : "A";
    const expectedDestination = expectedDestinationSide === "A" ? state.a : state.b;
    const expectedBindingGeneration = state.submitCommit.destinationBindingGenerationAtSubmit;
    const promotedBindingGeneration = state.promotionRouteTransitions === 1 ? expectedDestination?.bindingGeneration : expectedBindingGeneration;
    if (event.destinationSide !== expectedDestinationSide || !expectedDestination || event.route !== expectedDestination.route || event.contentRuntimeId !== expectedDestination.contentRuntimeId
      || (event.bindingGeneration !== expectedBindingGeneration && event.bindingGeneration !== promotedBindingGeneration)) return pausedFailure(state, "DESTINATION_MISMATCH", "Assistant receipt came from the wrong discussion side or runtime.");
    if (!isDiscussionId(event.messageId) || event.ordinal <= (state.submitCommit.userMessageOrdinal ?? -1)) return pausedFailure(state, "ASSISTANT_NOT_CAUSAL", "Assistant receipt identity is invalid.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    if (event.destinationSide === "A") state.round = Math.min(state.round + 1, state.maxRounds);
    state.assistantReceipt = {
      destinationSide: event.destinationSide,
      bindingGeneration: event.bindingGeneration,
      messageId: event.messageId,
      ordinal: event.ordinal,
    };
    state.phase = event.destinationSide === "A" && state.round >= state.maxRounds ? "COMPLETED" : "RUNNING";
    delete state.activeOperationId;
    return { ok: true, state };
  }
  if (event.type === "NEXT_ROUND") {
    if (state.phase !== "RUNNING" || state.submitCommit?.point !== "USER_RECEIPT_VERIFIED" || state.assistantReceipt === undefined) return failure(state, "INVALID_PHASE", "Next round requires a verified assistant receipt.");
    if (state.round >= state.maxRounds) return failure(state, "MAX_ROUNDS", "The discussion reached maxRounds.");
    if (state.activeOperationId === undefined) {
      if (!validOperationId(event.operationId)) return failure(state, "INVALID_OPERATION", "The operation identity is invalid.");
      state.activeOperationId = event.operationId;
    } else {
      const invalid = ensureOperation(state, event.operationId);
      if (invalid) return invalid;
    }
    state.submitCommit = undefined;
    state.assistantReceipt = undefined;
    state.relayId = undefined;
    state.responseDeadlineAt = undefined;
    state.nextRoundPending = true;
    // The next relay operation is assigned by this transition.  The
    // background may persist this armed state while fresh probes are pending;
    // a failed probe can then pause against the same operation without
    // allowing an unrelated relay to take over.
    return { ok: true, state };
  }
  if (event.type === "TIMEOUT") {
    if (state.phase !== "WAITING_RESPONSE" && state.phase !== "PROMOTION_REPROBE_PENDING") return failure(state, "INVALID_PHASE", "Timeout is not expected now.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    if (!state.responseDeadlineAt || Date.now() < state.responseDeadlineAt) return failure(state, "DEADLINE_NOT_REACHED", "The persisted response deadline has not passed.");
    state.phase = "PAUSED";
    state.pauseReason = "PAUSED_RESPONSE_TIMEOUT";
    return { ok: true, state };
  }
  if (event.type === "PROMOTION_REPROBE_STARTED") {
    if (state.phase !== "WAITING_RESPONSE"
      || (state.submitCommit?.point !== "SUBMIT_ACKNOWLEDGED" && state.submitCommit?.point !== "USER_RECEIPT_VERIFIED")
      || !state.b || state.round !== 0 || state.relayDirection !== "A_TO_B"
      || state.b.route !== "/" || state.destinationBaseline?.route !== "/"
      || (state.destinationBaseline.destinationSide !== undefined && state.destinationBaseline.destinationSide !== "B")
      || state.submitCommit?.destinationSide !== "B") return failure(state, "INVALID_PHASE", "Promotion probe requires a submitted first relay to the provisional B route.");
    if (state.promotionRouteTransitions && state.promotionRouteTransitions >= 1) return failure(state, "PROMOTION_LIMIT", "Only one route promotion is allowed.");
    if ((state.promotionRouteTransitionCount ?? 0) !== 1) return failure(state, "PAUSED_USER_RECEIPT_UNPROVEN", "Exactly one route transition must be observed before promotion.");
    if (state.relayId !== event.relayId) return failure(state, "RELAY_MISMATCH", "Promotion relay does not match.");
    if (!validOperationId(event.operationId)
      || (state.activeOperationId !== undefined && state.activeOperationId === event.operationId)) {
      return failure(state, "INVALID_OPERATION", "The promotion operation identity is invalid.");
    }
    state.phase = "PROMOTION_REPROBE_PENDING";
    state.activeOperationId = event.operationId;
    return { ok: true, state };
  }
  if (event.type === "PROMOTION_REPROBE_COMPLETED") {
    if (state.phase !== "PROMOTION_REPROBE_PENDING" || state.relayId !== event.relayId || !state.b) return failure(state, "INVALID_PHASE", "Promotion completion is not expected now.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    if (!event.exactReceipt || !isDiscussionBinding(event.binding) || event.binding.tabId !== state.b.tabId || !isVerifiedDiscussionRoute(event.binding.route) || event.binding.route === "/"
      || event.binding.route !== state.promotionCandidateRoute) return failure(state, "PAUSED_USER_RECEIPT_UNPROVEN", "Promotion receipt could not be proven.");
    if (state.a && isSameConversation(state.a, event.binding)) {
      return pausedFailure(state, "BINDING_CONFLICT", "Promotion candidate cannot be the same conversation as A.");
    }
    const promotedBinding = { ...event.binding, bindingGeneration: state.b.bindingGeneration + 1 };
    if (event.destinationBaseline !== undefined) {
      if (!isDiscussionDestinationBaseline(event.destinationBaseline)
        || event.destinationBaseline.tabId !== promotedBinding.tabId
        || event.destinationBaseline.route !== promotedBinding.route
        || event.destinationBaseline.runtimeId !== promotedBinding.contentRuntimeId) {
        return failure(state, "PAUSED_USER_RECEIPT_UNPROVEN", "Promotion baseline does not match the candidate runtime.");
      }
      state.destinationBaseline = { ...event.destinationBaseline, destinationSide: "B" };
    } else if (state.destinationBaseline) {
      state.destinationBaseline = { ...state.destinationBaseline, route: promotedBinding.route, runtimeId: promotedBinding.contentRuntimeId, destinationSide: "B" };
    }
    state.b = promotedBinding;
    state.promotionRouteTransitions = 1;
    state.promotionRouteTransitionCount = 1;
    delete state.promotionCandidateRoute;
    state.phase = "WAITING_RESPONSE";
    return { ok: true, state };
  }
  if (event.type === "COMPLETE") {
    if (state.phase !== "WAITING_RESPONSE" && state.phase !== "RUNNING") return failure(state, "INVALID_PHASE", "Cannot complete at this phase.");
    const invalid = ensureOperation(state, event.operationId);
    if (invalid) return invalid;
    state.phase = "COMPLETED";
    return { ok: true, state };
  }
  return failure(state, "INVALID_EVENT", "Unsupported discussion event.");
}

export { isSameConversation };
