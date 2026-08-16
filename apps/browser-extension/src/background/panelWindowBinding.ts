export interface PanelBindingCommit {
  connectionLive: boolean;
  currentGeneration: number;
  requestGeneration: number;
  currentWindowId?: number;
  requestWindowId: number;
}

export function asPanelWindowId(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function nextPanelBindingGeneration(current: number): number {
  return current + 1;
}

export function resolveUniquePanelWindowId(
  declaredWindowId: unknown,
  boundWindowIds: readonly number[],
): number | undefined {
  const windowId = asPanelWindowId(declaredWindowId);
  if (windowId === undefined) return undefined;
  const matches = boundWindowIds.filter(candidate => candidate === windowId);
  return matches.length === 1 ? windowId : undefined;
}

export function shouldCommitPanelBinding(commit: PanelBindingCommit): boolean {
  return commit.connectionLive
    && commit.currentGeneration === commit.requestGeneration
    && commit.currentWindowId === commit.requestWindowId;
}
