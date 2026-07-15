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

This document defines a future contract only.

RC1 does not implement a runtime audit log system through this batch.
