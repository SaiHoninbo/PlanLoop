# Synthetic Benchmark Protocol

Conditions: native control, retained 20, retained 40, retained 80. Each condition has three discarded warmups and twenty measured trials arranged in balanced paired blocks. Each trial preserves raw metrics.

Promotion compares native control median with retained-40 median. It additionally requires at least 16/20 paired blocks in the same direction. Restore is required only for retained variants.

CDP `RunTask` duration is the main-thread task total when trace events are available. Style, layout and paint remain separate supporting totals and are never added into `RunTask`. Evidence scope is `DETERMINISTIC_SYNTHETIC_FIXTURE`; production improvement is not claimed.

Metrics payloads are benchmark-build-only, exactly once per trial, and require namespace, schema version, embedded build hash, harness trial ID and expected condition. Duplicate or mismatched payloads invalidate the trial. Failed trials are retained.

## Latest Closeout

```yaml
run_id: gate2-2026-07-11T14-20-23-729Z
fixture_sha256: 8cfd2c0668c529e203dc7b58966e07f913e34e35facb90bb6a8cccf23c8df74d
total_trials: 92
measured_trials: 80
invalid_measured: 0
primary_comparison:
  baseline: native_control
  candidate: retained_40
retained_40:
  long_task_improvement: 96.08_percent
  interaction_p95_improvement: 50_percent
  positive_blocks: 20_of_20
classification: PASS
```
