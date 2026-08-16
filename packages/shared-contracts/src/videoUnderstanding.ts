export const VIDEO_UNDERSTANDING_CONTRACT_VERSION = 1 as const;

export type VideoSource = "douyin";

export type VideoEvidenceKind =
  | "page"
  | "media"
  | "speech"
  | "screen_text"
  | "merge"
  | "warning";

export interface VideoUnderstandingRequest {
  url: string;
}

export interface VideoMetadata {
  author?: string;
  title?: string;
  description?: string;
  hashtags?: string[];
  durationSeconds?: number;
}

export interface VideoSpeechSegment {
  startSeconds?: number;
  endSeconds?: number;
  text: string;
}

export interface VideoScreenTextSegment {
  timestampSeconds?: number;
  text: string;
}

export interface VideoCoverage {
  linkResolved: boolean;
  pageText: boolean;
  mediaResolved: boolean;
  audioTranscript: boolean;
  screenOcr: boolean;
  complete: boolean;
}

export interface VideoEvidence {
  kind: VideoEvidenceKind;
  source: string;
  timestampSeconds?: number;
  detail?: string;
}

export interface VideoUnderstandingResult {
  contractVersion: typeof VIDEO_UNDERSTANDING_CONTRACT_VERSION;
  source: VideoSource;
  sourceUrl: string;
  canonicalUrl?: string;
  videoId?: string;
  metadata: VideoMetadata;
  speech: VideoSpeechSegment[];
  screenText: VideoScreenTextSegment[];
  mergedTranscript: string;
  coverage: VideoCoverage;
  evidence: VideoEvidence[];
  warnings: string[];
}

const MAX_URL_BYTES = 2_048;
const MAX_TEXT_BYTES = 16_384;
const MAX_METADATA_BYTES = 32_768;
const MAX_HASHTAGS = 64;
const MAX_SEGMENTS = 2_000;
const MAX_EVIDENCE = 2_000;
const MAX_WARNINGS = 128;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const TRANSCRIPT_CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const VIDEO_HOSTS = new Set(["douyin.com", "www.douyin.com", "v.douyin.com"]);

function assertDouyinUrlShape(value: string, field: string): void {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:") throw new Error(`${field} must use HTTPS`);
  const hostname = parsed.hostname.toLowerCase();
  if (!VIDEO_HOSTS.has(hostname)) throw new Error(`${field} is not a Douyin URL`);
  if (hostname === "v.douyin.com") {
    if (!parsed.pathname || parsed.pathname === "/") throw new Error(`${field} short URL path is invalid`);
  } else if (!/^\/video\/[A-Za-z0-9_-]{1,128}\/?$/.test(parsed.pathname)) {
    throw new Error(`${field} canonical video path is invalid`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertKnownKeys(value: Record<string, unknown>, allowed: readonly string[], name: string): void {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) throw new Error(`${name} contains unknown field: ${key}`);
  }
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function boundedText(value: unknown, field: string, maxBytes = MAX_TEXT_BYTES): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const normalized = value.trim();
  if (!normalized || byteLength(normalized) > maxBytes || CONTROL_CHARACTER_PATTERN.test(normalized)) {
    throw new Error(`${field} is invalid or exceeds its bound`);
  }
  return normalized;
}

function optionalText(value: unknown, field: string, maxBytes = MAX_TEXT_BYTES): string | undefined {
  if (value === undefined) return undefined;
  return boundedText(value, field, maxBytes);
}

function boundedUrl(value: unknown, field: string): string {
  const url = boundedText(value, field, MAX_URL_BYTES);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${field} must be an absolute URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`${field} protocol is unsupported`);
  if (parsed.username || parsed.password || parsed.hash) throw new Error(`${field} must not contain credentials or a fragment`);
  return parsed.toString();
}

function boundedTimestamp(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 86_400) {
    throw new Error(`${field} must be a finite non-negative timestamp`);
  }
  return value;
}

function parseSpeech(value: unknown): VideoSpeechSegment[] {
  if (!Array.isArray(value) || value.length > MAX_SEGMENTS) throw new Error("speech must be a bounded array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`speech[${index}] must be an object`);
    assertKnownKeys(entry, ["startSeconds", "endSeconds", "text"], `speech[${index}]`);
    const startSeconds = entry.startSeconds === undefined ? undefined : boundedTimestamp(entry.startSeconds, `speech[${index}].startSeconds`);
    const endSeconds = entry.endSeconds === undefined ? undefined : boundedTimestamp(entry.endSeconds, `speech[${index}].endSeconds`);
    if (startSeconds !== undefined && endSeconds !== undefined && endSeconds < startSeconds) {
      throw new Error(`speech[${index}] endSeconds precedes startSeconds`);
    }
    return { startSeconds, endSeconds, text: boundedText(entry.text, `speech[${index}].text`) };
  });
}

function parseScreenText(value: unknown): VideoScreenTextSegment[] {
  if (!Array.isArray(value) || value.length > MAX_SEGMENTS) throw new Error("screenText must be a bounded array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`screenText[${index}] must be an object`);
    assertKnownKeys(entry, ["timestampSeconds", "text"], `screenText[${index}]`);
    return {
      timestampSeconds: entry.timestampSeconds === undefined ? undefined : boundedTimestamp(entry.timestampSeconds, `screenText[${index}].timestampSeconds`),
      text: boundedText(entry.text, `screenText[${index}].text`),
    };
  });
}

function parseMetadata(value: unknown): VideoMetadata {
  if (!isRecord(value)) throw new Error("metadata must be an object");
  assertKnownKeys(value, ["author", "title", "description", "hashtags", "durationSeconds"], "metadata");
  const author = optionalText(value.author, "metadata.author");
  const title = optionalText(value.title, "metadata.title");
  const description = optionalText(value.description, "metadata.description", MAX_METADATA_BYTES);
  let hashtags: string[] | undefined;
  if (value.hashtags !== undefined) {
    if (!Array.isArray(value.hashtags) || value.hashtags.length > MAX_HASHTAGS) throw new Error("metadata.hashtags is invalid");
    hashtags = value.hashtags.map((tag, index) => boundedText(tag, `metadata.hashtags[${index}]`, 512));
  }
  const durationSeconds = value.durationSeconds === undefined ? undefined : boundedTimestamp(value.durationSeconds, "metadata.durationSeconds");
  return { author, title, description, hashtags, durationSeconds };
}

function parseCoverage(value: unknown): VideoCoverage {
  if (!isRecord(value)) throw new Error("coverage must be an object");
  assertKnownKeys(value, ["linkResolved", "pageText", "mediaResolved", "audioTranscript", "screenOcr", "complete"], "coverage");
  const states = ["linkResolved", "pageText", "mediaResolved", "audioTranscript", "screenOcr"] as const;
  for (const state of states) if (typeof value[state] !== "boolean") throw new Error(`coverage.${state} must be boolean`);
  const complete = states.every((state) => value[state] === true);
  return {
    linkResolved: value.linkResolved as boolean,
    pageText: value.pageText as boolean,
    mediaResolved: value.mediaResolved as boolean,
    audioTranscript: value.audioTranscript as boolean,
    screenOcr: value.screenOcr as boolean,
    complete,
  };
}

function parseEvidence(value: unknown): VideoEvidence[] {
  if (!Array.isArray(value) || value.length > MAX_EVIDENCE) throw new Error("evidence must be a bounded array");
  const kinds = new Set<VideoEvidenceKind>(["page", "media", "speech", "screen_text", "merge", "warning"]);
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`evidence[${index}] must be an object`);
    assertKnownKeys(entry, ["kind", "source", "timestampSeconds", "detail"], `evidence[${index}]`);
    if (typeof entry.kind !== "string" || !kinds.has(entry.kind as VideoEvidenceKind)) throw new Error(`evidence[${index}].kind is invalid`);
    return {
      kind: entry.kind as VideoEvidenceKind,
      source: boundedText(entry.source, `evidence[${index}].source`, 512),
      timestampSeconds: entry.timestampSeconds === undefined ? undefined : boundedTimestamp(entry.timestampSeconds, `evidence[${index}].timestampSeconds`),
      detail: optionalText(entry.detail, `evidence[${index}].detail`, MAX_METADATA_BYTES),
    };
  });
}

function parseWarnings(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_WARNINGS) throw new Error("warnings must be a bounded array");
  return value.map((warning, index) => boundedText(warning, `warnings[${index}]`, 2_048));
}

export function parseVideoUnderstandingRequest(input: unknown): VideoUnderstandingRequest {
  if (!isRecord(input)) throw new Error("video understanding request must be an object");
  assertKnownKeys(input, ["url"], "video understanding request");
  return { url: boundedUrl(input.url, "url") };
}

export function computeVideoCoverage(input: Omit<VideoCoverage, "complete">): VideoCoverage {
  const complete = input.linkResolved && input.pageText && input.mediaResolved && input.audioTranscript && input.screenOcr;
  return { ...input, complete };
}

export function parseVideoUnderstandingResult(input: unknown): VideoUnderstandingResult {
  if (!isRecord(input)) throw new Error("video understanding result must be an object");
  assertKnownKeys(input, ["contractVersion", "source", "sourceUrl", "canonicalUrl", "videoId", "metadata", "speech", "screenText", "mergedTranscript", "coverage", "evidence", "warnings"], "video understanding result");
  if (input.contractVersion !== VIDEO_UNDERSTANDING_CONTRACT_VERSION) throw new Error("unsupported video understanding contract version");
  if (input.source !== "douyin") throw new Error("unsupported video source");
  const sourceUrl = boundedUrl(input.sourceUrl, "sourceUrl");
  const canonicalUrl = input.canonicalUrl === undefined ? undefined : boundedUrl(input.canonicalUrl, "canonicalUrl");
  const videoId = input.videoId === undefined ? undefined : boundedText(input.videoId, "videoId", 128);
  if (videoId !== undefined && !VIDEO_ID_PATTERN.test(videoId)) throw new Error("videoId is invalid");
  const metadata = parseMetadata(input.metadata);
  const speech = parseSpeech(input.speech);
  const screenText = parseScreenText(input.screenText);
  let mergedTranscript = "";
  if (input.mergedTranscript !== undefined) {
    if (typeof input.mergedTranscript !== "string" || byteLength(input.mergedTranscript) > MAX_METADATA_BYTES || TRANSCRIPT_CONTROL_CHARACTER_PATTERN.test(input.mergedTranscript)) {
      throw new Error("mergedTranscript is invalid or exceeds its bound");
    }
    mergedTranscript = input.mergedTranscript.trim();
  }
  const coverage = parseCoverage(input.coverage);
  const evidence = parseEvidence(input.evidence);
  const warnings = parseWarnings(input.warnings);
  assertDouyinUrlShape(sourceUrl, "sourceUrl");
  if (canonicalUrl !== undefined) assertDouyinUrlShape(canonicalUrl, "canonicalUrl");
  return {
    contractVersion: VIDEO_UNDERSTANDING_CONTRACT_VERSION,
    source: "douyin",
    sourceUrl,
    canonicalUrl,
    videoId,
    metadata,
    speech,
    screenText,
    mergedTranscript,
    coverage,
    evidence,
    warnings,
  };
}

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableValue(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export function stableVideoUnderstandingSerialization(result: VideoUnderstandingResult): string {
  return stableValue(result);
}
