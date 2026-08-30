import type { RuntimeMessage } from "../../shared/panelProtocol.js";
import type {
  ClipboardContent,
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

/**
 * Creates the content-side reader for the one-shot offscreen bridge. Runtime
 * messages carry only bounded numeric chunks and metadata; no Blob, File,
 * clipboard text, or image bytes are persisted outside this request's memory.
 */
export function createOffscreenClipboardReader(
  activation: { eventTrusted: boolean; userActivationActive: boolean },
  runtime: BridgeRuntime | undefined = typeof chrome === "undefined" ? undefined : chrome.runtime,
): ClipboardReader {
  return {
    readSnapshot: () => requestOffscreenSnapshot(activation, runtime),
  };
}

async function requestOffscreenSnapshot(
  activation: { eventTrusted: boolean; userActivationActive: boolean },
  runtime: BridgeRuntime | undefined,
): Promise<ClipboardReadResult> {
  if (!runtime?.sendMessage || !runtime.onMessage?.addListener) return bridgeFailure();
  if (activation.eventTrusted !== true || activation.userActivationActive !== true) return bridgeFailure();

  const requestId = createRequestId();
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
      return;
    }
    if (message.type !== "CLIPBOARD_BRIDGE_RESULT") return;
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
    if (!accepted) settle(bridgeFailure());
  } catch {
    settle(bridgeFailure());
  }
  return resultPromise;
}

export const clipboardBridgeLimits = {
  timeoutMs: BRIDGE_TIMEOUT_MS,
  maxChunkBytes: BRIDGE_MAX_CHUNK_BYTES,
  maxChunks: BRIDGE_MAX_CHUNKS,
};
