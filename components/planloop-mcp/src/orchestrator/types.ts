export interface CreateOrchestratorRunArtifactsInput {
  requestMarkdown: string;
  repoContextPackMarkdown: string;
  planDraftMarkdown: string;
  baseDir?: string;
  now?: () => Date;
  randomHex?: () => string;
}

export interface OrchestratorRunArtifactPaths {
  request: string;
  repoContextPack: string;
  planDraft: string;
  executionHandoff: string;
}

export interface CreateOrchestratorRunArtifactsResult {
  runId: string;
  runDir: string;
  filePaths: OrchestratorRunArtifactPaths;
}
