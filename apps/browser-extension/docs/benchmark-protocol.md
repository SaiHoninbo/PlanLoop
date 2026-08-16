# Synthetic Benchmark Protocol

## Adopted Gate 2 Baseline

The canonical browser-extension source is
`/Users/md/Antigravity MD/PlanLoop/apps/browser-extension`.
The current Gate 2 execution baseline is the existing PASS run:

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

Previously discussed `g2-final-20260711T075944Z` evidence is not present in this
repository and is not used as execution baseline, source fingerprint input, or
classifier authority.

## Measurement Relock

The measurement relock is measurement-only. It does not change the collapse CSS
strategy, retained count behavior, manifest permissions, service worker model,
storage, dependencies, or Vite configuration.

The relock compares exactly two extension-loaded conditions:

```yaml
conditions:
  - extension_no_collapse_control
  - retained_40_current_strategy
```

`extension_no_collapse_control` is an extension build with no collapsed targets.
`retained_40_current_strategy` is the existing retained-40 strategy. Prior Gate 2
trials are historical comparison material only and are never merged into new
measurement relock statistics.

## Primary Metric

The primary metric is `INPUT_TO_NEXT_FRAME_PROXY`. It is not INP.

```yaml
start: trusted input capture listener performance.now()
end: next requestAnimationFrame callback timestamp
per_trial: p95 of 50 input-to-next-frame samples
per_condition: median of 10 measured trial p95 values
paired_delta: extension_no_collapse_control_p95 - retained_40_current_strategy_p95
positive_delta: retained_40_current_strategy faster
zero_delta: parity
negative_delta: retained_40_current_strategy slower
```

Playwright round-trip timing remains a harness diagnostic and is not the primary
interaction metric.

## Phase Markers

Each trial emits benchmark-only User Timing markers with this namespace:

```text
planloop:g2m:v1:<trial-id>:<condition>:<phase>:<start|end|measure>
```

The CDP trace must start before fixture navigation and must preserve these
markers in the exported trace. A discarded smoke preflight must pass for both
conditions before a final measured run can be treated as valid.

Applicable phases:

```yaml
extension_no_collapse_control:
  required:
    - bootstrap
    - steady_state_input
    - steady_state_scroll
    - integrity_assertions
  not_applicable:
    - initial_collapse
    - restore

retained_40_current_strategy:
  required:
    - bootstrap
    - initial_collapse
    - steady_state_input
    - steady_state_scroll
    - restore
    - integrity_assertions
```

Each applicable phase requires exactly one start marker, one end marker, and one
measure marker. Non-applicable phases must not emit markers. Phase intervals must
be monotonic and non-overlapping.

## Run Validity

A final run has three discarded warm-up paired blocks and ten measured paired
blocks. The measured evidence contains exactly 20 measured trials.

Run validity fails closed when any measured trial has:

- missing, duplicate, or mismatched metrics payload;
- missing, duplicate, or mismatched phase markers;
- fewer or more than 50 trusted input samples;
- overlapping input measurements;
- untrusted or unexpected input events;
- document hidden during the trial;
- mismatched trial id, condition, or build hash.

Invalid measurement evidence is classified as
`BLOCKED_MEASUREMENT_EVIDENCE_INVALID`, not as a CSS strategy failure.

## Strategy Classification

Strategy classification is evaluated only after run validity passes. The primary
metric and phase guardrails are separate. A primary metric PASS does not override
a hard phase guardrail failure.

```yaml
PASS:
  - bootstrap CI lower bound is at or above zero
  - retained_40_current_strategy is not worse in at least 8 of 10 paired blocks
  - no comparable timing metric has both:
      - a regression greater than 10 percent; and
      - an absolute candidate-minus-control median delta greater than 1 ms
  - `longTaskCount` has no positive candidate-minus-control median increase

FAIL:
  - any comparable timing metric exceeds both the 10 percent regression limit
    and the 1 ms absolute noise floor
  - or `longTaskCount` has a positive candidate-minus-control median increase
  - stable page-side regression of at least 10 percent with at least 6 of 10
    paired blocks worse
  - or negative bootstrap CI with a majority of paired blocks worse

INCONCLUSIVE:
  - valid evidence exists but scheduling or measurement noise still dominates
```

Comparable guardrail phases are `bootstrap`, `steady_state_input`, and
`steady_state_scroll`. Candidate-only `initial_collapse` and `restore` are
reported separately and do not trigger a control-relative guardrail by
themselves.

The absolute 1 ms floor applies only to duration/timing metrics. It prevents a
very small denominator from turning sub-millisecond measurement jitter into a
publication failure. `longTaskCount` is a discrete count, so any positive
candidate-minus-control median increase is material once its regression
percentage is above the limit; it does not use an ms floor. Candidate-only
`initial_collapse` and `restore` costs remain reported separately and are not
erased by this rule.

The relock writes `summary.json` plus `closeout-integrity.json`. The closeout
artifact binds the source fingerprint, build hashes, marker smoke, final run,
primary metric result, phase guardrail result, strategy classification, and the
normal E2E skip reason. Publication readiness requires strategy classification
PASS and closeout integrity PASS.
