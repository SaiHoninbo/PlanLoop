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

export type ClipboardUnsupportedReason = "FILE" | "IMAGE";

export type ClipboardReadResult =
  | { status: "OK"; content: ClipboardContent }
  | { status: "EMPTY" | "DENIED" | "FAILED" }
  | { status: "UNSUPPORTED"; reason?: ClipboardUnsupportedReason };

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

export type ClipboardDiagnosticPhase =
  | "click"
  | "native_probe"
  | "host_paste_event"
  | "host_mutation"
  | "acquisition_start"
  | "acquisition_complete"
  | "classification_complete"
  | "representation_materialization"
  | "image_handoff"
  | "attachment_ready"
  | "native_send_ready"
  | "submit"
  | "host_acceptance"
  | "read_result"
  | "result";

export type ClipboardDiagnosticContext = "PAGE" | "OFFSCREEN" | "RECEIVER" | "BRIDGE" | "COORDINATOR";

export interface ClipboardDiagnosticMetadata {
  phase: ClipboardDiagnosticPhase;
  at: number;
  context?: ClipboardDiagnosticContext;
  requestId?: string;
  durationMs?: number;
  mimeCategory?: "plain" | "rich" | "image" | "file" | "empty" | "unknown";
  byteSize?: number;
  chunkCount?: number;
  itemCount?: number;
  mimeTypes?: readonly string[];
  mimeTypesPerItem?: readonly (readonly string[])[];
  selectedImageMime?: ClipboardImageMime;
  unsupportedReason?: ClipboardUnsupportedReason;
  getTypeAttempted?: boolean;
  representationMime?: string;
  blobType?: string;
  signatureValidationResult?: boolean;
  permissionState?: "unknown" | "granted" | "denied";
  pageResult?: ClipboardReadResult["status"];
  fallbackEligible?: boolean;
  fallbackStarted?: boolean;
  remainingBudgetMs?: number;
  imageMetadataPresent?: boolean;
  snapshotStatus?: ClipboardReadResult["status"];
  imageCount?: number;
  validationResult?: boolean;
  resultCode?: string;
}

export interface ClipboardDiagnosticsSink {
  record(event: ClipboardDiagnosticMetadata): void;
}

/**
 * Adds a bounded diagnostic context to an existing sink. The wrapper is
 * deliberately best-effort: a diagnostics failure can never affect the
 * clipboard transaction that is being observed.
 */
export function scopedClipboardDiagnostics(
  sink: ClipboardDiagnosticsSink | undefined,
  context: ClipboardDiagnosticContext,
  requestId?: string,
): ClipboardDiagnosticsSink | undefined {
  if (!sink) return undefined;
  return {
    record(event): void {
      try {
        sink.record({
          ...event,
          context,
          ...(requestId === undefined ? {} : { requestId }),
        });
      } catch {
        // Diagnostics are observational only.
      }
    },
  };
}

export interface ClipboardReadOptions {
  /**
   * Materialize text/html only for the rich fallback. FAST_TEXT keeps this
   * disabled so a normal text paste never pays the HTML Blob cost.
   */
  includeHtml?: boolean;
  /**
   * Bounds one logical clipboard acquisition, including representation
   * materialization. This is a responsiveness guard, not a content-size
   * policy: a slow browser clipboard fails closed instead of holding the
   * toolbar transaction until the offscreen bridge's 8–10 second timeout.
   */
  timeoutMs?: number;
}

const IMAGE_PRIORITY: readonly ClipboardImageMime[] = ["image/png", "image/jpeg", "image/webp"];
export const DEFAULT_CLIPBOARD_READ_TIMEOUT_MS = 2_500;
const MAX_CLIPBOARD_HTML_BYTES = 2 * 1024 * 1024;
const IMAGE_FILE_NAMES: Readonly<Record<ClipboardImageMime, string>> = {
  "image/png": "clipboard-image.png",
  "image/jpeg": "clipboard-image.jpg",
  "image/webp": "clipboard-image.webp",
};

function recordDiagnostic(
  sink: ClipboardDiagnosticsSink | undefined,
  phase: ClipboardDiagnosticPhase,
  details: Omit<ClipboardDiagnosticMetadata, "phase" | "at"> = {},
): void {
  if (!sink) return;
  try {
    sink.record({ phase, at: Date.now(), ...details });
  } catch {
    // Diagnostics are deliberately best-effort and cannot affect clipboard UX.
  }
}

function isPermissionDenial(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
}

class ClipboardReadTimeoutError extends Error {
  constructor() {
    super("clipboard read timed out");
    this.name = "ClipboardReadTimeoutError";
  }
}

/**
 * Races one clipboard operation against the remaining transaction budget.
 * The late operation is still observed so a rejected promise cannot become an
 * unhandled rejection, but its result is ignored after the budget expires.
 */
function awaitClipboardBudget<T>(operation: Promise<T>, deadline: number): Promise<T> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return Promise.reject(new ClipboardReadTimeoutError());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new ClipboardReadTimeoutError());
    }, remainingMs);
    operation.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function normalizedType(type: string): string {
  return type.trim().toLowerCase();
}

function supportedImageType(type: string): ClipboardImageMime | undefined {
  const normalized = normalizedType(type);
  return IMAGE_PRIORITY.find(candidate => candidate === normalized);
}

function isImageType(type: string): boolean {
  return normalizedType(type).startsWith("image/");
}

const CLIPBOARD_METADATA_APPLICATION_TYPES = new Set([
  "application/x-apple-file-url",
  "application/x-chromium-file-url",
]);

function isBlockingFileLikeType(type: string): boolean {
  const normalized = normalizedType(type);
  if (normalized.startsWith("audio/") || normalized.startsWith("video/")) return true;
  if (!normalized.startsWith("application/")) return false;
  // Only the two representations observed as browser/native metadata are
  // ignorable. Every other application/* value remains file-like and fails
  // closed, even when another ClipboardItem contains a valid image.
  return !CLIPBOARD_METADATA_APPLICATION_TYPES.has(normalized);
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

async function validateImageBlob(
  blob: Blob,
  mimeType: ClipboardImageMime,
): Promise<boolean> {
  if (blob.type.toLowerCase() !== mimeType || blob.size === 0 || blob.size > MAX_CLIPBOARD_IMAGE_BYTES) return false;
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  return hasImageSignature(mimeType, bytes);
}

async function validatedClipboardImage(
  item: ClipboardItem,
  mimeType: ClipboardImageMime,
  typeToken: string = mimeType,
  diagnostics?: ClipboardDiagnosticsSink,
): Promise<ClipboardImage | null> {
  recordDiagnostic(diagnostics, "representation_materialization", {
    mimeCategory: "image",
    getTypeAttempted: true,
    representationMime: typeToken,
  });
  const blob = await item.getType(typeToken);
  const valid = await validateImageBlob(blob, mimeType);
  recordDiagnostic(diagnostics, "representation_materialization", {
    mimeCategory: "image",
    representationMime: typeToken,
    blobType: blob.type,
    byteSize: blob.size,
    signatureValidationResult: valid,
  });
  if (!valid) return null;
  return { blob, mimeType, fileName: IMAGE_FILE_NAMES[mimeType] };
}

interface ItemClassification {
  imageItem?: ClipboardItem;
  imageMime?: ClipboardImageMime;
  imageTypeToken?: string;
  supportedImageItemCount: number;
  hasUnsupportedImage: boolean;
  hasBlockingFile: boolean;
  textPlainItem?: ClipboardItem;
  textPlainTypeToken?: string;
  hasTextPlain: boolean;
  itemCount: number;
  mimeTypes: string[];
  mimeTypesPerItem: string[][];
}

function classifyItems(items: readonly ClipboardItem[]): ItemClassification {
  const classification: ItemClassification = {
    supportedImageItemCount: 0,
    hasUnsupportedImage: false,
    hasBlockingFile: false,
    hasTextPlain: false,
    itemCount: items.length,
    mimeTypes: [],
    mimeTypesPerItem: [],
  };

  for (const item of items) {
    const types = item.types.map(type => ({ normalized: normalizedType(type), token: type }));
    classification.mimeTypes.push(...types.map(type => type.normalized));
    classification.mimeTypesPerItem.push(types.map(type => type.normalized));
    const imageTypes = types.filter(type => isImageType(type.normalized));
    const selected = IMAGE_PRIORITY
      .map(mime => imageTypes.find(type => type.normalized === mime))
      .find(Boolean);
    if (imageTypes.length > 0) {
      if (selected) {
        // Chromium can expose the same native image as more than one
        // ClipboardItem when the source pasteboard contains several image
        // flavors (for example PNG plus TIFF/AVIF/JPEG). Count only items
        // that provide a representation we can actually consume. Unsupported
        // alternate flavors must not turn an otherwise valid PNG into a
        // false "multiple images" rejection; genuinely distinct supported
        // image items remain rejected below.
        classification.supportedImageItemCount += 1;
        if (!classification.imageItem) {
          classification.imageItem = item;
          classification.imageMime = supportedImageType(selected.normalized);
          classification.imageTypeToken = selected.token;
        }
      } else {
        classification.hasUnsupportedImage = true;
      }
    }
    const plain = types.find(type => type.normalized === "text/plain");
    if (plain && !classification.textPlainItem) {
      classification.textPlainItem = item;
      classification.textPlainTypeToken = plain.token;
      classification.hasTextPlain = true;
    }
  }
  classification.hasBlockingFile = items.some(item => item.types.some(type => isBlockingFileLikeType(type)));
  return classification;
}

function resultMimeCategory(result: ClipboardReadResult): ClipboardDiagnosticMetadata["mimeCategory"] {
  if (result.status === "OK") return result.content.images.length > 0 ? "image" : "plain";
  if (result.status === "EMPTY") return "empty";
  if (result.status === "UNSUPPORTED") return result.reason === "FILE" ? "file" : result.reason === "IMAGE" ? "image" : "unknown";
  return "unknown";
}

function finishRead(
  sink: ClipboardDiagnosticsSink | undefined,
  result: ClipboardReadResult,
  startedAt: number,
): ClipboardReadResult {
  recordDiagnostic(sink, "read_result", {
    durationMs: Math.max(0, Date.now() - startedAt),
    mimeCategory: resultMimeCategory(result),
    ...(result.status === "UNSUPPORTED" && result.reason ? { unsupportedReason: result.reason } : {}),
    resultCode: result.status === "UNSUPPORTED" && result.reason ? `${result.status}:${result.reason}` : result.status,
  });
  return result;
}

async function normalizeSnapshot(
  snapshot: ClipboardReadResult,
  sink: ClipboardDiagnosticsSink | undefined,
  options: ClipboardReadOptions,
): Promise<ClipboardReadResult> {
  if (snapshot.status !== "OK") return snapshot;
  const { content } = snapshot;
  recordDiagnostic(sink, "classification_complete", {
    mimeCategory: content.images.length > 0
      ? "image"
      : content.text.length > 0
        ? content.html !== undefined ? "rich" : "plain"
        : "empty",
    imageCount: content.images.length,
    ...(content.images[0] ? { selectedImageMime: content.images[0].mimeType } : {}),
  });
  if (content.images.length > 1) return { status: "UNSUPPORTED" };
  if (content.images.length === 1) {
    const image = content.images[0]!;
    recordDiagnostic(sink, "representation_materialization", {
      mimeCategory: "image",
      getTypeAttempted: false,
      representationMime: image.mimeType,
      blobType: image.blob.type,
      byteSize: image.blob.size,
    });
    const valid = await validateImageBlob(image.blob, image.mimeType);
    recordDiagnostic(sink, "representation_materialization", {
      mimeCategory: "image",
      representationMime: image.mimeType,
      blobType: image.blob.type,
      byteSize: image.blob.size,
      signatureValidationResult: valid,
    });
    if (!valid) return { status: "UNSUPPORTED" };
    recordDiagnostic(sink, "representation_materialization", {
      mimeCategory: "image",
      byteSize: image.blob.size,
    });
    return {
      status: "OK",
      content: {
        text: content.text,
        ...(options.includeHtml && content.html !== undefined ? { html: content.html } : {}),
        images: [image],
      },
    };
  }
  // HTML-only snapshots remain unsupported: without text/plain there is no
  // trusted text fallback and the native paste probe is the only path that
  // can preserve such a host-specific representation.
  if (content.text.length > 0) {
    return {
      status: "OK",
      content: {
        text: content.text,
        ...(options.includeHtml && content.html !== undefined ? { html: content.html } : {}),
        images: [],
      },
    };
  }
  return content.html !== undefined ? { status: "UNSUPPORTED" } : { status: "EMPTY" };
}

/**
 * Reads one logical clipboard transaction. The page reader is the first and
 * only direct acquisition; the coordinator may invoke this once more through
 * its explicit EMPTY offscreen exception. Classification happens before any
 * Blob materialization so FAST_TEXT never pays for HTML or attachment work.
 */
export async function readClipboardContent(
  document: Document,
  clipboard: ClipboardReader | undefined,
  diagnostics?: ClipboardDiagnosticsSink,
  options: ClipboardReadOptions = {},
): Promise<ClipboardReadResult> {
  const startedAt = Date.now();
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_CLIPBOARD_READ_TIMEOUT_MS);
  const deadline = startedAt + timeoutMs;
  const withinBudget = <T>(operation: Promise<T>): Promise<T> => awaitClipboardBudget(operation, deadline);
  recordDiagnostic(diagnostics, "acquisition_start");
  if (!clipboard) return finishRead(diagnostics, { status: "FAILED" }, startedAt);
  if (typeof clipboard.readSnapshot === "function") {
    try {
      const snapshot = await withinBudget(clipboard.readSnapshot());
      const result = await withinBudget(normalizeSnapshot(snapshot, diagnostics, options));
      recordDiagnostic(diagnostics, "acquisition_complete", { durationMs: Math.max(0, Date.now() - startedAt) });
      return finishRead(diagnostics, result, startedAt);
    } catch {
      return finishRead(diagnostics, { status: "FAILED" }, startedAt);
    }
  }
  if (typeof clipboard.read !== "function") {
    if (typeof clipboard.readText !== "function") return finishRead(diagnostics, { status: "FAILED" }, startedAt);
    try {
      const text = await withinBudget(clipboard.readText());
      const result: ClipboardReadResult = text.length > 0
        ? { status: "OK", content: { text, images: [] } }
        : { status: "EMPTY" };
      recordDiagnostic(diagnostics, "acquisition_complete", { durationMs: Math.max(0, Date.now() - startedAt) });
      return finishRead(diagnostics, result, startedAt);
    } catch (error) {
      return finishRead(diagnostics, { status: isPermissionDenial(error) ? "DENIED" : "FAILED" }, startedAt);
    }
  }

  let items: readonly ClipboardItem[];
  try {
    items = await withinBudget(clipboard.read());
  } catch (error) {
    return finishRead(diagnostics, { status: isPermissionDenial(error) ? "DENIED" : "FAILED" }, startedAt);
  }
  recordDiagnostic(diagnostics, "acquisition_complete", { durationMs: Math.max(0, Date.now() - startedAt) });
  if (items.length === 0) return finishRead(diagnostics, { status: "EMPTY" }, startedAt);

  const classification = classifyItems(items);
  recordDiagnostic(diagnostics, "classification_complete", {
    mimeCategory: classification.supportedImageItemCount > 0 ? "image" : classification.hasBlockingFile ? "file" : classification.hasTextPlain ? "plain" : "unknown",
    itemCount: classification.itemCount,
    mimeTypes: [...new Set(classification.mimeTypes)],
    mimeTypesPerItem: classification.mimeTypesPerItem,
    ...(classification.imageMime ? { selectedImageMime: classification.imageMime } : {}),
  });
  if (classification.supportedImageItemCount > 1) return finishRead(diagnostics, { status: "UNSUPPORTED" }, startedAt);
  if (classification.hasBlockingFile) return finishRead(diagnostics, { status: "UNSUPPORTED", reason: "FILE" }, startedAt);
  if (classification.supportedImageItemCount === 0 && classification.hasUnsupportedImage) {
    return finishRead(diagnostics, { status: "UNSUPPORTED", reason: "IMAGE" }, startedAt);
  }
  if (classification.supportedImageItemCount === 1
    && (!classification.imageItem || !classification.imageMime || !classification.imageTypeToken)) {
    return finishRead(diagnostics, { status: "UNSUPPORTED", reason: "IMAGE" }, startedAt);
  }
  if (!classification.hasTextPlain && classification.supportedImageItemCount === 0) {
    return finishRead(diagnostics, { status: "UNSUPPORTED" }, startedAt);
  }

  let image: ClipboardImage | undefined;
  if (classification.imageItem && classification.imageMime && classification.imageTypeToken) {
    try {
      image = await withinBudget(validatedClipboardImage(
        classification.imageItem,
        classification.imageMime,
        classification.imageTypeToken,
        diagnostics,
      )) ?? undefined;
    } catch {
      return finishRead(diagnostics, { status: "FAILED" }, startedAt);
    }
    if (!image) return finishRead(diagnostics, { status: "UNSUPPORTED", reason: "IMAGE" }, startedAt);
    recordDiagnostic(diagnostics, "representation_materialization", {
      mimeCategory: "image",
      byteSize: image.blob.size,
    });
  }

  let text = "";
  if (classification.textPlainItem && classification.textPlainTypeToken) {
    try {
      recordDiagnostic(diagnostics, "representation_materialization", {
        mimeCategory: "plain",
        getTypeAttempted: true,
        representationMime: classification.textPlainTypeToken,
      });
      const blob = await withinBudget(classification.textPlainItem.getType(classification.textPlainTypeToken));
      recordDiagnostic(diagnostics, "representation_materialization", {
        mimeCategory: "plain",
        representationMime: classification.textPlainTypeToken,
        blobType: blob.type,
        byteSize: blob.size,
      });
      text = await withinBudget(blob.text());
    } catch {
      return finishRead(diagnostics, { status: "FAILED" }, startedAt);
    }
  }

  let html: string | undefined;
  if (options.includeHtml && classification.textPlainItem) {
    const htmlType = classification.textPlainItem.types.find(type => normalizedType(type) === "text/html");
    if (htmlType) {
      try {
        recordDiagnostic(diagnostics, "representation_materialization", {
          mimeCategory: "rich",
          getTypeAttempted: true,
          representationMime: htmlType,
        });
        const blob = await withinBudget(classification.textPlainItem.getType(htmlType));
        recordDiagnostic(diagnostics, "representation_materialization", {
          mimeCategory: "rich",
          representationMime: htmlType,
          blobType: blob.type,
          byteSize: blob.size,
        });
        // HTML is an optional enhancement. A copied rich page can expose a
        // very large HTML representation even when its visible text is tiny;
        // never make the user wait to materialize that representation.
        if (blob.size <= MAX_CLIPBOARD_HTML_BYTES) html = await withinBudget(blob.text());
      } catch {
        // Rich markup is an enhancement. Preserve the verified plain text if
        // a browser exposes a broken/unsupported HTML representation.
        html = undefined;
      }
    }
  }

  if (image || text.length > 0) {
    return finishRead(diagnostics, {
      status: "OK",
      content: {
        text,
        ...(html !== undefined ? { html } : {}),
        images: image ? [image] : [],
      },
    }, startedAt);
  }
  return finishRead(diagnostics, { status: "EMPTY" }, startedAt);
}
