/**
 * Project an already validated UTF-8 text file into a bounded, line-aware
 * response. Filesystem policy (containment, deny patterns and binary checks)
 * intentionally lives in policy.ts; this module only performs projection.
 */

export interface BoundedTextReadOptions {
  startLine?: number;
  maxLines?: number;
  maxBytes: number;
}

export interface BoundedTextReadResult {
  content: string;
  returnedByteLength: number;
  truncated: boolean;
  range: {
    requestedStartLine: number | null;
    requestedMaxLines: number | null;
    returnedStartLine: number | null;
    returnedEndLine: number | null;
  } | null;
}

/** Decode the largest valid UTF-8 prefix that fits within maxBytes. */
function truncateUtf8(input: string, maxBytes: number): { content: string; truncated: boolean } {
  const bytes = Buffer.from(input, "utf8");
  if (bytes.byteLength <= maxBytes) {
    return { content: input, truncated: false };
  }

  // A TextDecoder with fatal=true rejects a partial code point. At most four
  // bytes need to be removed for a valid Unicode scalar value, but the small
  // loop also handles malformed input defensively without emitting U+FFFD.
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let end = Math.max(0, maxBytes); end >= 0; end -= 1) {
    try {
      return { content: decoder.decode(bytes.subarray(0, end)), truncated: true };
    } catch {
      // Continue until the prefix ends on a UTF-8 character boundary.
    }
  }

  return { content: "", truncated: true };
}

function splitLinesPreservingEndings(input: string): string[] {
  if (input.length === 0) return [];
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (character !== "\n" && character !== "\r") continue;
    const end = character === "\r" && input[index + 1] === "\n" ? index + 2 : index + 1;
    lines.push(input.slice(start, end));
    start = end;
    index = end - 1;
  }
  if (start < input.length) lines.push(input.slice(start));
  return lines;
}

/**
 * Apply optional 1-based line bounds and a byte bound. All bounds compose by
 * selecting the most restrictive result. No truncation marker is appended so
 * returned_byte_length is always at or below maxBytes.
 */
export function projectBoundedText(
  input: string,
  options: BoundedTextReadOptions,
): BoundedTextReadResult {
  const startLine = options.startLine;
  const maxLines = options.maxLines;
  const lines = splitLinesPreservingEndings(input);
  const requestedRange = startLine !== undefined || maxLines !== undefined;

  let selected = input;
  let returnedStartLine: number | null = null;
  let returnedEndLine: number | null = null;
  let lineTruncated = false;

  if (requestedRange) {
    const first = (startLine ?? 1) - 1;
    if (first >= lines.length) {
      selected = "";
    } else {
      const endExclusive = maxLines === undefined ? lines.length : first + maxLines;
      selected = lines.slice(first, endExclusive).join("");
      lineTruncated = endExclusive < lines.length;
    }
  }

  const bounded = truncateUtf8(selected, options.maxBytes);
  if (requestedRange && bounded.content.length > 0) {
    const returnedLineCount = splitLinesPreservingEndings(bounded.content).length;
    returnedStartLine = firstLine(startLine);
    returnedEndLine = returnedStartLine + returnedLineCount - 1;
  }
  return {
    content: bounded.content,
    returnedByteLength: Buffer.byteLength(bounded.content, "utf8"),
    truncated: bounded.truncated || lineTruncated,
    range: requestedRange
      ? {
          requestedStartLine: startLine ?? 1,
          requestedMaxLines: maxLines ?? null,
          returnedStartLine,
          returnedEndLine,
        }
      : null,
  };
}

function firstLine(startLine: number | undefined): number {
  return startLine ?? 1;
}
