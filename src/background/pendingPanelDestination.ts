import type { PanelDestination } from "../shared/panelProtocol.js";

export const PENDING_PANEL_DESTINATIONS_KEY = "planloopPendingPanelDestinations";
export const PANEL_DESTINATION_TTL_MS = 30_000;

export interface PendingPanelDestination {
  requestId: string;
  tabId: number;
  destination: PanelDestination;
  createdAt: number;
  expiresAt: number;
  deliveryState: "pending" | "delivered";
}

export interface PendingPanelDestinationStorage {
  read(): Promise<unknown>;
  write(value: Record<string, PendingPanelDestination>): Promise<void>;
}

export interface PendingPanelDestinationStore {
  set(pending: PendingPanelDestination): PendingPanelDestination;
  persist(pending: PendingPanelDestination): Promise<void>;
  peek(tabId: number): PendingPanelDestination | undefined;
  markDelivered(tabId: number, requestId: string): Promise<boolean>;
  acknowledge(tabId: number, requestId: string): Promise<boolean>;
  clearIfMatches(tabId: number, requestId: string): Promise<boolean>;
  clearTab(tabId: number): Promise<boolean>;
  hydrate(now?: number): Promise<void>;
  purgeExpired(now?: number): Promise<void>;
}

type PendingRecords = Record<string, PendingPanelDestination>;

function isPanelDestination(value: unknown): value is PanelDestination {
  return value === "overview" || value === "quick_actions" || value === "performance";
}

function isPendingDestination(value: unknown): value is PendingPanelDestination {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PendingPanelDestination>;
  return typeof candidate.requestId === "string"
    && typeof candidate.tabId === "number"
    && Number.isInteger(candidate.tabId)
    && isPanelDestination(candidate.destination)
    && typeof candidate.createdAt === "number"
    && typeof candidate.expiresAt === "number"
    && candidate.expiresAt > candidate.createdAt
    && (candidate.deliveryState === "pending" || candidate.deliveryState === "delivered");
}

function clone(pending: PendingPanelDestination): PendingPanelDestination {
  return { ...pending };
}

function keyFor(tabId: number): string {
  return String(tabId);
}

function recordFromUnknown(value: unknown, now: number): { records: PendingRecords; dirty: boolean } {
  const records: PendingRecords = {};
  let dirty = false;
  if (!value || typeof value !== "object") return { records, dirty: value !== undefined };

  for (const [key, candidate] of Object.entries(value)) {
    if (!isPendingDestination(candidate) || String(candidate.tabId) !== key || candidate.expiresAt <= now) {
      dirty = true;
      continue;
    }
    records[key] = clone(candidate);
  }
  return { records, dirty };
}

export function createPendingPanelDestination(
  tabId: number,
  requestId: string,
  destination: PanelDestination,
  now = Date.now(),
): PendingPanelDestination {
  return {
    requestId,
    tabId,
    destination,
    createdAt: now,
    expiresAt: now + PANEL_DESTINATION_TTL_MS,
    deliveryState: "pending",
  };
}

export function createPendingPanelDestinationStore(
  storage: PendingPanelDestinationStorage,
): PendingPanelDestinationStore {
  const pendingByTab = new Map<number, PendingPanelDestination>();
  let writeQueue = Promise.resolve();

  const snapshot = (): PendingRecords => {
    const records: PendingRecords = {};
    for (const [tabId, pending] of pendingByTab) records[keyFor(tabId)] = clone(pending);
    return records;
  };

  const enqueueSnapshot = (): Promise<void> => {
    const write = writeQueue.then(() => storage.write(snapshot()));
    writeQueue = write.catch(() => undefined);
    return write;
  };

  const persist = (pending: PendingPanelDestination): Promise<void> => {
    const write = writeQueue.then(async () => {
      const current = pendingByTab.get(pending.tabId);
      if (!current || current.requestId !== pending.requestId) return;
      await storage.write(snapshot());
    });
    writeQueue = write.catch(() => undefined);
    return write;
  };

  const hydrate = async (now = Date.now()): Promise<void> => {
    const persisted = recordFromUnknown(await storage.read(), now);
    for (const pending of Object.values(persisted.records)) {
      const current = pendingByTab.get(pending.tabId);
      if (!current || pending.createdAt > current.createdAt) pendingByTab.set(pending.tabId, pending);
    }
    if (persisted.dirty) await enqueueSnapshot();
  };

  const purgeExpired = async (now = Date.now()): Promise<void> => {
    await hydrate(now);
    let changed = false;
    for (const [tabId, pending] of pendingByTab) {
      if (pending.expiresAt <= now) {
        pendingByTab.delete(tabId);
        changed = true;
      }
    }
    if (changed) await enqueueSnapshot();
  };

  return {
    set(pending) {
      pendingByTab.set(pending.tabId, clone(pending));
      return clone(pending);
    },

    persist,

    peek(tabId) {
      const pending = pendingByTab.get(tabId);
      return pending ? clone(pending) : undefined;
    },

    async markDelivered(tabId, requestId) {
      const pending = pendingByTab.get(tabId);
      if (!pending || pending.requestId !== requestId) return false;
      pending.deliveryState = "delivered";
      await persist(pending);
      return true;
    },

    async acknowledge(tabId, requestId) {
      return this.clearIfMatches(tabId, requestId);
    },

    async clearIfMatches(tabId, requestId) {
      const pending = pendingByTab.get(tabId);
      if (!pending || pending.requestId !== requestId) return false;
      pendingByTab.delete(tabId);
      await enqueueSnapshot();
      return true;
    },

    async clearTab(tabId) {
      if (!pendingByTab.delete(tabId)) return false;
      await enqueueSnapshot();
      return true;
    },

    hydrate,
    purgeExpired,
  };
}
