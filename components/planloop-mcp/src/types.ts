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
  /** Safe optional metadata for the virtual multi-root listing. */
  project?: string;
  target_kind?: "repository" | "evidence" | "directory" | "excluded";
  display_name?: string;
}

export interface FileReadRecord {
  path: string;
  content: string;
  /** Present only when a caller opts into a non-default response mode. */
  content_mode?: "FULL_CONTENT" | "TARGETED_CONTENT" | "DIGEST_ONLY" | "STRUCTURED_SUMMARY" | "METADATA_ONLY";
  /** Distinguishes omitted content from a genuinely empty file. */
  content_included?: boolean;
  summary?: {
    kind: "DETERMINISTIC_TEXT_METADATA";
    byte_length: number;
    line_count: number;
    file_extension: string | null;
  } | null;
  byte_length: number;
  returned_byte_length: number;
  /** SHA-256 of the complete bytes read from the source file. */
  full_source_content_digest?: string | null;
  digest_basis?: "COMPLETE_SOURCE_BYTES" | "UNAVAILABLE";
  /** SHA-256 of the exact returned projection, never the full source digest. */
  returned_projection_digest?: string | null;
  observed_at?: string;
  observation_id?: string | null;
  head_anchor?: string | null;
  status_digest?: string | null;
  worktree_identity?: {
    status: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
    path_digest: string | null;
    device: string | null;
    inode: string | null;
  };
  range: {
    requested_start_line: number | null;
    requested_max_lines: number | null;
    returned_start_line: number | null;
    returned_end_line: number | null;
  } | null;
  returned_range?: {
    requested_start_line: number | null;
    requested_max_lines: number | null;
    returned_start_line: number | null;
    returned_end_line: number | null;
  } | null;
  read_observation?: {
    observed_at: string;
    scope: "FILE_AFTER_READ" | "UNAVAILABLE";
    observation_id: string | null;
    observation_coherence: "COHERENT" | "PARTIAL" | "NOT_PROVEN";
    git_probe_status?: "COMPLETE" | "TIMED_OUT" | "FAILED" | "NOT_A_REPOSITORY" | "NOT_ATTEMPTED" | "NOT_REQUESTED";
    head_anchor: string | null;
    status_digest: string | null;
    status_digest_scope: "TRACKED_ONLY" | "UNAVAILABLE";
    worktree_identity: {
      status: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
      path_digest: string | null;
      device: string | null;
      inode: string | null;
    };
  };
}

export interface SearchMatchRecord {
  path: string;
  line: number;
  column: number;
  preview: string;
  /** Content-sensitive identity captured at search time. */
  content_digest?: string | null;
  digest_basis?: "COMPLETE_SOURCE_BYTES" | "UNAVAILABLE";
  observed_at?: string;
}

export interface SearchResultRecord {
  query: string;
  matches: SearchMatchRecord[];
  total_matches: number;
  scope_complete?: boolean;
  scope_content_identity?: "PROVEN" | "PARTIAL" | "NOT_PROVEN";
  /** Complete source digest when the searched scope is one file. */
  scope_content_digest?: string | null;
  observed_at?: string | null;
}
