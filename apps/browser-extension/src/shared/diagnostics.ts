export const NAMESPACE = "planloop-companion";
export const METRICS_SCHEMA_VERSION = 1;
export type DiagnosticCode = "ACTIVE" | "FAIL_OPEN_SELECTOR_UNHEALTHY" | "FAIL_OPEN_NO_SAFE_FOCUS_TARGET" | "RESTORED";

let benchmarkPayloadEmitted = false;

export function emitBenchmarkMetrics(payload: Record<string, unknown>): boolean {
  if (!__PLANLOOP_BENCHMARK__ || benchmarkPayloadEmitted) return false;
  benchmarkPayloadEmitted = true;
  console.info(JSON.stringify({ namespace: NAMESPACE, schema_version: METRICS_SCHEMA_VERSION, embedded_build_hash: __PLANLOOP_BUILD_HASH__, ...payload }));
  return true;
}
