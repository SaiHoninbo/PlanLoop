/**
 * Guards the asynchronous bootstrap permission readback from overwriting a
 * newer user-gesture permission request result.
 */
export function nextClipboardPermissionStateRevision(currentRevision: number): number {
  return currentRevision + 1;
}

export function acceptsClipboardPermissionStateResponse(
  requestRevision: number,
  currentRevision: number,
): boolean {
  return requestRevision === currentRevision;
}
