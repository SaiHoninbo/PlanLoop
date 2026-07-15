export interface PendingNavigationTarget {
  requestId: string;
  tabId: number;
  conversationKey: string;
  messageId: string;
  targetPath: string;
  createdAt: number;
  expiresAt: number;
}

export interface PendingNavigationStorage {
  read(): Promise<unknown>;
  write(value: Record<string, PendingNavigationTarget>): Promise<void>;
}

export const PENDING_NAVIGATION_TTL_MS = 45_000;

export function targetPathForConversation(conversationKey: string): string | undefined {
  const path = conversationKey.trim();
  if (!path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#")) return undefined;
  return `https://chatgpt.com${path}`;
}

function isTarget(value: unknown): value is PendingNavigationTarget {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.requestId === "string"
    && typeof record.tabId === "number"
    && typeof record.conversationKey === "string"
    && typeof record.messageId === "string"
    && typeof record.targetPath === "string"
    && typeof record.createdAt === "number"
    && typeof record.expiresAt === "number";
}

function normalizeTargets(value: unknown): Record<string, PendingNavigationTarget> {
  if (!value || typeof value !== "object") return {};
  const result: Record<string, PendingNavigationTarget> = {};
  for (const [key, candidate] of Object.entries(value)) {
    if (isTarget(candidate) && String(candidate.tabId) === key) result[key] = candidate;
  }
  return result;
}

export function createPendingNavigationStore(
  storage: PendingNavigationStorage,
  now: () => number = () => Date.now(),
  ttlMs = PENDING_NAVIGATION_TTL_MS,
) {
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation, operation);
    queue = next.catch(() => undefined);
    return next;
  };

  const readFresh = async (): Promise<Record<string, PendingNavigationTarget>> => {
    const current = normalizeTargets(await storage.read());
    const timestamp = now();
    const fresh: Record<string, PendingNavigationTarget> = {};
    for (const [key, target] of Object.entries(current)) {
      if (target.expiresAt > timestamp) fresh[key] = target;
    }
    if (Object.keys(fresh).length !== Object.keys(current).length) await storage.write(fresh);
    return fresh;
  };

  return {
    set(target: Omit<PendingNavigationTarget, "createdAt" | "expiresAt"> & Partial<Pick<PendingNavigationTarget, "createdAt" | "expiresAt">>): Promise<PendingNavigationTarget> {
      return enqueue(async () => {
        const current = await readFresh();
        const createdAt = target.createdAt ?? now();
        const next: PendingNavigationTarget = {
          ...target,
          createdAt,
          expiresAt: target.expiresAt ?? createdAt + ttlMs,
        };
        current[String(next.tabId)] = next;
        await storage.write(current);
        return next;
      });
    },
    peekForContentReady(tabId: number, conversationKey: string): Promise<PendingNavigationTarget | undefined> {
      return enqueue(async () => {
        const current = await readFresh();
        const key = String(tabId);
        const target = current[key];
        if (!target) return undefined;
        if (target.conversationKey !== conversationKey) {
          delete current[key];
          await storage.write(current);
          return undefined;
        }
        return target;
      });
    },
    acknowledgeConsumed(tabId: number, requestId: string): Promise<boolean> {
      return enqueue(async () => {
        const current = await readFresh();
        const key = String(tabId);
        const target = current[key];
        if (!target || target.requestId !== requestId) return false;
        delete current[key];
        await storage.write(current);
        return true;
      });
    },
    clear(tabId: number): Promise<void> {
      return enqueue(async () => {
        const current = await readFresh();
        delete current[String(tabId)];
        await storage.write(current);
      });
    },
    purgeExpired(): Promise<void> {
      return enqueue(async () => {
        await readFresh();
      });
    },
  };
}
