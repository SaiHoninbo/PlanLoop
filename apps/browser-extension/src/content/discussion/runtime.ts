import { isDiscussionRuntimeMessage } from "../../shared/discussionProtocol.js";
import type { RuntimeMessage } from "../../shared/panelProtocol.js";
import type {
  DiscussionAssistantObservation,
  DiscussionContentBridge,
  DiscussionReceiptObservation,
} from "./providerAdapter.js";

interface PendingRelayContext {
  sessionId: string;
  sessionGeneration: number;
  operationId: string;
  destinationSide: "A" | "B";
  destinationRoute: string;
  contentRuntimeId: string;
  bindingGeneration: number;
  baselineOrdinal: number;
  finalPayloadHash?: string;
  responseDeadlineAt: number;
}

type MessageListener = (
  message: RuntimeMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
) => boolean | void;

/**
 * Installs the one shared Discussion content runtime. Provider adapters own
 * page-specific DOM inspection and mutation; relay identity, acknowledgments,
 * and bounded receipt reconciliation stay here for every provider.
 */
export function installDiscussionContentRuntime(
  bridge: DiscussionContentBridge,
  runtime: Pick<typeof chrome.runtime, "id" | "getURL" | "sendMessage" | "onMessage"> = chrome.runtime,
): () => void {
  const pendingRelays = new Map<string, PendingRelayContext>();
  const attemptedRelayIds = new Set<string>();
  const reconciling = new Set<string>();

  const sendMessage = async (message: RuntimeMessage): Promise<unknown> => {
    try {
      return await runtime.sendMessage(message);
    } catch {
      // The page can outlive a reloaded extension context. Ignore stale sends.
      return undefined;
    }
  };

  const sendReceipt = async (message: RuntimeMessage): Promise<boolean> => {
    const response = await sendMessage(message);
    return Boolean(response && typeof response === "object"
      && (response as { type?: unknown }).type === "DISCUSSION_OPERATION_RESULT"
      && (response as { ok?: unknown }).ok === true);
  };

  const pause = async (
    sessionId: string,
    sessionGeneration: number,
    operationId: string,
    reason: string,
  ): Promise<void> => {
    await sendMessage({ type: "DISCUSSION_PAUSE", sessionId, sessionGeneration, operationId, reason });
  };

  const reconcileRelayReceipts = async (relayId: string, pending: PendingRelayContext): Promise<void> => {
    if (reconciling.has(relayId)) return;
    reconciling.add(relayId);
    try {
      let receipt: DiscussionReceiptObservation | null = null;
      for (let attempt = 0; attempt < 1500 && !receipt && Date.now() < pending.responseDeadlineAt; attempt += 1) {
        receipt = await bridge.observeUserReceipt(relayId, pending.baselineOrdinal, pending.finalPayloadHash);
        if (!receipt) await new Promise<void>(resolve => setTimeout(resolve, 200));
      }
      if (!receipt) {
        await pause(pending.sessionId, pending.sessionGeneration, pending.operationId,
          Date.now() >= pending.responseDeadlineAt ? "PAUSED_RESPONSE_TIMEOUT" : "PAUSED_USER_RECEIPT_UNPROVEN");
        return;
      }

      // ChatGPT's provisional B tab is allowed to promote `/` to a conversation
      // route. Other providers must expose a verified conversation identity
      // before the receipt can be accepted.
      let currentProbe = bridge.probe();
      const promotionWaitDeadline = Math.min(pending.responseDeadlineAt, Date.now() + 10_000);
      while (pending.destinationSide === "B" && currentProbe.providerId === "chatgpt"
        && currentProbe.route === "/" && Date.now() < promotionWaitDeadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 100));
        currentProbe = bridge.probe();
      }
      if ((pending.destinationSide === "B" && !currentProbe.verifiedRoute)
        || currentProbe.providerId !== bridge.providerId
        || (currentProbe.providerId === "gemini" && !currentProbe.conversationIdentity)) {
        await pause(pending.sessionId, pending.sessionGeneration, pending.operationId, "PAUSED_USER_RECEIPT_UNPROVEN");
        return;
      }

      const accepted = await sendReceipt({
        type: "DISCUSSION_USER_RECEIPT",
        sessionId: pending.sessionId,
        sessionGeneration: pending.sessionGeneration,
        operationId: pending.operationId,
        relayId,
        destinationSide: pending.destinationSide,
        route: currentProbe.route,
        contentRuntimeId: currentProbe.contentRuntimeId,
        bindingGeneration: pending.bindingGeneration,
        messageId: receipt.messageId,
        ordinal: receipt.ordinal,
        markerPresent: receipt.markerPresent,
        payloadSignatureCompatible: receipt.payloadSignatureCompatible,
      });
      if (!accepted) return;

      const startedAt = Date.now();
      let assistant: DiscussionAssistantObservation | null = null;
      for (let attempt = 0; attempt < 1500 && !assistant && Date.now() < pending.responseDeadlineAt; attempt += 1) {
        const candidate = await bridge.observeAssistantReceipt(relayId, receipt.ordinal, startedAt);
        if (candidate?.tooLarge) {
          await pause(pending.sessionId, pending.sessionGeneration, pending.operationId, "PAUSED_RESPONSE_TOO_LARGE");
          return;
        }
        if (candidate?.unsupportedContent) {
          await pause(pending.sessionId, pending.sessionGeneration, pending.operationId, "PAUSED_UNSUPPORTED_RESPONSE_CONTENT");
          return;
        }
        if (candidate && candidate.quietWindowMs >= 600) assistant = candidate;
        else await new Promise<void>(resolve => setTimeout(resolve, 200));
      }
      if (!assistant) {
        await pause(pending.sessionId, pending.sessionGeneration, pending.operationId, "PAUSED_RESPONSE_TIMEOUT");
        return;
      }

      const assistantProbe = bridge.probe();
      if ((pending.destinationSide === "B" && !assistantProbe.verifiedRoute)
        || assistantProbe.providerId !== bridge.providerId
        || (assistantProbe.providerId === "gemini" && !assistantProbe.conversationIdentity)) {
        await pause(pending.sessionId, pending.sessionGeneration, pending.operationId, "PAUSED_USER_RECEIPT_UNPROVEN");
        return;
      }
      await sendReceipt({
        type: "DISCUSSION_ASSISTANT_RECEIPT",
        sessionId: pending.sessionId,
        sessionGeneration: pending.sessionGeneration,
        operationId: pending.operationId,
        relayId,
        destinationSide: pending.destinationSide,
        route: assistantProbe.route,
        contentRuntimeId: assistantProbe.contentRuntimeId,
        bindingGeneration: pending.bindingGeneration,
        messageId: assistant.messageId,
        ordinal: assistant.ordinal,
        streaming: assistant.streaming,
        quietWindowMs: assistant.quietWindowMs,
        interveningUserMessage: assistant.interveningUserMessage,
      });
    } finally {
      reconciling.delete(relayId);
    }
  };

  const listener: MessageListener = (rawMessage, sender, sendResponse) => {
    if (!rawMessage || typeof rawMessage.type !== "string" || !rawMessage.type.startsWith("DISCUSSION_")) return false;
    if (!isDiscussionRuntimeMessage(rawMessage) || sender.id !== runtime.id || sender.tab !== undefined) {
      sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "UNTRUSTED_SENDER", message: "不受信任的 discussion runtime message。" });
      return false;
    }

    if (rawMessage.type === "DISCUSSION_CONTENT_PROBE") {
      void Promise.all([bridge.latestAssistant(rawMessage.sourceMessageId), Promise.resolve(bridge.baseline())]).then(([assistant, baseline]) => {
        sendResponse({ type: "DISCUSSION_CONTENT_PROBE_RESULT", sessionId: rawMessage.sessionId, sessionGeneration: rawMessage.sessionGeneration, operationId: rawMessage.operationId, bindingGeneration: rawMessage.bindingGeneration, probe: bridge.probe(), assistant, baseline });
      });
      return true;
    }
    if (rawMessage.type === "DISCUSSION_CONTENT_REPROBE") {
      void (async () => {
        const probe = bridge.reprobe(rawMessage.restricted === true);
        const baseline = bridge.baseline();
        const receipt = rawMessage.restricted === true && rawMessage.relayId !== undefined && rawMessage.baselineOrdinal !== undefined
          ? await bridge.observeUserReceipt(rawMessage.relayId, rawMessage.baselineOrdinal, rawMessage.finalPayloadHash, rawMessage.inclusiveReceipt === true)
          : null;
        sendResponse({ type: "DISCUSSION_CONTENT_REPROBE_RESULT", sessionId: rawMessage.sessionId, sessionGeneration: rawMessage.sessionGeneration, operationId: rawMessage.operationId, bindingGeneration: rawMessage.bindingGeneration, probe, baseline, receipt });
      })();
      return true;
    }
    if (rawMessage.type === "DISCUSSION_ASSISTANT_PROBE") {
      void bridge.observeAssistantReceipt(rawMessage.relayId, rawMessage.userOrdinal, rawMessage.startedAt).then(observation => {
        const probe = bridge.probe();
        sendResponse({ sessionId: rawMessage.sessionId, sessionGeneration: rawMessage.sessionGeneration, operationId: rawMessage.operationId, relayId: rawMessage.relayId, providerId: probe.providerId, conversationIdentity: probe.conversationIdentity ?? undefined, route: probe.route, contentRuntimeId: probe.contentRuntimeId, bindingGeneration: rawMessage.bindingGeneration, ...(observation ?? { messageId: "", ordinal: -1, streaming: true, quietWindowMs: 0, interveningUserMessage: false }) });
      });
      return true;
    }
    if (rawMessage.type === "DISCUSSION_SUBMIT_ACK") {
      const backgroundSender = sender.id === runtime.id && sender.tab === undefined
        && (sender.url === undefined || sender.url === runtime.getURL("background.js"));
      const pending = pendingRelays.get(rawMessage.relayId);
      const currentProbe = bridge.probe();
      if (!backgroundSender || !pending || pending.sessionId !== rawMessage.sessionId || pending.sessionGeneration !== rawMessage.sessionGeneration
        || pending.operationId !== rawMessage.operationId || pending.bindingGeneration !== rawMessage.destinationBindingGeneration
        || pending.destinationRoute !== currentProbe.route || pending.contentRuntimeId !== currentProbe.contentRuntimeId
        || currentProbe.providerId !== bridge.providerId) {
        sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "STALE_SUBMIT_ACK", message: "submit acknowledgement 不符合目前 relay。" });
        return false;
      }
      pendingRelays.delete(rawMessage.relayId);
      void reconcileRelayReceipts(rawMessage.relayId, pending);
      sendResponse({ ok: true });
      return false;
    }
    if (rawMessage.type === "DISCUSSION_RELAY_SUBMIT") {
      const backgroundSender = sender.id === runtime.id && sender.tab === undefined
        && (sender.url === undefined || sender.url === runtime.getURL("background.js"));
      if (!backgroundSender) {
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: rawMessage.sessionId, sessionGeneration: rawMessage.sessionGeneration, operationId: rawMessage.operationId, relayId: rawMessage.relayId, accepted: false });
        return false;
      }
      const currentProbe = bridge.probe();
      if (rawMessage.responseDeadlineAt <= Date.now()
        || rawMessage.destinationRoute !== currentProbe.route
        || rawMessage.destinationContentRuntimeId !== currentProbe.contentRuntimeId
        || currentProbe.providerId !== bridge.providerId
        || (bridge.providerId === "gemini" && !currentProbe.conversationIdentity)
        || rawMessage.baselineUserOrdinal !== bridge.baseline().lastUserMessageOrdinal
        || attemptedRelayIds.has(rawMessage.relayId)) {
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: rawMessage.sessionId, sessionGeneration: rawMessage.sessionGeneration, operationId: rawMessage.operationId, relayId: rawMessage.relayId, accepted: false });
        return false;
      }
      const baselineOrdinal = rawMessage.baselineUserOrdinal;
      // Reserve before the asynchronous provider submit starts. A duplicate
      // delivery racing the first one must never produce a second click.
      attemptedRelayIds.add(rawMessage.relayId);
      void bridge.submit(rawMessage.envelope, undefined, rawMessage.responseDeadlineAt).then(accepted => {
        if (accepted) pendingRelays.set(rawMessage.relayId, {
          sessionId: rawMessage.sessionId,
          sessionGeneration: rawMessage.sessionGeneration,
          operationId: rawMessage.operationId,
          destinationSide: rawMessage.destinationSide,
          destinationRoute: rawMessage.destinationRoute,
          contentRuntimeId: bridge.probe().contentRuntimeId,
          bindingGeneration: rawMessage.destinationBindingGenerationAtSubmit,
          baselineOrdinal,
          ...(rawMessage.finalPayloadHash === undefined ? {} : { finalPayloadHash: rawMessage.finalPayloadHash }),
          responseDeadlineAt: rawMessage.responseDeadlineAt,
        });
        // Install receipt state before acknowledging submit so the following
        // ACK can never race the local pending context.
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: rawMessage.sessionId, sessionGeneration: rawMessage.sessionGeneration, operationId: rawMessage.operationId, relayId: rawMessage.relayId, accepted });
      }).catch(() => {
        sendResponse({ type: "DISCUSSION_RELAY_SUBMIT_RESULT", sessionId: rawMessage.sessionId, sessionGeneration: rawMessage.sessionGeneration, operationId: rawMessage.operationId, relayId: rawMessage.relayId, accepted: false });
      });
      return true;
    }
    return false;
  };

  runtime.onMessage.addListener(listener);
  return () => runtime.onMessage.removeListener(listener);
}
