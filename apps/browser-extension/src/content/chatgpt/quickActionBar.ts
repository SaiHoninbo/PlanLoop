import type { QuickAction, QuickActionClickMode } from "../../shared/quickActions.js";
import { QUICK_ACTION_PIN_LIMIT } from "../../shared/settingsSchema.js";
import type { ClipboardContent, ClipboardDiagnosticsSink } from "./clipboardPayload.js";
import { SELECTORS } from "./selectorContract.js";
import {
  calculateResponsiveToolbarBounds,
  calculateToolbarTranslateX,
} from "./responsiveToolbarGeometry.js";
export type { ClipboardContent } from "./clipboardPayload.js";

export const QUICK_ACTIONS_ATTRIBUTE = "data-planloop-quick-actions";
export const PIN_CONTROL_ATTRIBUTE = "data-planloop-pin-control";
export const CLIPBOARD_ACTION_ATTRIBUTE = "data-planloop-clipboard-action";
export const CLIPBOARD_ACTION_ID = "planloop-clipboard";
const SEND_DEDUPE_WINDOW_MS = 750;

export interface ComposerSelection {
  composer: HTMLElement;
  start?: number;
  end?: number;
  range?: Range;
}

export interface NativeComposerSendTarget {
  composer: HTMLElement;
  button: HTMLButtonElement;
}

export interface ComposerPasteReceipt {
  composer: HTMLElement;
}

export type ClipboardHostMutationKind =
  | "TEXT"
  | "RICH"
  | "PASTED_TEXT_CARD"
  | "IMAGE_ATTACHMENT"
  | "UNKNOWN_HOST_CARD"
  | "UNKNOWN_ATTACHMENT";

/**
 * The host can materialize a pasted-text card after React has committed its
 * first render.  Keep the native probe bounded, but give that first commit
 * enough time to arrive before falling back to a second paste route.
 */
export const NATIVE_PASTE_COMMIT_FENCE_MS = 750;
export const HOST_PASTE_COMMIT_FENCE_MS = 750;

export interface ClipboardHostMutation {
  kind: ClipboardHostMutationKind;
  /** Host indicator observed for attachment/card mutations, when available. */
  indicator?: Element;
}

interface ClipboardHostMutationBaseline {
  composer: HTMLElement;
  value?: string;
  textContent: string;
  html?: string;
  indicators: ReadonlySet<Element>;
}

export interface ClipboardNativePasteAttempt {
  commandAccepted: boolean;
  /** Whether the host accepted the invocation, independent of commit timing. */
  acceptance: ClipboardPasteAcceptance;
  acceptanceReceipt?: NativePasteAcceptanceReceipt;
  hostCommitReceipt?: HostCommitReceipt;
  mutation: ClipboardHostMutation | null;
}

export type ClipboardPasteAcceptance = "ACCEPTED" | "UNCERTAIN" | "REJECTED";

export interface NativePasteAcceptanceReceipt {
  binding: ComposerActivationBinding;
  observedAt: number;
  evidence: "event" | "mutation";
}

export interface HostCommitReceipt {
  binding: ComposerActivationBinding;
  observedAt: number;
  mutation: ClipboardHostMutation;
}

export function isNativeClipboardPasteAvailable(document: Document): boolean {
  return typeof (document as Document & {
    execCommand?: (command: string, showUi?: boolean, value?: string) => boolean;
  }).execCommand === "function";
}

export interface StableDocumentRouteResult<T> {
  routeIdentity: string;
  value: T;
}

export interface ComposerActivationBinding {
  routeIdentity: string;
  composer: HTMLElement;
  /** Explicit selection/toolbar bindings may coexist with unrelated editors. */
  allowMultipleCandidates?: boolean;
}

/**
 * The composer attached to the bottom PlanLoop toolbar is an explicit
 * ownership token.  It is intentionally just an object reference (rather
 * than a selector) so a later DOM re-render cannot redirect a mutation to an
 * unrelated historical editor.
 */
export type ExpectedComposer = HTMLElement;

export interface ClipboardActivation {
  eventTrusted: boolean;
  userActivationActive: boolean;
}

export type ComposerCommandFailureReason =
  | "COMPOSER_NOT_FOUND"
  | "COMPOSER_REPLACED"
  | "COMPOSER_UNAVAILABLE"
  | "COMPOSER_UNSUPPORTED"
  | "INSERT_REJECTED"
  | "INSERT_FAILED"
  | "PARTIAL_INSERT_ABORTED"
  | "HOST_COMMIT_NOT_PERSISTED";

export type QuickActionFillResult =
  | { status: "FILLED" }
  | { status: "BLOCKED"; reason: ComposerCommandFailureReason };

export type ComposerPasteResult =
  | { status: "PASTED"; receipt: ComposerPasteReceipt }
  | { status: "BLOCKED"; reason: ComposerCommandFailureReason };

export type QuickActionCommandResult =
  | { status: "FILLED" }
  | { status: "SENT" }
  | {
      status: "PARTIAL";
      reason: "RICH_PASTE_PARTIAL";
    }
  | {
      status: "BLOCKED";
      reason:
        | "SELECTOR_UNHEALTHY"
        | ComposerCommandFailureReason
        | "STREAMING"
        | "SEND_UNAVAILABLE"
        | "CLIPBOARD_UNAVAILABLE"
        | "CLIPBOARD_EMPTY"
        | "CLIPBOARD_UNSUPPORTED"
        | "CLIPBOARD_UNSUPPORTED_FILE"
        | "CLIPBOARD_LARGE_TEXT"
        | "ATTACHMENT_UNAVAILABLE"
        | "ATTACHMENT_NOT_READY"
        | "CLIPBOARD_PERMISSION_RETRY"
        | "CLIPBOARD_PERMISSION_DENIED"
        | "USER_GESTURE_REQUIRED";
    };

export type QuickActionCommandOutcome = QuickActionCommandResult | Promise<QuickActionCommandResult>;

function documentRouteIdentity(document: Document): string {
  const location = document.defaultView?.location;
  return location ? `${location.pathname}${location.search}${location.hash}` : "";
}

export function isSameDocumentRoute(document: Document, routeIdentity: string): boolean {
  return documentRouteIdentity(document) === routeIdentity;
}

/**
 * Binds an asynchronous operation to the route where the user activated it.
 * A clipboard read that completes after a conversation switch is discarded
 * before any composer mutation can occur.
 */
export async function onStableDocumentRoute<T>(
  document: Document,
  operation: () => Promise<T>,
): Promise<StableDocumentRouteResult<T> | null> {
  const routeIdentity = documentRouteIdentity(document);
  const value = await operation();
  return isSameDocumentRoute(document, routeIdentity) ? { routeIdentity, value } : null;
}

function deliverCommandFeedback(
  outcome: QuickActionCommandOutcome,
  feedback?: (result: QuickActionCommandResult) => void,
): void {
  if (!feedback) return;
  if (typeof outcome === "object" && outcome !== null && "then" in outcome && typeof outcome.then === "function") {
    void Promise.resolve(outcome).then(feedback).catch(() => feedback({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" }));
    return;
  }
  feedback(outcome as QuickActionCommandResult);
}

export interface QuickActionUiHandle {
  dispose(): void;
  isMountedTo(mount: ComposerMount | null): boolean;
}

export interface QuickActionPriorityUiState {
  pinnedIds: readonly string[];
  usage: Readonly<Record<string, number>>;
  orderedActionIds: readonly string[];
}

export interface QuickActionUiCallbacks {
  onCommand(
    action: QuickAction,
    mode: QuickActionClickMode,
    selection: ComposerSelection | null,
    expectedComposer?: ExpectedComposer,
  ): QuickActionCommandOutcome;
  onClipboardCommand?(
    mode: QuickActionClickMode,
    selection: ComposerSelection | null,
    activation: ClipboardActivation,
    expectedComposer?: ExpectedComposer,
  ): QuickActionCommandOutcome;
  onCommandFeedback?(result: QuickActionCommandResult): void;
  onToolbarCollapseChange(collapsed: boolean): void;
  getQuickActionPriorityState?(): QuickActionPriorityUiState;
  onQuickActionPinToggle?(actionId: string): Promise<boolean>;
  onQuickActionCommandResult?(actionId: string, result: QuickActionCommandResult): void;
  onComposerMountChange?(): void;
  canPin(message: HTMLElement): boolean;
  isPinned(message: HTMLElement): boolean;
  onTogglePin(message: HTMLElement): void;
}

const compositionState = new WeakMap<Document, boolean>();

export function isCompositionActive(document: Document): boolean {
  return compositionState.get(document) === true;
}

function trackComposition(document: Document): () => void {
  const onCompositionStart = (): void => { compositionState.set(document, true); };
  const onCompositionEnd = (): void => { compositionState.set(document, false); };
  document.addEventListener("compositionstart", onCompositionStart, true);
  document.addEventListener("compositionend", onCompositionEnd, true);
  compositionState.set(document, false);
  return () => {
    document.removeEventListener("compositionstart", onCompositionStart, true);
    document.removeEventListener("compositionend", onCompositionEnd, true);
    compositionState.delete(document);
  };
}

interface ToolbarCallbacks {
  getAction(actionId: string): QuickAction | undefined;
  onBeforeInteraction(): void;
  consumeSelection(): ComposerSelection | null;
  onCommand(action: QuickAction, mode: QuickActionClickMode, selection: ComposerSelection | null, expectedComposer?: ExpectedComposer): QuickActionCommandOutcome;
  onClipboardCommand?(mode: QuickActionClickMode, selection: ComposerSelection | null, activation: ClipboardActivation, expectedComposer?: ExpectedComposer): QuickActionCommandOutcome;
  onCommandFeedback?(result: QuickActionCommandResult): void;
  getQuickActionPriorityState?(): QuickActionPriorityUiState;
  onQuickActionPinToggle?(actionId: string): Promise<boolean>;
  onQuickActionCommandResult?(actionId: string, result: QuickActionCommandResult): void;
  onCollapseChange(collapsed: boolean): void;
}

function enabledActions(actions: readonly QuickAction[]): QuickAction[] {
  return actions.filter(action => action.enabled && action.label.trim() && action.prompt.trim());
}

function isUsableComposer(composer: HTMLElement): boolean {
  if ("disabled" in composer && Boolean((composer as HTMLInputElement).disabled)) return false;
  const view = composer.ownerDocument.defaultView;
  if (!view) return true;
  for (let current: HTMLElement | null = composer; current; current = current.parentElement) {
    if (current.getAttribute("aria-hidden") === "true") return false;
    const style = view.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

interface VisibleComposerCandidate {
  composer: HTMLElement;
  rect: DOMRect;
}

export interface ComposerMount {
  composer: HTMLElement;
  anchor: HTMLElement;
}

function visibleComposerCandidates(document: Document): VisibleComposerCandidate[] {
  return [...document.querySelectorAll<HTMLElement>(SELECTORS.composer)]
    .filter(composer => composer.isConnected)
    .filter(composer => !composer.closest("[data-message-author-role]"))
    .filter(isUsableComposer)
    .map(composer => ({ composer, rect: composer.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 0 && rect.height > 0);
}

function activeComposer(document: Document): HTMLElement | null {
  const candidates = visibleComposerCandidates(document);
  // Unscoped editing and send operations must not guess when the page exposes
  // multiple usable editors. Toolbar placement has a separate active-mount
  // resolver, while commands stay fail closed unless explicitly bound.
  return candidates.length === 1 ? candidates[0]?.composer ?? null : null;
}

export function activeComposerMount(document: Document): ComposerMount | null {
  const candidates = visibleComposerCandidates(document);
  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    const composer = candidates[0]!.composer;
    return { composer, anchor: composer.closest("form") ?? composer };
  }
  const focusedElement = document.activeElement;
  const focused = candidates.filter(({ composer }) =>
    composer === focusedElement
      || (focusedElement instanceof Node && composer.contains(focusedElement)),
  );
  let selected: HTMLElement | null = focused.length === 1 ? focused[0]!.composer : null;
  if (focused.length > 1) return null;

  if (!selected) {
    // ChatGPT can briefly keep more than one visible editor during a composer
    // transition. The new-message composer is the lowest editor in the viewport;
    // retain the fail-closed behavior when geometry cannot distinguish a tie.
    const lowestBottom = Math.max(...candidates.map(candidate => candidate.rect.bottom));
    const bottommost = candidates.filter(candidate => Math.abs(candidate.rect.bottom - lowestBottom) < 1);
    if (bottommost.length !== 1) return null;
    selected = bottommost[0]!.composer;
  }
  const composer = selected;
  return { composer, anchor: composer.closest("form") ?? composer };
}

function containsComposerBoundary(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches(SELECTORS.composer) || Boolean(node.querySelector(SELECTORS.composer));
}

function authoritativeClipboardComposer(document: Document): HTMLElement | null {
  const candidates = [...document.querySelectorAll<HTMLElement>(SELECTORS.composer)]
    .filter(composer => !composer.closest("[data-message-author-role]"))
    .filter(isUsableComposer);
  return candidates.length === 1 ? candidates[0] ?? null : null;
}

function composerForFocusedPlanLoopToolbar(document: Document): HTMLElement | null {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof Element)) return null;
  const toolbar = activeElement.closest<HTMLElement>(
    "[data-planloop-quick-actions='true'][data-planloop-quick-action-location='composer']",
  );
  const anchor = toolbar?.nextElementSibling;
  if (!toolbar || !anchor) return null;
  const candidates = [
    ...(anchor.matches(SELECTORS.composer) ? [anchor as HTMLElement] : []),
    ...anchor.querySelectorAll<HTMLElement>(SELECTORS.composer),
  ].filter(isUsableComposer);
  return candidates.length === 1 ? candidates[0] ?? null : null;
}

function focusedPlanLoopComposerToolbarMatches(document: Document, composer: HTMLElement): boolean {
  return composerForFocusedPlanLoopToolbar(document) === composer;
}

function isSoleUsableComposerInBoundary(composer: HTMLElement): boolean {
  const boundary = composer.closest("form, [data-testid*='composer' i], [role='group'], [class*='composer' i]")
    ?? composer.parentElement;
  if (!boundary) return false;
  const candidates = [...boundary.querySelectorAll<HTMLElement>(SELECTORS.composer)].filter(isUsableComposer);
  return candidates.length === 1 && candidates[0] === composer;
}

/**
 * Captures the exact unique composer before an asynchronous clipboard read.
 * The transaction must never redirect to a replacement composer, even when
 * the route string remains unchanged.
 */
export function captureComposerActivationBinding(
  document: Document,
  selection?: ComposerSelection | null,
  expectedComposer?: ExpectedComposer,
): ComposerActivationBinding | null {
  if (expectedComposer) {
    if (!expectedComposer.isConnected
      || expectedComposer.ownerDocument !== document
      || !isUsableComposer(expectedComposer)
      || expectedComposer.closest("[data-message-author-role]")) return null;
    // A selection captured in a historical editor is foreign to the toolbar
    // transaction.  The caller may still proceed at the bottom composer, but
    // the foreign range must never be reused.
    return { routeIdentity: documentRouteIdentity(document), composer: expectedComposer, allowMultipleCandidates: true };
  }
  const selectedComposer = selection?.composer;
  const selectedComposerIsAuthoritative = selectedComposer
    && selectedComposer.isConnected
    && selectedComposer.ownerDocument === document
    && isUsableComposer(selectedComposer)
    && !selectedComposer.closest("[data-message-author-role]");
  const toolbarComposer = composerForFocusedPlanLoopToolbar(document);
  const composer = selectedComposerIsAuthoritative
    ? selectedComposer
    : toolbarComposer ?? authoritativeClipboardComposer(document);
  if (!composer || (selection && selection.composer !== composer)) return null;
  return {
    routeIdentity: documentRouteIdentity(document),
    composer,
    ...((selectedComposerIsAuthoritative || toolbarComposer === composer)
      ? { allowMultipleCandidates: true }
      : {}),
  };
}

export function composerBindingFailureReason(
  document: Document,
  selection?: ComposerSelection | null,
  expectedComposer?: ExpectedComposer,
): ComposerCommandFailureReason {
  if (expectedComposer) {
    if (!expectedComposer.isConnected || expectedComposer.ownerDocument !== document) {
      return "COMPOSER_REPLACED";
    }
    if (!isUsableComposer(expectedComposer) || expectedComposer.closest("[data-message-author-role]")) {
      return "COMPOSER_UNAVAILABLE";
    }
    const visibleCandidates = visibleComposerCandidates(document);
    if (visibleCandidates.length > 0
      && !visibleCandidates.some(candidate => candidate.composer === expectedComposer)) {
      return "COMPOSER_REPLACED";
    }
    return "COMPOSER_UNAVAILABLE";
  }

  const selectedComposer = selection?.composer;
  if (selectedComposer) {
    if (!selectedComposer.isConnected || selectedComposer.ownerDocument !== document) {
      return "COMPOSER_REPLACED";
    }
    if (!isUsableComposer(selectedComposer) || selectedComposer.closest("[data-message-author-role]")) {
      return "COMPOSER_UNAVAILABLE";
    }
    const currentComposer = composerForFocusedPlanLoopToolbar(document) ?? authoritativeClipboardComposer(document);
    return currentComposer && currentComposer !== selectedComposer
      ? "COMPOSER_REPLACED"
      : "COMPOSER_UNAVAILABLE";
  }

  if (composerForFocusedPlanLoopToolbar(document)) return "COMPOSER_UNAVAILABLE";
  const candidates = [...document.querySelectorAll<HTMLElement>(SELECTORS.composer)]
    .filter(composer => !composer.closest("[data-message-author-role]"));
  if (candidates.length === 0) return "COMPOSER_NOT_FOUND";
  const usable = candidates.filter(isUsableComposer);
  if (usable.length === 0) return "COMPOSER_UNAVAILABLE";
  return "COMPOSER_UNAVAILABLE";
}

function composerNodeFailureReason(document: Document, composer: HTMLElement): ComposerCommandFailureReason | null {
  if (!composer.isConnected || composer.ownerDocument !== document) return "COMPOSER_REPLACED";
  if (!isUsableComposer(composer) || composer.closest("[data-message-author-role]")) {
    return "COMPOSER_UNAVAILABLE";
  }
  return null;
}

export function composerActivationFailureReason(
  document: Document,
  binding: ComposerActivationBinding,
): ComposerCommandFailureReason {
  if (!isSameDocumentRoute(document, binding.routeIdentity)) return "COMPOSER_REPLACED";
  return composerBindingFailureReason(document, null, binding.composer);
}

export function isComposerActivationCurrent(document: Document, binding: ComposerActivationBinding): boolean {
  if (!binding.composer.isConnected
    || binding.composer.ownerDocument !== document
    || !isUsableComposer(binding.composer)
    || binding.composer.closest("[data-message-author-role]")
    || !isSameDocumentRoute(document, binding.routeIdentity)) return false;
  if (binding.allowMultipleCandidates) return true;
  const authoritative = authoritativeClipboardComposer(document);
  if (authoritative) return authoritative === binding.composer;
  return focusedPlanLoopComposerToolbarMatches(document, binding.composer)
    && isSoleUsableComposerInBoundary(binding.composer);
}

function isTextComposer(composer: HTMLElement): composer is HTMLTextAreaElement | HTMLInputElement {
  return composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement;
}

const HOST_ATTACHMENT_INDICATOR_SELECTOR = [
  "[data-attachment-id]",
  "[data-file-id]",
  "[data-testid*='attachment' i]",
  "[data-testid*='file-preview' i]",
  "[data-testid*='upload-preview' i]",
  "[data-testid*='pasted-text' i]",
  "[data-testid*='text-attachment' i]",
  "[role='group'][class*='group/file-tile']",
  "[class*='group/composer-attachment']",
  "img[src^='blob:']",
  "button[aria-label*='remove attachment' i]",
  "button[aria-label*='remove file' i]",
  "button[aria-label*='移除附件']",
  "button[aria-label*='移除檔案']",
].join(",");

// A generic attachment-like shell is not sufficient evidence of an image.
// These selectors are intentionally content-specific so text cards do not
// enter the image upload readiness path.
const HOST_IMAGE_EVIDENCE_SELECTOR = [
  "img[src^='blob:']",
  "img[src*='/backend-api/estuary/content' i]",
  "img[data-testid*='image' i]",
  "[data-mime-type^='image/' i]",
  "[data-content-type^='image/' i]",
  "[data-file-type^='image/' i]",
  "[data-type^='image/' i]",
  "[data-testid*='image-attachment' i]",
].join(",");
const HOST_TEXT_CARD_EVIDENCE_SELECTOR = [
  "[data-testid*='pasted-text' i]",
  "[data-testid*='text-attachment' i]",
  "[data-testid*='text-file' i]",
  "[data-mime-type='text/plain' i]",
  "[data-content-type='text/plain' i]",
  "[data-file-type='text/plain' i]",
  "[aria-label*='pasted text' i]",
  "[aria-label*='貼上文字']",
  "[data-library-file-icon-kind='text']",
  "button[name='expand-file-tile']",
  "button[aria-label='顯示於文字欄位']",
  "[class*='group/composer-attachment'] svg[class*='text-file-document']",
  "[class*='group/composer-attachment'] button[aria-label$='.txt' i]",
  "[class*='group/composer-attachment'] button[aria-label$='.md' i]",
  "[class*='group/composer-attachment'] button[aria-label$='.markdown' i]",
].join(",");

function hostAttachmentIndicators(document: Document): ReadonlySet<Element> {
  return new Set([...document.querySelectorAll<Element>(HOST_ATTACHMENT_INDICATOR_SELECTOR)]
    .filter(element => !element.closest("[data-planloop-owned], [data-planloop-quick-actions='true']")));
}

function hostAttachmentRoot(element: Element): Element {
  return element.closest(
    "[data-attachment-id], [data-file-id], [data-testid*='attachment' i], [data-testid*='file-preview' i], [data-testid*='upload-preview' i], [data-testid*='pasted-text' i], [data-testid*='text-attachment' i], [role='group'][class*='group/file-tile']",
  ) ?? element;
}

function composerOwnsHostIndicator(composer: HTMLElement, indicator: Element): boolean {
  if (composer.contains(indicator)) return true;
  const boundary = composer.closest("form, [data-testid*='composer' i], [role='group'], [class*='composer' i]");
  return boundary?.contains(indicator) === true;
}

function hasHostEvidence(element: Element, selector: string): boolean {
  return element.matches(selector)
    || Boolean(element.querySelector(selector))
    || Boolean(element.closest(selector));
}

function classifyHostIndicator(element: Element): ClipboardHostMutationKind {
  if (hasHostEvidence(element, HOST_IMAGE_EVIDENCE_SELECTOR)) return "IMAGE_ATTACHMENT";
  if (hasHostEvidence(element, HOST_TEXT_CARD_EVIDENCE_SELECTOR)) return "PASTED_TEXT_CARD";
  if (hasHostEvidence(element, "[data-file-id], [data-file-type], [data-testid*='file-preview' i], [data-testid*='upload-preview' i], button[aria-label*='remove file' i], button[aria-label*='移除檔案']")) {
    return "UNKNOWN_ATTACHMENT";
  }
  // A generic host shell is not evidence of either a file or an image. Keep
  // this distinct from true unknown attachment semantics so callers can wait
  // for positive text/image evidence without raising an image warning.
  return "UNKNOWN_HOST_CARD";
}

export function captureClipboardHostMutationBaseline(
  document: Document,
  composer: HTMLElement,
): ClipboardHostMutationBaseline {
  return {
    composer,
    ...(isTextComposer(composer) ? { value: composer.value } : {}),
    textContent: composer.textContent ?? "",
    ...(composer.isContentEditable ? { html: composer.innerHTML } : {}),
    indicators: hostAttachmentIndicators(document),
  };
}

function detectClipboardHostMutation(
  document: Document,
  binding: ComposerActivationBinding,
  baseline: ClipboardHostMutationBaseline,
  allowUnknownAttachment = false,
): ClipboardHostMutation | null {
  if (!isComposerActivationCurrent(document, binding)) return null;
  const composer = baseline.composer;
  const currentIndicators = hostAttachmentIndicators(document);
  const newIndicators = [...currentIndicators]
    .filter(element => !baseline.indicators.has(element))
    .filter(element => composerOwnsHostIndicator(composer, element));
  if (newIndicators.length > 0) {
    // Classify every newly-owned indicator before selecting a mutation.  A
    // generic host shell can be inserted before the actual image/text card;
    // choosing the first DOM match would therefore mask stronger evidence.
    // Positive image/text evidence always wins, followed by a generic host
    // card and finally true unknown attachment semantics.
    const priority: Record<ClipboardHostMutationKind, number> = {
      IMAGE_ATTACHMENT: 4,
      PASTED_TEXT_CARD: 3,
      TEXT: 3,
      UNKNOWN_HOST_CARD: 2,
      UNKNOWN_ATTACHMENT: 1,
      RICH: 3,
    };
    const classified = newIndicators.map(element => {
      const indicator = hostAttachmentRoot(element);
      return { indicator, kind: classifyHostIndicator(indicator) };
    });
    const selected = classified
      .filter(({ kind }) => allowUnknownAttachment || kind !== "UNKNOWN_ATTACHMENT")
      .sort((left, right) => priority[right.kind] - priority[left.kind])[0];
    if (!selected) return null;
    return selected;
  }
  if (isTextComposer(composer)) {
    return composer.value !== baseline.value ? { kind: "TEXT" } : null;
  }
  if (composer.isContentEditable) {
    if (composer.innerHTML !== baseline.html) return { kind: "RICH" };
    if ((composer.textContent ?? "") !== baseline.textContent) return { kind: "TEXT" };
  }
  return null;
}

function recordClipboardDiagnostic(
  sink: ClipboardDiagnosticsSink | undefined,
  phase: "native_probe" | "host_paste_event" | "host_mutation",
  details: Record<string, unknown> = {},
): void {
  try {
    sink?.record({ phase, at: Date.now(), ...details } as Parameters<ClipboardDiagnosticsSink["record"]>[0]);
  } catch {
    // Diagnostics are best effort and never alter the paste transaction.
  }
}

function restoreComposerSelectionForPaste(
  document: Document,
  binding: ComposerActivationBinding,
  selection: ComposerSelection | null,
): boolean {
  if (!isComposerActivationCurrent(document, binding)) return false;
  const composer = binding.composer;
  composer.focus();
  if (isTextComposer(composer)) {
    const valueLength = composer.value.length;
    const start = Math.max(0, Math.min(valueLength, selection?.composer === composer ? selection.start ?? valueLength : valueLength));
    const end = Math.max(start, Math.min(valueLength, selection?.composer === composer ? selection.end ?? start : start));
    composer.setSelectionRange(start, end);
    return true;
  }
  if (!composer.isContentEditable) return false;
  const currentSelection = document.getSelection();
  if (!currentSelection) return false;
  currentSelection.removeAllRanges();
  if (selection?.composer === composer && selection.range && composer.contains(selection.range.commonAncestorContainer)) {
    currentSelection.addRange(selection.range.cloneRange());
    return true;
  }
  const range = document.createRange();
  range.selectNodeContents(composer);
  range.collapse(false);
  currentSelection.addRange(range);
  return true;
}

function observeClipboardHostMutation(
  document: Document,
  binding: ComposerActivationBinding,
  baseline: ClipboardHostMutationBaseline,
  timeoutMs: number,
): Promise<ClipboardHostMutation | null> {
  const view = document.defaultView;
  if (!view) return Promise.resolve(null);
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    const Observer = view.MutationObserver;
    const deadline = Date.now() + Math.max(1, timeoutMs);
    let observer: MutationObserver | null = null;
    const finish = (mutation: ClipboardHostMutation | null): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(mutation);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      const mutation = detectClipboardHostMutation(document, binding, baseline);
      if (mutation) {
        finish(mutation);
        return;
      }
      if (Date.now() >= deadline) finish(null);
      else schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    if (typeof Observer === "function") observer = new Observer(check);
    observer?.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    timeout = view.setTimeout(
      () => finish(detectClipboardHostMutation(document, binding, baseline, true)),
      Math.max(1, timeoutMs),
    );
    check();
  });
}

export const NATIVE_PASTE_CLASSIFICATION_TIMEOUT_MS = 2_000;

interface NativeClipboardPasteObservation {
  acceptance: ClipboardPasteAcceptance;
  acceptanceReceipt?: NativePasteAcceptanceReceipt;
  hostCommitReceipt?: HostCommitReceipt;
  mutation: ClipboardHostMutation | null;
}

/**
 * Observes the host acceptance and eventual commit of one native paste
 * invocation.  A successful command with no evidence is intentionally kept
 * UNCERTAIN until the bounded classification deadline; it is never treated
 * as a rejection that would permit a second clipboard read/paste.
 */
function observeNativeClipboardPaste(
  document: Document,
  binding: ComposerActivationBinding,
  baseline: ClipboardHostMutationBaseline,
  timeoutMs: number,
  commandAccepted: () => boolean | undefined,
  onMutationObserved?: (mutation: ClipboardHostMutation, observedAt: number) => void,
  lateCommitTimeoutMs?: number,
): Promise<NativeClipboardPasteObservation> {
  const view = document.defaultView;
  if (!view) return Promise.resolve({ acceptance: "REJECTED", mutation: null });
  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let eventReceipt = false;
    let candidate: ClipboardHostMutation | null = null;
    const Observer = view.MutationObserver;
    const startedAt = Date.now();
    const classificationDeadline = startedAt + Math.max(1, timeoutMs, NATIVE_PASTE_CLASSIFICATION_TIMEOUT_MS);
    const lateCommitDeadline = lateCommitTimeoutMs === undefined
      ? classificationDeadline
      : startedAt + Math.max(1, lateCommitTimeoutMs);
    let deadline = lateCommitTimeoutMs === undefined
      ? classificationDeadline
      : Math.min(classificationDeadline, lateCommitDeadline);
    let lateCommitWaitStarted = false;
    let observer: MutationObserver | null = null;

    const isPasteEvent = (event: Event): boolean => {
      const target = event.target;
      if (!(target instanceof Node)) return false;
      if (!binding.composer.contains(target)) return false;
      if (event.type === "paste") return true;
      const inputType = "inputType" in event ? (event as InputEvent).inputType : "";
      return inputType === "insertFromPaste";
    };
    const onPasteEvidence = (event: Event): void => {
      if (isPasteEvent(event)) eventReceipt = true;
    };
    binding.composer.addEventListener("paste", onPasteEvidence, true);
    binding.composer.addEventListener("beforeinput", onPasteEvidence, true);
    binding.composer.addEventListener("input", onPasteEvidence, true);

    const finish = (result: NativeClipboardPasteObservation): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      binding.composer.removeEventListener("paste", onPasteEvidence, true);
      binding.composer.removeEventListener("beforeinput", onPasteEvidence, true);
      binding.composer.removeEventListener("input", onPasteEvidence, true);
      resolve(result);
    };
    const check = (): void => {
      frame = null;
      if (settled) return;
      const mutation = detectClipboardHostMutation(document, binding, baseline, true);
      if (mutation) {
        if (mutation.kind !== "UNKNOWN_HOST_CARD" && mutation.kind !== "UNKNOWN_ATTACHMENT") {
          const observedAt = Date.now();
          finish({
            acceptance: "ACCEPTED",
            acceptanceReceipt: { binding, observedAt, evidence: "mutation" },
            hostCommitReceipt: { binding, observedAt, mutation },
            mutation,
          });
          return;
        }
        if (!candidate) {
          candidate = mutation;
          try { onMutationObserved?.(mutation, Date.now()); } catch { /* diagnostics are best effort */ }
        }
      }
      const commandState = commandAccepted();
      // An explicitly rejected command with no positive evidence can proceed
      // to the compatibility reader immediately. Do not charge the fallback
      // path the native classification budget.
      if (commandState === false && !eventReceipt && !candidate) {
        finish({ acceptance: "REJECTED", mutation: null });
        return;
      }
      if (Date.now() >= deadline) {
        // A generic host shell or paste-event receipt proves that ChatGPT may
        // still be committing this gesture even if its attachment tile has
        // not rendered yet. Keep the same observer alive through the click's
        // shared send deadline, but do not treat execCommand's boolean as host
        // evidence: it can return true without accepting a paste.
        if ((candidate || eventReceipt)
          && lateCommitTimeoutMs !== undefined
          && !lateCommitWaitStarted
          && Date.now() < lateCommitDeadline) {
          lateCommitWaitStarted = true;
          deadline = lateCommitDeadline;
          if (timeout !== null) view.clearTimeout(timeout);
          timeout = view.setTimeout(check, Math.max(1, deadline - Date.now()));
          schedule();
          return;
        }
        const observedAt = Date.now();
        if (candidate) {
          const hostCommitReceipt = candidate.kind === "TEXT"
            || candidate.kind === "RICH"
            || candidate.kind === "PASTED_TEXT_CARD"
            || candidate.kind === "IMAGE_ATTACHMENT"
            ? { binding, observedAt, mutation: candidate }
            : undefined;
          finish({
            acceptance: "ACCEPTED",
            acceptanceReceipt: { binding, observedAt, evidence: "mutation" },
            ...(hostCommitReceipt ? { hostCommitReceipt } : {}),
            mutation: candidate,
          });
        } else if (eventReceipt) {
          finish({ acceptance: "ACCEPTED", acceptanceReceipt: { binding, observedAt, evidence: "event" }, mutation: null });
        } else finish({ acceptance: commandState === true ? "UNCERTAIN" : "REJECTED", mutation: null });
        return;
      }
      schedule();
    };
    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };
    if (typeof Observer === "function") observer = new Observer(check);
    observer?.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    timeout = view.setTimeout(check, Math.max(1, deadline - Date.now()));
    check();
  });
}

/**
 * Attempts the browser's trusted paste command synchronously in the click
 * stack. The boolean returned by execCommand is not trusted; only an observed
 * mutation in the captured composer/host is accepted.
 */
export function attemptNativeClipboardPaste(
  document: Document,
  binding: ComposerActivationBinding,
  selection: ComposerSelection | null,
  diagnostics?: ClipboardDiagnosticsSink,
  timeoutMs = NATIVE_PASTE_COMMIT_FENCE_MS,
  lateCommitTimeoutMs?: number,
): Promise<ClipboardNativePasteAttempt> {
  const startedAt = Date.now();
  const execCommand = (document as Document & {
    execCommand?: (command: string, showUi?: boolean, value?: string) => boolean;
  }).execCommand;
  if (typeof execCommand !== "function") {
    recordClipboardDiagnostic(diagnostics, "native_probe", { durationMs: Date.now() - startedAt, resultCode: "UNAVAILABLE" });
    return Promise.resolve({ commandAccepted: false, acceptance: "REJECTED", mutation: null });
  }
  const baseline = captureClipboardHostMutationBaseline(document, binding.composer);
  if (!restoreComposerSelectionForPaste(document, binding, selection)) {
    recordClipboardDiagnostic(diagnostics, "native_probe", { durationMs: Date.now() - startedAt, resultCode: "NOT_READY" });
    return Promise.resolve({ commandAccepted: false, acceptance: "REJECTED", mutation: null });
  }
  let commandAccepted = false;
  let invocationComplete = false;
  const observe = observeNativeClipboardPaste(
    document,
    binding,
    baseline,
    timeoutMs,
    () => invocationComplete ? commandAccepted : undefined,
    (mutation, observedAt) => {
      if (mutation.kind === "UNKNOWN_HOST_CARD") {
        recordClipboardDiagnostic(diagnostics, "host_mutation", {
          at: observedAt,
          resultCode: "GENERIC_SHELL_APPEARED",
          durationMs: Math.max(0, observedAt - startedAt),
        });
      } else if (mutation.kind === "UNKNOWN_ATTACHMENT") {
        recordClipboardDiagnostic(diagnostics, "host_mutation", {
          at: observedAt,
          resultCode: "UNKNOWN_ATTACHMENT_APPEARED",
          durationMs: Math.max(0, observedAt - startedAt),
        });
      }
    },
    lateCommitTimeoutMs,
  );
  try {
    commandAccepted = execCommand.call(document, "paste", false);
  } catch {
    commandAccepted = false;
  }
  invocationComplete = true;
  recordClipboardDiagnostic(diagnostics, "native_probe", {
    durationMs: Date.now() - startedAt,
    resultCode: commandAccepted ? "COMMAND_ACCEPTED" : "COMMAND_UNAVAILABLE",
  });
  return observe.then(result => {
    recordClipboardDiagnostic(diagnostics, "native_probe", {
      resultCode: `ACCEPTANCE_${result.acceptance}`,
      evidence: result.acceptanceReceipt?.evidence ?? "none",
    });
    if (result.mutation) recordClipboardDiagnostic(diagnostics, "host_mutation", { resultCode: result.mutation.kind });
    return { commandAccepted, ...result };
  });
}

function createClipboardTransfer(document: Document, content: ClipboardContent): DataTransfer | null {
  const DataTransferConstructor = document.defaultView?.DataTransfer ?? globalThis.DataTransfer;
  if (typeof DataTransferConstructor !== "function") return null;
  try {
    const transfer = new DataTransferConstructor();
    if (content.text) transfer.setData("text/plain", content.text);
    if (content.html) transfer.setData("text/html", content.html);
    const image = content.images[0];
    if (image) {
      const FileConstructor = document.defaultView?.File ?? globalThis.File;
      if (typeof FileConstructor !== "function") return null;
      transfer.items.add(new FileConstructor([image.blob], image.fileName, { type: image.mimeType }));
    }
    return transfer;
  } catch {
    return null;
  }
}

/**
 * Tier-2 host paste-event adapter. It is intentionally best-effort and never
 * bypasses the trusted activation gate; custom insertion remains the final
 * bounded fallback when the host ignores this untrusted event.
 */
export function attemptClipboardPasteEvent(
  document: Document,
  binding: ComposerActivationBinding,
  selection: ComposerSelection | null,
  content: ClipboardContent,
  diagnostics?: ClipboardDiagnosticsSink,
  timeoutMs = HOST_PASTE_COMMIT_FENCE_MS,
): Promise<ClipboardNativePasteAttempt> {
  const startedAt = Date.now();
  const view = document.defaultView;
  const ClipboardEventConstructor = view?.ClipboardEvent ?? globalThis.ClipboardEvent;
  if (typeof ClipboardEventConstructor !== "function") {
    recordClipboardDiagnostic(diagnostics, "host_paste_event", { durationMs: Date.now() - startedAt, resultCode: "UNAVAILABLE" });
    return Promise.resolve({ commandAccepted: false, acceptance: "REJECTED", mutation: null });
  }
  const baseline = captureClipboardHostMutationBaseline(document, binding.composer);
  if (!restoreComposerSelectionForPaste(document, binding, selection)) {
    return Promise.resolve({ commandAccepted: false, acceptance: "REJECTED", mutation: null });
  }
  const transfer = createClipboardTransfer(document, content);
  if (!transfer) return Promise.resolve({ commandAccepted: false, acceptance: "REJECTED", mutation: null });
  // Host listeners may commit a pasted card after React's first render. Keep
  // this bounded classification window aligned with the native route so a
  // late host commit cannot race a custom fallback and duplicate the paste.
  const observe = observeClipboardHostMutation(
    document,
    binding,
    baseline,
    Math.max(timeoutMs, NATIVE_PASTE_CLASSIFICATION_TIMEOUT_MS),
  );
  let hostEventReceipt = false;
  const onHostPasteEvidence = (event: Event): void => {
    if (event.isTrusted !== true) return;
    const target = event.target;
    if (!(target instanceof Node) || !binding.composer.contains(target)) return;
    if (event.type === "paste") {
      hostEventReceipt = true;
      return;
    }
    const inputType = "inputType" in event ? (event as InputEvent).inputType : "";
    if (inputType === "insertFromPaste") hostEventReceipt = true;
  };
  binding.composer.addEventListener("paste", onHostPasteEvidence, true);
  binding.composer.addEventListener("beforeinput", onHostPasteEvidence, true);
  binding.composer.addEventListener("input", onHostPasteEvidence, true);
  let dispatched = false;
  try {
    let event: Event;
    event = new ClipboardEventConstructor("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
    dispatched = binding.composer.dispatchEvent(event);
  } catch {
    dispatched = false;
  }
  recordClipboardDiagnostic(diagnostics, "host_paste_event", {
    durationMs: Date.now() - startedAt,
    resultCode: dispatched ? "DISPATCHED" : "FAILED",
  });
  return observe.then(mutation => {
    binding.composer.removeEventListener("paste", onHostPasteEvidence, true);
    binding.composer.removeEventListener("beforeinput", onHostPasteEvidence, true);
    binding.composer.removeEventListener("input", onHostPasteEvidence, true);
    if (mutation) recordClipboardDiagnostic(diagnostics, "host_mutation", { resultCode: mutation.kind });
    recordClipboardDiagnostic(diagnostics, "host_paste_event", {
      resultCode: mutation || hostEventReceipt ? "ACCEPTED" : "REJECTED",
      evidence: mutation ? "mutation" : hostEventReceipt ? "event" : "none",
    });
    const observedAt = Date.now();
    const acceptance = mutation || hostEventReceipt ? "ACCEPTED" : "REJECTED";
    const hostCommitReceipt = mutation
      && mutation.kind !== "UNKNOWN_HOST_CARD"
      && mutation.kind !== "UNKNOWN_ATTACHMENT"
      ? { binding, observedAt, mutation }
      : undefined;
    return {
      commandAccepted: dispatched,
      // dispatchEvent's boolean only reports cancellation of our synthetic
      // event; it is not host acceptance.  Without trusted event evidence or
      // a positive host mutation this tier is rejected and may proceed to the
      // bounded compatibility insertion.
      acceptance,
      ...(acceptance === "ACCEPTED"
        ? {
            acceptanceReceipt: {
              binding,
              observedAt,
              evidence: mutation ? "mutation" as const : "event" as const,
            },
          }
        : {}),
      ...(hostCommitReceipt ? { hostCommitReceipt } : {}),
      mutation,
    };
  });
}

export function captureComposerSelection(document: Document): ComposerSelection | null {
  const focusedElement = document.activeElement;
  const focusedComposer = focusedElement instanceof HTMLElement
    && focusedElement.matches(SELECTORS.composer)
    && !focusedElement.closest("[data-message-author-role]")
    && isUsableComposer(focusedElement)
    ? focusedElement
    : null;
  const composer = focusedComposer ?? activeComposer(document);
  if (!composer || ("disabled" in composer && Boolean((composer as HTMLInputElement).disabled))) return null;

  if (isTextComposer(composer)) {
    if (document.activeElement !== composer) return null;
    const start = composer.selectionStart;
    const end = composer.selectionEnd;
    if (start === null || end === null) return null;
    return { composer, start, end };
  }

  if (!composer.isContentEditable) return null;
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!composer.contains(range.commonAncestorContainer)) return null;
  return { composer, range: range.cloneRange() };
}

function setNativeValue(composer: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(composer), "value")?.set;
  if (setter) setter.call(composer, value);
  else composer.value = value;
}

function dispatchComposerInput(
  composer: HTMLElement,
  data: string | null,
  inputType = "insertText",
): void {
  const view = composer.ownerDocument.defaultView;
  const InputEventCtor = view?.InputEvent ?? globalThis.InputEvent;
  if (typeof InputEventCtor === "function") {
    composer.dispatchEvent(new InputEventCtor("input", { bubbles: true, inputType, data }));
  } else {
    composer.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

function dispatchBeforeInput(composer: HTMLElement, text: string, inputType: string): boolean {
  const view = composer.ownerDocument.defaultView;
  const InputEventCtor = view?.InputEvent ?? globalThis.InputEvent;
  if (typeof InputEventCtor === "function") {
    return composer.dispatchEvent(new InputEventCtor("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType,
      data: text,
    }));
  }
  return composer.dispatchEvent(new Event("beforeinput", { bubbles: true, cancelable: true }));
}

function dispatchBeforePasteInput(composer: HTMLElement, text: string): boolean {
  return dispatchBeforeInput(composer, text, "insertFromPaste");
}

function dispatchPasteInput(composer: HTMLElement, text: string): void {
  const view = composer.ownerDocument.defaultView;
  const InputEventCtor = view?.InputEvent ?? globalThis.InputEvent;
  if (typeof InputEventCtor === "function") {
    composer.dispatchEvent(new InputEventCtor("input", {
      bubbles: true,
      inputType: "insertFromPaste",
      data: text,
    }));
  } else {
    composer.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

function insertFormattedText(document: Document, range: Range, text: string): Range {
  range.deleteContents();
  const fragment = document.createDocumentFragment();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  lines.forEach((line, index) => {
    if (line) fragment.append(document.createTextNode(line));
    if (index < lines.length - 1) fragment.append(document.createElement("br"));
  });
  const marker = document.createElement("span");
  marker.dataset.planloopPasteCaret = "true";
  marker.hidden = true;
  fragment.append(marker);
  range.insertNode(fragment);
  const markerParent = marker.parentNode;
  const nextRange = document.createRange();
  if (markerParent) {
    nextRange.setStart(markerParent, [...markerParent.childNodes].indexOf(marker));
    nextRange.collapse(true);
    marker.remove();
  } else {
    nextRange.selectNodeContents(range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement ?? document.body);
    nextRange.collapse(false);
  }
  return nextRange;
}

type NativeComposerInsertionResult = "SUCCESS" | "UNAVAILABLE" | "PARTIAL_FAILURE";
type NativeComposerCommandResult = "ACCEPTED" | "REJECTED" | "INVALID";

interface QuickActionFillMeasurement {
  quick_action_chars: number;
  quick_action_lines: number;
  native_transaction_count: number;
}

const QUICK_ACTION_FILL_MEASURE_PREFIX = "planloop.quick-action-fill";
const QUICK_ACTION_FILL_MEASURE_RETENTION = 32;
let quickActionFillMeasureSequence = 0;
const quickActionFillMeasureNames: string[] = [];

function quickActionCharacterCount(text: string): number {
  let count = 0;
  for (const _character of text) count += 1;
  return count;
}

function quickActionLineCount(text: string): number {
  let count = 1;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 10) count += 1;
    else if (code === 13) {
      count += 1;
      if (text.charCodeAt(index + 1) === 10) index += 1;
    }
  }
  return count;
}

function recordQuickActionFillMeasurement(
  document: Document,
  startedAt: number,
  measurement: QuickActionFillMeasurement,
): void {
  const performance = document.defaultView?.performance;
  if (!performance || typeof performance.measure !== "function") return;
  const endedAt = performance.now();
  const duration = Math.max(0, endedAt - startedAt);
  const name = `${QUICK_ACTION_FILL_MEASURE_PREFIX}.${++quickActionFillMeasureSequence}`;
  try {
    performance.measure(name, {
      start: startedAt,
      end: endedAt,
      detail: { ...measurement, fill_duration_ms: duration },
    });
  } catch {
    return;
  }
  quickActionFillMeasureNames.push(name);
  if (quickActionFillMeasureNames.length > QUICK_ACTION_FILL_MEASURE_RETENTION) {
    const expired = quickActionFillMeasureNames.shift();
    if (expired && typeof performance.clearMeasures === "function") performance.clearMeasures(expired);
  }
}

function escapeQuickActionHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function composerSelectionIsInside(document: Document, composer: HTMLElement): boolean {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  if (!selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  return composer.contains(range.commonAncestorContainer);
}

function nativeComposerIsUsable(document: Document, composer: HTMLElement): boolean {
  return composer.isConnected
    && composer.ownerDocument === document
    && composer.isContentEditable
    && isUsableComposer(composer)
    && composerSelectionIsInside(document, composer);
}

function nativeComposerStructureIsUsable(document: Document, composer: HTMLElement): boolean {
  return composer.isConnected
    && composer.ownerDocument === document
    && composer.isContentEditable
    && isUsableComposer(composer);
}

/**
 * Inserts a quick-action prompt through host-native editing transactions.
 * Multiline text first uses escaped literal HTML and fixed `<br>` separators
 * in one transaction. A clean rejection falls back to per-line commands so
 * React/contenteditable hosts never flatten `\n` into whitespace.
 */
function insertNativeMultilineText(
  document: Document,
  composer: HTMLElement,
  text: string,
  recordNativeTransaction: () => void,
): NativeComposerInsertionResult {
  const execCommand = (document as Document & {
    execCommand?: (command: string, showUi?: boolean, value?: string) => boolean;
  }).execCommand;
  if (typeof execCommand !== "function") return "UNAVAILABLE";

  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const normalizedText = lines.join("\n");
  const normalizedTextContent = normalizedText.replace(/\n/g, "");
  const baselineTextContent = composer.textContent ?? "";
  const baselineRenderedText = typeof composer.innerText === "string"
    ? composer.innerText.replace(/\r\n?/g, "\n")
    : null;
  const initialSelection = document.getSelection();
  const baselineAnchor = initialSelection?.anchorNode ?? null;
  const baselineOffset = initialSelection?.anchorOffset ?? -1;
  const selectedRenderedText = initialSelection && !initialSelection.isCollapsed
    ? initialSelection.toString().replace(/\r\n?/g, "\n")
    : "";
  const baselineBreakCount = composer.querySelectorAll("br").length;
  let mutated = false;
  let attempted = false;
  const nativeInsertionLooksComplete = (): boolean => {
    // A host can briefly expose a stale selection while its synchronous
    // input transaction has already committed the complete DOM structure.
    // Structural evidence is authoritative for that narrow case; incomplete
    // mutations still fail closed and never reach the fallback.
    if (!nativeComposerStructureIsUsable(document, composer)) return false;
    const renderedText = typeof composer.innerText === "string"
      ? composer.innerText.replace(/\r\n?/g, "\n")
      : null;
    const renderedTextContent = composer.textContent ?? "";
    if (renderedText
      ? !renderedText.includes(normalizedText)
      : !renderedTextContent.includes(normalizedTextContent)) return false;
    const baselineLength = baselineRenderedText?.length ?? baselineTextContent.length;
    const replacedSelectionLength = Math.min(baselineLength, selectedRenderedText.length);
    const renderedLength = renderedText?.length ?? renderedTextContent.length;
    const expectedLength = renderedText ? normalizedText.length : normalizedTextContent.length;
    const minimumLength = baselineLength - replacedSelectionLength + expectedLength;
    if (renderedLength < minimumLength) return false;
    const expectedBreakCount = Math.max(0, lines.length - 1);
    const observedBreakCount = composer.querySelectorAll("br").length - baselineBreakCount;
    return observedBreakCount >= expectedBreakCount;
  };
    const invoke = (command: string, value?: string): NativeComposerCommandResult => {
    attempted = true;
    const baselineHtml = composer.innerHTML;
    const baselineText = composer.textContent;
    const baselineSelection = document.getSelection();
    const baselineAnchor = baselineSelection?.anchorNode ?? null;
    const baselineOffset = baselineSelection?.anchorOffset ?? -1;
    const baselineRange = baselineSelection?.rangeCount ? baselineSelection.getRangeAt(0).cloneRange() : null;
    let matchingInputObserved = false;
    const onNativeInput = (event: Event): void => {
      if (event.target !== composer) return;
      const input = event as InputEvent;
      const matchingCommand = command === "insertText"
        ? input.inputType === "insertText" && input.data === (value ?? null)
        : command === "insertLineBreak"
          ? input.inputType === "insertLineBreak"
          : command === "insertHTML"
            ? input.inputType === "insertHTML" && input.data === (value ?? null)
            : false;
      if (!input.isTrusted || !matchingCommand) return;
      const contentMutated = composer.innerHTML !== baselineHtml || composer.textContent !== baselineText;
      const breakMutated = composer.querySelectorAll("br").length > baselineBreakCount;
      matchingInputObserved = contentMutated
        && (command === "insertText" || breakMutated);
    };
    composer.addEventListener("input", onNativeInput, true);
    let accepted = false;
    recordNativeTransaction();
    try {
      accepted = command === "insertText" || command === "insertHTML"
        ? execCommand.call(document, command, false, value)
        : execCommand.call(document, command, false);
    } catch {
      accepted = false;
    } finally {
      composer.removeEventListener("input", onNativeInput, true);
    }
    if (!accepted) {
      // A host may synchronously mutate the editor and still report a false
      // command result. Treat that as an invalid/partial native transaction so
      // the deterministic whole-prompt fallback cannot duplicate the prefix.
      if (!composer.isConnected
        || composer.ownerDocument !== document
        || !isUsableComposer(composer)
      ) {
        const contentMutated = composer.innerHTML !== baselineHtml || composer.textContent !== baselineText;
        return mutated || contentMutated ? "INVALID" : "REJECTED";
      }
      // Some controlled editors dispatch the matching native input event
      // synchronously but report false and reconcile their DOM/selection on a
      // later render tick. The trusted event plus its contemporaneous DOM
      // mutation is command-specific evidence that the host accepted this
      // transaction; do not replay the entire prompt.
      if (matchingInputObserved) {
        mutated = true;
        return "ACCEPTED";
      }
      const selection = document.getSelection();
      if (composer.innerHTML !== baselineHtml || composer.textContent !== baselineText) {
        mutated = true;
        // Chromium/ChatGPT can synchronously commit a complete native
        // multiline edit while still reporting a false command result. If
        // the whole literal prompt and expected break structure are present,
        // accept that completed transaction; otherwise fail closed.
        if (!nativeInsertionLooksComplete()) return "INVALID";
        if (lines.length === 1) dispatchInputForAcceptedNativeMutation(command, value, matchingInputObserved);
        return "ACCEPTED";
      }
      if (
        !composerSelectionIsInside(document, composer)
        || selection?.anchorNode !== baselineAnchor
        || selection.anchorOffset !== baselineOffset
      ) {
        // A cleanly rejected native command can clear the browser selection
        // without editing content. Restore only the still-connected range
        // captured for this composer, then continue through the bounded native
        // compatibility commands.
        if (!baselineRange || !composer.contains(baselineRange.commonAncestorContainer)) return "INVALID";
        selection?.removeAllRanges();
        selection?.addRange(baselineRange);
      }
      return "REJECTED";
    }
    const selection = document.getSelection();
    const observedChange = composer.innerHTML !== baselineHtml
      || composer.textContent !== baselineText
      || selection?.anchorNode !== baselineAnchor
      || selection?.anchorOffset !== baselineOffset;
    if (matchingInputObserved) {
      mutated = true;
      return "ACCEPTED";
    }
    if (!observedChange) return "REJECTED";
    mutated = true;
    if (nativeComposerIsUsable(document, composer)) {
      if (lines.length === 1) dispatchInputForAcceptedNativeMutation(command, value, matchingInputObserved);
      return "ACCEPTED";
    }
    // A host may transiently expose a stale selection immediately after a
    // successful native transaction.  Only treat it as success when the
    // complete prompt and every expected line-break structure are present;
    // genuinely incomplete mutations still fail closed below.
    if (!nativeInsertionLooksComplete()) return "INVALID";
    if (lines.length === 1) dispatchInputForAcceptedNativeMutation(command, value, matchingInputObserved);
    return "ACCEPTED";
  };

  const dispatchInputForAcceptedNativeMutation = (
    command: string,
    value: string | undefined,
    matchingInputObserved: boolean,
  ): void => {
    // Some contenteditable hosts mutate the DOM for execCommand without
    // emitting an input event into the host's editor state. Notify the host
    // once when that happens so its controlled model can accept the mutation;
    // never duplicate an input lifecycle that the browser already delivered.
    if (matchingInputObserved) return;
    const inputType = command === "insertLineBreak"
      ? "insertLineBreak"
      : command === "insertHTML"
        ? "insertHTML"
        : "insertText";
    dispatchComposerInput(
      composer,
      command === "insertLineBreak" ? null : value ?? null,
      inputType,
    );
  };

  if (lines.length > 1) {
    // Escaped text plus fixed <br> separators lets the host process a whole
    // multiline prompt in one native edit transaction. Reuse the initial
    // insertion baseline and perform one complete post-insertion verification.
    const safeHtml = lines.map(escapeQuickActionHtmlText).join("<br>");
    const htmlResult = invoke("insertHTML", safeHtml);
    if (htmlResult === "INVALID") return "PARTIAL_FAILURE";
    if (htmlResult === "ACCEPTED") {
      if (nativeInsertionLooksComplete()) return "SUCCESS";
      return "PARTIAL_FAILURE";
    }
    // No edit or selection change means the host rejected the HTML command;
    // the existing per-line insertion path remains the compatibility fallback.
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line) {
      const textResult = invoke("insertText", line);
      if (textResult === "INVALID") return "PARTIAL_FAILURE";
      if (textResult !== "ACCEPTED") return mutated ? "PARTIAL_FAILURE" : "UNAVAILABLE";
    }
    if (index >= lines.length - 1) continue;

    // Chromium/ChatGPT may not expose insertLineBreak.  The fixed literal
    // <br> is the smallest browser-native equivalent and never includes user
    // text, so Markdown/HTML-like prompt content remains literal.
    const lineBreakResult = invoke("insertLineBreak");
    if (lineBreakResult === "INVALID") return "PARTIAL_FAILURE";
    if (lineBreakResult === "REJECTED") {
      const htmlResult = invoke("insertHTML", "<br>");
      if (htmlResult === "INVALID") return "PARTIAL_FAILURE";
      if (htmlResult !== "ACCEPTED") return mutated ? "PARTIAL_FAILURE" : "UNAVAILABLE";
    }
  }

  // An empty prompt has no transactions to observe; preserve the existing
  // successful no-op behavior while still requiring a real native command for
  // non-empty content.
  return attempted || !text ? "SUCCESS" : "UNAVAILABLE";
}

const CLIPBOARD_HTML_TAGS = new Set([
  "A", "B", "BLOCKQUOTE", "BR", "CODE", "DEL", "DIV", "EM", "H1", "H2", "H3", "H4", "H5", "H6",
  "I", "LI", "OL", "P", "PRE", "S", "SPAN", "STRONG", "U", "UL",
]);
const CLIPBOARD_HTML_BLOCKED_TAGS = new Set(["EMBED", "IFRAME", "LINK", "META", "OBJECT", "SCRIPT", "STYLE"]);
const CLIPBOARD_HTML_ATTRIBUTES = new Set(["class", "dir", "lang", "title"]);

/**
 * Keeps semantic formatting such as pre/code blocks while removing active or
 * externally loading content before it reaches the ChatGPT composer.
 */
function sanitizeClipboardHtml(document: Document, html: string): DocumentFragment | null {
  const view = document.defaultView;
  const Parser = view?.DOMParser ?? globalThis.DOMParser;
  if (typeof Parser !== "function") return null;

  const parsed = new Parser().parseFromString(html, "text/html");
  const body = parsed.body;
  if (!body) return null;
  const fragment = document.createDocumentFragment();
  const appendNode = (node: Node, parent: DocumentFragment | Element): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.nodeValue ?? ""));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (CLIPBOARD_HTML_BLOCKED_TAGS.has(element.tagName)) return;
    if (!CLIPBOARD_HTML_TAGS.has(element.tagName)) {
      // Preserve readable text from unknown inline wrappers, but never copy
      // their attributes or executable descendants.
      [...node.childNodes].forEach(child => appendNode(child, parent));
      return;
    }
    const clone = document.createElement(element.tagName.toLowerCase());
    for (const attribute of [...element.attributes]) {
      if (CLIPBOARD_HTML_ATTRIBUTES.has(attribute.name.toLowerCase())) {
        clone.setAttribute(attribute.name, attribute.value);
      }
    }
    parent.append(clone);
    [...element.childNodes].forEach(child => appendNode(child, clone));
  };
  [...body.childNodes].forEach(node => appendNode(node, fragment));
  return fragment.childNodes.length > 0 ? fragment : null;
}

function insertClipboardHtml(document: Document, range: Range, html: string): Range | null {
  const fragment = sanitizeClipboardHtml(document, html);
  if (!fragment) return null;
  range.deleteContents();
  const marker = document.createElement("span");
  marker.dataset.planloopPasteCaret = "true";
  marker.hidden = true;
  fragment.append(marker);
  range.insertNode(fragment);
  const markerParent = marker.parentNode;
  const nextRange = document.createRange();
  if (!markerParent) return null;
  nextRange.setStart(markerParent, [...markerParent.childNodes].indexOf(marker));
  nextRange.collapse(true);
  marker.remove();
  return nextRange;
}

/**
 * Inserts clipboard content and returns the exact composer that received it.
 * Clipboard send callers must carry this receipt through readiness and submit
 * so a route transition cannot redirect the send to a replacement composer.
 */
export function pasteComposerWithReceipt(
  document: Document,
  text: string,
  savedSelection?: ComposerSelection | null,
  html?: string,
  expectedComposer?: HTMLElement,
): ComposerPasteReceipt | null {
  const result = pasteComposerWithResult(document, text, savedSelection, html, expectedComposer);
  return result.status === "PASTED" ? result.receipt : null;
}

export function pasteComposerWithResult(
  document: Document,
  text: string,
  savedSelection?: ComposerSelection | null,
  html?: string,
  expectedComposer?: HTMLElement,
): ComposerPasteResult {
  const composer = expectedComposer ?? activeComposer(document);
  if (!composer) {
    return {
      status: "BLOCKED",
      reason: composerBindingFailureReason(document, savedSelection, expectedComposer),
    };
  }
  const initialFailure = composerNodeFailureReason(document, composer);
  if (initialFailure) return { status: "BLOCKED", reason: initialFailure };
  if (!dispatchBeforePasteInput(composer, text)) {
    return {
      status: "BLOCKED",
      reason: composerNodeFailureReason(document, composer) ?? "INSERT_REJECTED",
    };
  }
  const postBeforeInputFailure = composerNodeFailureReason(document, composer);
  if (postBeforeInputFailure) return { status: "BLOCKED", reason: postBeforeInputFailure };

  // When the toolbar supplied an expected composer, never fall back to the
  // document's active selection: it may belong to a historical edit editor.
  // A foreign selection is intentionally discarded and the bound composer
  // receives an append-at-end operation instead.
  const selection = savedSelection?.composer === composer
    ? savedSelection
    : expectedComposer
      ? null
      : captureComposerSelection(document);
  if (isTextComposer(composer)) {
    const value = composer.value;
    const start = Math.max(0, Math.min(value.length, selection?.start ?? (
      document.activeElement === composer ? composer.selectionStart ?? value.length : value.length
    )));
    const end = Math.max(start, Math.min(value.length, selection?.end ?? (
      document.activeElement === composer ? composer.selectionEnd ?? start : start
    )));
    setNativeValue(composer, `${value.slice(0, start)}${text}${value.slice(end)}`);
    composer.focus();
    composer.setSelectionRange(start + text.length, start + text.length);
    dispatchPasteInput(composer, text);
    return { status: "PASTED", receipt: { composer } };
  }
  if (!composer.isContentEditable) {
    return { status: "BLOCKED", reason: "COMPOSER_UNSUPPORTED" };
  }

  const savedRange = selection?.range && composer.contains(selection.range.commonAncestorContainer)
    ? selection.range.cloneRange()
    : null;
  const appendRange = document.createRange();
  const nextRange = savedRange ?? (appendRange.selectNodeContents(composer), appendRange.collapse(false), appendRange);
  // Use the browser's editing command for plain text when available. ChatGPT
  // currently owns a React/contenteditable editor; direct DOM insertion can
  // leave the visible draft changed while React still believes it is empty,
  // which keeps its native send control in the voice/idle state. execCommand
  // performs the same editing transaction as a real paste and emits the host
  // beforeinput/input lifecycle. JSDOM and older hosts may not expose it, so
  // retain the deterministic DOM fallback for those environments.
  if (!html) {
    composer.focus();
    const currentSelection = document.getSelection();
    currentSelection?.removeAllRanges();
    currentSelection?.addRange(nextRange);
    const execCommand = (document as Document & {
      execCommand?: (command: string, showUi?: boolean, value?: string) => boolean;
    }).execCommand;
    if (typeof execCommand === "function" && execCommand.call(document, "insertText", false, text)) {
      return { status: "PASTED", receipt: { composer } };
    }
  }
  const finalRange = html ? insertClipboardHtml(document, nextRange, html) ?? insertFormattedText(document, nextRange, text) : insertFormattedText(document, nextRange, text);
  composer.focus();
  const currentSelection = document.getSelection();
  currentSelection?.removeAllRanges();
  currentSelection?.addRange(finalRange);
  dispatchPasteInput(composer, text);
  return { status: "PASTED", receipt: { composer } };
}

/** Inserts clipboard text using native newlines for textareas and visible breaks for contenteditables. */
export function pasteComposer(
  document: Document,
  text: string,
  savedSelection?: ComposerSelection | null,
  html?: string,
  expectedComposer?: HTMLElement,
): boolean {
  return pasteComposerWithReceipt(document, text, savedSelection, html, expectedComposer) !== null;
}

export function fillComposer(
  document: Document,
  prompt: string,
  savedSelection?: ComposerSelection | null,
  expectedComposer?: ExpectedComposer,
): boolean {
  return fillComposerWithResult(document, prompt, savedSelection, expectedComposer).status === "FILLED";
}

export function fillComposerWithResult(
  document: Document,
  prompt: string,
  savedSelection?: ComposerSelection | null,
  expectedComposer?: ExpectedComposer,
): QuickActionFillResult {
  return fillComposerWithResultUsingMode(document, prompt, savedSelection, expectedComposer, "HOST_NATIVE_FIRST");
}

type ComposerFillMode = "HOST_NATIVE_FIRST" | "DETERMINISTIC_FALLBACK";

function fillComposerWithResultUsingMode(
  document: Document,
  prompt: string,
  savedSelection: ComposerSelection | null | undefined,
  expectedComposer: ExpectedComposer | undefined,
  mode: ComposerFillMode,
): QuickActionFillResult {
  const performance = document.defaultView?.performance;
  const startedAt = performance?.now() ?? Date.now();
  let nativeTransactionCount = 0;
  try {
    return fillComposerInternal(
      document,
      prompt,
      savedSelection,
      expectedComposer,
      () => { nativeTransactionCount += 1; },
      mode,
    );
  } catch {
    return { status: "BLOCKED", reason: "INSERT_FAILED" };
  } finally {
    recordQuickActionFillMeasurement(document, startedAt, {
      quick_action_chars: quickActionCharacterCount(prompt),
      quick_action_lines: quickActionLineCount(prompt),
      native_transaction_count: nativeTransactionCount,
    });
  }
}

/**
 * Fill a Quick Action prompt as its own transaction, then best-effort place the
 * caret on the next line. A line-break failure must never turn a complete
 * prompt insertion into a partial Quick Action failure.
 */
export async function fillQuickActionComposerWithResult(
  document: Document,
  prompt: string,
  savedSelection?: ComposerSelection | null,
  expectedComposer?: ExpectedComposer,
): Promise<QuickActionFillResult> {
  const originalComposer = expectedComposer ?? activeComposer(document);
  const originalAnchor = originalComposer ? composerMountAnchor(originalComposer) : null;
  const routeIdentity = documentRouteIdentity(document);
  const baselineText = originalComposer ? composerTextSnapshot(originalComposer) : "";
  const result = runQuickActionFillOnlyEdit(
    document,
    originalComposer ?? undefined,
    () => fillComposerWithResult(document, prompt, savedSelection, expectedComposer),
  );
  if (result.status === "BLOCKED") return result;
  if (!originalComposer || !originalAnchor) {
    return { status: "BLOCKED", reason: "COMPOSER_REPLACED" };
  }

  let committedComposer = await waitForQuickActionHostCommit(
    document,
    originalComposer,
    originalAnchor,
    routeIdentity,
    composerTextSnapshot(originalComposer),
  );

  // A native edit can synchronously mutate the DOM and then be rolled back by
  // the host's next render. Only retry when the composer is still in the same
  // route/mount and the whole editor has returned to its exact empty baseline.
  // Non-empty content, partial edits, selection replacement, and remounted
  // composers with prior content are never replayed.
  if (!committedComposer && originalComposer.isContentEditable) {
    const retryComposer = resolveQuickActionCommitComposer(
      document,
      originalComposer,
      originalAnchor,
      routeIdentity,
    );
    if (
      retryComposer
      && baselineText === ""
      && composerTextSnapshot(retryComposer) === baselineText
      && !composerNodeFailureReason(document, retryComposer)
    ) {
      const retrySelection = retryComposer === originalComposer ? savedSelection : null;
      const retryResult = runQuickActionFillOnlyEdit(
        document,
        retryComposer,
        () => fillComposerWithResultUsingMode(
          document,
          prompt,
          retrySelection,
          retryComposer,
          "DETERMINISTIC_FALLBACK",
        ),
      );
      if (retryResult.status === "BLOCKED") return retryResult;
      const retryExpectedText = composerTextSnapshot(retryComposer);
      committedComposer = await waitForQuickActionHostCommit(
        document,
        originalComposer,
        originalAnchor,
        routeIdentity,
        retryExpectedText,
      );
    }
  }

  if (!committedComposer) {
    const stillBoundComposer = resolveQuickActionCommitComposer(
      document,
      originalComposer,
      originalAnchor,
      routeIdentity,
    );
    return {
      status: "BLOCKED",
      reason: stillBoundComposer ? "HOST_COMMIT_NOT_PERSISTED" : "COMPOSER_REPLACED",
    };
  }

  if (!/(?:\r\n|\n)$/.test(prompt)) {
    scheduleQuickActionCaretLineBreak(document, {
      originalComposer: committedComposer,
      originalAnchor: composerMountAnchor(committedComposer),
      routeIdentity,
      expectedText: composerTextSnapshot(committedComposer),
    });
  }
  return { status: "FILLED" };
}

async function waitForQuickActionHostCommit(
  document: Document,
  originalComposer: HTMLElement,
  originalAnchor: HTMLElement,
  routeIdentity: string,
  expectedText: string,
): Promise<HTMLElement | null> {
  let matchingFrames = 0;
  const startedAt = document.defaultView?.performance.now() ?? Date.now();
  // ChatGPT can reconcile its controlled composer after a delayed render,
  // well beyond the first couple of animation frames. Wait through the
  // observed host-update window before declaring a native edit committed.
  for (let frame = 0; frame < 100; frame += 1) {
    await waitForQuickActionFrame(document);
    const currentComposer = resolveQuickActionCommitComposer(
      document,
      originalComposer,
      originalAnchor,
      routeIdentity,
    );
    if (!currentComposer) return null;
    if (composerTextSnapshot(currentComposer) === expectedText) {
      matchingFrames += 1;
      const now = document.defaultView?.performance.now() ?? Date.now();
      if (matchingFrames >= 2 && now - startedAt >= 1_250) return currentComposer;
    } else {
      matchingFrames = 0;
    }
  }
  return null;
}

function waitForQuickActionFrame(document: Document): Promise<void> {
  const view = document.defaultView;
  if (typeof view?.requestAnimationFrame === "function") {
    return new Promise(resolve => view.requestAnimationFrame(() => resolve()));
  }
  if (view) return new Promise(resolve => view.setTimeout(resolve, 16));
  return new Promise(resolve => queueMicrotask(resolve));
}

function resolveQuickActionCommitComposer(
  document: Document,
  originalComposer: HTMLElement,
  originalAnchor: HTMLElement,
  routeIdentity: string,
): HTMLElement | null {
  if (originalComposer.isConnected) {
    if (composerMountAnchor(originalComposer) !== originalAnchor) return null;
    return composerNodeFailureReason(document, originalComposer) ? null : originalComposer;
  }
  if (documentRouteIdentity(document) !== routeIdentity) return null;

  const sameMountCandidates = visibleComposerCandidates(document)
    .filter(({ composer }) => originalAnchor === composer || originalAnchor.contains(composer));
  if (sameMountCandidates.length !== 1) return null;
  const currentComposer = sameMountCandidates[0]?.composer;
  if (!currentComposer || composerMountAnchor(currentComposer) !== originalAnchor) return null;
  return composerNodeFailureReason(document, currentComposer) ? null : currentComposer;
}

interface QuickActionCaretLineBreakContext {
  originalComposer: HTMLElement;
  originalAnchor: HTMLElement | null;
  routeIdentity: string;
  expectedText: string;
}

function scheduleQuickActionCaretLineBreak(
  document: Document,
  context: QuickActionCaretLineBreakContext,
): void {
  const insertOnCurrentFrame = (): void => {
    const currentComposer = resolveQuickActionCaretComposer(
      document,
      context.originalComposer,
      context.originalAnchor,
      context.routeIdentity,
    );
    if (!currentComposer || document.activeElement !== currentComposer) return;
    if (composerTextSnapshot(currentComposer) !== context.expectedText) return;

    if (isTextComposer(currentComposer)) {
      const textComposer = currentComposer as HTMLInputElement | HTMLTextAreaElement;
      if (textComposer.selectionStart !== textComposer.selectionEnd) return;
    } else {
      const selection = document.getSelection();
      if (
        !selection
        || selection.rangeCount === 0
        || !selection.isCollapsed
        || !currentComposer.contains(selection.anchorNode)
      ) return;
    }

    runQuickActionFillOnlyEdit(document, currentComposer, () => {
      insertComposerLineBreakBestEffort(document, currentComposer);
    });
  };

  const view = document.defaultView;
  if (typeof view?.requestAnimationFrame === "function") {
    view.requestAnimationFrame(insertOnCurrentFrame);
  } else if (view) {
    view.setTimeout(insertOnCurrentFrame, 0);
  } else {
    queueMicrotask(insertOnCurrentFrame);
  }
}

function composerMountAnchor(composer: HTMLElement): HTMLElement {
  return composer.closest("form") ?? composer;
}

function composerTextSnapshot(composer: HTMLElement): string {
  return isTextComposer(composer) ? composer.value : composer.textContent ?? "";
}

function resolveQuickActionCaretComposer(
  document: Document,
  originalComposer: HTMLElement,
  originalAnchor: HTMLElement | null,
  routeIdentity: string,
): HTMLElement | null {
  if (!originalAnchor || documentRouteIdentity(document) !== routeIdentity) return null;

  // The fill transaction already bound this exact node. Keep using it when
  // ChatGPT retains the composer element; a page-wide active-composer scan can
  // briefly fail while React updates the editor's internal children.
  if (originalComposer.isConnected) {
    if (composerMountAnchor(originalComposer) !== originalAnchor) return null;
    return composerNodeFailureReason(document, originalComposer) ? null : originalComposer;
  }

  const currentMount = activeComposerMount(document);
  if (!currentMount || currentMount.anchor !== originalAnchor) return null;
  const currentComposer = currentMount.composer;
  if (composerNodeFailureReason(document, currentComposer)) return null;

  // Accept a React replacement only when the previous node was actually
  // detached and it is the sole visible editor inside the same stable form.
  // Matching post-fill text confirms that the completed prompt survived the
  // remount; an unrelated composer is never used for the convenience break.
  if (originalComposer.isConnected) return null;
  const sameAnchorCandidates = visibleComposerCandidates(document)
    .filter(({ composer }) => originalAnchor === composer || originalAnchor.contains(composer));
  if (sameAnchorCandidates.length !== 1 || sameAnchorCandidates[0]?.composer !== currentComposer) return null;
  if (composerTextSnapshot(currentComposer) !== composerTextSnapshot(originalComposer)) return null;
  return currentComposer;
}

function insertComposerLineBreakBestEffort(document: Document, composer: HTMLElement): void {
  try {
    if (composerNodeFailureReason(document, composer)) return;
    if ("disabled" in composer && Boolean((composer as HTMLInputElement).disabled)) return;

    if (isTextComposer(composer)) {
      // Single-line inputs cannot represent a caret on a following line.
      if (!(composer instanceof HTMLTextAreaElement)) return;
      composer.focus();
      const beforeInputValue = composer.value;
      const initialStart = Math.max(0, Math.min(beforeInputValue.length, composer.selectionStart ?? beforeInputValue.length));
      const initialEnd = Math.max(initialStart, Math.min(beforeInputValue.length, composer.selectionEnd ?? initialStart));
      if (!dispatchBeforeInput(composer, "\n", "insertText")) return;
      if (composerNodeFailureReason(document, composer) || composer.value !== beforeInputValue) return;

      setNativeValue(composer, `${beforeInputValue.slice(0, initialStart)}\n${beforeInputValue.slice(initialEnd)}`);
      const caret = initialStart + 1;
      composer.setSelectionRange(caret, caret);
      dispatchComposerInput(composer, "\n");
      return;
    }

    if (!composer.isContentEditable) return;
    const initialSelection = document.getSelection();
    if (
      !initialSelection
      || initialSelection.rangeCount === 0
      || !initialSelection.isCollapsed
      || !composer.contains(initialSelection.anchorNode)
    ) return;

    const execCommand = (document as Document & {
      execCommand?: (command: string, showUi?: boolean, value?: string) => boolean;
    }).execCommand;
    if (typeof execCommand !== "function") return;

    composer.focus();
    const insertNativeBreak = (command: string, value?: string): boolean => {
      const beforeHtml = composer.innerHTML;
      const beforeText = composer.textContent;
      const beforeBreakCount = composer.querySelectorAll("br").length;
      const beforeBlockCount = composer.querySelectorAll("p, div, li, pre, blockquote, h1, h2, h3, h4, h5, h6").length;
      const beforeSelection = document.getSelection();
      const beforeAnchor = beforeSelection?.anchorNode ?? null;
      const beforeOffset = beforeSelection?.anchorOffset ?? -1;
      try {
        if (value === undefined) execCommand.call(document, command, false);
        else execCommand.call(document, command, false, value);
      } catch {
        // Treat unsupported editing commands as a best-effort miss.
      }
      const afterSelection = document.getSelection();
      const mutationObserved = composer.innerHTML !== beforeHtml
        || composer.textContent !== beforeText
        || afterSelection?.anchorNode !== beforeAnchor
        || afterSelection?.anchorOffset !== beforeOffset;
      if (!mutationObserved) return false;

      // ChatGPT may acknowledge insertLineBreak while normalizing it to
      // trailing spaces. Treat only an actual break node or block split as
      // success; innerText can report a newline for paragraph layout alone.
      return composer.querySelectorAll("br").length > beforeBreakCount
        || composer.querySelectorAll("p, div, li, pre, blockquote, h1, h2, h3, h4, h5, h6").length > beforeBlockCount;
    };

    // ChatGPT can turn insertLineBreak into spaces while still reporting a
    // successful edit. Prefer an actual native <br> transaction, then use the
    // line-break command only as a fallback for editors that reject insertHTML.
    if (insertNativeBreak("insertHTML", "<br>")) return;
    if (composerNodeFailureReason(document, composer)) return;
    const currentSelection = document.getSelection();
    if (
      !currentSelection
      || currentSelection.rangeCount === 0
      || !currentSelection.isCollapsed
      || !composer.contains(currentSelection.anchorNode)
    ) return;
    insertNativeBreak("insertLineBreak");
  } catch {
    // Prompt insertion has already succeeded; caret convenience is optional.
  }
}

function fillComposerInternal(
  document: Document,
  prompt: string,
  savedSelection: ComposerSelection | null | undefined,
  expectedComposer: ExpectedComposer | undefined,
  recordNativeTransaction: () => void,
  mode: ComposerFillMode,
): QuickActionFillResult {
  const composer = expectedComposer ?? activeComposer(document);
  if (!composer) {
    return {
      status: "BLOCKED",
      reason: composerBindingFailureReason(document, savedSelection, expectedComposer),
    };
  }
  const initialFailure = composerNodeFailureReason(document, composer);
  if (initialFailure) return { status: "BLOCKED", reason: initialFailure };
  if ("disabled" in composer && Boolean((composer as HTMLInputElement).disabled)) {
    return { status: "BLOCKED", reason: "COMPOSER_UNAVAILABLE" };
  }
  if (!isTextComposer(composer) && !composer.isContentEditable) {
    return { status: "BLOCKED", reason: "COMPOSER_UNSUPPORTED" };
  }

  const boundSelection = savedSelection?.composer === composer
    ? savedSelection
    : null;
  if (isTextComposer(composer)) {
    if (!dispatchBeforeInput(composer, prompt, "insertText")) {
      return {
        status: "BLOCKED",
        reason: composerNodeFailureReason(document, composer) ?? "INSERT_REJECTED",
      };
    }
    const postBeforeInputFailure = composerNodeFailureReason(document, composer);
    if (postBeforeInputFailure) return { status: "BLOCKED", reason: postBeforeInputFailure };
    const selection = boundSelection ?? (expectedComposer ? null : captureComposerSelection(document));
    const value = composer.value;
    const start = Math.max(0, Math.min(value.length, selection?.start ?? (
      document.activeElement === composer ? composer.selectionStart ?? value.length : value.length
    )));
    const end = Math.max(start, Math.min(value.length, selection?.end ?? (
      document.activeElement === composer ? composer.selectionEnd ?? start : start
    )));
    setNativeValue(composer, `${value.slice(0, start)}${prompt}${value.slice(end)}`);
    recordNativeTransaction();
    composer.focus();
    composer.setSelectionRange(start + prompt.length, start + prompt.length);
  } else if (composer.isContentEditable) {
    if (mode === "DETERMINISTIC_FALLBACK") {
      const emptyParagraph = composer.firstElementChild;
      if (
        composer.textContent === ""
        && composer.children.length === 1
        && emptyParagraph?.tagName === "P"
        && emptyParagraph.hasAttribute("data-empty-paragraph")
        && emptyParagraph.childNodes.length === 1
        && emptyParagraph.firstChild?.nodeName === "BR"
      ) {
        emptyParagraph.remove();
      }
    }
    const selection = boundSelection ?? (expectedComposer ? null : captureComposerSelection(document));
    const savedRange = selection?.range && composer.contains(selection.range.commonAncestorContainer)
      ? selection.range.cloneRange()
      : null;
    const appendRange = document.createRange();
    const nextRange = savedRange ?? (
      appendRange.selectNodeContents(composer),
      appendRange.collapse(false),
      appendRange
    );
    composer.focus();
    const currentSelection = document.getSelection();
    currentSelection?.removeAllRanges();
    currentSelection?.addRange(nextRange);
    // ChatGPT owns a React/contenteditable editor. Prefer its browser-native
    // editing transactions so the host's internal editor state and the DOM
    // stay synchronized through the same path as a real user edit. ChatGPT can
    // flatten `\n` in insertText, so multiline inserts use escaped HTML first
    // and retain separate line-break commands as their compatibility path.
    // Native commands dispatch input lifecycle themselves; avoid duplicate
    // synthetic input when a native transaction succeeds.
    if (mode === "HOST_NATIVE_FIRST") {
      const nativeResult = insertNativeMultilineText(document, composer, prompt, recordNativeTransaction);
      if (nativeResult === "SUCCESS") return { status: "FILLED" };
      // If a native command already mutated the host before a later transaction
      // failed, do not replay the whole prompt through the deterministic fallback
      // (that would duplicate the prefix). Fail closed and let the caller report
      // the blocked quick action.
      if (nativeResult === "PARTIAL_FAILURE") {
        return { status: "BLOCKED", reason: "PARTIAL_INSERT_ABORTED" };
      }
      const postNativeFailure = composerNodeFailureReason(document, composer);
      if (postNativeFailure) return { status: "BLOCKED", reason: postNativeFailure };
    }
    // Older hosts/test DOMs may not expose execCommand. Only this deterministic
    // fallback emits synthetic events and materializes visible line breaks.
    if (!dispatchBeforeInput(composer, prompt, "insertText")) {
      return {
        status: "BLOCKED",
        reason: composerNodeFailureReason(document, composer) ?? "INSERT_REJECTED",
      };
    }
    const postFallbackInputFailure = composerNodeFailureReason(document, composer);
    if (postFallbackInputFailure) return { status: "BLOCKED", reason: postFallbackInputFailure };
    // A beforeinput listener may synchronously re-render the editor. Re-probe
    // an unbound selection after that event so the fallback never inserts into
    // a detached range; toolbar-bound composers intentionally append at end.
    const fallbackComposerSelection = boundSelection ?? (expectedComposer ? null : captureComposerSelection(document));
    const fallbackRange = fallbackComposerSelection?.range && composer.contains(fallbackComposerSelection.range.commonAncestorContainer)
      ? fallbackComposerSelection.range.cloneRange()
      : document.createRange();
    if (!fallbackComposerSelection?.range || !composer.contains(fallbackComposerSelection.range.commonAncestorContainer)) {
      fallbackRange.selectNodeContents(composer);
      fallbackRange.collapse(false);
    }
    // Keep quick-action insertion consistent with the clipboard path: a
    // contenteditable cannot render newline characters in a plain TextNode as
    // visible line breaks. The shared formatter preserves the prompt as text
    // while materializing each newline as a safe <br>.
    const finalRange = insertFormattedText(document, fallbackRange, prompt);
    composer.focus();
    const finalSelection = document.getSelection();
    finalSelection?.removeAllRanges();
    finalSelection?.addRange(finalRange);
  } else {
    return { status: "BLOCKED", reason: "COMPOSER_UNSUPPORTED" };
  }

  dispatchComposerInput(composer, prompt);
  return { status: "FILLED" };
}

type ComposerSubmitTarget = { kind: "button"; button: HTMLButtonElement } | { kind: "form"; form: HTMLFormElement } | null;

interface ComposerSubmitTargetOptions {
  allowFormFallback?: boolean;
  allowUnscopedNativeFallback?: boolean;
  expectedComposer?: HTMLElement;
  requireRenderedButton?: boolean;
}

export interface NativeComposerSendTargetOptions {
  /** Permit a unique visible host send control outside the composer shell/form. */
  allowUnscopedNativeFallback?: boolean;
  /** Permit React to replace the host button between readiness and the click. */
  allowButtonReplacement?: boolean;
}

function resolveComposerSubmitTarget(
  document: Document,
  options: ComposerSubmitTargetOptions = {},
): ComposerSubmitTarget {
  const composer = options.expectedComposer ?? activeComposer(document);
  if (!composer || !composer.isConnected || composer.ownerDocument !== document) return null;
  if (!isUsableComposer(composer)) return null;
  if (options.expectedComposer && composer.closest("[data-message-author-role]")) return null;
  const form = composer.closest("form")
    ?? ((composer as unknown as HTMLInputElement | HTMLTextAreaElement).form ?? null);
  const sendSelector = "button[data-testid='send-button'], button[data-testid*='send'], button[aria-label*='Send' i], button[aria-label*='傳送'], button[aria-label*='送出'], button[title*='Send' i], button[title*='傳送'], button[title*='送出'], button[type='submit']";
  const isVisibleAndEnabled = (candidate: HTMLButtonElement): boolean => {
    if (!candidate.isConnected || candidate.ownerDocument !== document) return false;
    if (candidate.closest("[data-planloop-owned], [data-planloop-quick-actions='true']")) return false;
    if (candidate.disabled || candidate.getAttribute("aria-disabled") === "true") return false;
    if (candidate.getAttribute("aria-hidden") === "true") return false;
    const view = candidate.ownerDocument.defaultView;
    if (view) {
      const style = view.getComputedStyle(candidate);
      if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") return false;
    }
    const rects = typeof candidate.getClientRects === "function" ? candidate.getClientRects() : [];
    const hasPositiveRect = [...rects].some(rect => rect.width > 0 && rect.height > 0);
    if (options.requireRenderedButton && !hasPositiveRect) return false;
    if (rects.length > 0 && !hasPositiveRect) return false;
    return true;
  };
  const composerShell = composer.closest<HTMLElement>("[data-testid*='composer' i], [role='group'], [class*='composer' i]")
    ?? form
    ?? composer.parentElement
    ?? document.body;
  const isAssociatedWithComposer = (candidate: HTMLButtonElement): boolean => {
    if (composerShell.contains(candidate)) return true;
    if (!form) return false;
    if (candidate.form === form) return true;
    const formId = form.getAttribute("id");
    return Boolean(formId && candidate.getAttribute("form") === formId);
  };
  const allCandidates = [...document.querySelectorAll<HTMLButtonElement>(sendSelector)];
  const scopedCandidates = allCandidates.filter(isAssociatedWithComposer);
  // Some ChatGPT builds render the native send control through a portal or as
  // a sibling of the composer shell. When explicitly allowed, use the global
  // host candidate set only if no scoped host control is currently usable;
  // visibility, enabled state, uniqueness, and the exact composer binding are
  // still checked before the caller may click it.
  const hasUsableScopedCandidate = scopedCandidates.some(isVisibleAndEnabled);
  const usingUnscopedNativeFallback = !hasUsableScopedCandidate && Boolean(options.allowUnscopedNativeFallback);
  const candidates = !usingUnscopedNativeFallback
    ? scopedCandidates
    : allCandidates;
  const validCandidates = candidates.filter(isVisibleAndEnabled);
  if (usingUnscopedNativeFallback && validCandidates.length !== 1) return null;
  const exactTestIdCandidates = validCandidates.filter(candidate => candidate.getAttribute("data-testid") === "send-button");
  if (exactTestIdCandidates.length === 1) {
    const [button] = exactTestIdCandidates;
    if (button) return { kind: "button", button };
  }
  if (exactTestIdCandidates.length > 1) return null;
  if (validCandidates.length === 1) {
    const [button] = validCandidates;
    if (button) return { kind: "button", button };
  }
  if (validCandidates.length > 1) return null;
  if (options.allowFormFallback !== false && candidates.length === 0 && form) return { kind: "form", form };
  /* Synthetic Enter is intentionally not used as a primary send path. */
  return null;
}

function resolveNativeComposerSendTarget(
  document: Document,
  composer: HTMLElement,
  options: NativeComposerSendTargetOptions = {},
): NativeComposerSendTarget | null {
  const target = resolveComposerSubmitTarget(document, {
    allowFormFallback: false,
    allowUnscopedNativeFallback: options.allowUnscopedNativeFallback,
    expectedComposer: composer,
    requireRenderedButton: true,
  });
  return target?.kind === "button" ? { composer, button: target.button } : null;
}

export function isNativeComposerSendReady(document: Document): boolean {
  const composer = activeComposer(document);
  return Boolean(composer && resolveNativeComposerSendTarget(document, composer));
}

/**
 * Waits for the same composer to expose one stable native send button.
 * Readiness polling may repeat; the returned target must still be revalidated
 * immediately before its single submit invocation.
 */
export async function waitForNativeComposerSendTarget(
  document: Document,
  composer: HTMLElement,
  timeoutMs = 3000,
  options: NativeComposerSendTargetOptions = {},
): Promise<NativeComposerSendTarget | null> {
  const view = document.defaultView;
  // The caller supplies the ownership token.  Do not re-resolve the global
  // active composer here: a focused history editor or an unrelated second
  // editor must not invalidate an otherwise exact toolbar binding.
  if (!view
    || !composer.isConnected
    || composer.ownerDocument !== document
    || composer.closest("[data-message-author-role]")
    || !isUsableComposer(composer)) return null;

  return new Promise(resolve => {
    let settled = false;
    let frame: number | null = null;
    let timeout: number | null = null;
    let previousButton: HTMLButtonElement | null = null;
    const Observer = view.MutationObserver;
    const observer = typeof Observer === "function" ? new Observer(() => schedule()) : null;

    const finish = (target: NativeComposerSendTarget | null): void => {
      if (settled) return;
      settled = true;
      if (frame !== null) {
        if (view.cancelAnimationFrame) view.cancelAnimationFrame(frame);
        else view.clearTimeout(frame);
      }
      if (timeout !== null) view.clearTimeout(timeout);
      observer?.disconnect();
      resolve(target);
    };

    const check = (): void => {
      frame = null;
      if (settled) return;
      const target = resolveNativeComposerSendTarget(document, composer, options);
      if (target && (options.allowButtonReplacement || previousButton === target.button)) {
        finish(target);
        return;
      }
      previousButton = target?.button ?? null;
      schedule();
    };

    const schedule = (): void => {
      if (settled || frame !== null) return;
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(check);
      else frame = view.setTimeout(check, 16);
    };

    observer?.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-disabled", "aria-hidden", "disabled", "style", "class"],
    });
    timeout = view.setTimeout(() => finish(null), timeoutMs);
    check();
  });
}

export function submitNativeComposerTarget(
  document: Document,
  target: NativeComposerSendTarget,
  options: NativeComposerSendTargetOptions = {},
): boolean {
  const current = resolveNativeComposerSendTarget(document, target.composer, options);
  if (!current || (!options.allowButtonReplacement && current.button !== target.button)) return false;
  current.button.click();
  return true;
}

export function isComposerSendReady(document: Document): boolean {
  return resolveComposerSubmitTarget(document) !== null;
}

export function submitComposer(document: Document, expectedComposer?: ExpectedComposer): boolean {
  const target = resolveComposerSubmitTarget(document, expectedComposer ? { expectedComposer } : undefined);
  if (!target) return false;
  if (target.kind === "button") {
    target.button.click();
    return true;
  }
  if (typeof target.form.requestSubmit === "function") target.form.requestSubmit();
  else target.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  return true;
}

function modeLabel(mode: QuickActionClickMode): string {
  return mode === "send" ? "填入並送出" : "只填入，不送出";
}

function installQuickActionFillOnlySubmitGuard(
  document: Document,
  expectedComposer?: ExpectedComposer,
): () => void {
  const composer = expectedComposer ?? activeComposer(document);
  if (!composer || !composer.isConnected || composer.ownerDocument !== document) return () => undefined;

  const routeIdentity = documentRouteIdentity(document);
  const composerAnchor = composerMountAnchor(composer);
  let active = true;
  const bindingIsCurrent = (): boolean => active
    && composer.isConnected
    && documentRouteIdentity(document) === routeIdentity
    && composerMountAnchor(composer) === composerAnchor;
  const preventImplicitSubmit = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onNativeSendClick = (event: MouseEvent): void => {
    if (!bindingIsCurrent() || event.isTrusted || !(event.target instanceof Element)) return;
    const clickedButton = event.target.closest("button");
    if (!clickedButton) return;
    const target = resolveComposerSubmitTarget(document, {
      allowFormFallback: false,
      allowUnscopedNativeFallback: true,
      expectedComposer: composer,
    });
    if (target?.kind === "button" && target.button === clickedButton) preventImplicitSubmit(event);
  };
  const form = composer.closest("form")
    ?? ((composer as unknown as HTMLInputElement | HTMLTextAreaElement).form ?? null);
  const onNativeFormSubmit = (event: SubmitEvent): void => {
    if (bindingIsCurrent() && !event.isTrusted && form && event.target === form) {
      preventImplicitSubmit(event);
    }
  };

  document.addEventListener("click", onNativeSendClick, true);
  document.addEventListener("submit", onNativeFormSubmit, true);
  return () => {
    if (!active) return;
    active = false;
    document.removeEventListener("click", onNativeSendClick, true);
    document.removeEventListener("submit", onNativeFormSubmit, true);
  };
}

function runQuickActionFillOnlyEdit<T>(
  document: Document,
  composer: ExpectedComposer | undefined,
  edit: () => T,
): T {
  const releaseSubmitGuard = installQuickActionFillOnlySubmitGuard(document, composer);
  try {
    return edit();
  } finally {
    queueMicrotask(releaseSubmitGuard);
  }
}

function bindQuickActionCommandButton(
  button: HTMLButtonElement,
  action: QuickAction,
  mode: QuickActionClickMode,
  streaming: boolean,
  getAction: (actionId: string) => QuickAction | undefined,
  onBeforeInteraction: () => void,
  onCommand: (action: QuickAction, mode: QuickActionClickMode, selection: ComposerSelection | null, expectedComposer?: ExpectedComposer) => QuickActionCommandOutcome,
  consumeSelection: () => ComposerSelection | null,
  onCommandFeedback?: (result: QuickActionCommandResult) => void,
  expectedComposer?: ExpectedComposer,
): void {
  // The primary quick-action label is a fill-only control by contract. Keep
  // that invariant at the event boundary too, so a caller cannot accidentally
  // wire the main label to the send path.
  const commandMode: QuickActionClickMode = button.dataset.quickActionMain === "true"
    ? "fill"
    : mode;
  button.dataset.quickActionMode = commandMode;
  if (commandMode === "send" && streaming) {
    button.disabled = true;
    button.setAttribute("aria-label", `${action.label}：等待目前回答完成`);
    button.title = "等待目前回答完成";
    button.dataset.disabledReason = "streaming";
  }
  let sendInFlight = false;
  let sendBlockedUntil = 0;
  button.addEventListener("pointerdown", onBeforeInteraction);
  button.addEventListener("click", event => {
    if (commandMode === "fill") event.preventDefault();
    event.stopPropagation();
    if (button.disabled || (commandMode === "send" && (sendInFlight || Date.now() < sendBlockedUntil))) return;
    onBeforeInteraction();
    const command = () => onCommand(getAction(action.id) ?? action, commandMode, consumeSelection(), expectedComposer);
    if (commandMode !== "send") {
      deliverCommandFeedback(command(), onCommandFeedback);
      return;
    }
    sendInFlight = true;
    sendBlockedUntil = Date.now() + SEND_DEDUPE_WINDOW_MS;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    void Promise.resolve(command())
      .then(result => onCommandFeedback?.(result))
      .catch(() => onCommandFeedback?.({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" }))
      .finally(() => {
        const release = (): void => {
          sendInFlight = false;
          button.removeAttribute("aria-busy");
          if (button.dataset.disabledReason !== "streaming") button.disabled = false;
        };
        const remaining = sendBlockedUntil - Date.now();
        if (remaining > 0) {
          const view = button.ownerDocument.defaultView;
          if (view) view.setTimeout(release, remaining);
          else setTimeout(release, remaining);
        } else {
          release();
        }
      });
  });
}

function createModeButton(
  document: Document,
  action: QuickAction,
  mode: QuickActionClickMode,
  streaming: boolean,
  getAction: (actionId: string) => QuickAction | undefined,
  onBeforeInteraction: () => void,
  onCommand: (action: QuickAction, mode: QuickActionClickMode, selection: ComposerSelection | null, expectedComposer?: ExpectedComposer) => QuickActionCommandOutcome,
  consumeSelection: () => ComposerSelection | null,
  onCommandFeedback?: (result: QuickActionCommandResult) => void,
  expectedComposer?: ExpectedComposer,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "planloop-quick-action-mode";
  button.dataset.quickActionId = action.id;
  button.dataset.quickActionMode = mode;
  button.textContent = mode === "send" ? "↵" : "↓";
  const onceLabel = `一次${modeLabel(mode)}`;
  button.setAttribute("aria-label", `${action.label}：${onceLabel}`);
  button.title = onceLabel;
  bindQuickActionCommandButton(
    button,
    action,
    mode,
    streaming,
    getAction,
    onBeforeInteraction,
    onCommand,
    consumeSelection,
    onCommandFeedback,
    expectedComposer,
  );
  return button;
}

function updateActionLabelElement(element: HTMLElement, action: QuickAction): void {
  const displayLabel = action.displayLabel?.trim() || action.label;
  element.textContent = displayLabel;
  element.dataset.quickActionDisplayLabel = displayLabel;
  element.dataset.quickActionPrompt = action.prompt;
  element.title = `${action.label}（只填入，不送出）`;
  element.setAttribute("aria-label", `${displayLabel}；${action.label}（只填入，不送出）`);
}

function reportQuickActionResult(
  actionId: string,
  result: QuickActionCommandResult,
  callbacks: ToolbarCallbacks,
): void {
  callbacks.onQuickActionCommandResult?.(actionId, result);
  callbacks.onCommandFeedback?.(result);
}

function createQuickActionPinButton(
  document: Document,
  action: QuickAction,
  pinned: boolean,
  pinLimitReached: boolean,
  inline: boolean,
  onToggle: (actionId: string) => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = inline ? "planloop-quick-action-pin planloop-quick-action-pin-inline" : "planloop-quick-action-pin";
  button.dataset.quickActionId = action.id;
  button.dataset.quickActionPin = pinned ? "pinned" : "unpinned";
  button.textContent = "📌";
  button.disabled = !pinned && pinLimitReached;
  const label = pinned ? `取消釘選「${action.label}」` : `釘選「${action.label}」`;
  button.setAttribute("aria-label", button.disabled ? "最多只能釘選 5 個快捷操作" : label);
  button.title = button.disabled ? "最多只能釘選 5 個快捷操作" : label;
  button.setAttribute("aria-pressed", String(pinned));
  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    if (!button.disabled) onToggle(action.id);
  });
  return button;
}

function createQuickActionCommandGroup(
  document: Document,
  action: QuickAction,
  streaming: boolean,
  callbacks: ToolbarCallbacks,
  expectedComposer: ExpectedComposer | undefined,
  pinned: boolean,
  pinLimitReached: boolean,
  inlinePin: boolean,
  onPinToggle: (actionId: string) => void,
): HTMLElement {
  const group = document.createElement("div");
  group.className = inlinePin
    ? "planloop-quick-action-group planloop-quick-action-more-action"
    : "planloop-quick-action-group planloop-quick-action-priority-main";
  group.dataset.quickActionId = action.id;
  group.dataset.quickActionPinned = String(pinned);

  const label = document.createElement("button");
  label.type = "button";
  label.className = "planloop-quick-action-main";
  label.dataset.quickActionId = action.id;
  label.dataset.quickActionMain = "true";
  label.dataset.quickActionLabel = "true";
  updateActionLabelElement(label, action);
  const report = (result: QuickActionCommandResult): void => reportQuickActionResult(action.id, result, callbacks);
  bindQuickActionCommandButton(
    label,
    action,
    "fill",
    streaming,
    callbacks.getAction,
    callbacks.onBeforeInteraction,
    callbacks.onCommand,
    callbacks.consumeSelection,
    report,
    expectedComposer,
  );
  const sendButton = createModeButton(
    document,
    action,
    "send",
    streaming,
    callbacks.getAction,
    callbacks.onBeforeInteraction,
    callbacks.onCommand,
    callbacks.consumeSelection,
    report,
    expectedComposer,
  );
  const pinButton = createQuickActionPinButton(
    document,
    action,
    pinned,
    pinLimitReached,
    inlinePin,
    onPinToggle,
  );
  group.append(label, sendButton, pinButton);
  return group;
}

function createQuickActionMenuHeading(document: Document, label: string): HTMLElement {
  const heading = document.createElement("div");
  heading.className = "planloop-quick-action-menu-heading";
  heading.textContent = label;
  heading.setAttribute("role", "presentation");
  return heading;
}

function createPinnedQuickActionMenuRow(
  document: Document,
  action: QuickAction,
  pinLimitReached: boolean,
  onPinToggle: (actionId: string) => void,
): HTMLElement {
  const row = document.createElement("div");
  row.className = "planloop-quick-action-pinned-row";
  row.dataset.quickActionId = action.id;
  const label = document.createElement("span");
  label.className = "planloop-quick-action-pinned-name";
  label.textContent = action.label;
  label.title = action.label;
  row.append(label, createQuickActionPinButton(document, action, true, pinLimitReached, true, onPinToggle));
  return row;
}

function createClipboardGroup(
  document: Document,
  streaming: boolean,
  callbacks: ToolbarCallbacks,
  expectedComposer: ExpectedComposer,
): HTMLElement {
  const unavailable: QuickActionCommandResult = { status: "BLOCKED", reason: "CLIPBOARD_UNAVAILABLE" };
  const group = document.createElement("div");
  group.className = "planloop-quick-action-group planloop-clipboard-action";
  group.setAttribute(CLIPBOARD_ACTION_ATTRIBUTE, "true");
  group.dataset.quickActionId = CLIPBOARD_ACTION_ID;

  const label = document.createElement("button");
  label.type = "button";
  label.className = "planloop-quick-action-main";
  label.dataset.quickActionId = CLIPBOARD_ACTION_ID;
  label.dataset.quickActionMain = "true";
  label.dataset.quickActionMode = "fill";
  label.dataset.planloopClipboardMain = "true";
  label.dataset.planloopClipboardMode = "fill";
  label.textContent = "貼上剪貼簿";
  label.title = "只貼上剪貼簿文字或圖片，不送出（文字保留換行格式）";
  label.setAttribute("aria-label", "只貼上剪貼簿文字或圖片，不送出（文字保留換行格式）");

  const sendButton = document.createElement("button");
  sendButton.type = "button";
  sendButton.className = "planloop-quick-action-mode";
  sendButton.dataset.quickActionId = CLIPBOARD_ACTION_ID;
  sendButton.dataset.quickActionMode = "send";
  sendButton.dataset.planloopClipboardMode = "send";
  sendButton.textContent = "↵";
  sendButton.title = "貼上剪貼簿後送出";
  sendButton.setAttribute("aria-label", "貼上剪貼簿文字或圖片後送出");

  if (streaming) {
    sendButton.disabled = true;
    sendButton.title = "回答串流中，暫時不能送出";
    sendButton.setAttribute("aria-label", "貼上剪貼簿後送出：等待目前回答完成");
    sendButton.dataset.disabledReason = "streaming";
  }

  const bindClipboardCommand = (button: HTMLButtonElement, mode: QuickActionClickMode): void => {
    let inFlight = false;
    let blockedUntil = 0;
    button.addEventListener("pointerdown", callbacks.onBeforeInteraction);
    button.addEventListener("click", event => {
      if (button.disabled || inFlight || (mode === "send" && Date.now() < blockedUntil)) return;
      const activation: ClipboardActivation = {
        eventTrusted: event.isTrusted === true,
        userActivationActive: document.defaultView?.navigator.userActivation?.isActive === true,
      };
      event.stopPropagation();
      callbacks.onBeforeInteraction();
      inFlight = true;
      if (mode === "send") blockedUntil = Date.now() + SEND_DEDUPE_WINDOW_MS;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      void Promise.resolve(callbacks.onClipboardCommand?.(mode, callbacks.consumeSelection(), activation, expectedComposer) ?? unavailable)
        .then(result => {
          // Permission authorization is request-only. When it finishes, the
          // next trusted click starts a fresh paste transaction.
          if (mode === "send" && result.status === "BLOCKED" && result.reason === "CLIPBOARD_PERMISSION_RETRY") {
            blockedUntil = 0;
          }
          callbacks.onCommandFeedback?.(result);
        })
        .catch(() => callbacks.onCommandFeedback?.({ status: "BLOCKED", reason: "CLIPBOARD_UNAVAILABLE" }))
        .finally(() => {
          const release = (): void => {
            inFlight = false;
            button.removeAttribute("aria-busy");
            if (button.dataset.disabledReason !== "streaming") button.disabled = false;
          };
          const remaining = blockedUntil - Date.now();
          if (remaining > 0) {
            const view = button.ownerDocument.defaultView;
            if (view) view.setTimeout(release, remaining);
            else setTimeout(release, remaining);
          } else {
            release();
          }
        });
    });
  };

  bindClipboardCommand(label, "fill");
  bindClipboardCommand(sendButton, "send");
  group.append(label, sendButton);
  return group;
}

const quickActionToolbarCleanupByElement = new WeakMap<HTMLElement, () => void>();

function removeQuickActionToolbar(toolbar: HTMLElement): void {
  quickActionToolbarCleanupByElement.get(toolbar)?.();
  quickActionToolbarCleanupByElement.delete(toolbar);
  toolbar.remove();
}

function createToolbar(
  document: Document,
  anchor: HTMLElement,
  actions: readonly QuickAction[],
  collapsed: boolean,
  streaming: boolean,
  callbacks: ToolbarCallbacks,
  expectedComposer?: ExpectedComposer,
): HTMLElement | null {
  const validActions = enabledActions(actions);

  const container = document.createElement("section");
  container.dataset.planloopOwned = "quick-actions";
  container.dataset.planloopQuickActions = "true";
  container.dataset.planloopQuickActionLocation = "composer";
  container.className = "planloop-quick-action-panel planloop-quick-action-panel-composer";

  const toolbarLabel = "輸入快捷鈕";

  const collapse = document.createElement("button");
  collapse.type = "button";
  collapse.className = "planloop-quick-action-collapse";
  collapse.dataset.planloopQuickActionCollapse = "composer";
  collapse.setAttribute("aria-controls", "planloop-quick-actions-composer-content");

  const content = document.createElement("div");
  content.id = "planloop-quick-actions-composer-content";
  content.dataset.planloopQuickActionsContent = "true";
  content.className = "planloop-quick-action-content";
  content.setAttribute("role", "toolbar");
  content.setAttribute("aria-label", toolbarLabel);

  const actionScroller = document.createElement("div");
  actionScroller.className = "planloop-quick-action-ordinary-scroll";
  actionScroller.dataset.planloopQuickActionOrdinaryScroll = "true";
  actionScroller.setAttribute("role", "group");
  actionScroller.setAttribute("aria-label", "主要快捷操作");

  const moreControl = document.createElement("div");
  moreControl.className = "planloop-quick-action-more-control";
  const moreButton = document.createElement("button");
  moreButton.type = "button";
  moreButton.className = "planloop-quick-action-more-button";
  const moreLabel = document.createElement("span");
  moreLabel.className = "planloop-quick-action-more-label";
  moreLabel.textContent = "更多";
  const moreChevron = document.createElement("span");
  moreChevron.className = "planloop-quick-action-more-chevron";
  moreChevron.setAttribute("aria-hidden", "true");
  moreChevron.textContent = "⌄";
  moreButton.append(moreLabel, moreChevron);
  moreButton.setAttribute("aria-label", "更多快捷操作與釘選管理");
  moreButton.setAttribute("aria-expanded", "false");
  moreButton.setAttribute("aria-controls", "planloop-quick-action-more-menu");
  const moreMenu = document.createElement("div");
  moreMenu.id = "planloop-quick-action-more-menu";
  moreMenu.className = "planloop-quick-action-more-menu";
  moreMenu.setAttribute("role", "region");
  moreMenu.setAttribute("aria-label", "更多快捷操作");
  moreMenu.hidden = true;
  let moreOpen = false;
  let dismissListenersAttached = false;
  let toolbarRemovalObserver: MutationObserver | null = null;
  const removeMoreMenuDismissListeners = (): void => {
    if (dismissListenersAttached) {
      document.removeEventListener("pointerdown", onDocumentPointerDown, true);
      document.removeEventListener("keydown", onDocumentKeyDown, true);
      dismissListenersAttached = false;
    }
    toolbarRemovalObserver?.disconnect();
    toolbarRemovalObserver = null;
  };
  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (!moreOpen || event.composedPath().includes(moreControl)) return;
    updateMoreMenuState(false);
  };
  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !moreOpen) return;
    event.preventDefault();
    updateMoreMenuState(false);
    moreButton.focus();
  };
  const addMoreMenuDismissListeners = (): void => {
    if (!dismissListenersAttached) {
      document.addEventListener("pointerdown", onDocumentPointerDown, true);
      document.addEventListener("keydown", onDocumentKeyDown, true);
      dismissListenersAttached = true;
    }
    if (!toolbarRemovalObserver) {
      const Observer = document.defaultView?.MutationObserver;
      if (Observer && document.documentElement) {
        toolbarRemovalObserver = new Observer(() => {
          if (!container.isConnected) updateMoreMenuState(false);
        });
        toolbarRemovalObserver.observe(document.documentElement, { childList: true, subtree: true });
      }
    }
  };
  const positionMoreMenu = (): void => {
    const viewportHeight = document.documentElement.clientHeight
      || document.defaultView?.innerHeight
      || 0;
    const buttonRect = moreButton.getBoundingClientRect();
    if (viewportHeight <= 0 || (buttonRect.height === 0 && buttonRect.top === 0 && buttonRect.bottom === 0)) {
      return;
    }

    const menuHeight = moreMenu.getBoundingClientRect().height;
    const availableAbove = Math.max(0, buttonRect.top - 8);
    const availableBelow = Math.max(0, viewportHeight - buttonRect.bottom - 8);
    const canFitAbove = availableAbove >= menuHeight;
    const placeBelow = !canFitAbove && availableBelow > availableAbove;
    const availableHeight = placeBelow ? availableBelow : availableAbove;
    const maxMenuHeight = Math.min(viewportHeight * 0.58, 440);

    moreMenu.dataset.placement = placeBelow ? "bottom" : "top";
    moreMenu.style.maxHeight = `${Math.min(maxMenuHeight, availableHeight)}px`;
  };
  const updateMoreMenuState = (open: boolean): void => {
    moreOpen = open;
    moreMenu.hidden = !open;
    container.dataset.planloopQuickActionMoreOpen = String(open);
    moreButton.setAttribute("aria-expanded", String(open));
    if (open) {
      addMoreMenuDismissListeners();
      positionMoreMenu();
    }
    else {
      removeMoreMenuDismissListeners();
      moreMenu.dataset.placement = "top";
      moreMenu.style.removeProperty("max-height");
    }
  };
  moreButton.addEventListener("click", () => {
    updateMoreMenuState(!moreOpen);
  });
  moreControl.append(moreButton, moreMenu);
  quickActionToolbarCleanupByElement.set(container, () => updateMoreMenuState(false));

  let priorityState: QuickActionPriorityUiState = callbacks.getQuickActionPriorityState?.() ?? {
    pinnedIds: [],
    usage: {},
    orderedActionIds: validActions.map(action => action.id),
  };

  const togglePin = (actionId: string): void => {
    const toggle = callbacks.onQuickActionPinToggle;
    if (!toggle) return;
    void toggle(actionId).then(updated => {
      if (!updated) return;
      priorityState = callbacks.getQuickActionPriorityState?.() ?? priorityState;
      renderPriorityActions();
    });
  };

  const renderPriorityActions = (): void => {
    const latestState = callbacks.getQuickActionPriorityState?.();
    if (latestState) priorityState = latestState;
    const byId = new Map(validActions.map(action => [action.id, action] as const));
    const orderedIds = [...new Set(priorityState.orderedActionIds)];
    const orderedActions = [
      ...orderedIds.map(actionId => byId.get(actionId)).filter((action): action is QuickAction => Boolean(action)),
      ...validActions.filter(action => !orderedIds.includes(action.id)),
    ];
    const pinnedIds = new Set(priorityState.pinnedIds);
    const pinnedActions = priorityState.pinnedIds
      .map(actionId => byId.get(actionId))
      .filter((action): action is QuickAction => Boolean(action));
    const mainActions = orderedActions.slice(0, 5);
    const mainIds = new Set(mainActions.map(action => action.id));
    const overflowActions = orderedActions.filter(action => !mainIds.has(action.id) && !pinnedIds.has(action.id));
    const commonActions = overflowActions.filter(action => {
      const count = priorityState.usage[action.id];
      return typeof count === "number" && Number.isFinite(count) && Number.isInteger(count) && count > 0;
    });
    const otherActions = overflowActions.filter(action => !commonActions.includes(action));
    const pinLimitReached = priorityState.pinnedIds.length >= QUICK_ACTION_PIN_LIMIT;

    actionScroller.replaceChildren();
    for (const action of mainActions) {
      actionScroller.append(createQuickActionCommandGroup(
        document,
        action,
        streaming,
        callbacks,
        expectedComposer,
        pinnedIds.has(action.id),
        pinLimitReached,
        false,
        togglePin,
      ));
    }

    moreMenu.replaceChildren();
    if (pinnedActions.length > 0) {
      moreMenu.append(createQuickActionMenuHeading(document, "📌 已釘選"));
      for (const action of pinnedActions) {
        moreMenu.append(createPinnedQuickActionMenuRow(document, action, pinLimitReached, togglePin));
      }
    }
    if (commonActions.length > 0) {
      moreMenu.append(createQuickActionMenuHeading(document, "常用"));
      for (const action of commonActions) {
        moreMenu.append(createQuickActionCommandGroup(
          document,
          action,
          streaming,
          callbacks,
          expectedComposer,
          false,
          pinLimitReached,
          true,
          togglePin,
        ));
      }
    }
    if (otherActions.length > 0) {
      moreMenu.append(createQuickActionMenuHeading(document, "其他"));
      for (const action of otherActions) {
        moreMenu.append(createQuickActionCommandGroup(
          document,
          action,
          streaming,
          callbacks,
          expectedComposer,
          false,
          pinLimitReached,
          true,
          togglePin,
        ));
      }
    }
    if (pinnedActions.length === 0 && overflowActions.length === 0) {
      const empty = document.createElement("div");
      empty.className = "planloop-quick-action-menu-empty";
      empty.textContent = "沒有其他快捷操作";
      moreMenu.append(empty);
    }
    updateMoreMenuState(moreOpen);
  };

  renderPriorityActions();
  content.append(actionScroller, moreControl);

  const updateCollapse = (nextCollapsed: boolean): void => {
    content.hidden = nextCollapsed;
    collapse.setAttribute("aria-expanded", String(!nextCollapsed));
    collapse.textContent = nextCollapsed ? "⌃" : "⌄";
    collapse.setAttribute("aria-label", nextCollapsed ? `展開${toolbarLabel}` : `收合${toolbarLabel}`);
    collapse.title = collapse.getAttribute("aria-label")!;
    container.dataset.planloopCollapsed = String(nextCollapsed);
  };

  collapse.addEventListener("click", () => {
    const nextCollapsed = !content.hidden;
    updateCollapse(nextCollapsed);
    callbacks.onCollapseChange(nextCollapsed);
  });

  if (expectedComposer) content.append(createClipboardGroup(document, streaming, callbacks, expectedComposer));

  container.append(content, collapse);
  updateCollapse(collapsed);
  for (const existing of document.querySelectorAll<HTMLElement>('[data-planloop-quick-actions="true"]')) {
    removeQuickActionToolbar(existing);
  }
  anchor.before(container);
  return container;
}

function assistantMessageFromTarget(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const message = target.closest<HTMLElement>(`${SELECTORS.message}[data-message-author-role='assistant']`);
  return message && root.contains(message) ? message : null;
}

export function isRectInViewport(rect: Pick<DOMRect, "top" | "right" | "bottom" | "left">, viewportWidth: number, viewportHeight: number): boolean {
  return rect.right > 0 && rect.left < viewportWidth && rect.bottom > 0 && rect.top < viewportHeight;
}

export function isMessageOccluded(message: HTMLElement, anchorX: number, anchorY: number, document: Document): boolean {
  const hitChain = document.elementsFromPoint?.(anchorX, anchorY) ?? [];
  const meaningfulHit = hitChain.find(element => !element.closest?.("[data-planloop-owned], [data-planloop-pin-control]"));
  return Boolean(meaningfulHit && meaningfulHit !== message && !message.contains(meaningfulHit));
}

export function isPinEligible(message: HTMLElement, document: Document): boolean {
  const view = document.defaultView;
  if (!view || !message.isConnected || message.dataset.messageAuthorRole !== "assistant" || !message.dataset.messageId?.trim()) return false;
  const style = view.getComputedStyle(message);
  if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") return false;
  const rect = message.getBoundingClientRect();
  if (!isRectInViewport(rect, view.innerWidth, view.innerHeight)) return false;
  const anchorX = Math.max(1, Math.min(view.innerWidth - 1, rect.right - 44));
  const anchorY = Math.max(1, Math.min(view.innerHeight - 1, rect.top + 8));
  return !isMessageOccluded(message, anchorX, anchorY, document);
}

export function createQuickActionUi(
  document: Document,
  root: HTMLElement,
  latestAssistant: HTMLElement | null,
  actions: readonly QuickAction[],
  collapseState: { composer: boolean },
  streaming: boolean,
  callbacks: QuickActionUiCallbacks,
): QuickActionUiHandle {
  let pendingSelection: ComposerSelection | null = null;
  const rememberSelection = (): void => {
    const selection = captureComposerSelection(document);
    if (selection) pendingSelection = selection;
  };
  const consumeSelection = (): ComposerSelection | null => {
    const selection = pendingSelection;
    pendingSelection = null;
    return selection;
  };
  let composerToolbar: HTMLElement | null = null;
  let pinRecalculateRaf: number | null = null;
  const stopCompositionTracking = trackComposition(document);

  const toolbarCallbacks: ToolbarCallbacks = {
    getAction: actionId => actions.find(action => action.id === actionId),
    onBeforeInteraction: rememberSelection,
    consumeSelection,
    onCommand: callbacks.onCommand,
    onClipboardCommand: callbacks.onClipboardCommand,
    onCommandFeedback: callbacks.onCommandFeedback,
    getQuickActionPriorityState: callbacks.getQuickActionPriorityState,
    onQuickActionPinToggle: callbacks.onQuickActionPinToggle,
    onQuickActionCommandResult: callbacks.onQuickActionCommandResult,
    onCollapseChange: callbacks.onToolbarCollapseChange,
  };

  const composerMount = activeComposerMount(document);
  const composer = composerMount?.composer ?? null;
  const composerAnchor = composerMount?.anchor ?? null;
  composerToolbar = composerAnchor
    ? createToolbar(
      document,
      composerAnchor,
      actions,
      collapseState.composer,
      streaming,
      toolbarCallbacks,
      composer ?? undefined,
    )
    : null;

  let toolbarLayoutFrame: number | null = null;
  let toolbarLayoutFrameType: "raf" | "timeout" | null = null;
  let toolbarGeometryObserver: ResizeObserver | null = null;
  let composerMountObserver: MutationObserver | null = null;
  let appliedToolbarTranslateX = 0;
  let toolbarLayoutDisposed = false;

  const resetToolbarGeometry = (): void => {
    composerToolbar?.style.removeProperty("width");
    composerToolbar?.style.removeProperty("transform");
    appliedToolbarTranslateX = 0;
  };

  const updateToolbarLayout = (): void => {
    toolbarLayoutFrame = null;
    toolbarLayoutFrameType = null;
    if (toolbarLayoutDisposed) return;
    if (!composerToolbar || !composerToolbar.isConnected || !composerAnchor || !root.contains(composerAnchor)) {
      resetToolbarGeometry();
      return;
    }
    const viewportWidth = document.documentElement.clientWidth;
    const composerRect = composerAnchor.getBoundingClientRect();
    const composerFitsViewport = Number.isFinite(composerRect.left)
      && Number.isFinite(composerRect.right)
      && Number.isFinite(composerRect.width)
      && composerRect.width > 0
      && composerRect.left >= 0
      && composerRect.right <= viewportWidth;
    const target = composerFitsViewport
      ? { left: composerRect.left, width: composerRect.width }
      : calculateResponsiveToolbarBounds(viewportWidth, composerRect);
    if (!target) {
      resetToolbarGeometry();
      return;
    }

    composerToolbar.style.width = `${target.width}px`;
    const renderedRect = composerToolbar.getBoundingClientRect();
    const nextTranslateX = calculateToolbarTranslateX(
      target.left,
      renderedRect.left,
      appliedToolbarTranslateX,
    );
    if (nextTranslateX === null) {
      resetToolbarGeometry();
      return;
    }
    composerToolbar.style.transform = `translateX(${nextTranslateX}px)`;
    appliedToolbarTranslateX = nextTranslateX;
  };

  const scheduleToolbarLayout = (): void => {
    if (toolbarLayoutDisposed || !composerToolbar || toolbarLayoutFrame !== null) return;
    const view = document.defaultView;
    if (view?.requestAnimationFrame) {
      toolbarLayoutFrameType = "raf";
      toolbarLayoutFrame = view.requestAnimationFrame(updateToolbarLayout);
    } else if (view) {
      toolbarLayoutFrameType = "timeout";
      toolbarLayoutFrame = view.setTimeout(updateToolbarLayout, 0);
    } else {
      updateToolbarLayout();
    }
  };

  const MutationObserverConstructor = document.defaultView?.MutationObserver;
  if (composerAnchor && MutationObserverConstructor) {
    composerMountObserver = new MutationObserverConstructor(records => {
      const mountChanged = records.some(record =>
        [...record.addedNodes, ...record.removedNodes].some(containsComposerBoundary),
      );
      if (mountChanged) callbacks.onComposerMountChange?.();
    });
    const observedTargets = new Set<Node>([composerAnchor]);
    if (composerAnchor.parentElement) observedTargets.add(composerAnchor.parentElement);
    for (const target of observedTargets) {
      composerMountObserver.observe(target, { childList: true, subtree: target === composerAnchor });
    }
  }

  const pin = document.createElement("button");
  pin.type = "button";
  pin.dataset.planloopOwned = "quick-actions";
  pin.dataset.planloopPinControl = "true";
  pin.hidden = true;
  pin.className = "planloop-pin-control";
  pin.setAttribute("aria-label", "收藏 GPT 回覆");
  document.body.append(pin);

  let activeMessage: HTMLElement | null = null;
  let hidden = false;
  const isInsidePin = (target: EventTarget | null): boolean => target instanceof Node && (target === pin || pin.contains(target));
  const isInsideActiveMessageShell = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node) || !activeMessage) return false;
    const shell = activeMessage.parentElement;
    return Boolean(shell && shell !== root && shell.contains(target));
  };

  const hidePin = (): void => {
    activeMessage = null;
    pin.hidden = true;
    hidden = true;
  };

  const recalculatePin = (): void => {
    if (pinRecalculateRaf !== null) return;
    const view = document.defaultView;
    const callback = (() => {
      pinRecalculateRaf = null;
      if (!activeMessage || !callbacks.canPin(activeMessage) || !isPinEligible(activeMessage, document)) {
        hidePin();
        return;
      }
      const rect = activeMessage.getBoundingClientRect();
      pin.disabled = false;
      pin.style.left = `${Math.max(8, Math.min((document.defaultView?.innerWidth ?? window.innerWidth) - 100, rect.right - 88))}px`;
      pin.style.top = `${Math.max(8, rect.top - 40)}px`;
      pin.hidden = false;
      hidden = false;
    }) as FrameRequestCallback;
    pinRecalculateRaf = view ? view.requestAnimationFrame(callback) : window.setTimeout(callback, 0);
  };

  const handle: QuickActionUiHandle = {
    isMountedTo: mount => {
      const nextComposer = mount?.composer ?? null;
      const nextAnchor = mount?.anchor ?? null;
      if (composer !== nextComposer || composerAnchor !== nextAnchor) return false;
      if (!composerAnchor) return composerToolbar === null;
      return Boolean(composerToolbar?.isConnected
        && composerAnchor.isConnected
        && composerToolbar.parentElement === composerAnchor.parentElement
        && composerToolbar.nextElementSibling === composerAnchor);
    },
    dispose: () => {
      toolbarLayoutDisposed = true;
      if (composerToolbar) removeQuickActionToolbar(composerToolbar);
      pin.remove();
      stopCompositionTracking();
      toolbarGeometryObserver?.disconnect();
      toolbarGeometryObserver = null;
      composerMountObserver?.disconnect();
      composerMountObserver = null;
      if (toolbarLayoutFrame !== null) {
        const view = document.defaultView;
        if (toolbarLayoutFrameType === "raf") view?.cancelAnimationFrame(toolbarLayoutFrame);
        else if (view) view.clearTimeout(toolbarLayoutFrame);
        toolbarLayoutFrame = null;
        toolbarLayoutFrameType = null;
      }
      resetToolbarGeometry();
      root.removeEventListener("pointerover", onPointerOver, true);
      root.removeEventListener("pointerout", onPointerOut, true);
      root.removeEventListener("focusin", onFocusIn, true);
      root.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize, true);
      document.removeEventListener("visibilitychange", onVisibilityChange, true);
      if (pinRecalculateRaf !== null) {
        (document.defaultView?.cancelAnimationFrame ?? window.clearTimeout)(pinRecalculateRaf);
        pinRecalculateRaf = null;
      }
      activeMessage = null;
      hidden = true;
    },
  };

  const updatePin = (message: HTMLElement): void => {
    if (!callbacks.canPin(message) || !isPinEligible(message, document)) {
      hidePin();
      return;
    }
    activeMessage = message;
    const id = message.dataset.messageId?.trim();
    pin.disabled = false;
    pin.textContent = id && callbacks.isPinned(message) ? "取消收藏" : "收藏";
    pin.title = id
      ? (callbacks.isPinned(message) ? "取消收藏此 GPT 回覆" : "收藏這則 GPT 回覆；之後可從 PlanLoop 面板查看")
      : "此回覆沒有穩定 ID，無法收藏";
    recalculatePin();
  };

  const onPointerOver = (event: PointerEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    if (message) updatePin(message);
    else if (!isInsideActiveMessageShell(event.target)) hidePin();
  };
  const onPointerOut = (event: PointerEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    const nextTarget = event.relatedTarget;
    if (message && !(nextTarget instanceof Node && message.contains(nextTarget)) && !isInsidePin(nextTarget) && !isInsideActiveMessageShell(nextTarget)) hidePin();
  };
  const onFocusIn = (event: FocusEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    if (message) updatePin(message);
    else if (!isInsideActiveMessageShell(event.target)) hidePin();
  };
  const onFocusOut = (event: FocusEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    const nextTarget = event.relatedTarget;
    if (message && !(nextTarget instanceof Node && message.contains(nextTarget)) && !isInsidePin(nextTarget) && !isInsideActiveMessageShell(nextTarget)) hidePin();
  };
  const onScroll = (): void => {
    if (activeMessage && !hidden) recalculatePin();
  };
  const onResize = (): void => {
    scheduleToolbarLayout();
    if (activeMessage && !hidden) recalculatePin();
  };
  const onVisibilityChange = (): void => {
    if (document.hidden) hidePin();
  };

  root.addEventListener("pointerover", onPointerOver, true);
  root.addEventListener("pointerout", onPointerOut, true);
  root.addEventListener("focusin", onFocusIn, true);
  root.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize, true);
  document.addEventListener("visibilitychange", onVisibilityChange, true);
  // ResizeObserver intentionally watches only the verified root and composer
  // anchor. The resize event covers viewport changes; position-only host shifts
  // are not claimed here without a corresponding size change.
  const ResizeObserverConstructor = document.defaultView?.ResizeObserver;
  if (ResizeObserverConstructor && composerToolbar) {
    toolbarGeometryObserver = new ResizeObserverConstructor(() => scheduleToolbarLayout());
    toolbarGeometryObserver.observe(root);
    if (composerAnchor && root.contains(composerAnchor) && composerAnchor !== root) {
      toolbarGeometryObserver.observe(composerAnchor);
    }
  }
  scheduleToolbarLayout();
  pin.addEventListener("click", () => {
    if (activeMessage && !pin.disabled) callbacks.onTogglePin(activeMessage);
  });

  return handle;
}
