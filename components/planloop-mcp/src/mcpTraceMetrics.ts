export interface McpReadModeCounts {
  full: number;
  targeted: number;
  digest: number;
  summary: number;
  metadata: number;
}

export interface McpToolResponseMetrics {
  contentTextBytes: number;
  contentTokenEstimate: number;
  truncated?: boolean;
  scopeComplete?: boolean;
  deduplicatedReferenceCount?: number;
  deduplicatedContentBytesSaved?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function isTargetedRead(value: Record<string, unknown>): boolean {
  return value.start_line !== undefined || value.max_lines !== undefined ||
    value.max_bytes !== undefined || value.preview === true;
}

function addReadMode(counts: McpReadModeCounts, value: unknown): void {
  const item = asRecord(value);
  if (!item) return;
  const mode = item.response_mode ?? "full";
  if (mode === "full") counts[isTargetedRead(item) ? "targeted" : "full"] += 1;
  else if (mode === "digest") counts.digest += 1;
  else if (mode === "summary") counts.summary += 1;
  else if (mode === "metadata") counts.metadata += 1;
}

/** Counts requested read modes only; it never retains or emits paths or arguments. */
export function requestedReadModeCounts(toolName: string | undefined, args: unknown): McpReadModeCounts | undefined {
  if (toolName !== "read_file" && toolName !== "read_files") return undefined;
  const argumentRecord = asRecord(args);
  if (!argumentRecord) return undefined;
  const counts: McpReadModeCounts = { full: 0, targeted: 0, digest: 0, summary: 0, metadata: 0 };
  if (toolName === "read_file") {
    addReadMode(counts, argumentRecord);
    return counts;
  }
  if (!Array.isArray(argumentRecord.requests)) return undefined;
  for (const request of argumentRecord.requests) addReadMode(counts, request);
  return counts;
}

/**
 * Extracts numeric, content-free metrics from a complete MCP JSON-RPC response.
 * Token counts are estimates derived from UTF-8 bytes, never Host token usage.
 */
export function summarizeMcpToolResponsePayload(
  payloadValue: unknown,
  expectedToolName?: string,
): McpToolResponseMetrics | undefined {
  const payload = asRecord(payloadValue);
  const result = asRecord(payload?.result);
  if (!result || !Array.isArray(result.content)) return undefined;
  const textBlocks = result.content.flatMap(blockValue => {
    const block = asRecord(blockValue);
    return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
  });
  const contentTextBytes = textBlocks.reduce((total, text) => total + Buffer.byteLength(text, "utf8"), 0);
  const metrics: McpToolResponseMetrics = {
    contentTextBytes,
    contentTokenEstimate: Math.ceil(contentTextBytes / 4),
  };
  let sawEnvelope = false;
  let truncated = false;
  let scopeComplete: boolean | undefined;
  let deduplicatedReferenceCount = 0;
  let deduplicatedContentBytesSaved = 0;

  for (const text of textBlocks) {
    let envelope: Record<string, unknown> | undefined;
    try {
      envelope = asRecord(JSON.parse(text));
    } catch {
      continue;
    }
    if (!envelope || (expectedToolName && typeof envelope.tool === "string" && envelope.tool !== expectedToolName)) continue;
    sawEnvelope = true;
    if (envelope.truncated === true) truncated = true;
    if (typeof envelope.scope_complete === "boolean") scopeComplete = envelope.scope_complete;
    const data = asRecord(envelope.data);
    if (typeof data?.scope_complete === "boolean") scopeComplete = data.scope_complete;
    if (Array.isArray(data?.items)) {
      const items = data.items.map(asRecord);
      for (const item of items) {
        if (!item) continue;
        if (item.truncated === true) truncated = true;
        if (item.content_mode !== "CONTENT_REFERENCE" && !Number.isSafeInteger(item.content_reference_index)) continue;
        deduplicatedReferenceCount += 1;
        const referenceIndex = item.content_reference_index;
        if (typeof referenceIndex !== "number" || !Number.isSafeInteger(referenceIndex) || referenceIndex < 0 || referenceIndex >= items.length) continue;
        const referenced = items[referenceIndex];
        if (typeof referenced?.returned_byte_length === "number" && Number.isSafeInteger(referenced.returned_byte_length) && referenced.returned_byte_length >= 0) {
          deduplicatedContentBytesSaved += referenced.returned_byte_length;
        }
      }
    }
  }

  if (!sawEnvelope) return metrics;
  metrics.truncated = truncated;
  if (scopeComplete !== undefined) metrics.scopeComplete = scopeComplete;
  if (deduplicatedReferenceCount > 0) {
    metrics.deduplicatedReferenceCount = deduplicatedReferenceCount;
    metrics.deduplicatedContentBytesSaved = deduplicatedContentBytesSaved;
  }
  return metrics;
}
