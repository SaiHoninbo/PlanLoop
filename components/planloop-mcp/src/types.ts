export type EntryType = "file" | "directory" | "symlink" | "other";

export interface WarningEnvelope {
  code: string;
  message: string;
}

export interface ErrorEnvelope {
  code: string;
  message: string;
}

export interface ToolEnvelope<TData> {
  [key: string]: unknown;
  tool: string;
  root_label: string;
  path_scope: string;
  truncated: boolean;
  warnings: WarningEnvelope[];
  errors: ErrorEnvelope[];
  data: TData;
}

export interface DirEntryRecord {
  name: string;
  type: EntryType;
  size: number;
  modified_at: string;
}

export interface FileReadRecord {
  path: string;
  content: string;
  byte_length: number;
}

export interface SearchMatchRecord {
  path: string;
  line: number;
  column: number;
  preview: string;
}

export interface SearchResultRecord {
  query: string;
  matches: SearchMatchRecord[];
  total_matches: number;
}
