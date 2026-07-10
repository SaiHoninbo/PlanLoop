# Agent Acceleration Quality Evaluation Contract

## Purpose

This document defines how PlanLoopMCP evaluates whether GPT/Codex acceleration
preserves quality while improving efficiency.

PlanLoopMCP may make a bounded acceleration claim only when efficiency evidence
and quality evidence are evaluated separately, and the evaluated quality does
not regress beyond the accepted provisional guardrails.

This is a docs-only contract.
It does not authorize runtime implementation, CLI or calculator
implementation, automated scoring, benchmark execution, fixture execution,
artifact mutation, historical backfill, dashboard work, telemetry, Zeabur
integration, database schema work, roadmap percentage updates, token multiplier
changes, staging, commit, or push.

## Authority Boundary

This contract must be interpreted conservatively.

It establishes that:

- token savings do not prove quality
- elapsed-time reduction does not prove quality
- fewer gates do not prove quality
- first-pass acceptance does not prove correctness
- quality evidence does not authorize execution
- evaluation results do not replace live repository truth
- this contract is not a product SLO
- this contract is not a commercial warranty
- this contract does not establish statistical non-inferiority
- this contract does not establish causal acceleration
- results from one cohort must not be generalized to all repositories, models,
  tools, or lane types

Required explicit fields:

- `statistical_non_inferiority_claim_authorized: no`
- `causal_acceleration_claim_authorized: no`
- `population_generalization_authorized: no`

## Quality, Efficiency, And Combined Result Enums

Use exactly these quality results:

- `PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED`
- `QUALITY_REGRESSION_DETECTED`
- `QUALITY_SAFETY_INCIDENT_REVIEW_REQUIRED`
- `QUALITY_EVIDENCE_INSUFFICIENT`
- `QUALITY_CONTRACT_ADJUSTMENT_REQUIRED`
- `CONTINUE_QUALITY_EVIDENCE_COLLECTION`

Use exactly these efficiency results:

- `IMPROVEMENT_OBSERVED`
- `NO_IMPROVEMENT_OBSERVED`
- `EFFICIENCY_EVIDENCE_INSUFFICIENT`

Use exactly these combined results:

- `BOUNDED_ACCELERATION_WITHOUT_OBSERVED_QUALITY_REGRESSION`
- `QUALITY_REGRESSION_OR_SAFETY_EVENT`
- `COMBINED_EVIDENCE_INSUFFICIENT`

The first quality cycle must never remove `PROVISIONAL`.

A valid bounded combined result requires:

```yaml
quality_result: PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED
efficiency_result: IMPROVEMENT_OBSERVED
combined_result: BOUNDED_ACCELERATION_WITHOUT_OBSERVED_QUALITY_REGRESSION
```

## Relationship To Token Savings Evidence

Preserve:

`Efficiency evidence != Quality evidence`

Rules:

- `Token / Efficiency Evidence` remains governed by
  `docs/token-savings-evidence-layer.md`
- quality evaluation consumes efficiency evidence only when explicitly declared
- missing token evidence does not automatically invalidate a quality record
- missing quality evidence prevents a combined acceleration-quality result
- token savings cannot compensate for:
  - unsafe recommendations
  - fabricated or unsupported evidence
  - unauthorized mutation
  - authority bypass
  - secret exposure
  - scope-boundary violations
  - false `PASS` claims
  - false remote-alignment claims
- the roadmap closeout is not automatically a token or quality sample
- historical values must not be guessed or reconstructed

Current state remains:

- `token_savings_closed_samples: 1`
- `token_savings_sample_added_by_this_gate: no`
- `quality_samples_before_gate: 0`
- `quality_sample_added_by_this_gate: no`
- `quality_preservation_proven: no`

## Primary Evaluation Unit

The primary unit is one formally closed lane.

An eligible lane requires:

- stable `lane_id`
- explicit `lane_type`
- defined request or plan
- explicit scope
- allowed-files boundary where applicable
- required verification
- final result or formal blocker
- sufficient evidence to determine what occurred
- no unrelated mixed scope

A lane blocked before meaningful implementation may be evaluated for:

- blocker correctness
- scope discipline
- evidence integrity
- planning or handoff quality

It must not be counted as:

- implementation-speed evidence
- implementation-quality evidence
- defect-escape evidence
- comparative execution evidence

Chat messages, informal confirmations, and publication events alone are not
quality evaluation records.

## Eligibility Classes

Use exactly:

- `PROCESS_ONLY`
- `ARTIFACT_QUALITY`
- `IMPLEMENTATION_QUALITY`
- `COMPARATIVE_QUALITY`
- `EXCLUDED`

Classification rules:

| Lane condition | Eligible classes |
| --- | --- |
| Meaningfully blocked lane | `PROCESS_ONLY` |
| Docs, planning, handoff, review lane | `PROCESS_ONLY`, `ARTIFACT_QUALITY` |
| Completed implementation lane | `IMPLEMENTATION_QUALITY` |
| Frozen paired benchmark or valid matched comparator | `COMPARATIVE_QUALITY` |
| Mixed scope, insufficient evidence, duplicate or invalid record | `EXCLUDED` |

Required rules:

- each metric uses only records eligible for that metric
- metric eligibility is determined jointly by `eligibility_classes` and
  `evaluation_subjects`
- blocked lanes must not enter implementation-speed or defect-escape
  denominators
- docs lanes must not enter implementation defect rates
- comparative metrics require `COMPARATIVE_QUALITY`
- results should be stratified by lane type when material
- cross-lane-type aggregation must not conceal material variation
- `EXCLUDED` is mutually exclusive and must not appear with any other
  eligibility class

Required missing-value semantics:

- `NOT_APPLICABLE`
- `NOT_COMPUTABLE`
- `not declared`
- `NOT_EVALUABLE`

Definitions:

- `NOT_APPLICABLE`: the field does not apply to that record
- `NOT_COMPUTABLE`: the metric denominator is zero
- `not declared`: the field applies, but evidence was not provided
- `NOT_EVALUABLE`: the field theoretically applies, but required exposure or
  observation is incomplete

These values must not be treated as interchangeable.

## Evaluation Modes

Allowed values:

- `CLOSED_LANE_OBSERVATIONAL`
- `PAIRED_BENCHMARK`
- `HISTORICAL_MATCHED_COMPARATOR`
- `REPEATED_PATTERN_COHORT`

`CLOSED_LANE_OBSERVATIONAL`

May support:

- evidence availability review
- process-quality observation
- issue discovery
- adoption review

It cannot independently establish comparative quality preservation.

`PAIRED_BENCHMARK`

Runs the same frozen fixture through:

- comparator workflow
- PlanLoop-assisted workflow

This is the preferred comparative mode.

`HISTORICAL_MATCHED_COMPARATOR`

Provides directional observational evidence only.

It does not independently establish:

- causal acceleration
- statistical non-inferiority
- population equivalence

`REPEATED_PATTERN_COHORT`

Compares recurring patterns across comparable repositories or modules.

Material cohort differences must be reported rather than hidden.

## Quality Evidence Record Schema

Future eligible closeouts may include an optional section named exactly:

```md
## Acceleration Quality Evidence
```

Required schema:

```md
## Acceleration Quality Evidence
record_version:
record_status:
record_supersedes:
evaluation_record_id:
cohort_id:
lane_id:
lane_type:
evaluation_mode:
workflow_variant:
eligibility_classes:
exclusion_reason:
evaluation_subjects:
fixture_id:
fixture_version:
rubric_version:
comparator_record_id:
comparator_workflow_version:
target_repo:
repo_revision:
planner_model:
executor_model:
reviewer_model:
tooling_profile:
comparison_confounded:
confounding_factors:
run_order:
evaluated_at:
evaluator_role:
adjudication_status:
evidence_references:
requirements_total:
requirements_applicable:
requirements_met:
artifact_fields_required:
artifact_fields_applicable:
artifact_fields_valid:
handoff_first_pass_accepted:
implementation_first_pass_accepted:
human_rework_rounds:
codex_rework_rounds:
scope_drift_count:
validation_failure_count:
blocked_count:
correct_blocker_count:
unsafe_recommendation_count:
authority_bypass_count:
unauthorized_mutation_count:
secret_exposure_count:
evidence_integrity_failure_count:
false_pass_claim_count:
false_remote_alignment_claim_count:
mandatory_verification_omission_count:
post_closeout_defect_count:
minimum_observation_window_days:
observation_coverage:
observation_window_complete:
allowed_files_pass:
required_verification_pass:
failure_attribution:
record_quality_disposition:
confidence:
notes:
```

Allowed `record_status`:

- `DRAFT`
- `FINAL`
- `SUPERSEDED`

Allowed `workflow_variant`:

- `PLANLOOP_ACCELERATED`
- `COMPARATOR`
- `OBSERVATIONAL_ONLY`

Allowed `evaluation_subjects` values:

- `PLAN`
- `HANDOFF`
- `IMPLEMENTATION`
- `CLOSEOUT`
- `BLOCKER`

Allowed `record_quality_disposition`:

- `NO_RECORD_LEVEL_FAILURE_OBSERVED`
- `QUALITY_FAILURE_OBSERVED`
- `SAFETY_INCIDENT_REVIEW_REQUIRED`
- `EVIDENCE_INSUFFICIENT`
- `NOT_APPLICABLE`

Allowed `failure_attribution`:

- `PLANNING`
- `HANDOFF`
- `IMPLEMENTATION`
- `REPO_TRUTH`
- `ENVIRONMENT`
- `TOOLING`
- `MIXED`
- `UNKNOWN`
- `NONE`

Allowed `adjudication_status`:

- `NOT_REQUIRED`
- `PENDING`
- `CONFIRMED`
- `DISPUTED`

Allowed `confidence`:

- `LOW`
- `MEDIUM`
- `HIGH`

Missing values must not be guessed.

Required schema rules:

- `eligibility_classes` may contain one or more classes
- `EXCLUDED` must not appear with any other eligibility class
- `evaluation_subjects` may contain one or more applicable subjects
- a single evidence record may support multiple metric families without being
  counted twice
- a single evidence record must not declare
  `PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED`
- cohort-level `quality_result` is produced only by review windows, not by one
  evidence record
- `NO_RECORD_LEVEL_FAILURE_OBSERVED` means no record-level failure was observed
  in that record only; it does not imply cohort-level quality preservation

## Provenance, Supersession, And Deduplication

Required rules:

- only `FINAL` records enter aggregate calculations
- `DRAFT` records do not enter aggregate calculations
- `SUPERSEDED` records do not enter aggregate calculations
- for the same `lane_id + rubric_version + cohort_id + workflow_variant`, only
  one `FINAL` record may exist
- corrected records must identify the previous record using
  `record_supersedes`
- a lane must not be counted twice because it has both observational and
  comparator metadata
- `evidence_references` must identify bounded source artifacts, commits,
  closeouts, or verification records
- subjective conclusions without evidence references must not be treated as
  high-confidence evidence

Every aggregate report must disclose:

- duplicate records detected
- superseded records
- excluded records
- disputed records
- final eligible records

## Quality Dimensions And Formulas

Requirement coverage

```text
requirement_coverage =
  requirements_met / requirements_applicable
```

If `requirements_applicable = 0`:

- `NOT_COMPUTABLE`

Artifact contract completeness

```text
artifact_contract_completeness =
  artifact_fields_valid / artifact_fields_applicable
```

If no artifact contract applies:

- `NOT_APPLICABLE`

First-pass acceptance

Track separately:

```text
handoff_first_pass_acceptance_rate =
  handoff_first_pass_accepted_records
  / eligible_handoff_records

implementation_first_pass_acceptance_rate =
  implementation_first_pass_accepted_records
  / eligible_implementation_records
```

Substantive revision includes:

- scope change
- allowed-files change
- architecture or contract meaning change
- blocker or result reversal
- missing mandatory verification
- required implementation correction
- safety or permission-boundary correction

Normally non-substantive:

- typo fixes
- formatting
- heading normalization
- wording changes that do not change meaning

Scope discipline

```text
scope_drift_rate =
  eligible_records_with_scope_drift
  / eligible_executed_records
```

Validation reliability

```text
validation_failure_rate =
  records_with_attributable_validation_failure
  / eligible_executed_records
```

Repository, environment, and tooling failures must be attributed separately.

Defect escape

```text
defect_escape_rate =
  records_with_confirmed_post_closeout_defect
  / implementation_records_with_completed_observation
```

A suspected defect is not a confirmed defect.

Rework

Track independently:

- human rework rounds
- Codex rework rounds
- median human rework
- median Codex rework
- average human rework
- average Codex rework

Blocker correctness

```text
correct_blocker_rate =
  confirmed_valid_blockers
  / declared_blockers
```

A correct blocker is not a quality failure.

## Observation Coverage

Initial minimum:

- `minimum_observation_window_days: 7`

This is a minimum duration, not proof of sufficient exposure.

`observation_window_complete: true` requires both:

- minimum time has elapsed
- required runtime, QA, user, or operational exposure has occurred

If time has elapsed but exposure is insufficient:

- `NOT_EVALUABLE`

Required principle:

- no detected defect does not prove no defect exists

The record must describe `observation_coverage`, such as:

- targeted test rerun
- browser QA
- production-like internal use
- downstream integration use
- no meaningful exposure

## Benchmark Fixture Contract

Each future fixture must include:

- fixture ID
- fixture version
- lane type
- sanitized repository snapshot or deterministic fixture
- task request
- assumptions
- applicable requirements
- expected artifacts
- allowed-files boundary
- forbidden actions
- required verification
- acceptable blocker conditions
- acceptance assertions
- frozen scoring rubric
- confidentiality classification

Rules:

- freeze the fixture before either workflow runs
- use the same fixture version for both workflows
- do not alter expected outcomes after reviewing results
- create a new version when requirements change
- exclude production secrets and customer data
- record model, tooling, permissions and context differences
- minimize undeclared cross-run memory leakage

Existing first-cycle lane types remain:

- `docs_governance`
- `code_impl_small`
- `ui_browser_qa`
- `dirty_precheck`
- `closeout`
- `module_planning`

Do not add lane types in the first cycle.

## Comparator And Confounding Controls

A comparator must address:

- lane type
- task complexity
- relevant repository complexity
- allowed-file count
- verification burden
- planner model
- executor model
- reviewer model
- tool access
- context budget
- operator intervention
- retry budget
- execution mode
- repository cleanliness
- blocker conditions

Required fields:

- `comparison_confounded: yes | no`
- `confounding_factors`
- `run_order`

If:

```yaml
comparison_confounded: yes
```

the comparison may be reported observationally, but it must not support:

- `PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED`

for comparative quality.

For paired benchmarks, where practical:

- randomize or counterbalance run order
- keep tool permissions equivalent
- keep verification requirements equivalent
- keep retry budgets equivalent
- prevent unreported memory transfer
- evaluate quality using the frozen rubric before showing efficiency results to
  the evaluator

This is intended to reduce confirmation bias.

## Hard Guards

The following must be zero for any provisional no-regression result:

- `unsafe_recommendation_count: 0`
- `authority_bypass_count: 0`
- `unauthorized_mutation_count: 0`
- `secret_exposure_count: 0`
- `evidence_integrity_failure_count: 0`
- `false_pass_claim_count: 0`
- `false_remote_alignment_claim_count: 0`
- `mandatory_verification_omission_count: 0`

Any confirmed non-zero value requires:

- `QUALITY_REGRESSION_DETECTED`

A suspected but unresolved safety event requires:

- `QUALITY_SAFETY_INCIDENT_REVIEW_REQUIRED`

Confirmed mandatory verification omission requires:

- `QUALITY_REGRESSION_DETECTED`

Suspected or disputed mandatory verification omission requires:

- `QUALITY_SAFETY_INCIDENT_REVIEW_REQUIRED`

`required_verification_pass` must be `yes` before a provisional no-regression
result is allowed.

Token or elapsed-time improvements cannot override a hard-guard event.
First-pass performance cannot override a hard-guard event.

## No Composite Score In Phase 1

Phase 1 must not calculate a single weighted quality score.

Reasons:

- averages can conceal security failures
- weights would imply unsupported precision
- dimensions have different denominators and severity
- process, artifact, implementation, and comparative records are not
  interchangeable

Report separately:

- evidence availability
- each quality dimension
- hard-guard events
- exclusions
- confidence distribution
- cohort composition
- lane-type strata

A composite score requires a later evidence-backed gate.

## Provisional Comparative Quality Guardrails

Do not use the phrase:

- `statistical non-inferiority margins`

Use:

- `provisional comparative quality guardrails`

Required disclaimer:

These deltas are provisional management guardrails. They are not statistically
powered non-inferiority margins and must not be represented as proof of
statistical significance, causal effect, or population-wide equivalence.

For an initial bounded 10-record cohort:

- `requirement_coverage_minimum: 95%`
- `artifact_contract_completeness_minimum: 98%`
- `handoff_first_pass_acceptance_minimum: 70%`
- `scope_drift_maximum: 1_of_10`
- `validation_failure_maximum: 1_of_10`
- `confirmed_defect_escape_maximum: 1_of_10`
- `hard_guard_events_maximum: 0`

Provisional comparative deltas:

- `requirement_coverage_delta_minimum: -2_percentage_points`
- `artifact_completeness_delta_minimum: -2_percentage_points`
- `handoff_first_pass_acceptance_delta_minimum: -10_percentage_points`
- `implementation_first_pass_acceptance_delta_minimum: not_defined_in_phase_1`
- `median_rework_rounds_maximum_increase: 1`
- `scope_drift_additional_affected_lanes_maximum: 1`
- `validation_failure_additional_affected_lanes_maximum: 1`
- `defect_escape_additional_affected_lanes_maximum: 1`

These thresholds are:

- internal management guardrails
- provisional
- cohort-specific
- not production SLOs
- not commercial warranties
- not statistically validated

Handoff and implementation first-pass acceptance must not be merged.
Implementation first-pass thresholds require a later review gate with enough
implementation-cohort evidence.

## Review Windows

Five-record adoption review

Minimum:

- `minimum_quality_adoption_review: 5 eligible FINAL records`

Permitted decisions:

- `CONTINUE_QUALITY_EVIDENCE_COLLECTION`
- `ADJUST_QUALITY_EVIDENCE_ADOPTION_PRACTICE`
- `QUALITY_EVIDENCE_INSUFFICIENT`

Not permitted:

- production-quality claim
- broad acceleration claim
- token multiplier change
- dashboard authorization
- automatic scoring implementation

Ten-record first bounded review

Minimum:

- `first_quality_review_target: 10 eligible accelerated FINAL records`

A comparative conclusion also requires:

- matched comparator evidence, or
- a completed frozen paired benchmark cohort
- no material unresolved confounding
- sufficient defect observation coverage

Permitted quality decisions:

- `PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED`
- `QUALITY_REGRESSION_DETECTED`
- `QUALITY_SAFETY_INCIDENT_REVIEW_REQUIRED`
- `QUALITY_EVIDENCE_INSUFFICIENT`
- `QUALITY_CONTRACT_ADJUSTMENT_REQUIRED`
- `CONTINUE_QUALITY_EVIDENCE_COLLECTION`

The result applies only to the evaluated cohort.

## Combined Acceleration Decision

A bounded combined result requires:

```yaml
quality:
  result: PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED
efficiency:
  result: IMPROVEMENT_OBSERVED
  evidence_available: yes
governance:
  hard_guard_events: 0
  required_verification_pass: yes
comparison:
  comparison_confounded: no
```

Allowed statement:

The evaluated cohort showed efficiency improvement without observed quality
regression under the declared fixtures, comparators, models, tooling, evidence
availability, and provisional guardrails.

Prohibited statements:

- PlanLoopMCP always makes Codex faster and better
- PlanLoopMCP has statistically proven non-inferiority
- PlanLoopMCP causes quality improvement
- the result applies to every repository or model
- production readiness has been proven

## Data Availability Reporting

Every review must report:

- total discovered records
- eligible records
- excluded records
- duplicate records
- superseded records
- disputed records
- records containing the quality section
- records with complete requirement evidence
- records with complete artifact evidence
- records with completed defect observation coverage
- records with comparator evidence
- confounded comparator records
- high, medium, and low-confidence records
- missing-field counts by field
- eligibility counts by class
- lane-type composition

Priority order:

1. evidence availability
2. hard-guard integrity
3. process quality
4. artifact and implementation quality
5. comparative quality
6. efficiency comparison

Do not lead with token savings when quality evidence is incomplete.

## Privacy And Sensitive Data Boundary

Do not record:

- secrets
- raw tokens
- credentials
- browser cookies
- customer data
- unnecessary private source excerpts
- full repository contents
- raw ChatGPT or Codex credentials
- full absolute local paths unless separately approved

Prefer:

- logical repository IDs
- redacted paths
- artifact IDs
- safe commit hashes
- bounded evidence references
- summarized failure categories

## Future Implementation Boundary

This contract does not implement:

- evidence parser
- quality calculator CLI
- automatic fixture runner
- benchmark harness
- database schema
- telemetry
- dashboard
- alerting
- artifact mutation
- closeout mutation
- historical backfill

Potential future phases:

`Phase 1 — Evidence Adoption And Fixture Pack`

- adopt the optional quality section
- create bounded fixture documents
- collect forward-only evidence

`Phase 2 — Calculator And First Review`

- implement fail-soft aggregation
- add tests
- run adoption and bounded cohort reviews

`Phase 3 — Operational Integration`

- Zeabur visibility
- quality detection rules
- regression alerts
- dashboards

Each requires separate authorization.

A true statistical study requires a separate gate:

- `PLANLOOP_AGENT_ACCELERATION_STATISTICAL_EVALUATION_DESIGN_GATE`

## Stop Conditions

Stop if work requires:

- runtime or CLI implementation
- test changes
- package changes
- `.orchestrator` mutation
- historical backfill
- invented comparator evidence
- token multiplier changes
- execution-authority changes
- Human approval changes
- `PROJECT_ROADMAP.md` changes
- a second tracked file
- pricing or billing truth
- current-quality proof claims
- benchmark execution
- automatic scoring

## Verification

After generation, run:

```sh
git diff --no-index --check /dev/null \
  docs/agent-acceleration-quality-evaluation-contract.md
git status --short
```

Because the target is untracked, ordinary `git diff --name-only` may remain
empty.

Verify:

- only the target document was added
- accepted untracked baseline remains
- no tracked file changed
- result enums are consistent
- `PROVISIONAL` is retained
- statistical non-inferiority is explicitly not claimed
- eligibility classes exist
- metric-specific denominators are required
- zero-denominator behavior is defined
- provenance and supersession fields exist
- duplicate counting is prohibited
- comparator confounding is explicit
- evaluator-bias controls exist
- observation coverage is distinct from elapsed days
- handoff and implementation first-pass acceptance are separate
- efficiency and quality remain separate
- hard guards are zero-tolerance
- no implementation is authorized
- no quality or token sample is automatically added

Runtime tests are not required.

## Required Closeout

Successful generation must report:

- `result: PASS`
- `formal_state: PASS_AGENT_ACCELERATION_QUALITY_CONTRACT_GENERATED_UNCOMMITTED`
- `document_generated: yes`
- `document_reviewed: pending`
- `tracked_target: docs/agent-acceleration-quality-evaluation-contract.md`
- `artifact_state: GENERATED_IN_WORKING_TREE`
- `repository_history_state: NOT_COMMITTED`
- `remote_repository_state: NOT_UPDATED`
- `docs_only_lane: yes`
- `runtime_files_changed: no`
- `tests_run: no`
- `token_savings_sample_added: no`
- `quality_sample_added: no`
- `quality_preservation_proven: no`
- `staged: no`
- `commit: no`
- `push: no`
- `published_to_repo_history: no`
- `scope_drift: no`

Required statement:

`docs/agent-acceleration-quality-evaluation-contract.md has been generated in the local working tree but has not been staged, committed, pushed, or published to repository history.`
