# Synthetic Benchmark Protocol

Conditions: native control, extension no-collapse control, retained 20, retained 40, retained 80. Each condition has three discarded warmups and ten measured trials arranged in balanced paired blocks. Each trial performs 50 interactions and preserves raw metrics.

Promotion compares extension no-collapse median with retained-40 median. It additionally requires at least 8/10 paired blocks in the same direction and a bootstrap 95% confidence-interval lower bound above zero. Native control is a secondary extension-overhead comparison. Restore is required only for retained variants.

CDP `RunTask` duration is the main-thread task total when trace events are available. Style, layout and paint remain separate supporting totals and are never added into `RunTask`. Evidence scope is `DETERMINISTIC_SYNTHETIC_FIXTURE`; production improvement is not claimed.

Metrics payloads are benchmark-build-only, exactly once per trial, and require namespace, schema version, embedded build hash, harness trial ID and expected condition. Duplicate or mismatched payloads invalidate the trial. Failed trials are retained.
