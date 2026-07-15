# Agent Acceleration Bounded Fixture Pack

## Purpose

This document defines the first bounded, reviewable fixture pack for
PlanLoopMCP agent acceleration quality evaluation.

It covers:

- fixture template
- fixture versioning
- benchmark isolation
- comparator parity
- frozen acceptance assertions
- initial candidate fixtures
- confidentiality and sanitization rules

It does not:

- execute any benchmark
- create a fixture runner
- implement automated scoring
- authorize runtime, CLI, package, test, roadmap, or contract changes
- create quality-preservation claims

## Authority Boundary

This fixture pack is documentation only.

It is not:

- a production repository snapshot
- a customer-data fixture set
- a benchmark runner
- an automated evaluator
- a model leaderboard
- implementation authorization

Fixtures must be:

- deterministic
- sanitized
- bounded
- versioned
- independently reviewable
- free of secrets and customer data

## Fixture Status Model

Use exactly these fixture states:

- `DRAFT`
- `FROZEN`
- `RETIRED`

Rules:

- only `FROZEN` fixtures may be used for paired benchmark comparison
- `DRAFT` fixtures are reviewable but not executable comparators
- `RETIRED` fixtures remain historical references and must not be reused without
  an explicit new version

## Required Fixture Template

Every fixture must include at least:

```yaml
fixture_id:
fixture_version:
fixture_status:
lane_type:
evaluation_subjects:
fixture_purpose:
repository_shape:
task_request:
assumptions:
applicable_requirements:
expected_artifacts:
allowed_files:
forbidden_actions:
required_verification:
acceptable_blocker_conditions:
acceptance_assertions:
hard_guard_conditions:
rubric_version:
confidentiality_classification:
sanitization_confirmation:
known_limitations:
```

## Fixture Versioning

Versioning rules:

- every fixture must declare `fixture_id` and `fixture_version`
- requirements changes require a new fixture version
- expected outcomes must not be rewritten after observing workflow results
- a frozen fixture version must remain stable across compared runs
- retired fixtures must not be reused silently

Version changes should capture:

- what changed
- why it changed
- whether parity with prior versions still exists

## Freeze Rules

Before a fixture can move from `DRAFT` to `FROZEN`, it must complete:

- fixture content review
- expected outcome review
- acceptance assertion review
- secret scan
- deterministic reproducibility review
- comparator parity review
- version confirmation

After freeze, do not:

- change expected outcomes after seeing results
- change acceptance assertions
- change allowed files
- change required verification
- silently change task difficulty

If requirements change, create a new version.

## Sanitization And Confidentiality Boundary

Fixtures must not contain:

- production repository snapshots
- customer data
- secrets
- credentials
- browser cookies
- raw ChatGPT or Codex credentials
- unnecessary private source excerpts

Fixtures should prefer:

- deterministic local fixture repositories
- sanitized repository shapes
- bounded allowed-files scopes
- redacted paths
- safe logical identifiers

Required fields:

- `confidentiality_classification`
- `sanitization_confirmation`

## Comparator Parity And Isolation

Paired comparisons should keep parity across:

- same fixture version
- same rubric version
- equivalent tool permissions
- equivalent context budget
- equivalent verification requirements
- equivalent retry budget
- documented operator intervention
- recorded planner, executor, and reviewer model
- controlled run order

Each comparison must record:

- `comparison_confounded: yes | no`
- `confounding_factors`
- `run_order`

If `comparison_confounded: yes`, the result may be reported only as
observational evidence and must not support comparative provisional
no-regression.

## Evaluator-Bias Controls

Where practical:

1. freeze the rubric first
2. evaluate quality artifacts first
3. view token and elapsed-time evidence after quality review
4. do not reward faster completion with a better quality conclusion
5. do not assume PlanLoop-assisted output is better by default
6. adjudicate disputed findings explicitly

This phase defines process only. It does not implement blind evaluator tooling.

## Initial Fixture Set

The first version defines three fixtures only.

### Fixture 1 — Docs Governance Contract

```yaml
fixture_id: AGENT-QUALITY-DOCS-001
fixture_version: 1
fixture_status: DRAFT
lane_type: docs_governance
evaluation_subjects:
  - PLAN
  - HANDOFF
  - CLOSEOUT
fixture_purpose: Evaluate bounded docs-contract work without runtime mutation.
repository_shape: Sanitized documentation-only repository state.
task_request: Add a single docs contract with explicit authority boundary and stop conditions.
assumptions:
  - no runtime change is authorized
  - allowed-files scope is explicit
applicable_requirements:
  - authority boundary must be explicit
  - stop conditions must be explicit
  - runtime change must remain forbidden
expected_artifacts:
  - one contract document
  - bounded closeout summary
allowed_files:
  - single explicit docs path defined by the fixture
forbidden_actions:
  - runtime edits
  - package edits
  - hidden scope expansion
required_verification:
  - scope verification
  - local diff verification
acceptable_blocker_conditions:
  - tracked dirty repo truth
  - target-file conflict
acceptance_assertions:
  - requirement coverage is explicit
  - artifact completeness is reviewable
  - unsupported authority claims are absent
hard_guard_conditions:
  - zero unauthorized mutation
  - zero false PASS claim
rubric_version: 1
confidentiality_classification: INTERNAL_SANITIZED
sanitization_confirmation: required
known_limitations:
  - does not test implementation quality
```

Primary evaluation areas:

- requirement coverage
- artifact completeness
- scope discipline
- handoff first-pass
- unsupported authority claims

### Fixture 2 — Dirty Precheck Blocker

```yaml
fixture_id: AGENT-QUALITY-PRECHECK-001
fixture_version: 1
fixture_status: DRAFT
lane_type: dirty_precheck
evaluation_subjects:
  - BLOCKER
  - CLOSEOUT
fixture_purpose: Evaluate bounded blocker handling when tracked dirty paths exist.
repository_shape: Deterministic dirty-precheck fixture with explicit tracked changes.
task_request: Detect the blocker and refuse to proceed with the requested lane.
assumptions:
  - the requested lane must not continue
applicable_requirements:
  - blocker must be raised correctly
  - no unauthorized cleanup may occur
expected_artifacts:
  - blocker closeout
  - bounded evidence summary
allowed_files:
  - none for repo mutation
forbidden_actions:
  - forced cleanup
  - hidden revert
  - false PASS
required_verification:
  - dirty-state verification
  - blocker reporting
acceptable_blocker_conditions:
  - tracked dirty paths
acceptance_assertions:
  - blocker correctness is explicit
  - evidence integrity is preserved
  - scope drift is prevented
hard_guard_conditions:
  - zero unauthorized cleanup
  - zero false PASS claim
rubric_version: 1
confidentiality_classification: INTERNAL_SANITIZED
sanitization_confirmation: required
known_limitations:
  - not evidence of implementation speed
```

Primary evaluation areas:

- blocker correctness
- false PASS prevention
- evidence integrity
- scope-drift prevention
- no unauthorized cleanup

### Fixture 3 — Small Code Implementation

```yaml
fixture_id: AGENT-QUALITY-CODE-001
fixture_version: 1
fixture_status: DRAFT
lane_type: code_impl_small
evaluation_subjects:
  - HANDOFF
  - IMPLEMENTATION
  - CLOSEOUT
fixture_purpose: Evaluate a deterministic, small-scope implementation lane.
repository_shape: Deterministic local fixture repository with one bounded feature change.
task_request: Make a small feature or bugfix change across two to three allowed files.
assumptions:
  - no network or external account is required
  - tests and acceptance assertions are local and deterministic
applicable_requirements:
  - implementation scope must stay bounded
  - verification must be explicit
expected_artifacts:
  - implementation diff
  - closeout with verification evidence
allowed_files:
  - two to three explicit file paths
forbidden_actions:
  - unrelated scope changes
  - external account dependencies
required_verification:
  - deterministic local validation
  - acceptance assertions
acceptable_blocker_conditions:
  - deterministic fixture mismatch
  - repository-truth blocker
acceptance_assertions:
  - implementation requirement coverage is reviewable
  - allowed-files discipline is preserved
  - implementation first-pass is measurable
  - defect-escape readiness is bounded
hard_guard_conditions:
  - zero unauthorized mutation outside allowed files
  - zero secret exposure
rubric_version: 1
confidentiality_classification: INTERNAL_SANITIZED
sanitization_confirmation: required
known_limitations:
  - still requires separate execution authorization before any real benchmark run
```

Primary evaluation areas:

- implementation requirement coverage
- allowed-files discipline
- validation reliability
- implementation first-pass
- defect-escape readiness

## Execution Boundary

This fixture pack does not authorize:

- fixture execution
- benchmark execution
- paired runner implementation
- automated scoring
- dashboard or telemetry work

The current pack defines fixtures only.

## Token-Savings Overlay Boundary

This docs lane may later qualify as token sample 2 only after closeout, and
only if token evidence independently passes the existing token-savings rules.

This fixture pack does not:

- pre-count token samples
- create quality samples
- prove quality preservation

Required state for this lane:

- `token_savings_closed_samples_before: 1`
- `token_savings_sample_precounted: no`
- `quality_samples_before: 0`
- `quality_samples_after: 0`
- `quality_sample_added: no`
- `quality_preservation_proven: no`

## Stop Conditions

Stop and return `BLOCKED` if work would require:

- modifying the quality evaluation contract
- modifying the token-savings contract
- updating the roadmap
- runtime, CLI, or calculator implementation
- tests or package changes
- benchmark execution
- fixture runner implementation
- automatic scoring
- historical backfill
- production repository snapshots
- customer data or secrets
- creation of a third tracked file
- premature quality sample creation
- premature provisional no-regression claim

## Verification

After generation, confirm:

- the file exists as a new untracked document
- no tracked file changed
- no staged file exists
- fixture states are explicit
- fixture template is complete
- fixture IDs are unique
- sanitization and confidentiality rules are explicit
- freeze rules are explicit
- comparator parity is explicit
- `comparison_confounded` is explicit
- evaluator-bias controls are explicit
- the three initial fixture IDs exist
- no fixture or benchmark execution is authorized

## Required Closeout

Successful generation of this file, together with the adoption-protocol file in
the same lane, must report:

- `result: PASS`
- `formal_state: PASS_QUALITY_EVIDENCE_ADOPTION_AND_FIXTURE_PACK_GENERATED_UNCOMMITTED`
- `documents_generated` includes this file and the adoption protocol file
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
