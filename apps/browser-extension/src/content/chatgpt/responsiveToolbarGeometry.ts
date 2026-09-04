export interface ResponsiveToolbarRect {
  left: number;
  right: number;
  width: number;
}

export interface ResponsiveToolbarBounds {
  left: number;
  right: number;
  width: number;
  safeMargin: number;
}

const MIN_SAFE_MARGIN = 12;
const MAX_SAFE_MARGIN = 32;
const SAFE_MARGIN_RATIO = 0.02;

export function validateResponsiveToolbarRect(rect: ResponsiveToolbarRect | null | undefined): rect is ResponsiveToolbarRect {
  return Boolean(
    rect
      && Number.isFinite(rect.left)
      && Number.isFinite(rect.right)
      && Number.isFinite(rect.width)
      && rect.width > 0
      && rect.right > rect.left,
  );
}

export function responsiveToolbarSafeMargin(viewportWidth: number): number | null {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
  return Math.min(MAX_SAFE_MARGIN, Math.max(MIN_SAFE_MARGIN, viewportWidth * SAFE_MARGIN_RATIO));
}

/**
 * Computes the full-bleed toolbar target from the verified conversation root
 * and the current viewport. The root is the only host geometry authority;
 * screenshot coordinates and host-private selectors are intentionally absent.
 */
export function calculateResponsiveToolbarBounds(
  viewportWidth: number,
  mainRect: ResponsiveToolbarRect | null | undefined,
): ResponsiveToolbarBounds | null {
  if (!validateResponsiveToolbarRect(mainRect)) return null;
  const safeMargin = responsiveToolbarSafeMargin(viewportWidth);
  if (safeMargin === null) return null;

  const left = Math.max(0, mainRect.left) + safeMargin;
  const right = Math.min(viewportWidth, mainRect.right) - safeMargin;
  if (!(right > left)) return null;

  return { left, right, width: right - left, safeMargin };
}

/**
 * Computes the next physical translation while accounting for the translation
 * already applied to the extension-owned toolbar. This keeps repeated
 * ResizeObserver/resize passes idempotent instead of alternating between an
 * offset and zero.
 */
export function calculateToolbarTranslateX(
  targetLeft: number,
  renderedToolbarLeft: number,
  currentTranslateX: number,
): number | null {
  if (![targetLeft, renderedToolbarLeft, currentTranslateX].every(Number.isFinite)) return null;
  const untranslatedLeft = renderedToolbarLeft - currentTranslateX;
  const nextTranslateX = targetLeft - untranslatedLeft;
  return Number.isFinite(nextTranslateX) ? nextTranslateX : null;
}
