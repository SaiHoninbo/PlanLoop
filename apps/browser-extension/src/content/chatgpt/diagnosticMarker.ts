import { NAMESPACE, type DiagnosticCode } from "../../shared/diagnostics.js";

export const OPTIONAL_DIAGNOSTIC_ATTRIBUTES = [
  "planloopBuildHash",
  "planloopObserverCallbacks",
  "planloopObserverWorkMs",
  "planloopLastReconcileMs",
  "planloopRetainedMessages",
  "planloopCollapseThreshold",
  "planloopMutationDebounceMs",
  "planloopSkipStreaming",
  "planloopBuildId",
] as const;

export function clearOptionalDiagnosticMarkerDetails(marker: HTMLElement): void {
  for (const attribute of OPTIONAL_DIAGNOSTIC_ATTRIBUTES) delete marker.dataset[attribute];
}

export function setDiagnosticMarker(
  document: Document,
  code: DiagnosticCode,
  diagnosticsEnabled = false,
): HTMLElement {
  let marker = document.querySelector<HTMLElement>("[data-planloop-companion-marker]");
  if (!marker) {
    marker = document.createElement("meta");
    marker.dataset.planloopCompanionMarker = NAMESPACE;
    document.documentElement.append(marker);
  }
  marker.dataset.planloopState = code;
  if (diagnosticsEnabled) marker.dataset.planloopBuildHash = typeof __PLANLOOP_BUILD_HASH__ === "string" ? __PLANLOOP_BUILD_HASH__ : "test";
  else clearOptionalDiagnosticMarkerDetails(marker);
  return marker;
}
