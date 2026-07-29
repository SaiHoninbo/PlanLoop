import {
  createWorkflowStatusCard,
  createWorkflowStatusCardFromHandoff,
  MAX_WORKFLOW_STATUS_CARDS,
  normalizeWorkflowStatusCards,
  updateWorkflowStatusCard,
  type WorkflowHandoffDraft,
  type WorkflowStatusCard,
  type WorkflowStatusCardDraft,
  type WorkflowStatusCardPatch,
  type WorkflowStatusLoadResult,
} from "../shared/workflowStatus.js";

export interface WorkflowStatusStorage {
  read(): Promise<unknown>;
  write(cards: WorkflowStatusCard[]): Promise<void>;
}

export function createWorkflowStatusAuthority(
  storage: WorkflowStatusStorage,
  now: () => Date = () => new Date(),
) {
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation, operation);
    queue = next.catch(() => undefined);
    return next;
  };

  const readCurrent = async (): Promise<WorkflowStatusLoadResult> => normalizeWorkflowStatusCards(await storage.read());

  const commit = async (cards: WorkflowStatusCard[]): Promise<WorkflowStatusCard[]> => {
    await storage.write(cards);
    return cards;
  };

  return {
    load(): Promise<WorkflowStatusLoadResult> {
      return enqueue(readCurrent);
    },
    create(draft: WorkflowStatusCardDraft): Promise<WorkflowStatusCard[]> {
      return enqueue(async () => {
        const current = await readCurrent();
        if (current.cards.length >= MAX_WORKFLOW_STATUS_CARDS) {
          throw new Error(`最多只能保存 ${MAX_WORKFLOW_STATUS_CARDS} 張工作卡。請先刪除不需要的卡片。`);
        }
        const card = createWorkflowStatusCard(draft, now);
        return commit([...current.cards, card]);
      });
    },
    createFromHandoff(draft: WorkflowHandoffDraft): Promise<WorkflowStatusCard[]> {
      return enqueue(async () => {
        const current = await readCurrent();
        if (current.cards.length >= MAX_WORKFLOW_STATUS_CARDS) {
          throw new Error(`最多只能保存 ${MAX_WORKFLOW_STATUS_CARDS} 張工作卡。請先刪除不需要的卡片。`);
        }
        const card = createWorkflowStatusCardFromHandoff(draft, now);
        return commit([...current.cards, card]);
      });
    },
    update(cardId: string, patch: WorkflowStatusCardPatch): Promise<WorkflowStatusCard[]> {
      return enqueue(async () => {
        const current = await readCurrent();
        const index = current.cards.findIndex(card => card.id === cardId);
        if (index < 0) throw new Error("找不到要更新的工作卡。");
        const next = [...current.cards];
        next[index] = updateWorkflowStatusCard(next[index]!, patch, now);
        return commit(next);
      });
    },
    remove(cardId: string): Promise<WorkflowStatusCard[]> {
      return enqueue(async () => {
        const current = await readCurrent();
        if (!current.cards.some(card => card.id === cardId)) throw new Error("找不到要刪除的工作卡。");
        return commit(current.cards.filter(card => card.id !== cardId));
      });
    },
    clear(): Promise<WorkflowStatusCard[]> {
      return enqueue(() => commit([]));
    },
  };
}
