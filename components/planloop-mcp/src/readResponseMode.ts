import path from "node:path";
import * as z from "zod";

export const readResponseModeSchema = z.enum(["full", "digest", "summary", "metadata"]);
export type ReadResponseMode = z.infer<typeof readResponseModeSchema>;

export const readContentModeSchema = z.enum([
  "FULL_CONTENT",
  "TARGETED_CONTENT",
  "DIGEST_ONLY",
  "STRUCTURED_SUMMARY",
  "METADATA_ONLY",
]);
export type ReadContentMode = z.infer<typeof readContentModeSchema>;

export interface DeterministicTextSummary {
  kind: "DETERMINISTIC_TEXT_METADATA";
  byte_length: number;
  line_count: number;
  file_extension: string | null;
}

export function outputModeForRead(mode: ReadResponseMode, targeted: boolean): ReadContentMode {
  if (mode === "metadata") return "METADATA_ONLY";
  if (mode === "digest") return "DIGEST_ONLY";
  if (mode === "summary") return "STRUCTURED_SUMMARY";
  return targeted ? "TARGETED_CONTENT" : "FULL_CONTENT";
}

export function summarizeTextFile(relativePath: string, byteLength: number, content: string): DeterministicTextSummary {
  const separators = content.match(/\r\n|\r|\n/gu)?.length ?? 0;
  const endsWithSeparator = /(?:\r\n|\r|\n)$/u.test(content);
  return {
    kind: "DETERMINISTIC_TEXT_METADATA",
    byte_length: byteLength,
    line_count: content.length === 0 ? 0 : separators + (endsWithSeparator ? 0 : 1),
    file_extension: path.extname(relativePath).slice(1).toLowerCase() || null,
  };
}
