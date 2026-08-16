import { describe, expect, it } from "vitest";
import {
  asPanelWindowId,
  nextPanelBindingGeneration,
  resolveUniquePanelWindowId,
  shouldCommitPanelBinding,
} from "../../src/background/panelWindowBinding.js";

describe("panel window binding", () => {
  it("accepts only non-negative integer window identities", () => {
    expect(asPanelWindowId(12)).toBe(12);
    expect(asPanelWindowId(0)).toBe(0);
    expect(asPanelWindowId(undefined)).toBeUndefined();
    expect(asPanelWindowId("12")).toBeUndefined();
    expect(asPanelWindowId(-1)).toBeUndefined();
    expect(asPanelWindowId(1.5)).toBeUndefined();
  });

  it("advances a generation for every new asynchronous bind", () => {
    expect(nextPanelBindingGeneration(0)).toBe(1);
    expect(nextPanelBindingGeneration(4)).toBe(5);
  });

  it("fails closed for missing or ambiguous window identity", () => {
    expect(resolveUniquePanelWindowId(undefined, [7])).toBeUndefined();
    expect(resolveUniquePanelWindowId(7, [])).toBeUndefined();
    expect(resolveUniquePanelWindowId(7, [7, 7])).toBeUndefined();
    expect(resolveUniquePanelWindowId(7, [8])).toBeUndefined();
    expect(resolveUniquePanelWindowId(7, [7])).toBe(7);
  });

  it("rejects an obsolete asynchronous result", () => {
    expect(shouldCommitPanelBinding({
      connectionLive: true,
      currentGeneration: 2,
      requestGeneration: 1,
      currentWindowId: 7,
      requestWindowId: 7,
    })).toBe(false);
  });

  it("rejects a result after disconnect or window rebinding", () => {
    expect(shouldCommitPanelBinding({
      connectionLive: false,
      currentGeneration: 1,
      requestGeneration: 1,
      currentWindowId: 7,
      requestWindowId: 7,
    })).toBe(false);
    expect(shouldCommitPanelBinding({
      connectionLive: true,
      currentGeneration: 1,
      requestGeneration: 1,
      currentWindowId: 8,
      requestWindowId: 7,
    })).toBe(false);
  });

  it("accepts only the current live bind for the same window", () => {
    expect(shouldCommitPanelBinding({
      connectionLive: true,
      currentGeneration: 3,
      requestGeneration: 3,
      currentWindowId: 7,
      requestWindowId: 7,
    })).toBe(true);
  });
});
