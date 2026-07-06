# PlanLoopMCP Product Boundary

## Purpose

PlanLoopMCP is a plan, review, handoff, and execution-boundary layer. It turns
GPT/Codex planning and review into structured pre-execution governance
artifacts that can be inspected by Humans and consumed by downstream systems.

PlanLoopMCP preserves review evidence, normalizes decisions, routes handoffs,
and validates declared artifact contracts. It does not execute repository
changes or become the authority for live repository state.

## Product Boundary

PlanLoopMCP is not New Pixiu.

PlanLoopMCP is not a live repository governance enforcement layer.

PlanLoopMCP is not an executor.

The canonical product boundary is:

> PlanLoopMCP turns GPT/Codex planning and review into structured pre-execution governance artifacts. It may record and validate declared repository-state evidence, artifact consistency, review decisions, handoff routes, and human-approval boundaries. It must not modify source files, repair Git state, stage, commit, push, create PRs, run CI governance, manage MCP permissions, or act as an executor. Live repository enforcement, audit, rollback, and enterprise control-plane responsibilities belong to New Pixiu or another downstream governance system.

PlanLoopMCP may establish that declared artifacts are internally consistent and
ready for a separate approval boundary. It cannot establish that an unobserved
live repository is compliant, clean, safe to mutate, or ready to publish.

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

- live repository inspection and enforcement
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
- artifact presence, shape, and consistency
- review decision shape and supported outcomes
- handoff shape and fixed route contracts
- authorization-contract consistency
- execution-gate contract consistency
- Human-approval boundary metadata
- cross-artifact identifiers and declared lineage

These validations operate on provided artifacts and declared metadata. They
must not be represented as independent proof of current live repository state.

## What PlanLoopMCP Must Not Enforce

PlanLoopMCP must not:

- treat its own live Git inspection as repository authority
- modify source files or runtime implementation
- repair or resolve a dirty baseline
- stage files
- create commits
- push branches
- create pull requests
- run or enforce CI governance
- manage MCP permissions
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
- state execution-boundary text
- require a Human approval marker
- validate declared artifact consistency
- validate authorization-contract consistency
- fail closed on unsupported or inconsistent artifact states

These responsibilities end before live repository enforcement or execution.

## Non-Goals

PlanLoopMCP v0.1 does not provide:

- live Git inspection or enforcement authority
- an approval parser or natural-language authorization interpreter
- a final-report schema validator
- artifact renaming or migration
- a governance dashboard
- GitHub integration
- CI integration
- live allowed-files enforcement
- a dirty-baseline resolver
- repository governance automation
- enterprise RBAC
- an audit bundle platform
- a rollback playbook
- an autonomous executor
- MCP permission governance
- DOCX or other external document output as a canonical contract

## Deferred Capabilities

Deferred capabilities are not abandoned. They require separate design,
implementation, packaging, or downstream governance lanes:

- lane type classifier implementation
- final-report schema validation
- artifact bundle indexing
- full execution-contract schema
- UI/UX interaction-contract standard
- decision debt and follow-up queue
- MCP/server or transport automation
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
