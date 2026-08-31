import type { ClipboardDiagnosticTransportEvent, RuntimeMessage } from "../shared/panelProtocol.js";
import { MAX_CLIPBOARD_IMAGE_BYTES, readClipboardContent, type ClipboardDiagnosticMetadata, type ClipboardDiagnosticsSink } from "../content/chatgpt/clipboardPayload.js";

const CHUNK_BYTES = 64 * 1024;
const MAX_CHUNKS = 512;
let activeRequestId: string | null = null;

function isRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,128}$/u.test(value);
}

function isBridgeSender(sender: chrome.runtime.MessageSender): boolean {
  // The offscreen document receives this command from the extension service
  // worker, whose sender URL is the worker context rather than offscreen.html.
  // The service worker performs the exact offscreen-sender check on events
  // coming back in the other direction.
  return sender.id === chrome.runtime.id && sender.tab === undefined;
}

async function send(message: RuntimeMessage): Promise<void> {
  await chrome.runtime.sendMessage(message).catch(() => undefined);
}

function toTransportDiagnostic(event: ClipboardDiagnosticMetadata): ClipboardDiagnosticTransportEvent | undefined {
  if (event.phase !== "acquisition_start"
    && event.phase !== "acquisition_complete"
    && event.phase !== "classification_complete"
    && event.phase !== "representation_materialization"
    && event.phase !== "read_result") return undefined;
  const candidate: ClipboardDiagnosticTransportEvent = {
    context: "OFFSCREEN",
    phase: event.phase,
    at: Number.isFinite(event.at) && event.at >= 0 ? event.at : Date.now(),
    ...(typeof event.durationMs === "number" && Number.isFinite(event.durationMs) && event.durationMs >= 0 ? { durationMs: event.durationMs } : {}),
    ...(event.mimeCategory ? { mimeCategory: event.mimeCategory } : {}),
    ...(typeof event.byteSize === "number" && Number.isFinite(event.byteSize) && event.byteSize >= 0 ? { byteSize: event.byteSize } : {}),
    ...(typeof event.chunkCount === "number" && Number.isFinite(event.chunkCount) && event.chunkCount >= 0 ? { chunkCount: event.chunkCount } : {}),
    ...(typeof event.itemCount === "number" && Number.isFinite(event.itemCount) && event.itemCount >= 0 ? { itemCount: event.itemCount } : {}),
    ...(event.mimeTypes ? { mimeTypes: event.mimeTypes.slice(0, 32).map(type => type.trim().toLowerCase().slice(0, 128)) } : {}),
    ...(event.mimeTypesPerItem ? { mimeTypesPerItem: event.mimeTypesPerItem.slice(0, 32).map(item => item.slice(0, 32).map(type => type.trim().toLowerCase().slice(0, 128))) } : {}),
    ...(event.selectedImageMime ? { selectedImageMime: event.selectedImageMime } : {}),
    ...(event.unsupportedReason ? { unsupportedReason: event.unsupportedReason } : {}),
    ...(event.getTypeAttempted === undefined ? {} : { getTypeAttempted: event.getTypeAttempted === true }),
    ...(event.representationMime ? { representationMime: event.representationMime.trim().toLowerCase().slice(0, 128) } : {}),
    ...(event.blobType ? { blobType: event.blobType.trim().toLowerCase().slice(0, 128) } : {}),
    ...(event.signatureValidationResult === undefined ? {} : { signatureValidationResult: event.signatureValidationResult === true }),
    ...(event.resultCode ? { resultCode: event.resultCode.slice(0, 64) } : {}),
  };
  if (candidate.context !== "OFFSCREEN") return undefined;
  if (candidate.phase === "read_result" || candidate.phase === "acquisition_start" || candidate.phase === "acquisition_complete"
    || candidate.phase === "classification_complete" || candidate.phase === "representation_materialization") return candidate;
  return undefined;
}

interface OffscreenDiagnosticsHandle {
  sink: ClipboardDiagnosticsSink;
  flush: () => Promise<void>;
}

function offscreenDiagnostics(requestId: string): OffscreenDiagnosticsHandle | undefined {
  // The diagnostic request-id prefix is an in-memory opt-in marker. It keeps
  // the existing bridge request/chunk/result wire shape unchanged while
  // ensuring production-disabled transactions emit no diagnostic messages.
  if (!requestId.startsWith("diag-")) return undefined;
  let sendChain = Promise.resolve();
  const sink: ClipboardDiagnosticsSink = {
    record(event): void {
      const transport = toTransportDiagnostic(event);
      if (!transport) return;
      sendChain = sendChain.then(() => send({ type: "CLIPBOARD_DIAGNOSTIC_EVENT", requestId, event: transport }));
    },
  };
  return {
    sink,
    flush: async () => { await sendChain; },
  };
}

async function readAndForward(requestId: string): Promise<void> {
  const diagnostics = offscreenDiagnostics(requestId);
  try {
    const result = await readClipboardContent(document, navigator.clipboard, diagnostics?.sink, { includeHtml: true });
    await diagnostics?.flush();
    if (result.status !== "OK") {
      await send({
        type: "CLIPBOARD_BRIDGE_RESULT",
        requestId,
        status: result.status,
        ...(result.status === "UNSUPPORTED" && result.reason ? { reason: result.reason } : {}),
      });
      return;
    }
    const image = result.content.images[0];
    if (!image) {
      await send({
        type: "CLIPBOARD_BRIDGE_RESULT",
        requestId,
        status: "OK",
        text: result.content.text,
        ...(result.content.html === undefined ? {} : { html: result.content.html }),
      });
      return;
    }

    if (image.blob.size < 1 || image.blob.size > MAX_CLIPBOARD_IMAGE_BYTES) {
      await send({ type: "CLIPBOARD_BRIDGE_RESULT", requestId, status: "FAILED" });
      return;
    }
    const bytes = new Uint8Array(await image.blob.arrayBuffer());
    const total = Math.ceil(bytes.byteLength / CHUNK_BYTES);
    if (total < 1 || total > MAX_CHUNKS) {
      await send({ type: "CLIPBOARD_BRIDGE_RESULT", requestId, status: "FAILED" });
      return;
    }
    for (let index = 0; index < total; index += 1) {
      const start = index * CHUNK_BYTES;
      const chunk = Array.from(bytes.subarray(start, Math.min(bytes.byteLength, start + CHUNK_BYTES)));
      await send({
        type: "CLIPBOARD_BRIDGE_CHUNK",
        requestId,
        index,
        total,
        mimeType: image.mimeType,
        bytes: chunk,
      });
    }
    await send({
      type: "CLIPBOARD_BRIDGE_RESULT",
      requestId,
      status: "OK",
      text: result.content.text,
      ...(result.content.html === undefined ? {} : { html: result.content.html }),
      image: { mimeType: image.mimeType, size: bytes.byteLength, chunkCount: total },
    });
  } catch (error) {
    await diagnostics?.flush();
    await send({ type: "CLIPBOARD_BRIDGE_RESULT", requestId, status: "FAILED" });
  } finally {
    activeRequestId = null;
  }
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (message.type !== "CLIPBOARD_BRIDGE_OFFSCREEN_READ" || !isBridgeSender(sender) || !isRequestId(message.requestId)) {
    return false;
  }
  if (activeRequestId !== null) {
    void send({ type: "CLIPBOARD_BRIDGE_RESULT", requestId: message.requestId, status: "FAILED" });
    return false;
  }
  activeRequestId = message.requestId;
  void readAndForward(message.requestId);
  sendResponse({ ok: true });
  return false;
});
