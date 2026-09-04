import { describe, expect, it } from "vitest";
import {
  calculateResponsiveToolbarBounds,
  calculateToolbarTranslateX,
  responsiveToolbarSafeMargin,
  validateResponsiveToolbarRect,
  type ResponsiveToolbarRect,
} from "../../src/content/chatgpt/responsiveToolbarGeometry.js";

function rect(left: number, right: number, width = right - left): ResponsiveToolbarRect {
  return { left, right, width };
}

describe("responsive toolbar geometry", () => {
  it("clamps the safe margin to the configured fluid range", () => {
    expect(responsiveToolbarSafeMargin(400)).toBe(12);
    expect(responsiveToolbarSafeMargin(1_000)).toBe(20);
    expect(responsiveToolbarSafeMargin(2_000)).toBe(32);
    expect(responsiveToolbarSafeMargin(0)).toBeNull();
    expect(responsiveToolbarSafeMargin(Number.NaN)).toBeNull();
  });

  it("computes main and viewport intersection with symmetric safe margins", () => {
    expect(calculateResponsiveToolbarBounds(2_000, rect(-100, 1_700))).toEqual({
      left: 32,
      right: 1_668,
      width: 1_636,
      safeMargin: 32,
    });
    expect(calculateResponsiveToolbarBounds(1_000, rect(100, 900))).toEqual({
      left: 120,
      right: 880,
      width: 760,
      safeMargin: 20,
    });
  });

  it("fails open for invalid or unusable rectangles", () => {
    const invalidRects: Array<ResponsiveToolbarRect | null> = [
      null,
      rect(0, 0, 0),
      rect(100, 50, -50),
      rect(Number.NaN, 100, 100),
      rect(0, Number.POSITIVE_INFINITY, 100),
    ];
    for (const candidate of invalidRects) {
      expect(validateResponsiveToolbarRect(candidate)).toBe(false);
      expect(calculateResponsiveToolbarBounds(1_000, candidate)).toBeNull();
    }
    expect(calculateResponsiveToolbarBounds(0, rect(0, 1_000))).toBeNull();
  });

  it("keeps translation idempotent after a previous transform was applied", () => {
    const first = calculateToolbarTranslateX(200, 500, 0);
    expect(first).toBe(-300);

    const second = calculateToolbarTranslateX(200, 200, first!);
    expect(second).toBe(-300);
  });

  it("recalculates from the untranslated base when the host moves", () => {
    const previous = calculateToolbarTranslateX(200, 500, 0);
    expect(previous).toBe(-300);

    const next = calculateToolbarTranslateX(300, 260, previous!);
    expect(next).toBe(-260);
  });

  it("fails open when translation inputs are invalid", () => {
    expect(calculateToolbarTranslateX(Number.NaN, 500, 0)).toBeNull();
    expect(calculateToolbarTranslateX(200, Number.POSITIVE_INFINITY, 0)).toBeNull();
    expect(calculateToolbarTranslateX(200, 500, Number.NEGATIVE_INFINITY)).toBeNull();
  });
});
