# Token Savings Evidence Layer

## Purpose

This document defines a docs-only metrics contract for PlanLoopMCP closeout
traceability.

Its purpose is to let future lanes record enough bounded evidence to estimate:

- actual Codex token usage for the lane
- estimated Codex-only baseline token usage
- estimated saved Codex tokens
- elapsed time and rework signals
- aggregate acceleration evidence across multiple closed lanes

This layer is documentation and closeout traceability only.
It does not authorize execution, replace Human approval, replace execution
gates, change allowed-files governance, or change `PASS` / `BLOCKED` /
`CLOSED` semantics.

## Non-Goals

This layer does not:

- implement parser logic or CLI behavior
- mutate existing run artifacts automatically
- add runtime telemetry
- add dashboard UI
- provide pricing truth
- provide billing truth
- claim that estimated Codex-only usage is actual usage
- weaken final-report evidence-only boundaries

## Lane-Level Metrics Schema

Phase 1 defines capacity for the following fields.
It does not claim that all existing closeouts already contain them.

```json
{
  "lane_id": "",
  "lane_type": "",
  "started_at": "",
  "closed_at": "",
  "elapsed_minutes": 0,
  "actual_codex_input_tokens": 0,
  "actual_codex_cached_input_tokens": 0,
  "actual_codex_output_tokens": 0,
  "actual_codex_total_tokens": 0,
  "gpt_planning_tokens_estimated": 0,
  "human_rework_rounds": 0,
  "codex_rework_rounds": 0,
  "blocked_count": 0,
  "scope_drift_count": 0,
  "validation_failure_count": 0,
  "handoff_ready_first_pass": false,
  "allowed_files_pass": false,
  "remote_aligned_after_closeout": false,
  "codex_only_multiplier_low": 0,
  "codex_only_multiplier_expected": 0,
  "codex_only_multiplier_high": 0,
  "estimated_codex_only_tokens_low": 0,
  "estimated_codex_only_tokens_expected": 0,
  "estimated_codex_only_tokens_high": 0,
  "estimated_saved_codex_tokens_low": 0,
  "estimated_saved_codex_tokens_expected": 0,
  "estimated_saved_codex_tokens_high": 0,
  "codex_token_saving_ratio_low": 0,
  "codex_token_saving_ratio_expected": 0,
  "codex_token_saving_ratio_high": 0,
  "confidence": "low | medium | high",
  "notes": ""
}
```

### Required Field Meaning

- `actual_codex_*`: actual lane usage when directly declared by Codex or a
  stable closeout record
- `gpt_planning_tokens_estimated`: optional planning-side estimate, separate
  from actual Codex usage
- `*_rework_rounds`, `blocked_count`, `scope_drift_count`,
  `validation_failure_count`: bounded friction evidence only
- `allowed_files_pass`, `remote_aligned_after_closeout`: governance outcomes,
  not authority sources
- `confidence`: confidence in the evidence quality, not confidence in execution
  authorization

## Required Formulas

### Actual Codex Total

```text
actual_codex_total_tokens =
  actual_codex_input_tokens
+ actual_codex_cached_input_tokens
+ actual_codex_output_tokens
```

If only total token usage is available:

```text
actual_codex_total_tokens = codex_reported_total_tokens
```

### Estimated Codex-Only Tokens

```text
estimated_codex_only_tokens_low =
  actual_codex_total_tokens * codex_only_multiplier_low

estimated_codex_only_tokens_expected =
  actual_codex_total_tokens * codex_only_multiplier_expected

estimated_codex_only_tokens_high =
  actual_codex_total_tokens * codex_only_multiplier_high
```

### Estimated Saved Codex Tokens

```text
estimated_saved_codex_tokens_low =
  estimated_codex_only_tokens_low - actual_codex_total_tokens

estimated_saved_codex_tokens_expected =
  estimated_codex_only_tokens_expected - actual_codex_total_tokens

estimated_saved_codex_tokens_high =
  estimated_codex_only_tokens_high - actual_codex_total_tokens
```

### Token Saving Ratio

```text
codex_token_saving_ratio_low =
  1 - actual_codex_total_tokens / estimated_codex_only_tokens_low

codex_token_saving_ratio_expected =
  1 - actual_codex_total_tokens / estimated_codex_only_tokens_expected

codex_token_saving_ratio_high =
  1 - actual_codex_total_tokens / estimated_codex_only_tokens_high
```

The primary report value uses `codex_only_multiplier_expected`.

## Initial Multiplier Table

These are initial estimation multipliers only.
They may be refined only by a future evidence review gate.

| lane_type | low | expected | high |
| --- | ---: | ---: | ---: |
| `docs_governance` | 2.5 | 3.2 | 4.0 |
| `code_impl_small` | 2.2 | 3.0 | 4.0 |
| `ui_browser_qa` | 1.6 | 2.2 | 3.0 |
| `dirty_precheck` | 3.0 | 5.0 | 8.0 |
| `closeout` | 2.5 | 3.5 | 5.0 |
| `module_planning` | 2.0 | 2.8 | 3.8 |

## Confidence Rules

### High Confidence

All must hold:

- actual Codex token usage is explicitly declared
- `lane_type` is explicit
- closeout is complete
- `blocked_count` and rework counts are declared
- `allowed_files_pass` is declared
- `remote_aligned_after_closeout` is declared when applicable

### Medium Confidence

Allowed when:

- token usage is manually recorded or partially estimated
- `lane_type` is explicit
- closeout is complete
- some friction counts may be incomplete

### Low Confidence

Any of the following:

- token usage missing
- `lane_type` unclear
- closeout incomplete
- multiple unrelated scopes mixed into one lane
- scope changed materially during execution

## Minimum Closeout Evidence Section

When a lane declares token metrics, the minimum optional closeout section name
is exactly:

```md
## Token / Efficiency Evidence
```

The section template is:

```md
## Token / Efficiency Evidence
lane_type:
actual_codex_total_tokens:
codex_only_multiplier_low:
codex_only_multiplier_expected:
codex_only_multiplier_high:
estimated_codex_only_tokens_low:
estimated_codex_only_tokens_expected:
estimated_codex_only_tokens_high:
estimated_saved_codex_tokens_low:
estimated_saved_codex_tokens_expected:
estimated_saved_codex_tokens_high:
codex_token_saving_ratio_low:
codex_token_saving_ratio_expected:
codex_token_saving_ratio_high:
elapsed_minutes:
human_rework_rounds:
codex_rework_rounds:
blocked_count:
scope_drift_count:
validation_failure_count:
handoff_ready_first_pass:
allowed_files_pass:
remote_aligned_after_closeout:
confidence:
notes:
```

This section is evidence only.
It is not an authorization source, not pricing truth, not billing truth, and
not proof of actual Codex-only usage.

## Aggregate Summary Formulas

Every 10 closed lanes may produce an aggregate summary using:

```text
total_actual_codex_tokens =
  sum(actual_codex_total_tokens)

total_estimated_codex_only_tokens_expected =
  sum(estimated_codex_only_tokens_expected)

total_estimated_saved_codex_tokens_expected =
  total_estimated_codex_only_tokens_expected - total_actual_codex_tokens

portfolio_token_saving_ratio_expected =
  1 - total_actual_codex_tokens / total_estimated_codex_only_tokens_expected

average_elapsed_minutes =
  avg(elapsed_minutes)

handoff_first_pass_rate =
  count(handoff_ready_first_pass = true) / total_lanes

scope_drift_rate =
  count(scope_drift_count > 0) / total_lanes

blocked_rate =
  count(blocked_count > 0) / total_lanes
```

Aggregate summaries remain estimated acceleration evidence only.

## Future Implementation Boundary

Phase 1 defines the metrics contract only.

It does not implement:

- summary calculator CLI
- closeout parser logic
- artifact backfill
- dashboard visualization
- automatic report generation

Those changes require a separate implementation gate.

## Calculator CLI

`orchestrator:token-savings` reads declared `Token / Efficiency Evidence`
sections and produces an aggregate summary.
It is fail-soft for missing optional evidence and does not mutate source
artifacts. The summary remains evidence only and does not provide
authorization, pricing truth, or billing truth.

## First Measurement Cycle

After the metrics contract and fail-soft calculator exist, the next step is a
forward-only measurement cycle rather than new implementation work.

`PLANLOOP_TOKEN_SAVINGS_FIRST_MEASUREMENT_CYCLE_GATE` is adopted as a
forward-only evidence adoption and first aggregate review protocol.

Target result:

- `PASS_FIRST_MEASUREMENT_CYCLE_PROTOCOL_ADOPTED`

Target formal state:

- `TOKEN_SAVINGS_FIRST_MEASUREMENT_CYCLE_READY`

### Core Rule

The first measurement cycle is forward-only:

- do not backfill old artifacts
- do not mutate existing `.orchestrator` run artifacts
- do not invent missing token numbers
- do not infer undeclared fields

`not declared` is a valid evidence state and must not be treated as failure.

### Required Adoption Going Forward

The next 5-10 closed lanes should declare `## Token / Efficiency Evidence`
when the evidence is available.

If a token field cannot be sourced from actual lane evidence, write:

```text
not declared
```

Do not guess.

### Fixed Lane Types For The First Cycle

The first cycle uses only the existing lane types:

| lane_type | low | expected | high |
| --- | ---: | ---: | ---: |
| `docs_governance` | 2.5 | 3.2 | 4.0 |
| `code_impl_small` | 2.2 | 3.0 | 4.0 |
| `ui_browser_qa` | 1.6 | 2.2 | 3.0 |
| `dirty_precheck` | 3.0 | 5.0 | 8.0 |
| `closeout` | 2.5 | 3.5 | 5.0 |
| `module_planning` | 2.0 | 2.8 | 3.8 |

Do not add new lane types during the first cycle.
If a lane feels imperfectly classified, explain that in `notes`.

### Review Windows

The first cycle uses these thresholds:

- `minimum_review_threshold: 5 closed lanes`
- `sample_size_target: 10 closed lanes`

At 5 lanes, run a provisional review only.
At 10 lanes, run the first-cycle review.

### Calculator Usage

The first review should use stdout and avoid automatic report writes:

```bash
npm run orchestrator:token-savings -- --runs .orchestrator/runs
```

If a team later wants to save that report as a versioned artifact, use a
separate docs/evidence gate rather than this protocol.

### First Review Priority

The first review should prioritize data availability before token-savings
interpretation.

Priority order:

1. data availability
2. process quality
3. savings estimation

Data availability should focus on:

- `records_with_token_efficiency_section`
- `records_included_in_token_summary`
- `records_excluded_from_token_summary`
- `actual_codex_total_tokens` availability rate
- `confidence` high + medium rate

Process quality should focus on:

- `handoff_first_pass_rate`
- `allowed_files_pass_rate`
- `remote_aligned_rate`
- `scope_drift_count`
- `blocked_count`
- `validation_failure_count`

Savings estimation should observe:

- `total_actual_codex_tokens`
- `total_estimated_codex_only_tokens_expected`
- `total_estimated_saved_codex_tokens_expected`
- `portfolio_token_saving_ratio_expected`

During the first cycle, `portfolio_token_saving_ratio_expected` is an
observation value, not a multiplier-change trigger by itself.

### Provisional Review Boundary

The 5-lane provisional review may only decide:

- `CONTINUE_EVIDENCE_COLLECTION`
- `ADJUST_CLOSEOUT_ADOPTION_PRACTICE`

It must not decide:

- `MULTIPLIER_CHANGE`
- `DASHBOARD_PLANNING`
- `PRICING_CALCULATION`
- `BACKFILL_OLD_ARTIFACTS`

Multiplier changes are not allowed before the 10-lane first-cycle review.

### Next Gates After The First Cycle

If 10-lane evidence is stable and reasonable, the next gate may be:

- `PLANLOOP_TOKEN_SAVINGS_MULTIPLIER_REVIEW_GATE`

If evidence is still too sparse, the next gate may be:

- `PLANLOOP_TOKEN_SAVINGS_EVIDENCE_COLLECTION_CONTINUE`

If closeout adoption is still unclear, the next gate may be:

- `PLANLOOP_TOKEN_SAVINGS_CLOSEOUT_ADOPTION_DOCS_GATE`

## Stop Conditions

Stop and replan if any follow-up work requires:

- runtime behavior changes
- CLI implementation
- test or package changes
- automatic artifact mutation
- pricing verification
- billing calculations
- authority-boundary changes

## Boundary Statement

Estimated Codex-only tokens are estimates, not actual usage.
This evidence layer does not change execution authority, Human approval,
execution-gate separation, or final-report evidence-only semantics.
