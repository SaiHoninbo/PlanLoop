# Orchestrator Demo Flow

## Purpose

This document provides a short operator-facing walkthrough for demonstrating
the PlanLoopMCP execution readiness layer.

Demo flow is operator guidance, not authority.
Demo flow does not authorize execution.
Demo flow does not replace Human approval.
Demo flow does not replace execution gate decision.
Demo flow does not replace artifact verifier evidence.

Batch A remains authoritative. This document is explanatory only.

## Demo Constraints

This walkthrough must stay within already documented behavior.

It must not imply:

- autonomous agent execution
- live repo enforcement
- new CLI behavior not already documented
- runtime behavior not already implemented
- MCP, server, API, status, health, or executor surfaces
- demo flow as normative authority

## Five-Minute Walkthrough

1. Show the Batch A anchor docs:
   - `docs/orchestrator-execution-lane-contract.md`
   - `docs/orchestrator-final-report-traceability.md`
2. Explain the core boundary:
   - execution readiness is a contract layer
   - requested permissions are not granted permissions
   - final reports are evidence, not authority
3. Show the upstream governance chain:
   - plan consensus
   - review normalization
   - route handoff
   - artifact verification
   - Human approval boundary
   - execution gate
   - final report traceability
4. Show how Batch B extends usage without changing authority:
   - decision debt records deferred follow-up
   - sample run illustrates artifact flow
   - demo flow helps operators explain the system quickly
5. End on the authorization boundary:
   - Human approval remains required
   - `execution-gate-decision.json` remains separate authorization evidence
   - nothing in the demo authorizes execution by itself

## Operator Talking Points

- PlanLoopMCP is artifact and contract governance, not live repo enforcement.
- Batch A defines authority vocabulary.
- Batch B explains how to read and present that vocabulary.
- Artifact verification produces evidence only.
- Route semantics stay fixed:
  - `EXECUTION_HANDOFF`
  - `HOLD_PATH`
  - `BLOCKED_PATH`
  - `REVISION_PATH`
  - `REJECTED_PATH`

## What Not To Demo

Do not present:

- a non-existent execution runner
- automatic file edits
- automatic commit, push, or PR behavior
- a live allowed-files enforcement engine
- a dirty baseline repair flow
- any MCP or server surface that is not already implemented
