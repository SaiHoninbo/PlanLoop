import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { requestedReadModeCounts, requestedTaskCorrelationDigests, summarizeMcpToolResponsePayload } from "../src/mcpTraceMetrics.js";

test("MCP trace hashes only explicit intent and run ids for local grouping", () => {
  const ids = requestedTaskCorrelationDigests({
    intent_id: "intent-123",
    run_id: "run-456",
    query: "private source text",
    relative_path: "private/path.ts",
  });
  assert.deepEqual(ids, {
    requestedIntentIdSha256: createHash("sha256").update("planloop:mcp-trace:intent_id:v1\0intent-123", "utf8").digest("hex"),
    requestedRunIdSha256: createHash("sha256").update("planloop:mcp-trace:run_id:v1\0run-456", "utf8").digest("hex"),
  });
  assert.doesNotMatch(JSON.stringify(ids), /intent-123|run-456|private\/path\.ts|private source text/);
  assert.deepEqual(requestedTaskCorrelationDigests({ intent_id: "../secret", run_id: "x".repeat(129) }), {});
  assert.deepEqual(requestedTaskCorrelationDigests({ intent_id: "", run_id: 123 }), {});
  const throwingArguments = Object.defineProperty({}, "intent_id", {
    get: () => { throw new Error("unavailable metrics input"); },
  });
  assert.deepEqual(requestedTaskCorrelationDigests(throwingArguments), {});
});

test("MCP trace counts requested read modes without retaining request paths", () => {
  assert.deepEqual(requestedReadModeCounts("read_files", {
    requests: [
      { relative_path: "idin_admin/README.md" },
      { relative_path: "idin_admin/Order.php", max_lines: 20 },
      { relative_path: "idin_admin/config.ts", response_mode: "digest" },
      { relative_path: "idin_admin/summary.md", response_mode: "summary" },
      { relative_path: "idin_admin/meta.md", response_mode: "metadata" },
    ],
  }), { full: 1, targeted: 1, digest: 1, summary: 1, metadata: 1 });
  assert.deepEqual(requestedReadModeCounts("read_file", { relative_path: "private/path", response_mode: "summary" }), {
    full: 0,
    targeted: 0,
    digest: 0,
    summary: 1,
    metadata: 0,
  });
  assert.equal(requestedReadModeCounts("list_dir", { relative_path: "private/path" }), undefined);
});

test("MCP trace summarizes response bytes, estimates, truncation, scope, and dedup references only", () => {
  const envelope = {
    tool: "read_files",
    truncated: true,
    data: {
      scope_complete: false,
      items: [
        { path: "idin_admin/a.ts", content: "same content", returned_byte_length: 12, truncated: false },
        { path: "idin_admin/b.ts", content: "", content_mode: "CONTENT_REFERENCE", content_reference_index: 0, returned_byte_length: 0, truncated: false },
      ],
    },
  };
  const text = JSON.stringify(envelope);
  const metrics = summarizeMcpToolResponsePayload({
    id: "call-1",
    result: { content: [{ type: "text", text }] },
  }, "read_files");

  assert.deepEqual(metrics, {
    contentTextBytes: Buffer.byteLength(text, "utf8"),
    contentTokenEstimate: Math.ceil(Buffer.byteLength(text, "utf8") / 4),
    truncated: true,
    scopeComplete: false,
    deduplicatedReferenceCount: 1,
    deduplicatedContentBytesSaved: 12,
  });
  assert.doesNotMatch(JSON.stringify(metrics), /idin_admin|same content|path/);
});

test("MCP trace ignores mismatched tool envelopes and handles non-text responses", () => {
  const payload = { result: { content: [{ type: "image", data: "ignored" }] } };
  assert.deepEqual(summarizeMcpToolResponsePayload(payload, "read_files"), {
    contentTextBytes: 0,
    contentTokenEstimate: 0,
  });
  const mismatch = summarizeMcpToolResponsePayload({
    result: { content: [{ type: "text", text: JSON.stringify({ tool: "read_file", truncated: true, data: {} }) }] },
  }, "read_files");
  assert.deepEqual(mismatch, {
    contentTextBytes: Buffer.byteLength(JSON.stringify({ tool: "read_file", truncated: true, data: {} }), "utf8"),
    contentTokenEstimate: Math.ceil(Buffer.byteLength(JSON.stringify({ tool: "read_file", truncated: true, data: {} }), "utf8") / 4),
  });
});
