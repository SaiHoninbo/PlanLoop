# Level 1 Readonly Viewer Implementation Planning

## Purpose

This document is a docs-and-implementation alignment spec for the existing
Level 1 readonly viewer surface described in
`docs/level1-protected-internal-operator-surface.md`.

Its purpose is to define the route-by-route readonly data plan, render-shape
constraints, field safety boundaries, redaction rules, dependency map, and
review-chain coherence rules for the existing six Level 1 pages.

It does not authorize new control behavior.

## Authority Basis

This planning spec is anchored to the following existing docs-only and
already-closed baselines:

- `docs/level1-protected-internal-operator-surface.md`
- `LEVEL0_READONLY_CONSOLE_CLOSED_REMOTE_ALIGNED`
- `LEVEL0_READONLY_CONSOLE_POST_CLOSURE_EVIDENCE_CONFIRMED`
- `LEVEL0_READONLY_CONSOLE_UX_POLISH_CLOSED_REMOTE_ALIGNED`
- `REVIEW_PACK_EXPORT_MVP_CLOSED_REMOTE_ALIGNED`
- `DOCS_CONSOLIDATION_CLOSED_REMOTE_ALIGNED`

The protected internal operator surface remains the product-surface authority.
This document records the current readonly viewer shape and the bounded rules
for extending reviewer navigation and trace orientation without widening
authority.

## Non-Authorization Boundary

This is a readonly viewer coherence and alignment spec only.

It does not:

- authorize new route creation
- authorize runtime changes
- authorize UI changes
- authorize auth, tunnel, or remote-access work
- authorize execution capability
- authorize approval capability
- authorize filesystem-control capability
- authorize write/control capability

Navigation and trace wording remain reviewer affordances only.

## Level 1 Readonly Viewer Scope

The Level 1 readonly viewer is an internal-only, reviewer-oriented,
artifact-driven surface for inspecting bounded run, gate, artifact, evidence,
and decision-debt summaries.

This coherence lane decides:

- which stable readonly artifact references may feed each route
- which fields may be rendered directly
- which fields may be derived as bounded summaries
- which fields must be denied or redacted
- which dependencies are stable versus out of scope
- which current-state wording must be preserved across pages

The six Level 1 readonly viewer routes already exist as bounded internal
readonly pages. This module improves navigation, reviewer orientation, and
trace wording over that existing review chain only.

## Public Interfaces Not Changed

This coherence lane does not change:

- MCP tools: `list_dir`, `read_file`, `search_text`
- HTTP routes: `/mcp`, `/health`, `/status`, `/console`, `/`
- orchestrator CLI names
- review-pack export output contract
- execution gate contract
- status payload fields

## Route Inventory

This document covers exactly these six existing Level 1 readonly routes:

- `/console/runs`
- `/console/runs/:id`
- `/console/gates`
- `/console/artifacts`
- `/console/evidence`
- `/console/decision-debt`

These are existing readonly viewer pages. This document does not authorize new
control behavior, filtering contracts, schema changes, or authority expansion.

## Data Source Classification

### 1. Direct artifact references

These are stable readonly artifact references, not live authority:

- existing `.orchestrator/runs/<run-id>/...` artifacts
- `codex-plan-review-*` artifacts
- `execution-prep-handoff.md`
- final-report artifacts
- review-pack export outputs
- status / gate / handoff artifacts recorded as artifacts

Rules:

- consume them as readonly evidence references
- do not treat them as live repo truth
- do not expose raw secret-bearing bodies by default

### 2. Derived readonly summaries

These are bounded summaries derived from safe artifact metadata or bounded
artifact excerpts:

- route label
- gate label
- formal-state label
- result label
- evidence status
- artifact availability summary
- bounded summary snippets

Rules:

- derive only from safe artifact metadata or bounded summaries
- do not derive hidden executor state
- do not infer implementation authority from a summary label

### 3. Out-of-scope sources

These sources are out of scope for the Level 1 readonly viewer planning lane:

- live git truth
- raw local config
- raw root switching state
- executor state
- shell output
- raw machine-local paths
- raw realpath strings
- raw config blobs
- tokens
- credentials
- tunnel URLs
- environment values

Rules:

- do not render them
- do not rely on them as viewer inputs
- stop and split if a later MVP claims they are required

## Route-by-Route Planning Table

### `/console/runs`

- purpose: show a readonly run list for recent orchestrator runs without
  implying execution authority
- stable readonly data source: direct artifact references from existing
  `.orchestrator/runs/<run-id>/...` metadata and safe run-level artifact
  presence checks
- directly rendered fields:
  - run id
  - created timestamp if available from safe artifact metadata
  - route or decision summary
  - high-level state label
  - artifact availability summary
- derived summary fields:
  - bounded route label
  - bounded decision label
  - artifact presence summary
- forbidden raw fields:
  - raw artifact bodies
  - raw repo paths
  - raw realpath strings
  - retry action
  - rerun action
  - execute action
  - approve action
- non-authorization wording: list view only; summary visibility does not imply
  execution, approval, or repo-truth certification
- redaction requirements: no raw filesystem paths, no raw artifact body dumps,
  and only bounded safe metadata labels
- stop conditions: stop if the route requires artifact body expansion, repo
  browsing, action controls, or live repo truth

### `/console/runs/:id`

- purpose: show readonly detail for one orchestrator run as a reference-only
  review surface
- stable readonly data source: direct artifact references from run artifacts,
  codex plan review artifacts, handoff artifacts, and final-report references
- directly rendered fields:
  - run id
  - safe request summary
  - review state
  - route type
  - recommended next gate
  - downstream artifact presence
  - bounded summary snippets
- derived summary fields:
  - bounded review-state label
  - bounded route label
  - downstream artifact availability summary
- forbidden raw fields:
  - raw artifact rewrite
  - shell output
  - Git operation trigger
  - hidden executor state
  - raw secret-bearing fields
  - raw local filesystem paths
- non-authorization wording: detail view remains reference-only and does not
  certify live repo truth unless a later lane explicitly performs and labels
  that check
- redaction requirements: summary-only excerpts, redacted references, and no
  secret-bearing artifact internals
- stop conditions: stop if the route requires executor internals, shell logs,
  Git controls, or unbounded artifact rendering

### `/console/gates`

- purpose: show readonly visibility into gate names, formal states, and bounded
  governance summaries
- stable readonly data source: gate and closeout artifacts, final-report
  traceability artifacts, and other recorded governance artifacts
- directly rendered fields:
  - gate names
  - declared formal states
  - result labels
  - bounded status summaries
- derived summary fields:
  - gate-state grouping labels
  - bounded blocker or pending labels
- forbidden raw fields:
  - gate approval
  - gate reopening
  - stage controls
  - commit controls
  - push controls
  - authority override
  - mutation of governance state
- non-authorization wording: status review only; no governance mutation and no
  authority override
- redaction requirements: display only declared labels and bounded summaries;
  never expose hidden machine-local governance state
- stop conditions: stop if the route requires mutation controls, approval
  semantics, or hidden repo-state normalization

### `/console/artifacts`

- purpose: provide a readonly reference viewer for artifact inventory,
  relationships, and bounded summaries
- stable readonly data source: handoff artifacts, final-report artifacts,
  review-pack export outputs, and run-linked artifact references
- directly rendered fields:
  - artifact names
  - artifact types
  - source / derived relationships
  - safe summary snippets
  - availability labels
- derived summary fields:
  - artifact lineage labels
  - bounded availability summaries
  - bounded type-group labels
- forbidden raw fields:
  - artifact editing
  - artifact regeneration
  - hidden source mutation
  - raw config exposure
  - raw path exposure
  - token exposure
  - credential exposure
  - tunnel URL exposure
- non-authorization wording: reference viewer only; artifact visibility does
  not authorize regeneration, editing, or source mutation
- redaction requirements: no inline raw token, config, path, credential, or
  tunnel disclosures; prefer labels and bounded snippets
- stop conditions: stop if the route requires raw artifact internals, source
  mutation, regeneration controls, or sensitive local references

### `/console/evidence`

- purpose: show readonly verification and closure-evidence summaries for
  reviewer inspection
- stable readonly data source: verification artifacts, smoke result artifacts,
  review-pack verification references, post-closure evidence artifacts, and
  final-report traceability artifacts
- directly rendered fields:
  - verification pass/fail summaries
  - smoke result labels
  - review-pack verification references
  - bounded evidence notes
- derived summary fields:
  - bounded evidence status labels
  - bounded verification grouping labels
- forbidden raw fields:
  - evidence rewriting
  - synthetic PASS marking
  - audit suppression
  - final-report authorization inference
- non-authorization wording: evidence display only; final reports remain
  evidence, not authority
- redaction requirements: no secret-bearing logs, no raw machine-local
  internals, and only bounded evidence summaries
- stop conditions: stop if the route requires evidence mutation, synthetic
  state changes, hidden logs, or authority inference

### `/console/decision-debt`

- purpose: preserve readonly unresolved-route visibility over existing
  orchestrator artifacts only
- `FOLLOWUP` in this lane means UI visibility follow-up only. It does not
  authorize a follow-up artifact model, decision-debt schema, queue,
  resolver, owner, or lifecycle state.
- stable readonly data source: existing run artifacts only:
  `codex-plan-review-summary.json`, `codex-plan-review-decision.json`,
  `codex-plan-review-handoff.json`, and canonical downstream unresolved route
  artifacts
- directly rendered fields:
  - blocker labels
  - unresolved decision summaries
  - follow-up references
  - affected gate names
- accepted unresolved route types are exactly:
  - `HOLD_PATH`
  - `BLOCKED_PATH`
  - `REVISION_PATH`
  - `REJECTED_PATH`
- `EXECUTION_HANDOFF` must remain excluded
- derived summary fields:
  - bounded blocker-type labels
  - bounded follow-up status labels
- forbidden raw fields:
  - auto-resolution
  - auto-approval
  - auto-dismissal
  - execution continuation trigger
- bounded markdown extraction rules:
  - read only the first safe intro paragraph or explicit `route_reason`
    snapshot
  - do not parse arbitrary markdown sections as semantic state
  - do not infer missing blocker, owner, resolver, status, lifecycle, queue
    position, authority, or execution eligibility
- non-authorization wording: visibility only; no mutation, no auto-resolution,
  and no silent state normalization; this route does not create or formalize a
  decision-debt artifact schema
- redaction requirements: display references and bounded summaries only; do not
  surface raw local implementation notes with sensitive machine-local detail
- missing artifact handling:
  - runs missing required readonly artifacts may be skipped
  - a bounded skipped-count note may be shown
  - do not expose paths or attempt repair
- stop conditions: stop if the route requires queue mutation, execution
  continuation, hidden governance state, auto-dismissal logic, new schema, or
  arbitrary filesystem discovery

## Render Shape Policy

Future Level 1 viewer implementation, if separately authorized, should prefer
stable reviewer-facing render shapes:

- list routes render compact summary rows with labels and availability booleans
- detail routes render bounded sections with explicit non-authorization copy
- artifact and evidence routes render reference cards or tables, not raw file
  bodies
- every route must separate direct artifact references from derived summaries
- every route must include explicit readonly wording near any state or result
  label

The render shape must avoid:

- raw filesystem browsing
- inline editing controls
- approval or execution controls
- claims of live repo certification

## Field Allowlist / Denylist

### Allowlist

The future viewer may only render safe fields such as:

- run id
- created timestamp from safe artifact metadata
- route label
- decision label
- formal-state label
- result label
- artifact name
- artifact type
- bounded summary snippet
- availability boolean or availability label
- review state
- recommended next gate
- blocker label
- unresolved decision summary
- follow-up reference

### Denylist

The future viewer must not render:

- raw root paths
- raw realpath strings
- raw local filesystem paths
- raw config blobs
- tokens
- credentials
- tunnel URLs
- environment values
- shell output
- machine-local internals
- hidden executor state
- raw artifact bodies by default
- raw review-pack internals containing sensitive local data
- write, approval, rerun, execute, stage, commit, or push controls

## Redaction Policy

Future implementation must explicitly forbid rendering:

- raw root paths
- realpath strings
- raw local filesystem paths
- raw config blobs
- tokens
- credentials
- tunnel URLs
- environment values
- shell output
- machine-local internals
- raw review-pack internals that contain sensitive local data

Future implementation must prefer:

- artifact labels
- bounded summaries
- redacted references
- availability booleans
- declared result labels
- declared formal-state labels
- safe metadata

If a useful summary can only be produced by exposing sensitive local detail, the
summary is out of scope and the route must stop and split.

## Trust Boundary

Level 1 treats artifacts as reviewer-facing evidence references.

That means:

- artifacts are not live authority
- handoff artifacts remain non-authorizing
- final reports remain evidence only
- review-pack export remains readonly source consumption only
- Level 1 viewer must not claim live repo truth certification unless a later
  lane explicitly performs and labels such a check
- internal-only wording does not equal auth implementation
- the protected internal operator surface does not authorize Cloudflare,
  tunnel, credential, or remote-access work in this lane

## Dependency Map

### Stable artifact references

- Level 0 readonly console closure evidence as baseline context
- existing `/console` baseline as prior readonly product context, not a source
  of new Level 1 route authority
- orchestrator run artifacts under `.orchestrator/runs/<run-id>/...`
- codex plan review artifacts
- execution-prep handoff artifacts
- final-report traceability artifacts
- review-pack export outputs
- status / gate / handoff artifacts recorded as artifacts

### Derived readonly summaries

- route labels derived from bounded artifact metadata
- gate and formal-state labels derived from declared artifacts
- result labels derived from declared closeout artifacts
- evidence summaries derived from verification artifacts
- artifact availability summaries derived from safe presence checks
- bounded snippets derived from safe artifact excerpts

### Out-of-scope runtime or live sources

- live git truth
- mutable working tree state as viewer authority
- raw local config
- root switching state
- executor state
- shell output
- raw machine-local paths
- raw realpath strings
- tokens, credentials, and environment values
- remote-access or tunnel state

## Stop Conditions

This planning lane requires any later implementation gate to stop and split if
planning or implementation requires:

- write action
- approval action
- gate mutation
- execution trigger
- runtime route implementation beyond a separately bounded MVP lane
- UI implementation beyond the bounded readonly viewer scope
- MCP API change
- status payload change
- filesystem control
- root switching
- script execution
- shell output consumption
- auth handling
- Cloudflare Access handling
- tunnel handling
- credential handling
- remote internal exposure design
- organization tenancy semantics
- customer-facing SaaS admin semantics
- raw secret/path/config exposure

## Handoff Criteria For Future MVP Lane

The next possible lane may be:

- `LEVEL1_READONLY_RUN_GATE_ARTIFACT_VIEWER_MVP`

That lane may open only if this planning spec is accepted as closed with all of
the following present:

- route-by-route data source table
- field allowlist / denylist
- redaction policy
- per-route stop conditions
- non-authorization wording
- dependency map
- internal-only wording that does not cross into auth or remote-access
  implementation
- explicit confirmation that the MVP remains readonly
- explicit confirmation that the MVP adds no execution authority
- explicit confirmation that the MVP adds no approval authority
- explicit confirmation that the MVP adds no write/control capability

This planning document itself does not authorize that MVP lane.

## Verification Checklist

Before closing this planning lane:

- confirm all changed files stay within:
  - `docs/level1-readonly-viewer-implementation-planning.md`
  - `docs/level1-protected-internal-operator-surface.md`
  - `docs/MODULE_MAP.md`
- confirm no runtime files changed
- confirm no `src/` files changed
- confirm no `tests/` files changed
- confirm no `package*` files changed
- confirm no generated artifacts changed
- confirm the planning spec covers all six required routes
- confirm every route includes:
  - purpose
  - stable readonly data source
  - directly rendered fields
  - derived summary fields
  - forbidden raw fields
  - non-authorization wording
  - redaction requirements
  - stop conditions
- confirm the planning spec does not claim any unimplemented route already
  exists
- confirm the planning spec does not authorize implementation
- confirm `docs/level1-protected-internal-operator-surface.md` only receives a
  minimal forward reference if changed
- confirm `npm test` passes
