export const HANDOFF_SCHEMA_VERSION = "1.0" as const;
export const HANDOFF_KIND = "PLANLOOP_BROWSER_SELECTED_CONTEXT_HANDOFF" as const;
export const HANDOFF_SOURCE_SURFACE = "CHATGPT" as const;
export const HANDOFF_CAPTURE_MODE = "USER_SELECTION" as const;
export const MAX_SELECTED_CONTEXT_LENGTH = 50_000;

export interface SelectedContextHandoff {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  kind: typeof HANDOFF_KIND;
  title: string;
  goal: string;
  selectedContext: string;
  constraints: string;
  expectedResult: string;
  createdAt: string;
  sourceSurface: typeof HANDOFF_SOURCE_SURFACE;
  captureMode: typeof HANDOFF_CAPTURE_MODE;
  executionAuthorization: false;
  filesystemAuthorization: false;
  repositoryAuthority: false;
}

export type HandoffEditableField = "title" | "goal" | "constraints" | "expectedResult";

export interface HandoffDraftInput {
  title?: string;
  goal?: string;
  selectedContext: string;
  constraints?: string;
  expectedResult?: string;
  createdAt?: string;
  executionAuthorization?: unknown;
  filesystemAuthorization?: unknown;
  repositoryAuthority?: unknown;
  sourceSurface?: unknown;
  captureMode?: unknown;
}

export class HandoffValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffValidationError";
  }
}

function normalizeText(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim()
    : "";
}

function normalizeCreatedAt(value: unknown, now: () => Date): string {
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return now().toISOString();
}

export function normalizeHandoffDraft(input: HandoffDraftInput, now: () => Date = () => new Date()): SelectedContextHandoff {
  const selectedContext = normalizeText(input.selectedContext);
  if (!selectedContext) throw new HandoffValidationError("請先選取要交接的內容。");
  if (selectedContext.length > MAX_SELECTED_CONTEXT_LENGTH) {
    throw new HandoffValidationError(`選取內容不可超過 ${MAX_SELECTED_CONTEXT_LENGTH.toLocaleString()} 字元。`);
  }

  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    kind: HANDOFF_KIND,
    title: normalizeText(input.title) || "ChatGPT 選取內容 Handoff",
    goal: normalizeText(input.goal),
    selectedContext,
    constraints: normalizeText(input.constraints),
    expectedResult: normalizeText(input.expectedResult),
    createdAt: normalizeCreatedAt(input.createdAt, now),
    sourceSurface: HANDOFF_SOURCE_SURFACE,
    captureMode: HANDOFF_CAPTURE_MODE,
    executionAuthorization: false,
    filesystemAuthorization: false,
    repositoryAuthority: false,
  };
}

export function renderHandoffMarkdown(handoff: SelectedContextHandoff): string {
  const lines = (value: string): string[] => value ? value.split("\n") : ["（未填寫）"];
  const quote = (value: string): string => lines(value).map(line => `> ${line || " "}`).join("\n");
  return [
    `# ${handoff.title}`,
    "",
    `- Schema: \`${handoff.schemaVersion}\``,
    `- Source surface: ${handoff.sourceSurface}`,
    `- Capture mode: ${handoff.captureMode}`,
    `- Created at: ${handoff.createdAt}`,
    "- Execution authorization: false",
    "- Filesystem authorization: false",
    "- Repository authority: false",
    "",
    "## Goal",
    "",
    quote(handoff.goal),
    "",
    "## Selected context",
    "",
    quote(handoff.selectedContext),
    "",
    "## Constraints",
    "",
    quote(handoff.constraints),
    "",
    "## Expected result",
    "",
    quote(handoff.expectedResult),
    "",
  ].join("\n");
}

export function serializeHandoffJson(handoff: SelectedContextHandoff): string {
  return `${JSON.stringify(handoff, null, 2)}\n`;
}

export function handoffDownloadFileName(handoff: SelectedContextHandoff, extension: "md" | "json"): string {
  const safeTitle = handoff.title
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "selected-context-handoff";
  return `planloop-${safeTitle}.${extension}`;
}
