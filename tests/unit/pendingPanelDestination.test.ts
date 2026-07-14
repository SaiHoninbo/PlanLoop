import { describe, expect, it } from "vitest";
import {
  PANEL_DESTINATION_TTL_MS,
  createPendingPanelDestination,
  createPendingPanelDestinationStore,
  type PendingPanelDestination,
} from "../../src/background/pendingPanelDestination.js";

function createMemoryStorage(initial: Record<string, PendingPanelDestination> = {}) {
  let value = structuredClone(initial);
  const writes: Record<string, PendingPanelDestination>[] = [];
  return {
    storage: {
      read: async () => structuredClone(value),
      write: async (next: Record<string, PendingPanelDestination>) => {
        value = structuredClone(next);
        writes.push(structuredClone(next));
      },
    },
    get value() { return value; },
    writes,
  };
}

describe("pending panel destination store", () => {
  it("keeps one latest destination per tab and ignores a stale ACK", async () => {
    const memory = createMemoryStorage();
    const store = createPendingPanelDestinationStore(memory.storage);
    const first = createPendingPanelDestination(42, "first", "overview", 100);
    const second = createPendingPanelDestination(42, "second", "quick_actions", 101);
    store.set(first);
    await store.persist(first);
    store.set(second);
    await store.persist(second);

    await expect(store.acknowledge(42, "first")).resolves.toBe(false);
    expect(store.peek(42)).toMatchObject({ requestId: "second", destination: "quick_actions" });
    await expect(store.acknowledge(42, "second")).resolves.toBe(true);
    expect(store.peek(42)).toBeUndefined();
    expect(memory.value).toEqual({});
  });

  it("expires durable and in-memory records after the TTL", async () => {
    const memory = createMemoryStorage();
    const store = createPendingPanelDestinationStore(memory.storage);
    const pending = createPendingPanelDestination(7, "expiring", "performance", 1000);
    store.set(pending);
    await store.persist(pending);

    await store.purgeExpired(1000 + PANEL_DESTINATION_TTL_MS + 1);

    expect(store.peek(7)).toBeUndefined();
    expect(memory.value).toEqual({});
  });

  it("hydrates session state after a service worker restart", async () => {
    const pending = createPendingPanelDestination(9, "restart", "overview", 2000);
    const memory = createMemoryStorage({ "9": pending });
    const store = createPendingPanelDestinationStore(memory.storage);

    await store.hydrate(2001);

    expect(store.peek(9)).toEqual(pending);
  });

  it("serializes persistence so a rapid newer request wins durable storage", async () => {
    const memory = createMemoryStorage();
    let releaseFirst!: () => void;
    let firstWrite = true;
    const firstWriteGate = new Promise<void>(resolve => { releaseFirst = resolve; });
    const storage = {
      read: memory.storage.read,
      write: async (next: Record<string, PendingPanelDestination>) => {
        if (firstWrite) {
          firstWrite = false;
          await firstWriteGate;
        }
        await memory.storage.write(next);
      },
    };
    const store = createPendingPanelDestinationStore(storage);
    const first = createPendingPanelDestination(5, "first", "overview", 3000);
    const second = createPendingPanelDestination(5, "second", "performance", 3001);
    store.set(first);
    const firstPersist = store.persist(first);
    store.set(second);
    const secondPersist = store.persist(second);
    releaseFirst();
    await Promise.all([firstPersist, secondPersist]);

    expect(memory.value["5"]?.requestId).toBe("second");
  });
});
