export const WORKFLOW_STATUS_SCHEMA_VERSION = "1.0" as const;
export const WORKFLOW_STATUS_STORAGE_KEY = "planloopWorkflowStatusCardsV1" as const;
export const MAX_WORKFLOW_STATUS_CARDS = 100;
export const MAX_WORKFLOW_TITLE_LENGTH = 120;
export const MAX_WORKFLOW_GOAL_LENGTH = 2_000;
export const MAX_WORKFLOW_NEXT_ACTION_LENGTH = 1_000;
export const MAX_WORKFLOW_BLOCKER_LENGTH = 1_000;

export const WORKFLOW_STATUS_VALUES = ["PLANNED", "ACTIVE", "BLOCKED", "DONE"] as const;
export type WorkflowStatus = (typeof WORKFLOW_STATUS_VALUES)[number];

export const WORKFLOW_SOURCE_KINDS = ["USER_CREATED", "HANDOFF_DRAFT"] as const;
export type WorkflowSourceKind = (typeof WORKFLOW_SOURCE_KINDS)[number];

export interface WorkflowStatusCard {
  schemaVersion: typeof WORKFLOW_STATUS_SCHEMA_VERSION;
  id: string;
  title: string;
  goal: string;
  nextAction: string;
  status: WorkflowStatus;
  blocker: string;
  sourceKind: WorkflowSourceKind;
  createdAt: string;
  updatedAt: string;
  executionAuthorization: false;
  filesystemAuthorization: false;
  repositoryAuthority: false;
  cloudAuthority: false;
  statusSource: "USER_LOCAL_ANNOTATION";
}

export interface WorkflowStatusCardDraft {
  title: string;
  goal?: string;
  nextAction?: string;
  status?: WorkflowStatus;
  blocker?: string;
  sourceKind?: WorkflowSourceKind;
  id?: unknown;
  schemaVersion?: unknown;
  executionAuthorization?: unknown;
  filesystemAuthorization?: unknown;
  repositoryAuthority?: unknown;
  cloudAuthority?: unknown;
  statusSource?: unknown;
}

export interface WorkflowStatusCardPatch {
  title?: string;
  goal?: string;
  nextAction?: string;
  status?: WorkflowStatus;
  blocker?: string;
  executionAuthorization?: unknown;
  filesystemAuthorization?: unknown;
  repositoryAuthority?: unknown;
  cloudAuthority?: unknown;
  statusSource?: unknown;
}

export interface WorkflowHandoffDraft {
  title: string;
  goal: string;
  expectedResult: string;
  nextAction?: string;
}

export interface WorkflowStatusLoadResult {
  cards: WorkflowStatusCard[];
  invalidCount: number;
}

export class WorkflowStatusValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowStatusValidationError";
  }
}

export class WorkflowStatusCapacityError extends Error {
  constructor(message = `最多只能保存 ${MAX_WORKFLOW_STATUS_CARDS} 張工作卡。請先刪除不需要的卡片。`) {
    super(message);
    this.name = "WorkflowStatusCapacityError";
  }
}

function normalizeText(value: unknown, maxLength: number): string {
  return typeof value === "string"
    ? value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim().slice(0, maxLength)
    : "";
}

function strictText(value: unknown, label: string, maxLength: number, required = false): string {
  if (typeof value !== "string") {
    if (required) throw new WorkflowStatusValidationError(`${label}為必填欄位。`);
    return "";
  }
  const normalized = normalizeText(value, maxLength);
  if (required && !normalized) throw new WorkflowStatusValidationError(`${label}為必填欄位。`);
  if (value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim().length > maxLength) {
    throw new WorkflowStatusValidationError(`${label}不可超過 ${maxLength.toLocaleString()} 字元。`);
  }
  return normalized;
}

function normalizeDate(value: unknown, fallback: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return fallback;
  return new Date(value).toISOString();
}

function isWorkflowStatus(value: unknown): value is WorkflowStatus {
  return typeof value === "string" && (WORKFLOW_STATUS_VALUES as readonly string[]).includes(value);
}

function isWorkflowSourceKind(value: unknown): value is WorkflowSourceKind {
  return typeof value === "string" && (WORKFLOW_SOURCE_KINDS as readonly string[]).includes(value);
}

function authorityFields(): Pick<WorkflowStatusCard, "executionAuthorization" | "filesystemAuthorization" | "repositoryAuthority" | "cloudAuthority" | "statusSource"> {
  return {
    executionAuthorization: false,
    filesystemAuthorization: false,
    repositoryAuthority: false,
    cloudAuthority: false,
    statusSource: "USER_LOCAL_ANNOTATION",
  };
}

export function createWorkflowStatusCard(
  input: WorkflowStatusCardDraft,
  now: () => Date = () => new Date(),
): WorkflowStatusCard {
  const title = strictText(input.title, "標題", MAX_WORKFLOW_TITLE_LENGTH, true);
  const goal = strictText(input.goal ?? "", "目標", MAX_WORKFLOW_GOAL_LENGTH);
  const nextAction = strictText(input.nextAction ?? "", "下一步", MAX_WORKFLOW_NEXT_ACTION_LENGTH);
  const status = input.status ?? "PLANNED";
  if (!isWorkflowStatus(status)) throw new WorkflowStatusValidationError("工作卡狀態無效。");
  const blocker = strictText(input.blocker ?? "", "阻塞原因", MAX_WORKFLOW_BLOCKER_LENGTH);
  if (status === "BLOCKED" && !blocker) throw new WorkflowStatusValidationError("狀態為 BLOCKED 時必須填寫阻塞原因。");
  if (status !== "BLOCKED" && blocker) throw new WorkflowStatusValidationError("只有 BLOCKED 狀態可以填寫阻塞原因。");
  const sourceKind = input.sourceKind ?? "USER_CREATED";
  if (!isWorkflowSourceKind(sourceKind)) throw new WorkflowStatusValidationError("工作卡來源無效。");
  const timestamp = now().toISOString();
  const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : crypto.randomUUID();
  if (id.length > 160) throw new WorkflowStatusValidationError("工作卡識別碼無效。");

  return {
    schemaVersion: WORKFLOW_STATUS_SCHEMA_VERSION,
    id,
    title,
    goal,
    nextAction,
    status,
    blocker,
    sourceKind,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...authorityFields(),
  };
}

export function createWorkflowStatusCardFromHandoff(
  input: WorkflowHandoffDraft,
  now: () => Date = () => new Date(),
): WorkflowStatusCard {
  return createWorkflowStatusCard({
    title: input.title,
    goal: [input.goal, input.expectedResult].filter(Boolean).join("\n\n"),
    nextAction: input.nextAction,
    sourceKind: "HANDOFF_DRAFT",
    status: "PLANNED",
  }, now);
}

export function updateWorkflowStatusCard(
  card: WorkflowStatusCard,
  patch: WorkflowStatusCardPatch,
  now: () => Date = () => new Date(),
): WorkflowStatusCard {
  const next = createWorkflowStatusCard({
    title: patch.title ?? card.title,
    goal: patch.goal ?? card.goal,
    nextAction: patch.nextAction ?? card.nextAction,
    status: patch.status ?? card.status,
    blocker: patch.blocker ?? card.blocker,
    sourceKind: card.sourceKind,
    id: card.id,
  }, now);
  return { ...next, createdAt: card.createdAt, updatedAt: now().toISOString() };
}

export function normalizeWorkflowStatusCard(value: unknown): WorkflowStatusCard | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<WorkflowStatusCard>;
  if (candidate.schemaVersion !== WORKFLOW_STATUS_SCHEMA_VERSION) return null;
  if (typeof candidate.id !== "string" || !candidate.id.trim() || candidate.id.length > 160) return null;
  if (!isWorkflowStatus(candidate.status) || !isWorkflowSourceKind(candidate.sourceKind)) return null;
  if (typeof candidate.title !== "string" || !candidate.title.trim() || candidate.title.trim().length > MAX_WORKFLOW_TITLE_LENGTH) return null;
  if (typeof candidate.goal !== "string" || candidate.goal.length > MAX_WORKFLOW_GOAL_LENGTH) return null;
  if (typeof candidate.nextAction !== "string" || candidate.nextAction.length > MAX_WORKFLOW_NEXT_ACTION_LENGTH) return null;
  if (typeof candidate.blocker !== "string" || candidate.blocker.length > MAX_WORKFLOW_BLOCKER_LENGTH) return null;
  if (candidate.status === "BLOCKED" && !candidate.blocker.trim()) return null;
  if (candidate.status !== "BLOCKED" && candidate.blocker.trim()) return null;
  if (typeof candidate.createdAt !== "string" || Number.isNaN(Date.parse(candidate.createdAt))) return null;
  if (typeof candidate.updatedAt !== "string" || Number.isNaN(Date.parse(candidate.updatedAt))) return null;
  return {
    schemaVersion: WORKFLOW_STATUS_SCHEMA_VERSION,
    id: candidate.id.trim(),
    title: normalizeText(candidate.title, MAX_WORKFLOW_TITLE_LENGTH),
    goal: normalizeText(candidate.goal, MAX_WORKFLOW_GOAL_LENGTH),
    nextAction: normalizeText(candidate.nextAction, MAX_WORKFLOW_NEXT_ACTION_LENGTH),
    status: candidate.status,
    blocker: normalizeText(candidate.blocker, MAX_WORKFLOW_BLOCKER_LENGTH),
    sourceKind: candidate.sourceKind,
    createdAt: new Date(candidate.createdAt).toISOString(),
    updatedAt: new Date(candidate.updatedAt).toISOString(),
    ...authorityFields(),
  };
}

export function normalizeWorkflowStatusCards(value: unknown): WorkflowStatusLoadResult {
  if (!Array.isArray(value)) return { cards: [], invalidCount: value == null ? 0 : 1 };
  const cards: WorkflowStatusCard[] = [];
  let invalidCount = 0;
  for (const entry of value) {
    const card = normalizeWorkflowStatusCard(entry);
    if (!card || cards.some(existing => existing.id === card.id)) {
      invalidCount += 1;
      continue;
    }
    if (cards.length >= MAX_WORKFLOW_STATUS_CARDS) {
      invalidCount += 1;
      continue;
    }
    cards.push(card);
  }
  return { cards, invalidCount };
}
