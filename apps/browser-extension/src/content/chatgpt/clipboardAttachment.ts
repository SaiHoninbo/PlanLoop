import type { ClipboardImage, ClipboardImageMime } from "./clipboardPayload.js";
import {
  isComposerActivationCurrent,
  type ComposerActivationBinding,
} from "./quickActionBar.js";

const ATTACHMENT_WAIT_TIMEOUT_MS = 15_000;
const ATTACHMENT_ROOT_SELECTOR = [
  "[data-attachment-id]",
  "[data-file-id]",
  "[data-testid*='attachment' i]",
  "[data-testid*='file-preview' i]",
  "[data-testid*='upload-preview' i]",
  "[data-testid*='pasted-text' i]",
  "[data-testid*='text-attachment' i]",
  "[data-testid*='text-file' i]",
  "[data-mime-type='text/plain' i]",
  "[data-content-type='text/plain' i]",
  "[data-file-type='text/plain' i]",
  "[aria-label*='pasted text' i]",
  "[aria-label*='貼上文字']",
  "[data-mime-type^='image/' i]",
  "[data-content-type^='image/' i]",
  "[data-file-type^='image/' i]",
  "[data-type^='image/' i]",
  "[data-testid*='image-attachment' i]",
  "[role='group'][class*='group/file-tile']",
  "[class*='group/composer-attachment']",
].join(",");
const ATTACHMENT_INDICATOR_SELECTOR = [
  ATTACHMENT_ROOT_SELECTOR,
  "img[src^='blob:']",
  "img[data-testid*='file' i]",
  "button[aria-label*='remove attachment' i]",
  "button[aria-label*='remove file' i]",
  "button[aria-label*='移除附件']",
  "button[aria-label*='移除檔案']",
].join(",");
const IMAGE_ACCEPTANCE_SELECTOR = [
  "img[src^='blob:']",
  "img[data-testid*='image' i]",
  "[data-mime-type^='image/' i]",
  "[data-content-type^='image/' i]",
  "[data-file-type^='image/' i]",
  "[data-type^='image/' i]",
  "[data-testid*='image-attachment' i]",
].join(",");
const PASTED_TEXT_CARD_SELECTOR = [
  "[data-testid*='pasted-text' i]",
  "[data-testid*='text-attachment' i]",
  "[data-testid*='text-file' i]",
  "[data-mime-type='text/plain' i]",
  "[data-content-type='text/plain' i]",
  "[data-file-type='text/plain' i]",
  "[aria-label*='pasted text' i]",
  "[aria-label*='貼上文字']",
  "[role='group'][class*='group/file-tile']",
  "[class*='group/composer-attachment'] svg[class*='text-file-document']",
  "[class*='group/composer-attachment'] button[aria-label$='.txt' i]",
  "[class*='group/composer-attachment'] button[aria-label$='.md' i]",
  "[class*='group/composer-attachment'] button[aria-label$='.markdown' i]",
].join(",");
// Unlike ATTACHMENT_ROOT_SELECTOR, this only matches cards with concrete text
// file evidence. ChatGPT can create a generic composer-attachment shell before
// handing a file to the host, then populate that same node with the text card.
// Baseline fencing must preserve that distinction.
const NATIVE_TEXT_FILE_TILE_EVIDENCE_SELECTOR = [
  "[data-library-file-icon-kind='text']",
  "[data-library-file-icon-kind='document']",
  "button[name='expand-file-tile']",
  "button[aria-label='顯示於文字欄位']",
  "svg[class*='text-file-document']",
  "button[aria-label$='.txt' i]",
  "button[aria-label$='.md' i]",
  "button[aria-label$='.markdown' i]",
].join(",");
const NATIVE_PASTED_TEXT_CARD_EVIDENCE_SELECTOR = [
  "[data-testid*='pasted-text' i]",
  "[data-testid*='text-attachment' i]",
  "[data-testid*='text-file' i]",
  "[data-mime-type='text/plain' i]",
  "[data-content-type='text/plain' i]",
  "[data-file-type='text/plain' i]",
  "[aria-label*='pasted text' i]",
  "[aria-label*='貼上文字']",
  "[aria-label*='貼上的文字']",
  "[title*='貼上的文字']",
  "[class*='group/composer-attachment'] [data-library-file-icon-kind='text']",
  "[class*='group/composer-attachment'] [data-library-file-icon-kind='document']",
  "[class*='group/composer-attachment'] button[name='expand-file-tile']",
  "[class*='group/composer-attachment'] button[aria-label='顯示於文字欄位']",
  "[class*='group/composer-attachment'] svg[class*='text-file-document']",
  "[class*='group/composer-attachment'] button[aria-label$='.txt' i]",
  "[class*='group/composer-attachment'] button[aria-label$='.md' i]",
  "[class*='group/composer-attachment'] button[aria-label$='.markdown' i]",
].join(",");
const ATTACHMENT_READY_SELECTOR = [
  "[data-state='ready']",
  "[data-state='complete']",
  "[data-state='completed']",
  "[data-state='success']",
  "[data-state='uploaded']",
  "[data-upload-state='ready']",
  "[data-upload-state='complete']",
  "[data-upload-state='completed']",
  "[data-upload-state='success']",
  "[data-upload-state='uploaded']",
  "[data-testid*='attachment-ready' i]",
  "[data-testid*='upload-complete' i]",
].join(",");
const ATTACHMENT_BUSY_SELECTOR = [
  "[aria-busy='true']",
  "[role='progressbar']",
  "[data-state='uploading']",
  "[data-state='pending']",
  "[data-state='processing']",
  "[data-upload-state='uploading']",
  "[data-upload-state='pending']",
  "[data-upload-state='processing']",
  "[data-testid*='upload-progress' i]",
  "[data-testid*='attachment' i][data-testid*='uploading' i]",
  "[class*='uploading' i]",
  "[class*='processing' i]",
].join(",");
const ATTACHMENT_ERROR_SELECTOR = [
  "[data-state='error']",
  "[data-state='failed']",
  "[data-upload-state='error']",
  "[data-upload-state='failed']",
  "[data-testid*='upload-error' i]",
  "[data-testid*='attachment' i][data-testid*='error' i]",
  "[aria-label*='upload failed' i]",
  "[aria-label*='上傳失敗']",
].join(",");
// ChatGPT uses a role/group file tile for images and a composer-attachment
// span for pasted text documents. Both are scoped to the current composer
// observation by the native recheck path.
const NATIVE_IMAGE_FILE_TILE_SELECTOR = [
  "[role='group'][class*='group/file-tile']",
  "[class*='group/composer-attachment']",
].join(",");

export interface ComposerAttachmentTarget {
  composer: HTMLElement;
  shell: HTMLElement;
  input: HTMLInputElement;
  mimeType: ClipboardImageMime;
}

export interface ComposerTextAttachmentTarget {
  composer: HTMLElement;
  shell: HTMLElement;
  input: HTMLInputElement;
}

export interface ComposerAttachmentReceipt extends ComposerAttachmentTarget {
  binding: ComposerActivationBinding;
  baselineIndicators: ReadonlySet<Element>;
  baselineBusy: ReadonlySet<Element>;
  baselineErrors: ReadonlySet<Element>;
}

export type AttachmentReadyResult =
  | { status: "READY"; indicator: Element }
  | { status: "STALE" | "FAILED" | "AMBIGUOUS" | "TIMEOUT" };

export type AttachmentAttemptResult =
  | { status: "ATTACHED"; receipt: ComposerAttachmentReceipt; mutationAttempted: true }
  | { status: "UNAVAILABLE"; mutationAttempted: false }
  | { status: "STALE" | "FAILED"; mutationAttempted: true };

export type TextAttachmentAttemptResult =
  | { status: "ATTACHED"; observation: NativeAttachmentObservation; mutationAttempted: true }
  | { status: "UNAVAILABLE"; mutationAttempted: false }
  | { status: "STALE" | "FAILED"; mutationAttempted: true };

export interface NativeAttachmentObservation {
  binding: ComposerActivationBinding;
  shell: HTMLElement;
  baselineIndicators: ReadonlySet<Element>;
  baselinePastedTextIndicators: ReadonlySet<Element>;
  baselineBusy: ReadonlySet<Element>;
  baselineErrors: ReadonlySet<Element>;
}

export type NativeAttachmentReadyResult =
  | { status: "READY"; indicator: Element }
  | { status: "STALE" | "FAILED" | "AMBIGUOUS" | "TIMEOUT" };

function hostOwned(element: Element): boolean {
  return !element.closest("[data-planloop-owned], [data-planloop-quick-actions='true']");
}

function composerShell(composer: HTMLElement): HTMLElement | null {
  const form = composer.closest<HTMLFormElement>("form");
  return form
    ?? composer.closest<HTMLElement>("[data-testid*='composer' i], [role='group'], [class*='composer' i]")
    ?? composer.parentElement;
}

function mimeExtension(mimeType: ClipboardImageMime): string {
  switch (mimeType) {
    case "image/png": return ".png";
    case "image/jpeg": return ".jpg";
    case "image/webp": return ".webp";
  }
}

function acceptsMime(input: HTMLInputElement, mimeType: ClipboardImageMime): boolean {
  const accept = input.accept.trim().toLowerCase();
  if (!accept) return true;
  const extension = mimeExtension(mimeType);
  return accept.split(",").map(value => value.trim()).some(value =>
    value === "image/*"
      || value === mimeType
      || value === extension
      || (mimeType === "image/jpeg" && (value === ".jpeg" || value === "image/jpg")),
  );
}

function associatedFileInputs(document: Document, composer: HTMLElement, shell: HTMLElement): HTMLInputElement[] {
  const form = composer.closest<HTMLFormElement>("form");
  return [...document.querySelectorAll<HTMLInputElement>("input[type='file']")].filter(input => {
    if (!input.isConnected || input.ownerDocument !== document || input.disabled || !hostOwned(input)) return false;
    if (form) return input.form === form;
    return shell.contains(input);
  });
}

function acceptsTextFile(input: HTMLInputElement): boolean {
  const accept = input.accept.trim().toLowerCase();
  if (!accept) return true;
  return accept.split(",").map(value => value.trim()).some(value =>
    value === "text/*"
      || value === "text/plain"
      || value === "text/markdown"
      || value === ".txt"
      || value === ".md"
      || value === ".markdown",
  );
}

function resolveComposerTextAttachmentTarget(
  document: Document,
  binding: ComposerActivationBinding,
): ComposerTextAttachmentTarget | null {
  if (!isComposerActivationCurrent(document, binding)) return null;
  const shell = composerShell(binding.composer);
  if (!shell || !shell.isConnected || shell.ownerDocument !== document || !hostOwned(shell)) return null;
  const compatibleInputs = associatedFileInputs(document, binding.composer, shell).filter(acceptsTextFile);
  if (compatibleInputs.length !== 1) return null;
  return { composer: binding.composer, shell, input: compatibleInputs[0]! };
}

export function isComposerAttachmentSurfaceIdle(
  document: Document,
  binding: ComposerActivationBinding,
): boolean {
  if (!isComposerActivationCurrent(document, binding)) return false;
  const shell = composerShell(binding.composer);
  return Boolean(shell
    && shell.isConnected
    && shell.ownerDocument === document
    && hostOwned(shell)
    && matchingSet(shell, ATTACHMENT_BUSY_SELECTOR).size === 0
    && matchingSet(shell, ATTACHMENT_ERROR_SELECTOR).size === 0);
}

function isComposerAttachmentSurfaceIdleExcept(
  document: Document,
  binding: ComposerActivationBinding,
  allowedBusyRoot: Element,
): boolean {
  if (!isComposerActivationCurrent(document, binding)) return false;
  const shell = composerShell(binding.composer);
  if (!shell || !shell.isConnected || shell.ownerDocument !== document || !hostOwned(shell)) return false;
  const busy = matchingSet(shell, ATTACHMENT_BUSY_SELECTOR);
  return matchingSet(shell, ATTACHMENT_ERROR_SELECTOR).size === 0
    && [...busy].every(node => node === allowedBusyRoot || allowedBusyRoot.contains(node));
}

export function resolveComposerAttachmentTarget(
  document: Document,
  binding: ComposerActivationBinding,
  mimeType: ClipboardImageMime,
): ComposerAttachmentTarget | null {
  if (!isComposerActivationCurrent(document, binding)) return null;
  const shell = composerShell(binding.composer);
  if (!shell || !shell.isConnected || shell.ownerDocument !== document || !hostOwned(shell)) return null;
  const compatibleInputs = associatedFileInputs(document, binding.composer, shell).filter(input => acceptsMime(input, mimeType));
  if (compatibleInputs.length !== 1) return null;
  return { composer: binding.composer, shell, input: compatibleInputs[0]!, mimeType };
}

function matchingSet(root: HTMLElement, selector: string): ReadonlySet<Element> {
  return new Set([...root.querySelectorAll(selector)].filter(hostOwned));
}

export function captureNativeAttachmentObservation(
  document: Document,
  binding: ComposerActivationBinding,
): NativeAttachmentObservation | null {
  if (!isComposerActivationCurrent(document, binding)) return null;
  const shell = composerShell(binding.composer);
  if (!shell || !shell.isConnected || !hostOwned(shell)) return null;
  const baselineIndicators = new Set(matchingSet(shell, ATTACHMENT_INDICATOR_SELECTOR));
  // File tiles are intentionally kept out of the generic attachment selectors:
  // they are too broad for normal classification, but must still be fenced so
  // an inherited native image cannot be mistaken for this activation's image.
  for (const tile of shell.querySelectorAll(NATIVE_IMAGE_FILE_TILE_SELECTOR)) {
    baselineIndicators.add(tile);
  }
  for (const tile of document.querySelectorAll(NATIVE_IMAGE_FILE_TILE_SELECTOR)) {
    // Fence every pre-existing native file tile in the document. ChatGPT can
    // render the preview outside the composer form, so a form-local baseline
    // would allow an inherited tile to be mistaken for this activation.
    if (hostOwned(tile)) baselineIndicators.add(tile);
  }
  const baselinePastedTextIndicators = new Set(
    [...document.querySelectorAll(NATIVE_PASTED_TEXT_CARD_EVIDENCE_SELECTOR)].filter(hostOwned),
  );
  // Fence the whole concrete text card when a selector matched one of its
  // descendants. A generic, empty composer-attachment shell is deliberately
  // absent here so the host may fill it during this clipboard transaction.
  for (const indicator of [...baselinePastedTextIndicators]) {
    const root = indicator.closest(ATTACHMENT_ROOT_SELECTOR);
    if (root && hostOwned(root)) baselinePastedTextIndicators.add(root);
  }
  return {
    binding,
    shell,
    baselineIndicators,
    baselinePastedTextIndicators,
    baselineBusy: matchingSet(shell, ATTACHMENT_BUSY_SELECTOR),
    baselineErrors: matchingSet(shell, ATTACHMENT_ERROR_SELECTOR),
  };
}

function nativeAttachmentRoots(observation: NativeAttachmentObservation): Element[] {
  const roots = new Set<Element>();
  for (const node of matchingSet(observation.shell, ATTACHMENT_INDICATOR_SELECTOR)) {
    if (observation.baselineIndicators.has(node)) continue;
    const candidateRoot = node.closest(ATTACHMENT_ROOT_SELECTOR);
    if (candidateRoot && observation.baselineIndicators.has(candidateRoot)) continue;
    roots.add(candidateRoot && observation.shell.contains(candidateRoot) ? candidateRoot : node);
  }
  return [...roots].filter(root => ![...roots].some(other => other !== root && other.contains(root)));
}

function isNativeAttachmentReady(
  observation: NativeAttachmentObservation,
  indicator: Element,
): boolean {
  if (!indicatorIsReady(indicator)) return false;
  if (hasNewMatch(observation.shell, ATTACHMENT_BUSY_SELECTOR, observation.baselineBusy)
    || hasNewMatch(observation.shell, ATTACHMENT_ERROR_SELECTOR, observation.baselineErrors)) return false;
  const roots = nativeAttachmentRoots(observation);
  return roots.length === 1 && roots[0] === indicator;
}

/** Waits for an attachment produced by the host's native paste handler. */
export async function waitForNativeComposerAttachmentReady(
  document: Document,
  observation: NativeAttachmentObservation,
  timeoutMs = ATTACHMENT_WAIT_TIMEOUT_MS,
): Promise<NativeAttachmentReadyResult> {
  const view = document.defaultView;
  if (!view || !isComposerActivationCurrent(document, observation.binding)) return { status: "STALE" };
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let previousIndicator: Element | null = null;
    const Observer = view.MutationObserver;
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;
    const finish = (result: NativeAttachmentReadyResult): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(result);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerActivationCurrent(document, observation.binding)) {
        finish({ status: "STALE" });
        return;
      }
      if (hasNewMatch(observation.shell, ATTACHMENT_ERROR_SELECTOR, observation.baselineErrors)) {
        finish({ status: "FAILED" });
        return;
      }
      const roots = nativeAttachmentRoots(observation);
      if (roots.length > 1) {
        finish({ status: "AMBIGUOUS" });
        return;
      }
      const indicator = roots[0] ?? null;
      if (indicator && previousIndicator === indicator && isNativeAttachmentReady(observation, indicator)) {
        finish({ status: "READY", indicator });
        return;
      }
      previousIndicator = indicator && isNativeAttachmentReady(observation, indicator) ? indicator : null;
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    observer?.observe(observation.shell, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "data-upload-state", "src", "style"],
    });
    timeout = view.setTimeout(() => finish({ status: "TIMEOUT" }), Math.max(1, timeoutMs));
    check();
  });
}

function createImageFile(document: Document, image: ClipboardImage): File | null {
  const FileConstructor = document.defaultView?.File ?? globalThis.File;
  if (typeof FileConstructor !== "function") return null;
  return new FileConstructor([image.blob], image.fileName, { type: image.mimeType, lastModified: 0 });
}

function createTransfer(document: Document): DataTransfer | null {
  const DataTransferConstructor = document.defaultView?.DataTransfer ?? globalThis.DataTransfer;
  if (typeof DataTransferConstructor !== "function") return null;
  try {
    return new DataTransferConstructor();
  } catch {
    return null;
  }
}

/**
 * Performs one host file-input handoff. Dispatch success is not acceptance;
 * callers must wait for a new, stable attachment indicator before sending.
 */
export function attachClipboardImages(
  document: Document,
  binding: ComposerActivationBinding,
  images: readonly ClipboardImage[],
  allowedBusyRoot?: Element,
): AttachmentAttemptResult {
  if (images.length !== 1) return { status: "UNAVAILABLE", mutationAttempted: false };
  const image = images[0]!;
  if (!isComposerAttachmentSurfaceIdle(document, binding)
    && (!allowedBusyRoot || !isComposerAttachmentSurfaceIdleExcept(document, binding, allowedBusyRoot))) {
    return { status: "UNAVAILABLE", mutationAttempted: false };
  }
  const target = resolveComposerAttachmentTarget(document, binding, image.mimeType);
  if (!target) return { status: "UNAVAILABLE", mutationAttempted: false };
  const file = createImageFile(document, image);
  const transfer = createTransfer(document);
  if (!file || !transfer) return { status: "UNAVAILABLE", mutationAttempted: false };
  try {
    transfer.items.add(file);
    if (transfer.files.length !== 1) return { status: "UNAVAILABLE", mutationAttempted: false };
  } catch {
    return { status: "UNAVAILABLE", mutationAttempted: false };
  }

  const receipt: ComposerAttachmentReceipt = {
    ...target,
    binding,
    baselineIndicators: matchingSet(target.shell, ATTACHMENT_INDICATOR_SELECTOR),
    baselineBusy: matchingSet(target.shell, ATTACHMENT_BUSY_SELECTOR),
    baselineErrors: matchingSet(target.shell, ATTACHMENT_ERROR_SELECTOR),
  };
  try {
    const EventConstructor = document.defaultView?.Event ?? globalThis.Event;
    target.input.files = transfer.files;
    target.input.dispatchEvent(new EventConstructor("input", { bubbles: true, composed: true }));
    target.input.dispatchEvent(new EventConstructor("change", { bubbles: true, composed: true }));
  } catch {
    return { status: "FAILED", mutationAttempted: true };
  }
  return isComposerAttachmentReceiptCurrent(document, receipt)
    ? { status: "ATTACHED", receipt, mutationAttempted: true }
    : { status: "STALE", mutationAttempted: true };
}

/**
 * Hands oversized plain clipboard text to ChatGPT as a small text document.
 * This path is used only after the browser rejected native paste without any
 * host-side attachment evidence; the native paste path remains authoritative
 * whenever it was accepted.
 */
export function attachClipboardTextFile(
  document: Document,
  binding: ComposerActivationBinding,
  text: string,
): TextAttachmentAttemptResult {
  if (!text || !isComposerAttachmentSurfaceIdle(document, binding)) {
    return { status: "UNAVAILABLE", mutationAttempted: false };
  }
  const target = resolveComposerTextAttachmentTarget(document, binding);
  if (!target) return { status: "UNAVAILABLE", mutationAttempted: false };
  const observation = captureNativeAttachmentObservation(document, binding);
  const FileConstructor = document.defaultView?.File ?? globalThis.File;
  if (!observation || typeof FileConstructor !== "function") {
    return { status: "UNAVAILABLE", mutationAttempted: false };
  }
  const file = new FileConstructor([text], "貼上的文字.txt", {
    type: "text/plain;charset=utf-8",
    lastModified: 0,
  });
  const transfer = createTransfer(document);
  if (!transfer) return { status: "UNAVAILABLE", mutationAttempted: false };
  try {
    transfer.items.add(file);
    if (transfer.files.length !== 1) return { status: "UNAVAILABLE", mutationAttempted: false };
  } catch {
    return { status: "UNAVAILABLE", mutationAttempted: false };
  }

  try {
    const EventConstructor = document.defaultView?.Event ?? globalThis.Event;
    target.input.files = transfer.files;
    target.input.dispatchEvent(new EventConstructor("input", { bubbles: true, composed: true }));
    target.input.dispatchEvent(new EventConstructor("change", { bubbles: true, composed: true }));
  } catch {
    return { status: "FAILED", mutationAttempted: true };
  }
  if (!isComposerActivationCurrent(document, binding)
    || !target.shell.isConnected
    || target.shell.ownerDocument !== document
    || composerShell(target.composer) !== target.shell
    || !target.input.isConnected
    || target.input.ownerDocument !== document
    || target.input.disabled
    || !associatedFileInputs(document, target.composer, target.shell).includes(target.input)) {
    return { status: "STALE", mutationAttempted: true };
  }
  return { status: "ATTACHED", observation, mutationAttempted: true };
}

export function isComposerAttachmentReceiptCurrent(
  document: Document,
  receipt: ComposerAttachmentReceipt,
): boolean {
  if (!isComposerActivationCurrent(document, receipt.binding)) return false;
  if (!receipt.shell.isConnected || receipt.shell.ownerDocument !== document || composerShell(receipt.composer) !== receipt.shell) return false;
  if (!receipt.input.isConnected || receipt.input.ownerDocument !== document || receipt.input.disabled) return false;
  const candidates = associatedFileInputs(document, receipt.composer, receipt.shell)
    .filter(input => acceptsMime(input, receipt.mimeType));
  return candidates.length === 1 && candidates[0] === receipt.input;
}

function logicalAttachmentRoots(receipt: ComposerAttachmentReceipt): Element[] {
  const roots = new Set<Element>();
  for (const node of matchingSet(receipt.shell, ATTACHMENT_INDICATOR_SELECTOR)) {
    if (receipt.baselineIndicators.has(node)) continue;
    const candidateRoot = node.closest(ATTACHMENT_ROOT_SELECTOR);
    if (candidateRoot && receipt.baselineIndicators.has(candidateRoot)) continue;
    roots.add(candidateRoot && receipt.shell.contains(candidateRoot) ? candidateRoot : node);
  }
  return [...roots].filter(root => ![...roots].some(other => other !== root && other.contains(root)));
}

function hasNewMatch(shell: HTMLElement, selector: string, baseline: ReadonlySet<Element>): boolean {
  return [...matchingSet(shell, selector)].some(node => !baseline.has(node));
}

function isRendered(element: Element): boolean {
  if (!element.isConnected || element.getAttribute("aria-hidden") === "true" || (element as HTMLElement).hidden) return false;
  if ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) return false;
  const view = element.ownerDocument.defaultView;
  if (!view) return true;
  const style = view.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden";
}

function indicatorIsReady(indicator: Element): boolean {
  if (!isRendered(indicator)) return false;
  if (indicator.matches(ATTACHMENT_BUSY_SELECTOR) || indicator.querySelector(ATTACHMENT_BUSY_SELECTOR)) return false;
  if (indicator.matches(ATTACHMENT_ERROR_SELECTOR) || indicator.querySelector(ATTACHMENT_ERROR_SELECTOR)) return false;
  const ready = indicator.matches(ATTACHMENT_READY_SELECTOR)
    ? indicator
    : indicator.querySelector(ATTACHMENT_READY_SELECTOR);
  return Boolean(ready && isRendered(ready));
}

function hasEvidence(indicator: Element, selector: string): boolean {
  return indicator.matches(selector)
    || Boolean(indicator.querySelector(selector))
    || Boolean(indicator.closest(selector));
}

function hasUploadedImageSource(root: Element): boolean {
  const images = root.matches("img")
    ? [root as HTMLImageElement]
    : [...root.querySelectorAll<HTMLImageElement>("img")];
  return images.some(image => /\/backend-api\/estuary\/content(?:[/?#]|$)/i.test(image.currentSrc || image.src || ""));
}

function rootsContainIndicator(roots: readonly Element[], indicator: Element): boolean {
  const root = roots[0];
  return roots.length === 1
    && Boolean(root && (root === indicator || root.contains(indicator) || indicator.contains(root)));
}

function positiveRoots(roots: readonly Element[], selector: string): Element[] {
  const positive = roots.filter(root => hasEvidence(root, selector));
  return positive.length > 0 ? positive : [...roots];
}

function hasNewError(receipt: ComposerAttachmentReceipt): boolean {
  return hasNewMatch(receipt.shell, ATTACHMENT_ERROR_SELECTOR, receipt.baselineErrors);
}

function hasNewNativeError(observation: NativeAttachmentObservation): boolean {
  return hasNewMatch(observation.shell, ATTACHMENT_ERROR_SELECTOR, observation.baselineErrors);
}

function hasAttachmentError(element: Element): boolean {
  return element.matches(ATTACHMENT_ERROR_SELECTOR)
    || Boolean(element.querySelector(ATTACHMENT_ERROR_SELECTOR));
}

function nativeImageFileTiles(
  document: Document,
  observation: NativeAttachmentObservation,
): Element[] {
  return [...document.querySelectorAll(NATIVE_IMAGE_FILE_TILE_SELECTOR)]
    .filter(tile => hostOwned(tile)
      && !observation.baselineIndicators.has(tile)
      // A native composer preview can be rendered in a sibling portal, but a
      // tile under a persisted chat message belongs to history rather than
      // this activation and must never satisfy the image receipt.
      && (observation.shell.contains(tile) || !tile.closest("[data-message-author-role]")))
}

function nativePastedTextCardTiles(
  document: Document,
  observation: NativeAttachmentObservation,
): Element[] {
  return [...document.querySelectorAll(NATIVE_IMAGE_FILE_TILE_SELECTOR)]
    .filter(tile => hostOwned(tile)
      && !observation.baselinePastedTextIndicators.has(tile)
      && (observation.shell.contains(tile) || !tile.closest("[data-message-author-role]"))
      && !tile.querySelector("img")
      // ChatGPT may first render a generic composer-attachment shell. Wait for
      // a document icon or text filename before classifying it; an image tile
      // must remain on the image path.
      && Boolean(tile.querySelector(NATIVE_TEXT_FILE_TILE_EVIDENCE_SELECTOR)));
}

function nativePastedTextCardCandidates(
  document: Document,
  observation: NativeAttachmentObservation,
): Element[] {
  const candidates = new Set<Element>(nativePastedTextCardTiles(document, observation));
  for (const node of document.querySelectorAll<Element>(
    "[data-testid*='pasted-text' i], [data-testid*='text-attachment' i], [data-testid*='text-file' i], [data-mime-type='text/plain' i], [data-content-type='text/plain' i], [data-file-type='text/plain' i], [aria-label*='pasted text' i], [aria-label*='貼上文字'], [aria-label*='貼上的文字'], [title*='貼上的文字']",
  )) {
    if (!hostOwned(node) || observation.baselinePastedTextIndicators.has(node) || node.querySelector("img")) continue;
    const root = node.closest(ATTACHMENT_ROOT_SELECTOR) ?? node;
    if (observation.baselinePastedTextIndicators.has(root) || root.closest("[data-message-author-role]")) continue;
    candidates.add(root);
  }
  return [...candidates].filter(candidate => ![...candidates].some(other => other !== candidate && other.contains(candidate)));
}

export function findNativeComposerPastedTextCardIndicator(
  document: Document,
  observation: NativeAttachmentObservation,
): Element | null {
  if (!isComposerActivationCurrent(document, observation.binding)) return null;
  const cards = nativePastedTextCardCandidates(document, observation);
  return cards.length === 1 ? cards[0]! : null;
}

/**
 * Resolves a current, unique pasted-text card for the captured paste
 * transaction. Unlike the stability predicate, this does not reject a host
 * card merely because its upload UI is still changing; the native Send control
 * is the authority for whether ChatGPT is ready to submit it.
 */
export function isNativeComposerPastedTextCardCurrent(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
): boolean {
  if (!isComposerActivationCurrent(document, observation.binding)
    || !indicator.isConnected
    || findNativeComposerPastedTextCardIndicator(document, observation) !== indicator
    || hasNewNativeError(observation)
    || indicator.matches(ATTACHMENT_ERROR_SELECTOR)
    || Boolean(indicator.querySelector(ATTACHMENT_ERROR_SELECTOR))) return false;
  const tile = indicator.closest(NATIVE_IMAGE_FILE_TILE_SELECTOR);
  return !tile || !hasAttachmentError(tile);
}

function nativeImageAccepted(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
): boolean {
  if (!isComposerActivationCurrent(document, observation.binding)
    || !indicator.isConnected
    || !isRendered(indicator)
    || hasNewNativeError(observation)) return false;
  const fileTile = indicator.closest(NATIVE_IMAGE_FILE_TILE_SELECTOR);
  if (fileTile && hostOwned(fileTile)) {
    if (hasAttachmentError(fileTile)
      || fileTile.matches(ATTACHMENT_BUSY_SELECTOR)
      || Boolean(fileTile.querySelector(ATTACHMENT_BUSY_SELECTOR))) return false;
    const tileImage = fileTile.querySelector<HTMLImageElement>("img");
    const tileSource = tileImage?.currentSrc || tileImage?.src || "";
    const hasNativeImageSource = tileSource.startsWith("blob:")
      || tileSource.startsWith("data:image/")
      || /\/backend-api\/estuary\/content(?:[/?#]|$)/i.test(tileSource);
    const uploadComplete = indicatorIsReady(fileTile) || hasUploadedImageSource(fileTile);
    const currentTiles = nativeImageFileTiles(document, observation);
    return currentTiles.length === 1
      && currentTiles[0] === fileTile
      && Boolean(tileImage && isRendered(tileImage) && hasNativeImageSource && uploadComplete);
  }
  // Generic acceptance markers remain scoped to the captured composer shell.
  // ChatGPT's native file tile may be rendered in a sibling portal, so the
  // host-owned tile branch above intentionally does not require shell
  // containment; every other marker still does.
  if (!observation.shell.contains(indicator)) return false;
  if (!hasEvidence(indicator, IMAGE_ACCEPTANCE_SELECTOR)) return false;
  if (hasNewMatch(observation.shell, ATTACHMENT_BUSY_SELECTOR, observation.baselineBusy)
    || indicator.matches(ATTACHMENT_BUSY_SELECTOR)
    || Boolean(indicator.querySelector(ATTACHMENT_BUSY_SELECTOR))) return false;
  const roots = positiveRoots(nativeAttachmentRoots(observation), IMAGE_ACCEPTANCE_SELECTOR);
  const root = roots[0];
  return rootsContainIndicator(roots, indicator)
    && Boolean(root && (indicatorIsReady(root) || hasUploadedImageSource(root)));
}

export function isNativeComposerImageAccepted(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
): boolean {
  return nativeImageAccepted(document, observation, indicator);
}

/**
 * Re-checks native image evidence after the host's initial paste fence. Some
 * hosts materialize a generic attachment shell first and only expose the
 * image-specific marker on a later render; callers must consume that native
 * attachment instead of replaying the clipboard through the file input.
 */
export function findNativeComposerImageIndicator(
  document: Document,
  observation: NativeAttachmentObservation,
): Element | null {
  if (!isComposerActivationCurrent(document, observation.binding)) return null;
  const tiles = nativeImageFileTiles(document, observation);
  if (tiles.length === 1) {
    const tileImage = tiles[0]!.querySelector("img");
    const tileSource = tileImage?.getAttribute("src") || "";
    const hasNativeImageSource = tileSource.startsWith("blob:")
      || tileSource.startsWith("data:image/")
      || /\/backend-api\/estuary\/content(?:[/?#]|$)/i.test(tileSource);
    if (tileImage && isRendered(tileImage) && hasNativeImageSource
      && !hasNewNativeError(observation) && !hasAttachmentError(tiles[0]!)) return tileImage;
  }
  const roots = positiveRoots(nativeAttachmentRoots(observation), IMAGE_ACCEPTANCE_SELECTOR);
  if (roots.length !== 1) return null;
  const root = roots[0];
  if (!root) return null;
  const indicator = root.matches(IMAGE_ACCEPTANCE_SELECTOR)
    ? root
    : root.querySelector(IMAGE_ACCEPTANCE_SELECTOR);
  return indicator && nativeImageAccepted(document, observation, indicator) ? indicator : null;
}

/**
 * Resolves as soon as the host exposes one positive native image tile. This
 * runs in parallel with the generic native-paste classifier so a host that
 * uses a backend preview URL cannot fall through to file-input replay while
 * the classifier is still waiting for a text/card mutation.
 */
export async function waitForNativeComposerImageIndicator(
  document: Document,
  observation: NativeAttachmentObservation,
  timeoutMs = 2_000,
  signal?: AbortSignal,
): Promise<Element | null> {
  const view = document.defaultView;
  if (!view || signal?.aborted || !isComposerActivationCurrent(document, observation.binding)) return null;
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let abortListener: (() => void) | null = null;
    const Observer = view.MutationObserver;
    const finish = (indicator: Element | null): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      if (abortListener) signal?.removeEventListener("abort", abortListener);
      resolve(indicator);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerActivationCurrent(document, observation.binding)) {
        finish(null);
        return;
      }
      const indicator = findNativeComposerImageIndicator(document, observation);
      if (indicator) {
        finish(indicator);
        return;
      }
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;
    abortListener = () => finish(null);
    signal?.addEventListener("abort", abortListener, { once: true });
    // Native file tiles may render in a sibling portal outside the captured
    // composer shell. Observe the document for this discovery-only recheck;
    // ownership and baseline fences still constrain accepted indicators.
    observer?.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "data-upload-state", "src", "style"],
    });
    timeout = view.setTimeout(() => finish(null), Math.max(1, timeoutMs));
    check();
  });
}

/**
 * Re-checks for a native pasted-text card after the host's initial paste
 * classification fence. ChatGPT can commit a large text document just after
 * the native command returns, so callers must discover that card before
 * falling back to bounded custom text insertion.
 */
export async function waitForNativeComposerPastedTextCardIndicator(
  document: Document,
  observation: NativeAttachmentObservation,
  timeoutMs = 3_000,
  signal?: AbortSignal,
): Promise<Element | null> {
  const view = document.defaultView;
  if (!view || signal?.aborted || !isComposerActivationCurrent(document, observation.binding)) return null;
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let abortListener: (() => void) | null = null;
    const Observer = view.MutationObserver;
    const finish = (indicator: Element | null): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      if (abortListener) signal?.removeEventListener("abort", abortListener);
      resolve(indicator);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerActivationCurrent(document, observation.binding)) {
        finish(null);
        return;
      }
      const indicator = findNativeComposerPastedTextCardIndicator(document, observation);
      if (indicator) {
        finish(indicator);
        return;
      }
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;
    abortListener = () => finish(null);
    signal?.addEventListener("abort", abortListener, { once: true });
    // A document card may be rendered through a sibling portal while the
    // composer shell is being reconciled. Ownership and activation fences in
    // findNativeComposerPastedTextCardIndicator remain authoritative.
    observer?.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-library-file-icon-kind", "style"],
    });
    timeout = view.setTimeout(() => finish(null), Math.max(1, timeoutMs));
    check();
  });
}

export function isComposerImageAccepted(
  document: Document,
  receipt: ComposerAttachmentReceipt,
  indicator?: Element,
): boolean {
  if (!isComposerAttachmentReceiptCurrent(document, receipt)
    || hasNewError(receipt)
    || hasNewMatch(receipt.shell, ATTACHMENT_BUSY_SELECTOR, receipt.baselineBusy)) return false;
  const roots = positiveRoots(logicalAttachmentRoots(receipt), IMAGE_ACCEPTANCE_SELECTOR);
  if (roots.length !== 1) return false;
  const candidate = indicator ?? roots[0];
  const root = roots[0];
  return Boolean(candidate
    && root
    && isRendered(candidate)
    && hasEvidence(candidate, IMAGE_ACCEPTANCE_SELECTOR)
    && rootsContainIndicator(roots, candidate)
    && (indicatorIsReady(root) || hasUploadedImageSource(root)));
}

function pastedTextCardStable(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
): boolean {
  const tile = indicator.closest(NATIVE_IMAGE_FILE_TILE_SELECTOR);
  const outsideShellTile = Boolean(tile
    && hostOwned(tile)
    && !observation.baselinePastedTextIndicators.has(tile)
    && !tile.closest("[data-message-author-role]")
    && nativePastedTextCardCandidates(document, observation).length === 1
    && nativePastedTextCardCandidates(document, observation)[0] === tile);
  if (!isComposerActivationCurrent(document, observation.binding)
    || !indicator.isConnected
    || (!observation.shell.contains(indicator) && !outsideShellTile)
    || !hasEvidence(indicator, PASTED_TEXT_CARD_SELECTOR)
    || hasNewNativeError(observation)
    || (outsideShellTile && tile !== null && hasAttachmentError(tile))) return false;
  if (!outsideShellTile) {
    const shellCards = nativePastedTextCardCandidates(document, observation)
      .filter(candidate => observation.shell.contains(candidate));
    if (shellCards.length !== 1 || !rootsContainIndicator(shellCards, indicator)) return false;
  }
  const busy = outsideShellTile
    ? tile!.matches(ATTACHMENT_BUSY_SELECTOR)
      || Boolean(tile!.querySelector(ATTACHMENT_BUSY_SELECTOR))
    : hasNewMatch(observation.shell, ATTACHMENT_BUSY_SELECTOR, observation.baselineBusy)
    || indicator.matches(ATTACHMENT_BUSY_SELECTOR)
    || Boolean(indicator.querySelector(ATTACHMENT_BUSY_SELECTOR));
  return !busy;
}

export function isNativeComposerPastedTextCardStable(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
): boolean {
  return pastedTextCardStable(document, observation, indicator);
}

function standalonePastedTextCardStable(
  document: Document,
  binding: ComposerActivationBinding,
  indicator: Element,
): boolean {
  if (!isComposerActivationCurrent(document, binding)
    || !indicator.isConnected
    || !hasEvidence(indicator, PASTED_TEXT_CARD_SELECTOR)) return false;
  const shell = composerShell(binding.composer);
  if (!shell || !shell.isConnected || !shell.contains(indicator)) return false;
  if (indicator.matches(ATTACHMENT_ERROR_SELECTOR)
    || Boolean(indicator.querySelector(ATTACHMENT_ERROR_SELECTOR))
    || indicator.matches(ATTACHMENT_BUSY_SELECTOR)
    || Boolean(indicator.querySelector(ATTACHMENT_BUSY_SELECTOR))) return false;
  const roots = matchingSet(shell, PASTED_TEXT_CARD_SELECTOR);
  const logicalRoots = new Set<Element>();
  for (const node of roots) {
    const root = node.closest(ATTACHMENT_ROOT_SELECTOR);
    logicalRoots.add(root && shell.contains(root) ? root : node);
  }
  const root = [...logicalRoots].find(candidate => candidate === indicator || candidate.contains(indicator) || indicator.contains(candidate));
  return logicalRoots.size === 1 && Boolean(root);
}

/** Waits for a positively identified image after any exposed upload-busy state clears. */
export async function waitForNativeComposerImageAccepted(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
  timeoutMs = ATTACHMENT_WAIT_TIMEOUT_MS,
): Promise<NativeAttachmentReadyResult> {
  const view = document.defaultView;
  if (!view || !isComposerActivationCurrent(document, observation.binding)) return { status: "STALE" };
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    const Observer = view.MutationObserver;
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;
    const finish = (result: NativeAttachmentReadyResult): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(result);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerActivationCurrent(document, observation.binding)) {
        finish({ status: "STALE" });
        return;
      }
      if (hasNewNativeError(observation)) {
        finish({ status: "FAILED" });
        return;
      }
      // Native file tiles can live in a sibling portal outside the composer
      // shell. Their tile itself is the positive root; do not require the
      // shell-scoped generic-root set for this host-native path.
      if (indicator.closest(NATIVE_IMAGE_FILE_TILE_SELECTOR)) {
        if (nativeImageAccepted(document, observation, indicator)) {
          finish({ status: "READY", indicator });
          return;
        }
        schedule();
        return;
      }
      const roots = positiveRoots(nativeAttachmentRoots(observation), IMAGE_ACCEPTANCE_SELECTOR);
      if (roots.length > 1) {
        finish({ status: "AMBIGUOUS" });
        return;
      }
      if (nativeImageAccepted(document, observation, indicator)) {
        finish({ status: "READY", indicator });
        return;
      }
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    observer?.observe(observation.shell, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "data-upload-state", "src", "style"],
    });
    timeout = view.setTimeout(() => finish({ status: "TIMEOUT" }), Math.max(1, timeoutMs));
    check();
  });
}

/** Waits for a pasted-text card to stop processing and remain stable twice. */
export async function waitForNativeComposerPastedTextCardReady(
  document: Document,
  observation: NativeAttachmentObservation,
  indicator: Element,
  timeoutMs = ATTACHMENT_WAIT_TIMEOUT_MS,
): Promise<NativeAttachmentReadyResult> {
  const view = document.defaultView;
  if (!view || !isComposerActivationCurrent(document, observation.binding)) return { status: "STALE" };
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let previousFingerprint: string | null = null;
    let currentIndicator = indicator;
    const Observer = view.MutationObserver;
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;
    const finish = (result: NativeAttachmentReadyResult): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(result);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerActivationCurrent(document, observation.binding)) {
        finish({ status: "STALE" });
        return;
      }
      if (hasNewNativeError(observation)) {
        finish({ status: "FAILED" });
        return;
      }
      // ChatGPT may replace the file-tile element while the document card
      // transitions from processing to its settled representation. Refresh
      // the indicator by activation-fenced discovery instead of waiting on a
      // disconnected pre-settlement node forever.
      const discoveredIndicator = findNativeComposerPastedTextCardIndicator(document, observation);
      if (discoveredIndicator) currentIndicator = discoveredIndicator;
      const cards = nativePastedTextCardCandidates(document, observation);
      if (cards.length > 1) {
        finish({ status: "AMBIGUOUS" });
        return;
      }
      const fingerprint = currentIndicator.isConnected ? currentIndicator.outerHTML : null;
      if (fingerprint && pastedTextCardStable(document, observation, currentIndicator)
        && previousFingerprint === fingerprint) {
        finish({ status: "READY", indicator: currentIndicator });
        return;
      }
      previousFingerprint = fingerprint;
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    const observedRoot: Node = currentIndicator.closest(NATIVE_IMAGE_FILE_TILE_SELECTOR)
      && !observation.shell.contains(currentIndicator)
      ? document
      : observation.shell;
    observer?.observe(observedRoot, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "data-upload-state", "style"],
    });
    timeout = view.setTimeout(() => finish({ status: "TIMEOUT" }), Math.max(1, timeoutMs));
    check();
  });
}

/** Waits for a previously observed pasted-text card on a send-only retry. */
export async function waitForNativeComposerPastedTextCardStable(
  document: Document,
  binding: ComposerActivationBinding,
  indicator: Element,
  timeoutMs = ATTACHMENT_WAIT_TIMEOUT_MS,
): Promise<NativeAttachmentReadyResult> {
  const view = document.defaultView;
  if (!view || !isComposerActivationCurrent(document, binding)) return { status: "STALE" };
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let previousFingerprint: string | null = null;
    const shell = composerShell(binding.composer);
    const Observer = view.MutationObserver;
    const observer = typeof Observer === "function" && shell ? new Observer(() => schedule()) : null;
    const finish = (result: NativeAttachmentReadyResult): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(result);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerActivationCurrent(document, binding)) {
        finish({ status: "STALE" });
        return;
      }
      const fingerprint = indicator.isConnected ? indicator.outerHTML : null;
      if (fingerprint && standalonePastedTextCardStable(document, binding, indicator)
        && previousFingerprint === fingerprint) {
        finish({ status: "READY", indicator });
        return;
      }
      previousFingerprint = fingerprint;
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    observer?.observe(shell!, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "data-upload-state", "style"],
    });
    timeout = view.setTimeout(() => finish({ status: "TIMEOUT" }), Math.max(1, timeoutMs));
    check();
  });
}

/** Waits for a custom file-input handoff to produce positive image evidence. */
export async function waitForComposerImageAccepted(
  document: Document,
  receipt: ComposerAttachmentReceipt,
  timeoutMs = ATTACHMENT_WAIT_TIMEOUT_MS,
): Promise<AttachmentReadyResult> {
  const view = document.defaultView;
  if (!view || !isComposerAttachmentReceiptCurrent(document, receipt)) return { status: "STALE" };
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    const Observer = view.MutationObserver;
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;
    const finish = (result: AttachmentReadyResult): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(result);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerAttachmentReceiptCurrent(document, receipt)) {
        finish({ status: "STALE" });
        return;
      }
      if (hasNewError(receipt)) {
        finish({ status: "FAILED" });
        return;
      }
      const roots = positiveRoots(logicalAttachmentRoots(receipt), IMAGE_ACCEPTANCE_SELECTOR);
      if (roots.length > 1) {
        finish({ status: "AMBIGUOUS" });
        return;
      }
      const indicator = roots[0] ?? null;
      if (indicator && isComposerImageAccepted(document, receipt, indicator)) {
        finish({ status: "READY", indicator });
        return;
      }
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    observer?.observe(receipt.shell, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "data-upload-state", "src", "style"],
    });
    timeout = view.setTimeout(() => finish({ status: "TIMEOUT" }), Math.max(1, timeoutMs));
    check();
  });
}

export function isComposerAttachmentReady(
  document: Document,
  receipt: ComposerAttachmentReceipt,
  indicator: Element,
): boolean {
  if (!isComposerAttachmentReceiptCurrent(document, receipt) || !indicatorIsReady(indicator)) return false;
  if (hasNewMatch(receipt.shell, ATTACHMENT_BUSY_SELECTOR, receipt.baselineBusy)
    || hasNewMatch(receipt.shell, ATTACHMENT_ERROR_SELECTOR, receipt.baselineErrors)) return false;
  const roots = logicalAttachmentRoots(receipt);
  return roots.length === 1 && roots[0] === indicator;
}

export async function waitForComposerAttachmentReady(
  document: Document,
  receipt: ComposerAttachmentReceipt,
  timeoutMs = ATTACHMENT_WAIT_TIMEOUT_MS,
): Promise<AttachmentReadyResult> {
  const view = document.defaultView;
  if (!view || !isComposerAttachmentReceiptCurrent(document, receipt)) return { status: "STALE" };

  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let previousIndicator: Element | null = null;
    const Observer = view.MutationObserver;
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;

    const finish = (result: AttachmentReadyResult): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(result);
    };

    const check = (): void => {
      frame = null;
      if (settled) return;
      if (!isComposerAttachmentReceiptCurrent(document, receipt)) {
        finish({ status: "STALE" });
        return;
      }
      if (hasNewMatch(receipt.shell, ATTACHMENT_ERROR_SELECTOR, receipt.baselineErrors)) {
        finish({ status: "FAILED" });
        return;
      }
      const roots = logicalAttachmentRoots(receipt);
      if (roots.length > 1) {
        finish({ status: "AMBIGUOUS" });
        return;
      }
      const indicator = roots[0] ?? null;
      const busy = hasNewMatch(receipt.shell, ATTACHMENT_BUSY_SELECTOR, receipt.baselineBusy);
      if (indicator && !busy && indicatorIsReady(indicator) && previousIndicator === indicator) {
        finish({ status: "READY", indicator });
        return;
      }
      previousIndicator = indicator && !busy && indicatorIsReady(indicator) ? indicator : null;
      schedule();
    };

    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };

    observer?.observe(receipt.shell, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "data-upload-state", "disabled", "src", "style"],
    });
    timeout = view.setTimeout(() => finish({ status: "TIMEOUT" }), timeoutMs);
    check();
  });
}
