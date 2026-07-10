# Agent Acceleration Quality Evidence Adoption

## Purpose

This document defines the forward-only adoption protocol for
`## Acceleration Quality Evidence` in future legitimate PlanLoopMCP lanes.

It governs:

- record lifecycle
- eligible lane rules
- evidence-section adoption timing
- review and finalization requirements
- provenance, duplicate, and supersession controls
- quality sample count semantics
- five-record and ten-record readiness boundaries
- the interaction boundary between quality evidence and token evidence

It does not:

- create quality evidence retroactively
- create artificial lanes only to generate quality samples
- execute fixtures or benchmarks
- implement parser, calculator, runner, dashboard, or telemetry behavior
- authorize runtime, CLI, package, test, or roadmap changes
- prove quality preservation

## Authority Boundary

This protocol is an evidence overlay on future legitimate lanes.

Required principles:

- do not create fake lanes solely to generate quality samples
- do not reopen already closed lanes
- do not backfill historical records
- do not count roadmap or contract publication as a quality sample
- do not infer evidence from chat messages or informal discussion
- do not derive quality result from token-savings evidence alone
- do not treat absence of failure in one record as proof of cohort
  no-regression

This protocol does not replace:

- live repository truth
- allowed-files governance
- closeout verification
- human approval
- runtime or publication gates

## Forward-Only Adoption Rule

Quality evidence collection must remain a forward-only overlay on future
legitimate lanes.

The underlying lane retains its own:

- scope
- allowed files
- verification
- stop conditions
- commit/push authority
- final result or blocker

Quality evidence must not weaken or replace those controls.

## Eligible Underlying Lanes

A future lane may become a candidate quality record only when it has:

- a stable lane or gate identifier
- an explicit lane type
- defined request or plan
- one coherent scope
- required verification
- a formally completed closeout
- enough bounded evidence to determine what happened

A merely abandoned, interrupted, or informally discussed lane does not qualify.

## Evidence Record Lifecycle

Each quality evidence record must use one of these states:

- `DRAFT`
- `FINAL`
- `SUPERSEDED`

### DRAFT

`DRAFT` may be created during closeout preparation.

`DRAFT`:

- does not enter aggregate calculations
- does not increment quality sample count
- does not support cohort-level claims

### FINAL

`FINAL` may be used only after the underlying lane closeout is complete.

A `FINAL` record must have:

- stable lane ID
- final result or formal blocker
- evidence references
- verified applicable fields
- eligibility classification
- record-level disposition
- adjudication status

Only `FINAL` records are eligible for inclusion review.

### SUPERSEDED

`SUPERSEDED`:

- does not enter aggregate calculations
- does not increment quality sample count
- must be referenced by a replacement record through `record_supersedes`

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
| Insufficient evidence, mixed scope, duplicate, unsupported, unresolved provenance, or artificial sample lane | `EXCLUDED` |

Rules:

- `EXCLUDED` is mutually exclusive and must not appear with any other class
- each metric uses only records eligible for that metric
- blocked lanes must not enter implementation-speed, implementation-quality, or
  defect-escape denominators
- docs and planning lanes must not enter implementation defect or
  implementation first-pass rates
- comparative quality requires `COMPARATIVE_QUALITY`
- cross-lane-type aggregation must not conceal material variation

## Evaluation Subjects

Future records may use one or more applicable subjects:

- `PLAN`
- `HANDOFF`
- `IMPLEMENTATION`
- `CLOSEOUT`
- `BLOCKER`

Rules:

- metric eligibility is determined jointly by `eligibility_classes` and
  `evaluation_subjects`
- handoff and implementation first-pass assessment must remain separate
- blocker-only records may support process and evidence integrity review, but
  not implementation outcome claims

## Required Quality Evidence Section

Future eligible closeouts may include an optional section named exactly:

```md
## Acceleration Quality Evidence
```

The section content remains governed by
`docs/agent-acceleration-quality-evaluation-contract.md`.

This adoption protocol does not redefine the schema. It defines when and how a
record may be counted.

## Provenance, Deduplication, And Adjudication

Every candidate record must satisfy:

- `record_status` is present
- `evaluation_record_id` is stable
- `lane_id` is stable
- `record_version` is declared
- `evidence_references` are present
- `eligibility_classes` are valid
- `evaluation_subjects` are valid
- `record_quality_disposition` is valid
- `adjudication_status` is declared

Required deduplication rules:

- only `FINAL` records enter aggregate calculations
- for the same `lane_id + rubric_version + cohort_id + workflow_variant`, only
  one `FINAL` record may exist
- corrected records must identify prior records through `record_supersedes`
- a lane must not be counted twice because both observational and comparator
  metadata exist
- unresolved provenance or duplicate ambiguity requires `EXCLUDED`

Adjudication rules:

- `NOT_REQUIRED` may be used when no dispute exists
- `PENDING` prevents inclusion in a confirmed cohort review
- `CONFIRMED` allows use when other inclusion rules pass
- `DISPUTED` prevents inclusion until resolved or explicitly excluded

## Record-Level Inclusion Decision

Every `FINAL` quality record must ultimately be classified as one of:

- `INCLUDED`
- `EXCLUDED`

`INCLUDED` is the only result that increments `quality_samples`.

A record must be `EXCLUDED` when:

- evidence is insufficient
- scope is materially mixed
- provenance is unresolved
- the record is duplicate or superseded
- the lane is artificial and exists only to generate a sample
- the underlying lane is not formally closed
- required bounded evidence is missing

## Quality Sample Count Semantics

The following counts must remain separate:

- `records_with_quality_section`
- `draft_quality_records`
- `final_quality_records`
- `included_quality_records`
- `excluded_quality_records`
- `superseded_quality_records`
- `quality_samples`

Rules:

- having the section does not make a record a sample
- `FINAL` does not automatically make a record a sample
- only `INCLUDED FINAL` records increment `quality_samples`

Required sample increment condition:

```yaml
underlying_lane_formally_closed: yes
quality_section_present: yes
record_status: FINAL
record_quality_disposition_valid: yes
eligibility_classes_valid: yes
evidence_references_present: yes
dedup_check_passed: yes
adjudication_requirement_satisfied: yes
quality_record_disposition: INCLUDED
```

If any requirement fails, the record must remain `EXCLUDED` or unresolved, not
guessed into the sample count.

## Five-Record And Ten-Record Readiness

Initial review thresholds:

- `quality_adoption_review_threshold: 5 INCLUDED FINAL records`
- `first_bounded_quality_review_target: 10 INCLUDED FINAL records`

### Five-record review

Permitted decisions:

- `CONTINUE_QUALITY_EVIDENCE_COLLECTION`
- `ADJUST_QUALITY_EVIDENCE_ADOPTION_PRACTICE`
- `QUALITY_EVIDENCE_INSUFFICIENT`

Not permitted at five records:

- quality-preservation claim
- comparative no-regression claim
- causal acceleration claim
- statistical non-inferiority claim

### Ten-record review

A ten-record review may consider
`PROVISIONAL_NO_QUALITY_REGRESSION_OBSERVED` only when all of the following
hold:

- sufficient eligibility mix
- comparator or frozen paired-fixture evidence exists where required
- no unresolved hard guard exists
- no material unresolved confounding exists
- sufficient observation coverage exists

## Token Evidence Interaction Boundary

Quality and efficiency must remain separate.

Rules:

- token-savings evidence may be consumed only when explicitly declared
- missing token evidence does not automatically invalidate a quality record
- missing quality evidence prevents a combined acceleration-quality claim
- token savings must not be used to infer quality result
- a record with no observed failure does not become a quality-preservation claim
  because token usage improved

This protocol does not change:

- token multipliers
- token-savings sample counting rules
- token-savings calculator logic

## Sample Boundary For This Docs Lane

This adoption-and-fixture-pack lane does not automatically become a quality
sample.

Required state for this lane:

- `quality_samples_before: 0`
- `quality_samples_after: 0`
- `quality_sample_added: no`
- `quality_preservation_proven: no`

This lane may become a token-savings sample only after closeout, and only if
token-evidence requirements independently pass.

## Stop Conditions

Stop and return `BLOCKED` if work would require:

- modifying `docs/agent-acceleration-quality-evaluation-contract.md`
- modifying `docs/token-savings-evidence-layer.md`
- modifying `docs/PROJECT_ROADMAP.md`
- runtime, CLI, or calculator implementation
- test or package changes
- benchmark execution
- fixture runner implementation
- automatic scoring
- historical quality backfill
- historical token backfill
- creating a production repository snapshot
- using customer data or secrets
- creating a third tracked file in this lane
- prematurely creating a quality sample
- prematurely claiming provisional no-regression

## Verification

After generation, confirm:

- the file exists as a new untracked document
- no tracked file changed
- no staged file exists
- lifecycle states are clear
- `INCLUDED` is the only quality-sample increment condition
- records-with-section and included samples remain separate
- deduplication and adjudication rules are explicit
- five-record and ten-record review boundaries are explicit
- token evidence does not determine quality result

## Required Closeout

Successful generation of this file, together with the fixture-pack file in the
same lane, must report:

- `result: PASS`
- `formal_state: PASS_QUALITY_EVIDENCE_ADOPTION_AND_FIXTURE_PACK_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the bounded fixture pack file
- `document_reviewed: pending`
- `artifact_state: GENERATED_IN_WORKING_TREE`
- `repository_history_state: NOT_COMMITTED`
- `remote_repository_state: NOT_UPDATED`
- `docs_only_lane: yes`
- `runtime_files_changed: no`
- `tests_run: no`
- `token_savings_sample_precounted: no`
- `quality_sample_added: no`
- `quality_preservation_proven: no`
- `staged: no`
- `commit: no`
- `push: no`
- `scope_drift: no`
