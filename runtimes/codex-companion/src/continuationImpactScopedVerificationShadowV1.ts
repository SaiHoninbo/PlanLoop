import {
  evaluateImpactScopedDeltaVerificationShadowV1,
  expandImpactScopedVerificationShadowV1,
  type ImpactScopedVerificationContextV1,
  type ImpactScopedVerificationShadowPlanV1,
  type UiSemanticImpactVerifierProjectionV1,
} from "@planloop/shared-contracts";

export type ContinuationImpactScopedVerificationInputV1 =
  | { readonly mode: "DISABLED" }
  | {
    readonly mode: "SHADOW";
    /** Existing readbacks/mapping only; no test discovery or permission creation. */
    readonly readCurrentImpactProjection: (
      context: ImpactScopedVerificationContextV1,
      uiSemanticImpact?: UiSemanticImpactVerifierProjectionV1,
    ) => unknown | Promise<unknown>;
  };

const PROJECTION_READ_TIMEOUT_MS = 250;

/** Post-Normal sidecar: proposed omissions never reach scheduling or checkpoints. */
export async function observeContinuationImpactScopedVerificationShadowV1(
  readConfiguration: () => ContinuationImpactScopedVerificationInputV1 | undefined,
  expectedContext: ImpactScopedVerificationContextV1 | null,
): Promise<ImpactScopedVerificationShadowPlanV1 | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const config = readConfiguration();
    if (config === undefined) return null;
    const mode = config.mode;
    if (mode !== "SHADOW") return evaluateImpactScopedDeltaVerificationShadowV1(mode, null, expectedContext);
    if (!expectedContext) return expandImpactScopedVerificationShadowV1(null, ["CONTEXT_MISMATCH"]);
    const reader = config.readCurrentImpactProjection;
    if (typeof reader !== "function") return expandImpactScopedVerificationShadowV1(expectedContext, ["PROJECTION_ERROR"]);
    const readback = await Promise.race([
      Promise.resolve().then(() => reader(expectedContext)).then(
        projection => ({ disposition: "READ" as const, projection }),
        () => ({ disposition: "ERROR" as const }),
      ),
      new Promise<{ disposition: "TIMEOUT" }>(resolve => {
        timeout = setTimeout(() => resolve({ disposition: "TIMEOUT" }), PROJECTION_READ_TIMEOUT_MS);
      }),
    ]);
    if (readback.disposition !== "READ") return expandImpactScopedVerificationShadowV1(expectedContext, [
      readback.disposition === "TIMEOUT" ? "PROJECTION_TIMEOUT" : "PROJECTION_ERROR",
    ]);
    return evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", readback.projection, expectedContext);
  } catch {
    return expandImpactScopedVerificationShadowV1(expectedContext, ["PROJECTION_ERROR"]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
