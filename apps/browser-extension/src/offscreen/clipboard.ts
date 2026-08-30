import type { RuntimeMessage } from "../shared/panelProtocol.js";
import { MAX_CLIPBOARD_IMAGE_BYTES, readClipboardContent } from "../content/chatgpt/clipboardPayload.js";

const CHUNK_BYTES = 64 * 1024;
const MAX_CHUNKS = 512;
let activeRequestId: string | null = null;

function isRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,128}$/u.test(value);
}

function isBridgeSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.tab === undefined;
}

async function send(message: RuntimeMessage): Promise<void> {
  await chrome.runtime.sendMessage(message).catch(() => undefined);
}

async function readAndForward(requestId: string): Promise<void> {
  try {
    const result = await readClipboardContent(document, navigator.clipboard, undefined, { includeHtml: true });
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
