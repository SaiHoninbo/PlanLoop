export const MAX_CLIPBOARD_IMAGE_BYTES = 20 * 1024 * 1024;

export type ClipboardImageMime = "image/png" | "image/jpeg" | "image/webp";

export interface ClipboardImage {
  blob: Blob;
  mimeType: ClipboardImageMime;
  fileName: string;
}

export interface ClipboardContent {
  text: string;
  html?: string;
  images: readonly ClipboardImage[];
}

export type ClipboardReadResult =
  | { status: "OK"; content: ClipboardContent }
  | { status: "EMPTY" | "UNSUPPORTED" | "DENIED" | "FAILED" };

export interface ClipboardReader {
  /**
   * Extension-owned one-shot snapshot seam. The offscreen bridge uses this
   * because Blob/File values cannot safely cross the runtime JSON message
   * boundary as ClipboardItems. Direct read/readText remain available for
   * unit fixtures and the isolated offscreen context.
   */
  readSnapshot?: () => Promise<ClipboardReadResult>;
  read?: () => Promise<readonly ClipboardItem[]>;
  readText?: () => Promise<string>;
}

const IMAGE_PRIORITY: readonly ClipboardImageMime[] = ["image/png", "image/jpeg", "image/webp"];
const IMAGE_FILE_NAMES: Readonly<Record<ClipboardImageMime, string>> = {
  "image/png": "clipboard-image.png",
  "image/jpeg": "clipboard-image.jpg",
  "image/webp": "clipboard-image.webp",
};

function isPermissionDenial(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
}

function hasImageSignature(mimeType: ClipboardImageMime, bytes: Uint8Array): boolean {
  switch (mimeType) {
    case "image/png":
      return bytes.length >= 8
        && bytes[0] === 0x89
        && bytes[1] === 0x50
        && bytes[2] === 0x4e
        && bytes[3] === 0x47
        && bytes[4] === 0x0d
        && bytes[5] === 0x0a
        && bytes[6] === 0x1a
        && bytes[7] === 0x0a;
    case "image/jpeg":
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/webp":
      return bytes.length >= 12
        && bytes[0] === 0x52
        && bytes[1] === 0x49
        && bytes[2] === 0x46
        && bytes[3] === 0x46
        && bytes[8] === 0x57
        && bytes[9] === 0x45
        && bytes[10] === 0x42
        && bytes[11] === 0x50;
  }
}

async function validatedClipboardImage(item: ClipboardItem, mimeType: ClipboardImageMime): Promise<ClipboardImage | null> {
  const blob = await item.getType(mimeType);
  if (blob.type.toLowerCase() !== mimeType || blob.size === 0 || blob.size > MAX_CLIPBOARD_IMAGE_BYTES) return null;
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (!hasImageSignature(mimeType, bytes)) return null;
  return { blob, mimeType, fileName: IMAGE_FILE_NAMES[mimeType] };
}

function htmlPlainText(document: Document, html: string): string {
  const view = document.defaultView;
  const Parser = view?.DOMParser ?? globalThis.DOMParser;
  if (typeof Parser !== "function") return "";
  return new Parser().parseFromString(html, "text/html").body?.textContent ?? "";
}

/**
 * Reads one user-initiated clipboard snapshot. Rich-read failures never fall
 * back to a second acquisition, so one click cannot observe two clipboard
 * generations or silently degrade an intended image send to text-only.
 */
export async function readClipboardContent(
  document: Document,
  clipboard: ClipboardReader | undefined,
): Promise<ClipboardReadResult> {
  if (!clipboard) return { status: "FAILED" };
  if (typeof clipboard.readSnapshot === "function") {
    try {
      return await clipboard.readSnapshot();
    } catch {
      return { status: "FAILED" };
    }
  }
  if (typeof clipboard.read !== "function") {
    if (typeof clipboard.readText !== "function") return { status: "FAILED" };
    try {
      const text = await clipboard.readText();
      return text.length > 0
        ? { status: "OK", content: { text, images: [] } }
        : { status: "EMPTY" };
    } catch (error) {
      return { status: isPermissionDenial(error) ? "DENIED" : "FAILED" };
    }
  }

  let items: readonly ClipboardItem[];
  try {
    items = await clipboard.read();
  } catch (error) {
    return { status: isPermissionDenial(error) ? "DENIED" : "FAILED" };
  }
  if (items.length === 0) return { status: "EMPTY" };

  const imageItems = items.filter(item => item.types.some(type => type.toLowerCase().startsWith("image/")));
  if (imageItems.length > 1) return { status: "UNSUPPORTED" };

  let image: ClipboardImage | undefined;
  if (imageItems.length === 1) {
    const imageItem = imageItems[0]!;
    const normalizedTypes = imageItem.types.map(type => type.toLowerCase());
    const selectedMime = IMAGE_PRIORITY.find(mimeType => normalizedTypes.includes(mimeType));
    if (!selectedMime) return { status: "UNSUPPORTED" };
    try {
      image = await validatedClipboardImage(imageItem, selectedMime) ?? undefined;
    } catch {
      return { status: "FAILED" };
    }
    if (!image) return { status: "UNSUPPORTED" };
  }

  const textItem = items.find(item => item.types.includes("text/plain"));
  let text = "";
  if (textItem) {
    try {
      text = await (await textItem.getType("text/plain")).text();
    } catch {
      if (image) return { status: "FAILED" };
    }
  }

  let html: string | undefined;
  if (!image) {
    const htmlItem = items.find(item => item.types.includes("text/html"));
    if (htmlItem) {
      try {
        html = await (await htmlItem.getType("text/html")).text();
        if (text.length === 0) text = htmlPlainText(document, html);
      } catch {
        html = undefined;
      }
    }
  }

  if (!image && text.length === 0) {
    const hasRepresentations = items.some(item => item.types.length > 0);
    return { status: hasRepresentations ? "UNSUPPORTED" : "EMPTY" };
  }
  return {
    status: "OK",
    content: {
      text,
      ...(html === undefined ? {} : { html }),
      images: image ? [image] : [],
    },
  };
}
