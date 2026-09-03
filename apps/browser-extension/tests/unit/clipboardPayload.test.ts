import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  MAX_CLIPBOARD_IMAGE_BYTES,
  readClipboardContent,
  type ClipboardReader,
} from "../../src/content/chatgpt/clipboardPayload.js";

function document(): Document {
  return new JSDOM("<!doctype html><body></body>", { url: "https://chatgpt.com/c/A" }).window.document;
}

function clipboardItem(types: readonly string[], blobs: Readonly<Record<string, Blob>>): ClipboardItem {
  return {
    types: [...types],
    getType: vi.fn(async (type: string) => {
      const blob = blobs[type];
      if (!blob) throw new DOMException("missing", "NotFoundError");
      return blob;
    }),
    presentationStyle: "unspecified",
  } as ClipboardItem;
}

function pngBlob(): Blob {
  return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])], { type: "image/png" });
}

describe("clipboard payload reader", () => {
  it("accepts one image-only PNG from one clipboard snapshot", async () => {
    const item = clipboardItem(["image/png"], { "image/png": pngBlob() });
    const read = vi.fn(async () => [item]);

    const result = await readClipboardContent(document(), { read });

    expect(result.status).toBe("OK");
    if (result.status !== "OK") throw new Error("expected OK");
    expect(result.content.text).toBe("");
    expect(result.content.images).toHaveLength(1);
    expect(result.content.images[0]).toMatchObject({ mimeType: "image/png", fileName: "clipboard-image.png" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(item.getType).toHaveBeenCalledTimes(1);
  });

  it("reads one plain-text representation with a mixed image and never reads HTML", async () => {
    const image = clipboardItem(["image/png", "text/plain", "text/html"], {
      "image/png": pngBlob(),
      "text/plain": new Blob(["caption"], { type: "text/plain" }),
      "text/html": new Blob(["<img src='https://tracker.invalid/x'><b>caption</b>"], { type: "text/html" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [image] });

    expect(result.status).toBe("OK");
    if (result.status !== "OK") throw new Error("expected OK");
    expect(result.content).toMatchObject({ text: "caption", images: [{ mimeType: "image/png" }] });
    expect(result.content.html).toBeUndefined();
    expect(image.getType).toHaveBeenCalledTimes(2);
    expect(image.getType).not.toHaveBeenCalledWith("text/html");
  });

  it("chooses one deterministic representation when an image item exposes alternatives", async () => {
    const item = clipboardItem(["image/webp", "image/jpeg", "image/png"], {
      "image/png": pngBlob(),
      "image/jpeg": new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], { type: "image/jpeg" }),
      "image/webp": new Blob(["RIFFxxxxWEBP"], { type: "image/webp" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [item] });

    expect(result.status).toBe("OK");
    if (result.status !== "OK") throw new Error("expected OK");
    expect(result.content.images[0]?.mimeType).toBe("image/png");
    expect(item.getType).toHaveBeenCalledTimes(1);
    expect(item.getType).toHaveBeenCalledWith("image/png");
  });

  it("rejects multiple logical image items before reading any bytes", async () => {
    const first = clipboardItem(["image/png"], { "image/png": pngBlob() });
    const second = clipboardItem(["image/png"], { "image/png": pngBlob() });

    const result = await readClipboardContent(document(), { read: async () => [first, second] });

    expect(result).toEqual({ status: "UNSUPPORTED" });
    expect(first.getType).not.toHaveBeenCalled();
    expect(second.getType).not.toHaveBeenCalled();
  });

  it("accepts a supported image when Chromium splits alternate native image flavors into separate items", async () => {
    const png = clipboardItem(["image/png"], { "image/png": pngBlob() });
    const alternate = clipboardItem(["image/tiff", "image/avif", "image/gif"], {
      "image/tiff": new Blob(["alternate"], { type: "image/tiff" }),
      "image/avif": new Blob(["alternate"], { type: "image/avif" }),
      "image/gif": new Blob(["alternate"], { type: "image/gif" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [png, alternate] });

    expect(result.status).toBe("OK");
    if (result.status !== "OK") throw new Error("expected supported image");
    expect(result.content.images).toHaveLength(1);
    expect(result.content.images[0]?.mimeType).toBe("image/png");
    expect(png.getType).toHaveBeenCalledWith("image/png");
    expect(alternate.getType).not.toHaveBeenCalled();
  });

  it("rejects unsupported image formats instead of silently sending accompanying text", async () => {
    const item = clipboardItem(["image/svg+xml", "text/plain"], {
      "image/svg+xml": new Blob(["<svg/>"] , { type: "image/svg+xml" }),
      "text/plain": new Blob(["caption"], { type: "text/plain" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [item] });

    expect(result).toEqual({ status: "UNSUPPORTED", reason: "IMAGE" });
    expect(item.getType).not.toHaveBeenCalled();
  });

  it("does not block a supported image for a browser-specific application metadata flavor", async () => {
    const item = clipboardItem(["image/png", "application/x-apple-file-url"], {
      "image/png": pngBlob(),
      "application/x-apple-file-url": new Blob(["metadata"], { type: "application/x-apple-file-url" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [item] });

    expect(result.status).toBe("OK");
    if (result.status !== "OK") throw new Error("expected supported image");
    expect(result.content.images).toHaveLength(1);
    expect(item.getType).toHaveBeenCalledWith("image/png");
    expect(item.getType).not.toHaveBeenCalledWith("application/x-apple-file-url");
  });

  it("ignores a browser-specific application metadata item beside a supported image item", async () => {
    const image = clipboardItem(["image/png"], { "image/png": pngBlob() });
    const metadata = clipboardItem(["application/x-chromium-file-url"], {
      "application/x-chromium-file-url": new Blob(["metadata"], { type: "application/x-chromium-file-url" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [image, metadata] });

    expect(result.status).toBe("OK");
    if (result.status !== "OK") throw new Error("expected supported image");
    expect(result.content.images).toHaveLength(1);
    expect(metadata.getType).not.toHaveBeenCalled();
  });

  it.each([
    "application/pdf",
    "application/octet-stream",
    "application/x-unknown-binary",
    "application/vnd.example.document",
  ])("fails closed for a supported image plus non-metadata %s", async mimeType => {
    const image = clipboardItem(["image/png"], { "image/png": pngBlob() });
    const file = clipboardItem([mimeType], { [mimeType]: new Blob(["file"], { type: mimeType }) });

    const result = await readClipboardContent(document(), { read: async () => [image, file] });

    expect(result).toEqual({ status: "UNSUPPORTED", reason: "FILE" });
    expect(image.getType).not.toHaveBeenCalled();
    expect(file.getType).not.toHaveBeenCalled();
  });

  it("reports content-free image classification metadata and subreason", async () => {
    const events: unknown[] = [];
    const item = clipboardItem(["image/svg+xml", "text/plain"], {
      "image/svg+xml": new Blob(["<svg/>"], { type: "image/svg+xml" }),
      "text/plain": new Blob(["caption"], { type: "text/plain" }),
    });

    await readClipboardContent(document(), { read: async () => [item] }, { record: event => events.push(event) });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        phase: "classification_complete",
        itemCount: 1,
        mimeTypes: ["image/svg+xml", "text/plain"],
      }),
      expect.objectContaining({ phase: "read_result", resultCode: "UNSUPPORTED:IMAGE", unsupportedReason: "IMAGE" }),
    ]));
    expect(JSON.stringify(events)).not.toContain("caption");
  });

  it("rejects mismatched, empty, oversized, or invalid image bytes", async () => {
    const cases: Blob[] = [
      new Blob([new Uint8Array([0x89, 0x50])], { type: "image/jpeg" }),
      new Blob([], { type: "image/png" }),
      { type: "image/png", size: MAX_CLIPBOARD_IMAGE_BYTES + 1, slice: () => new Blob() } as Blob,
      new Blob(["not-a-png"], { type: "image/png" }),
    ];
    for (const blob of cases) {
      const item = clipboardItem(["image/png"], { "image/png": blob });
      expect(await readClipboardContent(document(), { read: async () => [item] })).toEqual({ status: "UNSUPPORTED", reason: "IMAGE" });
    }
  });

  it("does not perform a second readText acquisition after rich read denial", async () => {
    const readText = vi.fn(async () => "must not be read");
    const clipboard: ClipboardReader = {
      read: vi.fn(async () => { throw new DOMException("denied", "NotAllowedError"); }),
      readText,
    };

    expect(await readClipboardContent(document(), clipboard)).toEqual({ status: "DENIED" });
    expect(readText).not.toHaveBeenCalled();
  });

  it("does not perform a second acquisition after a generic rich-read failure", async () => {
    const readText = vi.fn(async () => "legacy text");
    const clipboard: ClipboardReader = {
      read: vi.fn(async () => { throw new Error("rich clipboard unavailable"); }),
      readText,
    };

    expect(await readClipboardContent(document(), clipboard)).toEqual({ status: "FAILED" });
    expect(readText).not.toHaveBeenCalled();
  });

  it("fails a stalled clipboard acquisition within the transaction budget", async () => {
    vi.useFakeTimers();
    try {
      const pending = readClipboardContent(
        document(),
        { read: () => new Promise<readonly ClipboardItem[]>(() => undefined) },
        undefined,
        { timeoutMs: 1_000 },
      );

      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual({ status: "FAILED" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps verified plain text when optional HTML materialization stalls", async () => {
    vi.useFakeTimers();
    try {
      const textBlob = new Blob(["plain"], { type: "text/plain" });
      const item = {
        types: ["text/plain", "text/html"],
        getType: vi.fn((type: string) => type === "text/plain"
          ? Promise.resolve(textBlob)
          : new Promise<Blob>(() => undefined)),
        presentationStyle: "unspecified",
      } as unknown as ClipboardItem;

      const pending = readClipboardContent(
        document(),
        { read: async () => [item] },
        undefined,
        { includeHtml: true, timeoutMs: 1_000 },
      );

      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual({
        status: "OK",
        content: { text: "plain", images: [] },
      });
      expect(item.getType).toHaveBeenCalledWith("text/plain");
      expect(item.getType).toHaveBeenCalledWith("text/html");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the legacy readText path only when rich clipboard read is unavailable", async () => {
    const readText = vi.fn(async () => "legacy text");

    const result = await readClipboardContent(document(), { readText });

    expect(result).toEqual({ status: "OK", content: { text: "legacy text", images: [] } });
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it("rejects HTML-only clipboard content without materializing a rich fallback", async () => {
    const item = clipboardItem(["text/html"], {
      "text/html": new Blob(["<p>line <strong>one</strong></p>"], { type: "text/html" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [item] });

    expect(result).toEqual({ status: "UNSUPPORTED" });
    expect(item.getType).not.toHaveBeenCalled();
  });

  it("does not materialize HTML when text/plain is present", async () => {
    const item = clipboardItem(["text/plain", "text/html"], {
      "text/plain": new Blob(["plain"], { type: "text/plain" }),
      "text/html": new Blob(["<pre><code>plain</code></pre>"], { type: "text/html" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [item] });

    expect(result).toEqual({ status: "OK", content: { text: "plain", images: [] } });
    expect(item.getType).not.toHaveBeenCalledWith("text/html");
  });

  it("materializes HTML only when the rich fallback explicitly opts in", async () => {
    const item = clipboardItem(["text/plain", "text/html"], {
      "text/plain": new Blob(["plain"], { type: "text/plain" }),
      "text/html": new Blob(["<p><strong>rich</strong></p>"], { type: "text/html" }),
    });

    const result = await readClipboardContent(
      document(),
      { read: async () => [item] },
      undefined,
      { includeHtml: true },
    );

    expect(result).toEqual({
      status: "OK",
      content: { text: "plain", html: "<p><strong>rich</strong></p>", images: [] },
    });
    expect(item.getType).toHaveBeenCalledWith("text/plain");
    expect(item.getType).toHaveBeenCalledWith("text/html");
  });

  it("keeps plain text and skips an oversized HTML enhancement", async () => {
    const textBlob = new Blob(["plain"], { type: "text/plain" });
    const htmlText = vi.fn(async () => "<p>rich</p>");
    const oversizedHtml = {
      size: 2 * 1024 * 1024 + 1,
      type: "text/html",
      text: htmlText,
    } as unknown as Blob;
    const item = clipboardItem(["text/plain", "text/html"], {
      "text/plain": textBlob,
      "text/html": oversizedHtml,
    });

    await expect(readClipboardContent(
      document(),
      { read: async () => [item] },
      undefined,
      { includeHtml: true },
    )).resolves.toEqual({
      status: "OK",
      content: { text: "plain", images: [] },
    });
    expect(htmlText).not.toHaveBeenCalled();
  });

  it("accepts JPEG and WebP signatures with fixed privacy-preserving filenames", async () => {
    const cases = [
      {
        mime: "image/jpeg",
        blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0x01])], { type: "image/jpeg" }),
        fileName: "clipboard-image.jpg",
      },
      {
        mime: "image/webp",
        blob: new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])], { type: "image/webp" }),
        fileName: "clipboard-image.webp",
      },
    ] as const;
    for (const current of cases) {
      const item = clipboardItem([current.mime], { [current.mime]: current.blob });
      const result = await readClipboardContent(document(), { read: async () => [item] });
      expect(result.status).toBe("OK");
      if (result.status !== "OK") throw new Error("expected OK");
      expect(result.content.images[0]).toMatchObject({ mimeType: current.mime, fileName: current.fileName });
    }
  });

  it("selects one supported image representation per logical item", async () => {
    const item = clipboardItem(["image/png", "image/tiff", "text/plain"], {
      "image/png": pngBlob(),
      "image/tiff": new Blob(["should not be read"], { type: "image/tiff" }),
      "text/plain": new Blob(["caption"], { type: "text/plain" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [item] });

    expect(result.status).toBe("OK");
    expect(item.getType).toHaveBeenCalledWith("image/png");
    expect(item.getType).not.toHaveBeenCalledWith("image/tiff");
    expect(item.getType).toHaveBeenCalledWith("text/plain");
  });

  it("records per-item MIME and selected/materialized representations without clipboard content", async () => {
    const events: unknown[] = [];
    const item = clipboardItem(["image/png", "image/tiff", "text/plain"], {
      "image/png": pngBlob(),
      "image/tiff": new Blob(["must not read"], { type: "image/tiff" }),
      "text/plain": new Blob(["private caption"], { type: "text/plain" }),
    });

    await readClipboardContent(
      document(),
      { read: async () => [item] },
      { record: event => events.push(event) },
    );

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        phase: "classification_complete",
        itemCount: 1,
        mimeTypesPerItem: [["image/png", "image/tiff", "text/plain"]],
        selectedImageMime: "image/png",
      }),
      expect.objectContaining({ phase: "representation_materialization", getTypeAttempted: true, representationMime: "image/png" }),
      expect.objectContaining({ phase: "representation_materialization", getTypeAttempted: true, representationMime: "text/plain" }),
    ]));
    expect(item.getType).not.toHaveBeenCalledWith("image/tiff");
    expect(JSON.stringify(events)).not.toContain("private caption");
  });

  it("records failed image signature validation without exposing image data", async () => {
    const events: unknown[] = [];
    const item = clipboardItem(["image/png"], { "image/png": new Blob(["not-a-png"], { type: "image/png" }) });

    await expect(readClipboardContent(
      document(),
      { read: async () => [item] },
      { record: event => events.push(event) },
    )).resolves.toEqual({ status: "UNSUPPORTED", reason: "IMAGE" });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        phase: "representation_materialization",
        representationMime: "image/png",
        signatureValidationResult: false,
      }),
    ]));
  });

  it("rejects a blocking file-like representation before reading any Blob", async () => {
    const item = clipboardItem(["text/plain", "application/pdf"], {
      "text/plain": new Blob(["caption"], { type: "text/plain" }),
      "application/pdf": new Blob(["pdf"], { type: "application/pdf" }),
    });

    await expect(readClipboardContent(document(), { read: async () => [item] })).resolves.toEqual({
      status: "UNSUPPORTED",
      reason: "FILE",
    });
    expect(item.getType).not.toHaveBeenCalled();
  });

  it("ignores additional text representations on the FAST_TEXT path", async () => {
    const item = clipboardItem(["text/plain", "text/rtf", "text/uri-list"], {
      "text/plain": new Blob(["plain"], { type: "text/plain" }),
      "text/rtf": new Blob(["{\\rtf1 rich}"], { type: "text/rtf" }),
      "text/uri-list": new Blob(["https://example.invalid"], { type: "text/uri-list" }),
    });

    const result = await readClipboardContent(document(), { read: async () => [item] });

    expect(result).toEqual({ status: "OK", content: { text: "plain", images: [] } });
    expect(item.getType).toHaveBeenCalledTimes(1);
    expect(item.getType).toHaveBeenCalledWith("text/plain");
  });

  it("normalizes snapshot text without retaining HTML", async () => {
    const readSnapshot = vi.fn(async () => ({
      status: "OK",
      content: { text: "plain", html: "<p>rich</p>", images: [] },
    } as const));

    await expect(readClipboardContent(document(), { readSnapshot })).resolves.toEqual({
      status: "OK",
      content: { text: "plain", images: [] },
    });
  });

  it("retains snapshot HTML only for the explicitly requested rich fallback", async () => {
    const readSnapshot = vi.fn(async () => ({
      status: "OK",
      content: { text: "plain", html: "<p>rich</p>", images: [] },
    } as const));

    await expect(readClipboardContent(document(), { readSnapshot }, undefined, { includeHtml: true })).resolves.toEqual({
      status: "OK",
      content: { text: "plain", html: "<p>rich</p>", images: [] },
    });
  });

  it("emits content-free image classification for a normalized snapshot", async () => {
    const events: Array<Record<string, unknown>> = [];
    const readSnapshot = vi.fn(async () => ({
      status: "OK",
      content: { text: "", images: [{ blob: pngBlob(), mimeType: "image/png", fileName: "clipboard-image.png" }] },
    } as const));

    await expect(readClipboardContent(
      document(),
      { readSnapshot },
      { record: event => events.push(event as unknown as Record<string, unknown>) },
    )).resolves.toMatchObject({ status: "OK" });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "classification_complete", mimeCategory: "image", imageCount: 1, selectedImageMime: "image/png" }),
    ]));
    expect(JSON.stringify(events)).not.toContain("clipboard-image.png");
  });

  it("rejects an HTML-only snapshot without parsing it", async () => {
    const readSnapshot = vi.fn(async () => ({
      status: "OK",
      content: { text: "", html: "<p>rich</p>", images: [] },
    } as const));

    await expect(readClipboardContent(document(), { readSnapshot })).resolves.toEqual({ status: "UNSUPPORTED" });
  });

  it("emits only content-free diagnostic metadata", async () => {
    const events: unknown[] = [];
    const item = clipboardItem(["text/plain", "text/html"], {
      "text/plain": new Blob(["secret text"], { type: "text/plain" }),
      "text/html": new Blob(["<p>secret html</p>"], { type: "text/html" }),
    });

    await readClipboardContent(document(), { read: async () => [item] }, { record: event => events.push(event) });

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("secret text");
    expect(serialized).not.toContain("secret html");
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "classification_complete", mimeCategory: "plain" }),
      expect.objectContaining({ phase: "read_result", resultCode: "OK" }),
    ]));
  });
});
