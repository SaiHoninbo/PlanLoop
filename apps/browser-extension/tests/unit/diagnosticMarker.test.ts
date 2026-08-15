import { describe, expect, it } from "vitest";
import { clearOptionalDiagnosticMarkerDetails, setDiagnosticMarker } from "../../src/content/chatgpt/diagnosticMarker.js";
import { JSDOM } from "jsdom";

describe("diagnostic marker", () => {
  it("keeps optional details absent by default and clears them when disabled", () => {
    const document = new JSDOM("<!doctype html><html><body></body></html>").window.document;
    const marker = setDiagnosticMarker(document, "ACTIVE", false);
    marker.dataset.planloopObserverCallbacks = "3";
    clearOptionalDiagnosticMarkerDetails(marker);
    expect(marker.dataset.planloopCompanionMarker).toBe("planloop-companion");
    expect(marker.dataset.planloopState).toBe("ACTIVE");
    expect(marker.dataset.planloopObserverCallbacks).toBeUndefined();
    expect(marker.dataset.planloopBuildHash).toBeUndefined();
  });

  it("reuses one marker and writes optional details only when enabled", () => {
    const document = new JSDOM("<!doctype html><html><body></body></html>").window.document;
    const first = setDiagnosticMarker(document, "ACTIVE", true);
    const second = setDiagnosticMarker(document, "RESTORED", true);
    expect(second).toBe(first);
    expect(document.querySelectorAll("[data-planloop-companion-marker]")).toHaveLength(1);
    expect(second.dataset.planloopState).toBe("RESTORED");
  });
});
