import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createClipboardReaderForActivation } from "../../src/content/chatgpt/clipboardReaderCoordinator.js";
import type { ClipboardReadResult, ClipboardReader } from "../../src/content/chatgpt/clipboardPayload.js";

const validPngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function document(): Document {
  return new JSDOM("<!doctype html><body></body>").window.document;
}

describe("clipboard reader context coordinator", () => {
  it("keeps a valid page text result on the focused page reader", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "wrong", images: [] } } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { readText: async () => "page text" },
      { readSnapshot: offscreen },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({
      status: "OK",
      content: { text: "page text", images: [] },
    });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("uses the offscreen context when the page exposes an empty snapshot", async () => {
    const offscreen = vi.fn(async () => ({
      status: "OK",
      content: {
        text: "",
        images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
      },
    } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { read: async () => [] },
      { readSnapshot: offscreen },
    );

    const result = await reader.readSnapshot?.();
    expect(result?.status).toBe("OK");
    if (result?.status === "OK") expect(result.content.images).toHaveLength(1);
    expect(offscreen).toHaveBeenCalledTimes(1);
  });

  it("can fail closed on an empty page snapshot when extension fallback is not authorized", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "bridge", images: [] } } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { read: async () => [] },
      { readSnapshot: offscreen },
      { allowOffscreenOnPageEmpty: false },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({ status: "EMPTY" });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("does not start offscreen when the page has no Clipboard API and fallback is unauthorized", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "bridge", images: [] } } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      undefined,
      { readSnapshot: offscreen },
      { allowOffscreenOnPageEmpty: false, allowOffscreenOnPageDenied: false },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({ status: "DENIED" });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("bounds an authorized offscreen read when the page has no Clipboard API", async () => {
    vi.useFakeTimers();
    try {
      const offscreen = vi.fn(() => new Promise<ClipboardReadResult>(() => undefined));
      const reader = createClipboardReaderForActivation(
        document(),
        undefined,
        { readSnapshot: offscreen },
        { allowOffscreenOnPageEmpty: true, timeoutMs: 1_000 },
      );
      const pending = reader.readSnapshot?.();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual({ status: "FAILED" });
      expect(offscreen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not use the bridge after an explicit page denial unless authorized", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "wrong", images: [] } } as const));
    const deniedReader = createClipboardReaderForActivation(
      document(),
      { read: async () => { throw new DOMException("denied", "NotAllowedError"); } },
      { readSnapshot: offscreen },
    );
    await expect(deniedReader.readSnapshot?.()).resolves.toEqual({ status: "DENIED" });

    const authorizedOffscreen = vi.fn(async () => ({
      status: "OK",
      content: {
        text: "",
        images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
      },
    } as const));
    const authorizedDeniedReader = createClipboardReaderForActivation(
      document(),
      { read: async () => { throw new DOMException("denied", "NotAllowedError"); } },
      { readSnapshot: authorizedOffscreen },
      { allowOffscreenOnPageDenied: true },
    );
    await expect(authorizedDeniedReader.readSnapshot?.()).resolves.toMatchObject({ status: "OK" });
    expect(authorizedOffscreen).toHaveBeenCalledTimes(1);

    const unsupportedReader = createClipboardReaderForActivation(
      document(),
      {
        read: async () => [{
          types: ["image/svg+xml"],
          getType: vi.fn(),
          presentationStyle: "unspecified",
        } as unknown as ClipboardItem],
      },
      { readSnapshot: offscreen },
    );
    await expect(unsupportedReader.readSnapshot?.()).resolves.toEqual({ status: "UNSUPPORTED", reason: "IMAGE" });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("uses one authorized offscreen attempt for a page-hidden unsupported image", async () => {
    const offscreen = vi.fn(async () => ({
      status: "OK",
      content: {
        text: "",
        images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
      },
    } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      {
        read: async () => [{
          types: ["image/tiff"],
          getType: vi.fn(),
          presentationStyle: "unspecified",
        } as unknown as ClipboardItem],
      },
      { readSnapshot: offscreen },
      { allowOffscreenOnPageUnsupportedImage: true },
    );

    await expect(reader.readSnapshot?.()).resolves.toMatchObject({ status: "OK" });
    expect(offscreen).toHaveBeenCalledTimes(1);
  });

  it("propagates one request-bound diagnostic context across page, coordinator, and receiver fallback", async () => {
    const events: Array<Record<string, unknown>> = [];
    const requestId = "diag-coordinator-123";
    const offscreen = vi.fn(async () => ({
      status: "OK",
      content: {
        text: "",
        images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
      },
    } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { read: async () => [{ types: ["image/tiff"], getType: vi.fn(), presentationStyle: "unspecified" } as unknown as ClipboardItem] },
      { readSnapshot: offscreen },
      {
        allowOffscreenOnPageUnsupportedImage: true,
        diagnosticsRequestId: requestId,
        diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
      },
    );

    await expect(reader.readSnapshot?.()).resolves.toMatchObject({ status: "OK" });
    expect(offscreen).toHaveBeenCalledTimes(1);
    expect(events.length).toBeGreaterThan(0);
    expect(new Set(events.map(event => event.requestId))).toEqual(new Set([requestId]));
    expect(new Set(events.map(event => event.context))).toEqual(new Set(["PAGE", "COORDINATOR", "RECEIVER"]));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ context: "COORDINATOR", fallbackEligible: true, fallbackStarted: true }),
      expect.objectContaining({ context: "RECEIVER", phase: "representation_materialization", signatureValidationResult: true }),
    ]));
  });

  it("uses the denied fallback at most once and preserves offscreen failure", async () => {
    const offscreen = vi.fn(async () => ({ status: "DENIED" } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { read: async () => { throw new DOMException("denied", "SecurityError"); } },
      { readSnapshot: offscreen },
      { allowOffscreenOnPageDenied: true },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({ status: "DENIED" });
    expect(offscreen).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "empty", page: async () => [] as readonly ClipboardItem[], option: "allowOffscreenOnPageEmpty" as const, pageResult: { status: "EMPTY" } as const },
    { label: "denied", page: async () => { throw new DOMException("denied", "NotAllowedError"); }, option: "allowOffscreenOnPageDenied" as const, pageResult: { status: "DENIED" } as const },
    {
      label: "unsupported image",
      page: async () => [{ types: ["image/tiff"], getType: vi.fn(), presentationStyle: "unspecified" } as unknown as ClipboardItem],
      option: "allowOffscreenOnPageUnsupportedImage" as const,
      pageResult: { status: "UNSUPPORTED", reason: "IMAGE" } as const,
    },
  ])("keeps the $label fallback inside one bounded transaction budget", async ({ page, option, pageResult }) => {
    vi.useFakeTimers();
    try {
      const offscreen = vi.fn(() => new Promise<ClipboardReadResult>(() => undefined));
      const reader = createClipboardReaderForActivation(
        document(),
        { read: page },
        { readSnapshot: offscreen },
        { [option]: true, timeoutMs: 1_000 },
      );
      const pending = reader.readSnapshot?.();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual(pageResult);
      expect(offscreen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the offscreen fallback only the remaining transaction budget", async () => {
    vi.useFakeTimers();
    try {
      const offscreen = vi.fn(() => new Promise<ClipboardReadResult>(resolve => {
        setTimeout(() => resolve({
          status: "OK",
          content: {
            text: "",
            images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
          },
        }), 150);
      }));
      const reader = createClipboardReaderForActivation(
        document(),
        { read: () => new Promise<readonly ClipboardItem[]>(resolve => setTimeout(() => resolve([]), 900)) },
        { readSnapshot: offscreen },
        { allowOffscreenOnPageEmpty: true, timeoutMs: 1_000 },
      );
      const pending = reader.readSnapshot?.();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual({ status: "EMPTY" });
      expect(offscreen).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
