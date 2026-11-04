# Audit Log Contract

## Purpose

This document defines the audit-log contract shape for future operator/admin
surfaces in PlanLoopMCP.

It is a specification only. It does not implement logging.

## Events To Audit

The following events should be auditable in a future implementation:

- login
- config view
- root profile change proposal
- admin setting change proposal
- execution handoff generated
- human approval recorded
- execution gate created
- commit/push result recorded
- blocked action recorded
- failed action recorded

## Required Fields

Each audit record should include:

- timestamp
- actor
- action
- target
- source gate or artifact
- result
- risk level
- before/after summary where safe
- redaction status

Additional implementation-specific fields may be added later, but these core
fields should remain stable.

## Redaction Rules

Audit records must not include:

- secrets
- raw tokens
- sensitive local paths unless explicitly approved
- credential material

When a before/after summary could expose secrets or local sensitive context, it
should be redacted or summarized safely instead of logged verbatim.

## Contract Boundary

Audit logging is evidence, not authority.

An audit record must not:

- grant permissions
- authorize execution
- replace human approval
- replace an execution gate
- expose local config content

## Relationship to Execution Governance

Audit records should support traceability across:

- execution handoff generation
- human approval evidence
- execution gate creation
- commit/push outcome reporting
- blocked or failed action reporting

This keeps operator/admin actions visible without implying that logging itself
is enforcement.

## RC1 Statement

The local Root Manager now writes a bounded, owner-only
`mcp-roots.conf.audit.jsonl` beside the local roots config for confirmed root
adds, removes, alias changes, bulk removals, D14 scan confirmations, and
explicit single-file Codex diagnostic grants or revocations. Each record is
appended under the same local mutation lock and contains the action,
root type, alias, canonical path digest, filesystem identity, Git capability,
and before/after config and metadata digests. It does not contain raw paths,
file contents, remotes, tokens, or credentials. The Root Manager summary shows
the validated record count and latest event. These records remain evidence;
they never grant access or replace the active config and sidecar checks.

The broader operator/admin, login, execution, approval, commit, and push audit
events in this document remain a future contract and are not implemented by
the local read-only Root Manager lane.
