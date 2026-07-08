# Operator Admin Safety Requirements

## Purpose

This docs-only product surface spec defines the minimum safety requirements for
any future PlanLoopMCP operator/admin surface.

It does not authorize implementation.

## Scope

This document defines:

- authentication boundary
- authorization boundary
- audit expectations
- approval boundary
- secret redaction
- local config non-exposure
- exposure constraints

## Non-Goals

This document does not define:

- runtime auth implementation
- middleware
- policy engine
- public admin deployment
- root-management implementation

## Authentication Boundary

Any future operator/admin surface beyond a personal local console must have an
authentication boundary appropriate to its exposure level.

Local-only Level 0 is the safest default.

## Authorization Boundary

Any future operator/admin surface must preserve a distinct authorization
boundary. Viewing operator/admin information must not imply authority to mutate
repo state, execute scripts, or bypass governance.

## Audit Expectations

Any future operator/admin surface should preserve audit expectations for:

- access events
- review-state access
- proposal creation
- execution-boundary visibility
- blocked or rejected actions

## Approval Boundary

Human approval remains separate from operator/admin surface visibility.

Execution gate requirements remain separate from operator/admin surface
visibility.

No future operator/admin surface should imply that viewing, acknowledging, or
reviewing status is equivalent to execution approval.

## Secret Redaction

Operator/admin surfaces must preserve secret redaction.

They must not expose:

- secrets
- raw tokens
- credential material
- raw local paths
- mutable local config surfaces

## Metadata-Only Root Visibility

Root-related information must use metadata-only root visibility.

Allowed metadata may include:

- labels
- status
- classification
- safety state

Forbidden root exposure includes:

- raw local paths
- mutable root config
- secrets
- root-management controls

## Exposure Rules

Level 0 personal local console should default to local-only use.

Any future non-local internal exposure for Level 1 must sit behind Cloudflare
Access or an equivalent access-control boundary.

Cloudflare Tunnel alone is not sufficient as an authorization boundary.

Public unauthenticated access is forbidden.

## Safety Boundary

This batch does not authorize:

- implementation
- runtime auth
- UI build
- SaaS exposure
- public/admin exposure
- automation or runtime expansion
- Workflow Automation Layer activation
- root-management implementation
