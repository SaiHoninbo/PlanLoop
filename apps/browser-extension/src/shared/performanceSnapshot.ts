import type { PerformanceSnapshot, PerformanceSnapshotPayload } from "./panelProtocol.js";

export function isValidPerformanceSnapshotPayload(payload: PerformanceSnapshotPayload | null | undefined): payload is PerformanceSnapshotPayload {
  if (!payload || typeof payload !== "object") return false;
  const finiteNonNegative = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
  return typeof payload.conversationKey === "string"
    && payload.conversationKey.length > 0
    && typeof payload.contentRuntimeId === "string"
    && payload.contentRuntimeId.length > 0
    && (payload.profile === "eco" || payload.profile === "balanced" || payload.profile === "responsive" || payload.profile === "custom")
    && Number.isInteger(payload.snapshotRevision) && payload.snapshotRevision >= 0
    && Number.isInteger(payload.messageCount) && payload.messageCount >= 0
    && Number.isInteger(payload.collapsedCount) && payload.collapsedCount >= 0
    && payload.collapsedCount <= payload.messageCount
    && Number.isInteger(payload.observerCallbackCount) && payload.observerCallbackCount >= 0
    && finiteNonNegative(payload.observerWorkTotalMs)
    && finiteNonNegative(payload.lastReconcileMs)
    && typeof payload.streaming === "boolean"
    && Number.isFinite(payload.updatedAt) && payload.updatedAt > 0;
}

export function acceptsPerformanceSnapshot(
  previous: PerformanceSnapshot | PerformanceSnapshotPayload | undefined,
  next: PerformanceSnapshotPayload,
): boolean {
  if (!isValidPerformanceSnapshotPayload(next)) return false;
  if (!previous) return true;
  return previous.contentRuntimeId !== next.contentRuntimeId || next.snapshotRevision > previous.snapshotRevision;
}
