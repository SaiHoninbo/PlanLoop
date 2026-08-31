import type { ClipboardDiagnosticTransportEvent, RuntimeMessage } from "../../shared/panelProtocol.js";
import type {
  ClipboardContent,
  ClipboardDiagnosticsSink,
  ClipboardImageMime,
  ClipboardReadResult,
  ClipboardReader,
} from "./clipboardPayload.js";

const BRIDGE_TIMEOUT_MS = 8_000;
const BRIDGE_MAX_CHUNK_BYTES = 64 * 1024;
const BRIDGE_MAX_CHUNKS = 512;
const BRIDGE_MAX_IMAGE_BYTES = 20 * 1024 * 1024;

type BridgeRuntime = Pick<typeof chrome.runtime, "sendMessage" | "onMessage">;
type BridgeResponse = { type?: unknown; requestId?: unknown; accepted?: unknown };
type BridgeMessageListener = (message: unknown) => void;

const IMAGE_FILE_NAMES: Readonly<Record<ClipboardImageMime, string>> = {
  "image/png": "clipboard-image.png",
  "image/jpeg": "clipboard-image.jpg",
  "image/webp": "clipboard-image.webp",
};

function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `clipboard-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isClipboardMime(value: unknown): value is ClipboardImageMime {
  return value === "image/png" || value === "image/jpeg" || value === "image/webp";
}

function isByteArray(value: unknown): value is number[] {
  return Array.isArray(value)
    && value.length <= BRIDGE_MAX_CHUNK_BYTES
    && value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255);
}

function bridgeFailure(): ClipboardReadResult {
  return { status: "FAILED" };
}

const diagnosticPhases = new Set([
  "acquisition_start",
  "acquisition_complete",
  "classification_complete",
  "representation_materialization",
  "read_result",
]);
const diagnosticMimePattern = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u;
const diagnosticTokenPattern = /^[A-Z0-9:_-]{1,64}$/u;

function isValidBridgeDiagnosticEvent(value: unknown): value is ClipboardDiagnosticTransportEvent {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "context", "phase", "at", "durationMs", "mimeCategory", "byteSize", "chunkCount", "itemCount",
    "mimeTypes", "mimeTypesPerItem", "selectedImageMime", "unsupportedReason", "getTypeAttempted",
    "representationMime", "blobType", "signatureValidationResult", "resultCode",
  ]);
  if (Object.keys(candidate).some(key => !allowedKeys.has(key))) return false;
  if (candidate.context !== "OFFSCREEN" || typeof candidate.phase !== "string" || !diagnosticPhases.has(candidate.phase)) return false;
  if (typeof candidate.at !== "number" || !Number.isFinite(candidate.at) || candidate.at < 0) return false;
  for (const key of ["durationMs", "byteSize", "chunkCount", "itemCount"] as const) {
    if (candidate[key] !== undefined
      && (typeof candidate[key] !== "number" || !Number.isFinite(candidate[key]) || candidate[key] < 0 || candidate[key] > Number.MAX_SAFE_INTEGER)) return false;
  }
  if (candidate.mimeCategory !== undefined
    && !["plain", "rich", "image", "file", "empty", "unknown"].includes(candidate.mimeCategory as string)) return false;
  const validMimeList = (value: unknown): boolean => Array.isArray(value)
    && value.length <= 32
    && value.every(item => typeof item === "string" && item.length > 0 && item.length <= 128 && diagnosticMimePattern.test(item));
  if (candidate.mimeTypes !== undefined && !validMimeList(candidate.mimeTypes)) return false;
  if (candidate.mimeTypesPerItem !== undefined
    && (!Array.isArray(candidate.mimeTypesPerItem)
      || candidate.mimeTypesPerItem.length > 32
      || !candidate.mimeTypesPerItem.every(validMimeList))) return false;
  if (candidate.selectedImageMime !== undefined
    && !["image/png", "image/jpeg", "image/webp"].includes(candidate.selectedImageMime as string)) return false;
  if (candidate.unsupportedReason !== undefined && !["FILE", "IMAGE"].includes(candidate.unsupportedReason as string)) return false;
  for (const key of ["getTypeAttempted", "signatureValidationResult"] as const) {
    if (candidate[key] !== undefined && typeof candidate[key] !== "boolean") return false;
  }
  for (const key of ["representationMime", "blobType"] as const) {
    if (candidate[key] !== undefined
      && (typeof candidate[key] !== "string" || candidate[key].length === 0 || candidate[key].length > 128 || !diagnosticMimePattern.test(candidate[key]))) return false;
  }
  return candidate.resultCode === undefined
    || (typeof candidate.resultCode === "string" && diagnosticTokenPattern.test(candidate.resultCode));
}

/**
 * Creates the content-side reader for the one-shot offscreen bridge. Runtime
 * messages carry only bounded numeric chunks and metadata; no Blob, File,
 * clipboard text, or image bytes are persisted outside this request's memory.
 */
export function createOffscreenClipboardReader(
  activation: { eventTrusted: boolean; userActivationActive: boolean },
  runtime: BridgeRuntime | undefined = typeof chrome === "undefined" ? undefined : chrome.runtime,
  diagnostics?: ClipboardDiagnosticsSink,
  diagnosticsRequestId?: string,
): ClipboardReader {
  return {
    readSnapshot: () => requestOffscreenSnapshot(activation, runtime, diagnostics, diagnosticsRequestId),
  };
}

async function requestOffscreenSnapshot(
  activation: { eventTrusted: boolean; userActivationActive: boolean },
  runtime: BridgeRuntime | undefined,
  diagnostics?: ClipboardDiagnosticsSink,
  diagnosticsRequestId?: string,
): Promise<ClipboardReadResult> {
  if (!runtime?.sendMessage || !runtime.onMessage?.addListener) return bridgeFailure();
  if (activation.eventTrusted !== true || activation.userActivationActive !== true) return bridgeFailure();

  const requestId = diagnosticsRequestId ?? createRequestId();
  const recordBridgeDiagnostic = (phase: "acquisition_start" | "acquisition_complete" | "representation_materialization" | "read_result", details: Record<string, unknown> = {}): void => {
    try {
      diagnostics?.record({ phase, at: Date.now(), context: "BRIDGE", requestId, ...details } as Parameters<ClipboardDiagnosticsSink["record"]>[0]);
    } catch {
      // Diagnostics are observational only.
    }
  };
  recordBridgeDiagnostic("acquisition_start", { resultCode: "REQUEST_START" });
  const chunks = new Map<number, Uint8Array>();
  let expectedMime: ClipboardImageMime | undefined;
  let expectedTotal = 0;
  let expectedSize = 0;
  let settled = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let resolveResult: (result: ClipboardReadResult) => void = () => undefined;

  const cleanup = (): void => {
    if (settled) return;
    settled = true;
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    runtime.onMessage.removeListener(listener);
  };

  const settle = (result: ClipboardReadResult): void => {
    if (settled) return;
    cleanup();
    resolveResult(result);
  };

  const assemble = (message: Extract<RuntimeMessage, { type: "CLIPBOARD_BRIDGE_RESULT" }>): ClipboardReadResult => {
    if (message.status !== "OK") {
      return message.status === "UNSUPPORTED" && (message.reason === "FILE" || message.reason === "IMAGE")
        ? { status: message.status, reason: message.reason }
        : { status: message.status };
    }
    if (!message.image) {
      const text = typeof message.text === "string" ? message.text : "";
      return text.length > 0
        ? {
            status: "OK",
            content: {
              text,
              ...(typeof message.html === "string" ? { html: message.html } : {}),
              images: [],
            },
          }
        : { status: "EMPTY" };
    }
    if (expectedSize === 0) expectedSize = message.image.size;
    if (!isClipboardMime(message.image.mimeType)
      || expectedMime !== message.image.mimeType
      || expectedTotal !== message.image.chunkCount
      || expectedTotal < 1
      || expectedTotal > BRIDGE_MAX_CHUNKS
      || expectedSize !== message.image.size
      || expectedSize < 1
      || expectedSize > BRIDGE_MAX_IMAGE_BYTES
      || chunks.size !== expectedTotal) return bridgeFailure();
    const ordered: ArrayBuffer[] = [];
    let size = 0;
    for (let index = 0; index < expectedTotal; index += 1) {
      const chunk = chunks.get(index);
      if (!chunk) return bridgeFailure();
      const copied = new ArrayBuffer(chunk.byteLength);
      new Uint8Array(copied).set(chunk);
      ordered.push(copied);
      size += chunk.byteLength;
    }
    if (size !== expectedSize) return bridgeFailure();
    const blob = new Blob(ordered, { type: expectedMime });
    const text = typeof message.text === "string" ? message.text : "";
    const content: ClipboardContent = {
      text,
      ...(typeof message.html === "string" ? { html: message.html } : {}),
      images: [{ blob, mimeType: expectedMime, fileName: IMAGE_FILE_NAMES[expectedMime] }],
    };
    return { status: "OK", content };
  };

  const listener: BridgeMessageListener = (rawMessage: unknown): void => {
    if (!rawMessage || typeof rawMessage !== "object") return;
    const message = rawMessage as Partial<RuntimeMessage> & BridgeResponse;
    if (message.requestId !== requestId) return;
    if (message.type === "CLIPBOARD_DIAGNOSTIC_EVENT") {
      const event = (message as { event?: ClipboardDiagnosticTransportEvent }).event;
      if (!isValidBridgeDiagnosticEvent(event)) return;
      try {
        diagnostics?.record({ ...event, requestId });
      } catch {
        // A diagnostic event must never affect bridge semantics.
      }
      return;
    }
    if (message.type === "CLIPBOARD_BRIDGE_CHUNK") {
      const chunk = message as Extract<RuntimeMessage, { type: "CLIPBOARD_BRIDGE_CHUNK" }>;
      if (!isClipboardMime(chunk.mimeType)
        || !Number.isInteger(chunk.index)
        || !Number.isInteger(chunk.total)
        || chunk.total < 1
        || chunk.total > BRIDGE_MAX_CHUNKS
        || chunk.index < 0
        || chunk.index >= chunk.total
        || !isByteArray(chunk.bytes)) {
        settle(bridgeFailure());
        return;
      }
      if (expectedTotal !== 0 && (expectedTotal !== chunk.total || expectedMime !== chunk.mimeType)) {
        settle(bridgeFailure());
        return;
      }
      expectedTotal = chunk.total;
      expectedMime = chunk.mimeType;
      if (chunks.has(chunk.index)) {
        settle(bridgeFailure());
        return;
      }
      chunks.set(chunk.index, Uint8Array.from(chunk.bytes));
      recordBridgeDiagnostic("representation_materialization", {
        mimeCategory: "image",
        byteSize: chunk.bytes.length,
        chunkCount: chunk.total,
        selectedImageMime: chunk.mimeType,
      });
      return;
    }
    if (message.type !== "CLIPBOARD_BRIDGE_RESULT") return;
    recordBridgeDiagnostic("read_result", {
      resultCode: message.status === "UNSUPPORTED" && message.reason ? `${message.status}:${message.reason}` : message.status,
      mimeCategory: message.image ? "image" : message.status === "EMPTY" ? "empty" : "unknown",
      imageMetadataPresent: Boolean(message.image),
      ...(message.image ? { byteSize: message.image.size, chunkCount: message.image.chunkCount, selectedImageMime: message.image.mimeType } : {}),
    });
    settle(assemble(message as Extract<RuntimeMessage, { type: "CLIPBOARD_BRIDGE_RESULT" }>));
  };

  const resultPromise = new Promise<ClipboardReadResult>(resolve => {
    resolveResult = resolve;
    timeoutHandle = setTimeout(() => settle(bridgeFailure()), BRIDGE_TIMEOUT_MS);
    runtime.onMessage.addListener(listener);
  });
  try {
    const response = await runtime.sendMessage({
      type: "CLIPBOARD_BRIDGE_REQUEST",
      requestId,
      activation,
    } satisfies Extract<RuntimeMessage, { type: "CLIPBOARD_BRIDGE_REQUEST" }>);
    const accepted = response && typeof response === "object"
      && (response as { type?: unknown; requestId?: unknown; accepted?: unknown }).type === "CLIPBOARD_BRIDGE_REQUEST_RESULT"
      && (response as { requestId?: unknown }).requestId === requestId
      && (response as { accepted?: unknown }).accepted === true;
    recordBridgeDiagnostic("acquisition_complete", { resultCode: accepted ? "REQUEST_ACCEPTED" : "REQUEST_REJECTED" });
    if (!accepted) settle(bridgeFailure());
  } catch {
    recordBridgeDiagnostic("acquisition_complete", { resultCode: "REQUEST_FAILED" });
    settle(bridgeFailure());
  }
  return resultPromise;
}

export const clipboardBridgeLimits = {
  timeoutMs: BRIDGE_TIMEOUT_MS,
  maxChunkBytes: BRIDGE_MAX_CHUNK_BYTES,
  maxChunks: BRIDGE_MAX_CHUNKS,
};
