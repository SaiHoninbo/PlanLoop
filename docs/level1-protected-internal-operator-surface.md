# Level 1 Protected Internal Operator Surface

## Purpose

This specification defines the existing Level 1 protected internal operator
surface for PlanLoopMCP.

It builds on the already-closed Level 0 readonly console and review-pack export
baselines. It does not authorize new route creation, runtime
behavior, UI code, remote exposure, or any write/control capability.

## Authority Basis

This spec assumes the following baselines are already closed:

- `LEVEL0_READONLY_CONSOLE_CLOSED_REMOTE_ALIGNED`
- `LEVEL0_READONLY_CONSOLE_POST_CLOSURE_EVIDENCE_CONFIRMED`
- `LEVEL0_READONLY_CONSOLE_UX_POLISH_CLOSED_REMOTE_ALIGNED`
- `REVIEW_PACK_EXPORT_MVP_CLOSED_REMOTE_ALIGNED`

This document is boundary-setting only.

## Level Definition

Level 1 is a protected internal operator surface.

It is:

- readonly
- internal-only
- reviewer-oriented
- artifact-driven
- safety-boundary preserving

It is not:

- the Level 0 personal local console
- a runtime executor
- a write/control center
- organization tenancy admin
- customer-facing SaaS admin

## Product-Level Distinctions

### Level 0

Level 0 remains a personal local readonly console.

Its role is to give the local owner/operator a localhost-only, metadata-only
review surface for the currently active readonly server context.

### Level 1

Level 1 is the next product layer above Level 0.

Its role is to let trusted internal operators review run state, gate state,
artifact references, and evidence summaries without crossing into write,
approval, or execution authority.

### Level 2

Level 2 would represent future organization admin.

It is out of scope for this document.

### Level 3

Level 3 would represent future customer-facing SaaS admin.

It is out of scope for this document.

## Allowed Level 1 Readonly Surfaces

The existing Level 1 surface includes the following readonly routes:

### `/console/runs`

Purpose:

- show a readonly run list
- let an internal operator identify recent orchestrator runs
- surface high-level run status without implying execution authority

Allowed readonly data:

- run id
- created timestamp
- route or decision summary
- high-level state label
- artifact availability summary

Forbidden data/actions:

- raw repo paths
- direct artifact mutation
- rerun / retry buttons
- execution trigger
- approval action

Dependencies:

- existing `.orchestrator/runs/<run-id>/...` layout
- readonly review-chain navigation and trace orientation

Safety boundary:

- list view only
- no mutation
- no secret-bearing payloads
- no filesystem browsing beyond approved abstraction

### `/console/runs/:id`

Purpose:

- show readonly detail for one orchestrator run
- summarize declared request, review state, decision, route, and downstream
  artifacts

Allowed readonly data:

- run id
- summary metadata from existing run artifacts
- route type
- recommended next gate
- high-level artifact presence

Forbidden data/actions:

- raw artifact rewrite
- shell execution
- Git operation trigger
- hidden executor state

Dependencies:

- existing run artifact contracts
- current artifact trust-boundary rules

Safety boundary:

- reference-only display
- explicit non-authorization reminders
- no raw secret-bearing fields

### `/console/gates`

Purpose:

- provide a readonly gate / formal-state viewer
- let internal operators see which lanes are open, closed, blocked, or pending

Allowed readonly data:

- gate names
- declared formal states
- result labels
- bounded status summaries

Forbidden data/actions:

- gate approval
- gate reopening
- stage / commit / push controls
- authority override

Dependencies:

- existing gate and closeout artifacts
- current formal-state aggregation rules

Safety boundary:

- status review only
- no governance mutation
- no execution implication

### `/console/artifacts`

Purpose:

- provide readonly references to handoff, final-report, and review-pack
  artifacts
- help internal operators navigate evidence without mutating source artifacts

Allowed readonly data:

- artifact names
- artifact types
- source/derived relationships
- safe summary snippets

Forbidden data/actions:

- artifact editing
- artifact regeneration from the UI
- hidden source mutation
- direct raw config exposure

Dependencies:

- handoff artifacts
- final-report reference conventions
- review-pack export bundle outputs

Safety boundary:

- reference viewer only
- explicit no-secret boundary
- no inline raw token/config/path disclosure

### `/console/evidence`

Purpose:

- present readonly verification, smoke, and export evidence summaries
- help reviewers assess whether a closed lane has enough recorded evidence

Allowed readonly data:

- verification pass/fail summaries
- smoke result labels
- review-pack verification references
- bounded evidence notes

Forbidden data/actions:

- evidence rewriting
- synthetic PASS marking
- audit suppression
- final-report authorization inference

Dependencies:

- post-closure evidence artifacts
- review-pack export output
- final-report traceability references

Safety boundary:

- evidence display only
- no authority escalation
- no secret-bearing logs or raw machine-local internals

### `/console/decision-debt`

Purpose:

- show readonly unresolved-route visibility over existing orchestrator
  artifacts only
- `FOLLOWUP` in this lane means UI visibility follow-up only. It does not
  authorize a follow-up artifact model, decision-debt schema, queue,
  resolver, owner, or lifecycle state.

Allowed readonly data:

- blocker labels
- unresolved decision summaries
- follow-up references
- affected gate names
- accepted unresolved route types only:
  - `HOLD_PATH`
  - `BLOCKED_PATH`
  - `REVISION_PATH`
  - `REJECTED_PATH`

Forbidden data/actions:

- auto-resolution
- auto-approval
- auto-dismissal
- execution continuation trigger
- `EXECUTION_HANDOFF`

Dependencies:

- existing unresolved-route artifacts only

Safety boundary:

- visibility only
- no mutation
- no silent state normalization
- does not create or formalize a decision-debt artifact schema

## Global Level 1 Non-Goals

Level 1 does not authorize:

- write actions
- execution trigger
- approval action
- filesystem control
- root switching
- script execution
- auth handling
- tunnel handling
- credential handling
- Cloudflare / remote access model implementation
- commit / push operations
- hidden repo-state normalization

## Review Chain Orientation

The six Level 1 readonly viewer pages form an existing internal review chain:

- `/console/runs`
- `/console/runs/:id`
- `/console/gates`
- `/console/artifacts`
- `/console/evidence`
- `/console/decision-debt`

Navigation and trace labels across these pages are reviewer affordances only.
They must not be interpreted as:

- execution authority
- approval authority
- queue processing
- decision resolution
- gate continuation
- live repo truth certification

Level 1 also must not expose:

- raw root paths
- realpath strings
- raw config blobs
- tokens
- credentials
- tunnel URLs
- environment values

## Trust Boundary

Level 1 should treat artifacts as reviewer-facing evidence references, not as
live authority.

That means:

- handoff artifacts remain non-authorizing
- final reports remain evidence only
- review-pack export remains readonly source consumption only
- Level 1 viewers must not claim live repo truth certification unless a later
  implementation explicitly performs and labels such a check

## Implementation Planning Prerequisites

A later Level 1 implementation-planning lane should define:

- which existing artifacts are the stable data source for each route
- which summaries are rendered directly vs derived
- how route-level readonly data is redacted
- how internal-only access is framed without silently becoming a remote-access
  security implementation lane
- how viewer boundaries remain separate from execution, approval, and control
  planes

That planning work is currently captured in
`docs/level1-readonly-viewer-implementation-planning.md`.

## Stop Conditions For Future Level 1 Implementation

Any later Level 1 implementation gate must stop and replan if it requires:

- write/control actions
- runtime execution
- gate approval behavior
- filesystem operations
- root switching
- script execution
- auth/tunnel/credential implementation
- Cloudflare or remote access implementation
- console routes beyond the readonly surfaces defined here
- customer-facing SaaS admin semantics
- organization tenancy semantics
- raw secret/path/config exposure

## Non-Authorization Boundary

This document is a product-surface specification only.

It does not:

- authorize Level 1 route implementation
- authorize runtime or UI changes
- authorize execution
- authorize approval
- authorize write/control capability

Any Level 1 implementation must be handled in a later, separately bounded lane.
