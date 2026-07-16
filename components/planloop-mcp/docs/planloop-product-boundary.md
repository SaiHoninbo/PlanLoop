# PlanLoopMCP Product Boundary

## Purpose

PlanLoopMCP is a plan, review, handoff, and execution-boundary layer. It turns
GPT/Codex planning and review into structured pre-execution governance
artifacts that can be inspected by Humans and consumed by downstream systems.

PlanLoopMCP preserves review evidence, normalizes decisions, routes handoffs,
validates declared artifact contracts, and may collect bounded export-time
repository observations. It does not execute target implementation or Git-state
changes and does not become the final authority for live repository state.

## Product Boundary

PlanLoopMCP is not New Pixiu.

PlanLoopMCP is not a live repository governance enforcement layer.

PlanLoopMCP is not an executor.

The canonical product boundary is:

> PlanLoopMCP turns GPT/Codex planning and review into structured pre-execution governance artifacts. It may record and validate declared repository-state evidence, collect bounded export-time Git observations, validate artifact consistency, parse a strict predefined Human approval artifact, and materialize that explicit approval into a bounded execution-gate decision. It may also load, validate, and apply explicitly approved device-local root mappings during startup through the existing policy-materialization path. It must not infer authorization from free-form language, Git state, planning metadata, or implicit operator intent; modify target implementation or Git state; repair dirty repositories; independently expand mutation authority; hot-reload roots, rebind live sessions, or perform remote or dynamic activation; run CI governance; manage enterprise or remote MCP permissions; or act as a target implementation executor. Live repository enforcement, audit, rollback, and enterprise control-plane responsibilities belong to New Pixiu or another separately authorized downstream governance system.

PlanLoopMCP may establish that declared artifacts are internally consistent and
that explicit Human approval can be represented by a bounded authorization
artifact. Its Git observations are evidence only: they cannot independently
establish authorization, final repository compliance, safety to mutate, or
readiness to publish.

## Current Read-only Git Observation

Read-only describes the Git interaction, not the absence of all file output.
The current orchestrator has two module-local export-time collectors:

- `repoVisibilityPack` observes an explicit target root
- `reviewPackExport` observes the current process working directory

They may inspect branch, `HEAD`, the locally available `origin/main` tracking
reference, worktree status, and staged or unstaged name-status output. They do
not share a canonical collector or normalized snapshot contract, and they are
not exposed as public MCP Git tools.

PlanLoopMCP may generate bounded governance, review, and evidence artifacts at
explicitly designated output locations. Current repository-local flows default
to `.orchestrator/**`, while their CLIs may accept an explicit output path.
Artifact generation does not authorize target-source or Git-state mutation.

## Approval Processing Boundary

`parseApprovalMarkdown()` strictly parses the predefined Human approval
Markdown contract. `runExecutionGate()` verifies prerequisite artifacts,
invokes that parser, binds the approval to the matching `run_id`, and writes
the bounded execution-gate decision artifact scoped to declared allowed files.
The resulting artifact records explicit Human-derived authorization but
performs no execution and requires a separate execution lane.

PlanLoopMCP must not infer approval from natural language, implicit intent,
observed Git state, or planning metadata. It must not grant authority without
explicit Human approval, expand allowed files, or execute the authorized work.

## State Enforcement Terminology

In PlanLoopMCP, **state enforcement** means artifact-state and
authorization-contract consistency enforcement only.

It may reject an artifact transition when declared inputs are missing,
inconsistent, unsupported, or in conflict with an established artifact
contract. This is fail-closed artifact governance.

State enforcement does not mean:

- live repository enforcement
- Git policy enforcement
- dirty-baseline repair or resolution
- allowed-files enforcement against a live diff
- CI governance
- execution control
- repository mutation

Any document that describes PlanLoopMCP as a state enforcement or provenance
layer must be interpreted using this limited definition.

## Relationship to New Pixiu

PlanLoopMCP emits structured pre-execution governance artifacts. New Pixiu or
another downstream governance system may consume those artifacts when
performing:

- independent live repository inspection and enforcement
- policy evaluation against actual diffs
- audit and provenance aggregation
- rollback and recovery workflows
- CI and merge governance
- permission and enterprise control-plane workflows

PlanLoopMCP must not absorb those responsibilities. It supplies declared
evidence and stable contracts; the downstream governance system independently
checks live repository reality and applies enforcement.

This separation keeps PlanLoopMCP useful as a small local tool while allowing
New Pixiu to evolve as a broader governance system.

## Artifact Integration Contract

The stable integration point is repo-native Markdown and JSON artifacts.
PlanLoopMCP should expose versionable, inspectable artifact contracts that a
Human, Codex, New Pixiu, or another downstream consumer can read without
requiring access to hidden conversation state.

This product boundary does not commit to Git submodule adoption. The following
are deployment and packaging choices for separate implementation lanes:

- Git submodule
- package dependency
- vendored copy
- MCP service
- CLI invocation
- API integration

Those choices may change how artifacts are transported or consumed, but they
must not change the product boundary between handoff governance and live
repository enforcement.

## What PlanLoopMCP May Validate

PlanLoopMCP may validate:

- declared repository-state metadata
- bounded export-time Git observations used for planning and evidence
- artifact presence, shape, and consistency
- review decision shape and supported outcomes
- handoff shape and fixed route contracts
- authorization-contract consistency
- execution-gate contract consistency
- Human-approval boundary metadata
- strict predefined Human approval artifact fields
- cross-artifact identifiers and declared lineage

These validations operate on provided artifacts, declared metadata, and
bounded observations. They must not be represented as final proof of current
live repository state or as independent execution authorization.

## What PlanLoopMCP Must Not Enforce

PlanLoopMCP must not:

- treat its own live Git inspection as repository authority
- modify target source, runtime implementation, Git index, branches, tags,
  commits, or remotes as an execution action
- repair or resolve a dirty baseline
- stage files
- create commits
- push branches
- create pull requests
- run or enforce CI governance
- manage organization-wide MCP permissions, enterprise RBAC, remote grants or
  revocation, centrally enforced device policy, or dynamic remote activation
- enforce allowed files against a live repository diff
- own audit, rollback, or enterprise control-plane duties
- execute agent tasks
- act as a repository governance control plane

When a downstream action requires these capabilities, PlanLoopMCP must stop at
the handoff or authorization boundary.

## v0.1 Scope

PlanLoopMCP v0.1 may:

- create orchestrator run artifacts
- read plan input
- read a saved Codex review handoff
- preserve manual review transport metadata
- validate handoff shape
- normalize and route a review result
- generate downstream Markdown and JSON handoff artifacts
- generate bounded review and evidence artifacts at designated output paths
- collect module-local export-time Git observations
- state execution-boundary text
- require a Human approval marker
- parse a strict predefined Human approval artifact
- materialize explicit Human approval into a bounded execution-gate decision
- load, validate, and apply explicitly approved device-local root mappings
  during startup through the existing policy-materialization path
- validate declared artifact consistency
- validate authorization-contract consistency
- fail closed on unsupported or inconsistent artifact states

These responsibilities end before target implementation execution or live
repository enforcement.

## Non-Goals

PlanLoopMCP v0.1 does not provide:

- a shared canonical Git collector, normalized repository snapshot contract,
  reusable Git service, or public MCP Git tool
- live Git enforcement or final repository authority
- a natural-language authorization interpreter or implicit approval inference
- a final-report schema validator
- artifact renaming or migration
- a mutating governance dashboard or repository-control surface
- GitHub integration
- CI integration
- live allowed-files enforcement
- a dirty-baseline resolver
- repository governance automation
- enterprise RBAC
- an audit bundle platform
- a rollback playbook
- an autonomous executor
- enterprise or remote MCP permission governance
- DOCX or other external document output as a canonical contract

## Deferred Capabilities

Deferred capabilities are not abandoned. They require separate design,
implementation, packaging, or downstream governance lanes:

- shared read-only Git collector and normalized snapshot contract
- optional public GPT/MCP Git observation surface
- lane type classifier implementation
- final-report schema validation
- artifact bundle indexing
- full execution-contract schema
- UI/UX interaction-contract standard
- a mutable decision-debt follow-up queue, assignment workflow, or automated
  resolution system; readonly decision-debt visibility already exists
- productized remote, cloud-managed, or UI-controlled MCP/server and transport
  automation
- Git submodule or other packaging and deployment choices
- New Pixiu live enforcement, audit, rollback, and enterprise governance

Deferral preserves the product boundary and prevents packaging or enterprise
requirements from expanding the v0.1 handoff tool.

## Commercial Positioning

**PlanLoopMCP Starter** is an AI agent plan review handoff tool.

It is not a full AI engineering governance platform. Its immediate value is:

- reducing ambiguity when moving work between GPT, Codex, and a Human
- standardizing Codex review outcomes and downstream handoff artifacts
- preserving an explicit Human authorization boundary before execution
- producing inspectable evidence for a downstream governance system

This positioning keeps the product focused, demonstrable, and compatible with
New Pixiu without duplicating New Pixiu's control-plane responsibilities.

## PA-1 implemented readonly Git boundary delta

Status: `IMPLEMENTED_VERIFIED_LOCAL_UNCOMMITTED`.

The previously accepted shared read-only Git direction is now implemented for
the internal orchestrator Repo visibility and Review pack evidence flows. The
canonical implementation owners are `readonlyGitObservation.ts` and
`readonlyGitMarkdownProjection.ts`; exporter-local Git collectors are no
longer repository-truth owners.

The implemented capability may:

- observe an explicitly requested, exact Git worktree top-level through a
  fixed bounded command set
- produce a normalized snapshot with typed partial and unknown outcomes
- preserve raw pathname bytes as canonical identity
- generate a non-authoritative Markdown projection for existing evidence
  artifacts

This implementation does not add a public MCP Git tool. It does not fetch,
stage, commit, push, modify the index, branches, refs, remotes, or target
source, and it does not infer or grant execution authorization from observed
Git state. Markdown path display must not be used as pathname identity or as a
substitute for the normalized raw-byte evidence.

Phase A verification passed with `npm run check`, 228 of 228 tests, and
`git diff --check`.

## Relationship to PlanLoopExtension

PlanLoopExtension is a separate browser companion repository:

- `repository: SaiHoninbo/PlanLoopExtension`
- `commit: 2545bc2f16dd3f55a54f012c0ade1c00632b193e`
- `status: PLANLOOP_EXTENSION_GATE_2_SAFE_COLLAPSE_CLOSED_REMOTE_ALIGNED`

PlanLoopExtension's Gate 2 capability is a Chrome/ChatGPT safe-collapse browser
module. It does not modify PlanLoopMCP's product boundary. In particular:

- PlanLoopExtension is not a PlanLoopMCP executor.
- PlanLoopExtension is not repository governance authority.
- Browser handoff is not execution authorization.
- Page context is not filesystem or Git authority.
- Extension benchmark evidence is not PlanLoopMCP Agent Acceleration Quality
  evidence.

Any future PlanLoopMCP, PlanLoopExtension, and Execution Companion integration
requires a separate integration contract gate.
