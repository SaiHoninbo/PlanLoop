# Operator Onboarding

## Purpose

This document explains how operators should understand the PlanLoopMCP admin
and execution-readiness boundary before performing any governed work.

It is an onboarding specification only. It does not grant permissions.

## Audience

This onboarding guidance applies to:

- personal/local operators
- internal teammates acting as operators
- future customer/admin audiences as a non-RC1 reference only

## Personal / Local Operator Onboarding

A personal/local operator should understand:

- the repo boundary
- the product boundary
- the execution gate model
- the security boundary around local config and secrets
- the difference between docs, proposals, and authorized execution

The local operator remains responsible for explicit human approval decisions and
for preserving local sensitive configuration outside versioned docs lanes.

## Internal Teammate Onboarding

An internal teammate should understand:

- which docs are authoritative for execution-readiness
- which files are local/operator baseline and out of scope
- that view access is not execution authority
- that root profile and setting changes should be treated as proposals until a
  separate execution gate authorizes action

## Future Customer / Admin Onboarding

Future customer/admin onboarding is a future / non-RC1 reference only.

If a later product surface introduces an external or customer-facing admin
model, that onboarding must be redesigned with explicit auth, tenancy, and
security requirements.

## What Admin Can See

An eventual approved admin/operator surface may allow visibility into:

- configuration status summaries
- execution-readiness artifacts
- audit record summaries
- onboarding and safety guidance
- documented root profile proposals

## What Admin Cannot Do

An admin/operator surface must not implicitly:

- mutate repository state
- run local scripts
- bypass human approval
- bypass execution gates
- reveal secrets, raw tokens, or credential material
- normalize local dirty baseline by default

## What Requires Explicit Human Approval

The following always require explicit human approval:

- implementation work
- repository mutations
- commit or push actions
- any change that broadens root access or external exposure
- any move from docs-only review into runtime behavior

## What Requires A Separate Execution Gate

The following require a separate execution gate:

- source changes
- test changes
- package changes
- script changes
- local config handling changes
- implementation of admin or security features

## Operator Checklist

Before an operator participates in a governed lane, confirm:

- repo boundary reviewed
- security boundary reviewed
- Cloudflare Access requirement understood for any external exposure
- root profiles reviewed without exposing secrets
- audit log expectations understood
- execution gate and human approval requirements understood

## Boundary Statement

This onboarding document does not grant permissions, does not create runtime
roles, and does not authorize implementation.
