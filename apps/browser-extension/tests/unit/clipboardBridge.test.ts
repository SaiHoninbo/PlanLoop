import { describe, expect, it } from "vitest";
import { createOffscreenClipboardReader } from "../../src/content/chatgpt/clipboardBridge.js";
import { isValidClipboardDiagnosticTransportEvent } from "../../src/shared/panelProtocol.js";

function runtimeFixture(
  onRequest: (requestId: string, emit: (message: unknown) => void) => void,
): Pick<typeof chrome.runtime, "sendMessage" | "onMessage"> {
  const listeners = new Set<(message: unknown) => void>();
  return {
    onMessage: {
      addListener(listener: (message: unknown) => void) { listeners.add(listener); },
      removeListener(listener: (message: unknown) => void) { listeners.delete(listener); },
    },
    async sendMessage(message: unknown) {
      const candidate = message as { type?: unknown; requestId?: unknown };
      if (candidate.type === "CLIPBOARD_BRIDGE_REQUEST" && typeof candidate.requestId === "string") {
        onRequest(candidate.requestId, emitted => listeners.forEach(listener => listener(emitted)));
        return { type: "CLIPBOARD_BRIDGE_REQUEST_RESULT", requestId: candidate.requestId, accepted: true };
      }
      return { ok: true };
    },
  };
}

const activation = { eventTrusted: true, userActivationActive: true };

describe("offscreen clipboard bridge", () => {
  it("reassembles one bounded image snapshot without a second acquisition", async () => {
    let requestCount = 0;
    const runtime = runtimeFixture((requestId, emit) => {
      requestCount += 1;
      emit({ type: "CLIPBOARD_BRIDGE_CHUNK", requestId, index: 0, total: 2, mimeType: "image/png", bytes: [1, 2] });
      emit({ type: "CLIPBOARD_BRIDGE_CHUNK", requestId, index: 1, total: 2, mimeType: "image/png", bytes: [3] });
      emit({
        type: "CLIPBOARD_BRIDGE_RESULT",
        requestId,
        status: "OK",
        text: "caption",
        image: { mimeType: "image/png", size: 3, chunkCount: 2 },
      });
    });
    const reader = createOffscreenClipboardReader(activation, runtime);
    const result = await reader.readSnapshot?.();
    expect(requestCount).toBe(1);
    expect(result?.status).toBe("OK");
    if (result?.status === "OK") {
      expect(result.content.text).toBe("caption");
      expect(result.content.images).toHaveLength(1);
      expect(result.content.images[0]?.mimeType).toBe("image/png");
      expect(result.content.images[0]?.blob.size).toBe(3);
    }
  });

  it("fails closed on a duplicate or mismatched chunk", async () => {
    const runtime = runtimeFixture((requestId, emit) => {
      emit({ type: "CLIPBOARD_BRIDGE_CHUNK", requestId, index: 0, total: 1, mimeType: "image/png", bytes: [1] });
      emit({ type: "CLIPBOARD_BRIDGE_CHUNK", requestId, index: 0, total: 1, mimeType: "image/png", bytes: [1] });
    });
    const result = await createOffscreenClipboardReader(activation, runtime).readSnapshot?.();
    expect(result).toEqual({ status: "FAILED" });
  });

  it("does not send a bridge request without a trusted active gesture", async () => {
    let requestCount = 0;
    const runtime = runtimeFixture(() => { requestCount += 1; });
    const result = await createOffscreenClipboardReader(
      { eventTrusted: false, userActivationActive: true },
      runtime,
    ).readSnapshot?.();
    expect(result).toEqual({ status: "FAILED" });
    expect(requestCount).toBe(0);
  });

  it("preserves an unsupported image subreason across the bridge", async () => {
    const runtime = runtimeFixture((requestId, emit) => {
      emit({ type: "CLIPBOARD_BRIDGE_RESULT", requestId, status: "UNSUPPORTED", reason: "IMAGE" });
    });

    await expect(createOffscreenClipboardReader(activation, runtime).readSnapshot?.()).resolves.toEqual({
      status: "UNSUPPORTED",
      reason: "IMAGE",
    });
  });

  it("delivers only the request-bound, content-free offscreen diagnostic event", async () => {
    const events: Array<Record<string, unknown>> = [];
    const requestId = "diag-bridge-123";
    const runtime = runtimeFixture((currentRequestId, emit) => {
      emit({
        type: "CLIPBOARD_DIAGNOSTIC_EVENT",
        requestId: "diag-other-123",
        event: { context: "OFFSCREEN", phase: "classification_complete", at: Date.now(), itemCount: 99 },
      });
      emit({
        type: "CLIPBOARD_DIAGNOSTIC_EVENT",
        requestId: currentRequestId,
        event: {
          context: "OFFSCREEN",
          phase: "classification_complete",
          at: Date.now(),
          itemCount: 1,
          mimeTypes: ["image/png"],
          mimeTypesPerItem: [["image/png", "image/tiff"]],
          selectedImageMime: "image/png",
        },
      });
      emit({
        type: "CLIPBOARD_DIAGNOSTIC_EVENT",
        requestId: currentRequestId,
        event: {
          context: "OFFSCREEN",
          phase: "read_result",
          at: Date.now(),
          text: "same-request injected clipboard content",
        },
      });
      emit({ type: "CLIPBOARD_BRIDGE_RESULT", requestId: currentRequestId, status: "EMPTY" });
    });
    const reader = createOffscreenClipboardReader(
      activation,
      runtime,
      { record: event => events.push(event as unknown as Record<string, unknown>) },
      requestId,
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({ status: "EMPTY" });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ context: "OFFSCREEN", requestId, phase: "classification_complete", itemCount: 1 }),
      expect.objectContaining({ context: "BRIDGE", requestId, phase: "read_result", resultCode: "EMPTY" }),
    ]));
    expect(events).not.toEqual(expect.arrayContaining([expect.objectContaining({ itemCount: 99 })]));
    expect(events).not.toEqual(expect.arrayContaining([expect.objectContaining({ text: expect.any(String) })]));
    expect(JSON.stringify(events)).not.toContain("secret");
    expect(isValidClipboardDiagnosticTransportEvent({
      context: "OFFSCREEN",
      phase: "read_result",
      at: Date.now(),
      text: "secret",
    })).toBe(false);
  });
});
