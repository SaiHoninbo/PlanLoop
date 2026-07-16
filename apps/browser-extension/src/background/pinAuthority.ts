import { MAX_PINNED_MESSAGES, normalizePinnedAssistantMessages, type PinnedAssistantMessage } from "../shared/quickActions.js";
import type { PinRequest } from "../shared/panelProtocol.js";

export type PinMutationRequest = PinRequest;

interface PinStorage {
  read(): Promise<unknown>;
  write(next: PinnedAssistantMessage[]): Promise<void>;
}

interface PinAuthorityOptions {
  onChanged?: (pins: PinnedAssistantMessage[]) => Promise<void> | void;
}

export function createPinAuthority(storage: PinStorage, options: PinAuthorityOptions = {}) {
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation, operation);
    queue = next.catch(() => undefined);
    return next;
  };

  const validate = (request: PinMutationRequest): void => {
    if (request.role !== "assistant") throw new Error("Only assistant messages can be pinned.");
    if (!request.conversationKey.trim() || !request.messageId.trim()) throw new Error("A stable pin identity is required.");
  };

  const commit = async (pins: PinnedAssistantMessage[]): Promise<PinnedAssistantMessage[]> => {
    const normalized = normalizePinnedAssistantMessages(pins);
    await storage.write(normalized);
    await options.onChanged?.(normalized);
    return normalized;
  };

  return {
    setPin(request: PinMutationRequest): Promise<PinnedAssistantMessage[]> {
      return enqueue(async () => {
        validate(request);
        const current = normalizePinnedAssistantMessages(await storage.read());
        const conversationKey = request.conversationKey.trim();
        const messageId = request.messageId.trim();
        const next = current.filter(pin => !(pin.conversationKey === conversationKey && pin.messageId === messageId));
        next.push({
          conversationKey,
          messageId,
          ...(request.preview?.trim() ? { preview: request.preview.replace(/\s+/g, " ").trim().slice(0, 300) } : {}),
        });
        return commit(next.slice(-MAX_PINNED_MESSAGES));
      });
    },
    removePin(request: PinMutationRequest): Promise<PinnedAssistantMessage[]> {
      return enqueue(async () => {
        validate(request);
        const current = normalizePinnedAssistantMessages(await storage.read());
        return commit(current.filter(pin => !(pin.conversationKey === request.conversationKey && pin.messageId === request.messageId)));
      });
    },
    clearPins(): Promise<PinnedAssistantMessage[]> {
      return enqueue(() => commit([]));
    },
  };
}
