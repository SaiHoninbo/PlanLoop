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
  "[data-testid*='upload-progress' i]",
  "[data-testid*='attachment' i][data-testid*='uploading' i]",
  "[class*='uploading' i]",
  "[class*='processing' i]",
].join(",");
const ATTACHMENT_ERROR_SELECTOR = [
  "[data-state='error']",
  "[data-state='failed']",
  "[data-testid*='upload-error' i]",
  "[data-testid*='attachment' i][data-testid*='error' i]",
  "[aria-label*='upload failed' i]",
  "[aria-label*='上傳失敗']",
].join(",");

export interface ComposerAttachmentTarget {
  composer: HTMLElement;
  shell: HTMLElement;
  input: HTMLInputElement;
  mimeType: ClipboardImageMime;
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

export interface NativeAttachmentObservation {
  binding: ComposerActivationBinding;
  shell: HTMLElement;
  baselineIndicators: ReadonlySet<Element>;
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
  return {
    binding,
    shell,
    baselineIndicators: matchingSet(shell, ATTACHMENT_INDICATOR_SELECTOR),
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
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "src", "style"],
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
): AttachmentAttemptResult {
  if (images.length !== 1) return { status: "UNAVAILABLE", mutationAttempted: false };
  const image = images[0]!;
  if (!isComposerAttachmentSurfaceIdle(document, binding)) return { status: "UNAVAILABLE", mutationAttempted: false };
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
      attributeFilter: ["aria-busy", "aria-hidden", "class", "data-state", "disabled", "src", "style"],
    });
    timeout = view.setTimeout(() => finish({ status: "TIMEOUT" }), timeoutMs);
    check();
  });
}
