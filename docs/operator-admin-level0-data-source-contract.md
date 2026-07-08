# Operator Admin Level 0 Data Source Contract

## Purpose

This docs-only contract defines the allowed Level 0 data inputs and redaction
boundary for the first minimal `LEVEL_0_PERSONAL_LOCAL_CONSOLE` slice.

It does not authorize implementation.

## Current Boundary

The Level 0 data source contract is a read-only display contract. It does not
define write APIs, runtime authorization, root-management behavior, or
executable operator actions.

## Initial Runtime-Facing Data Source

The initial runtime-facing data source candidate is:

- `GET /status`

`GET /health` is liveness-only and must not be used as a console data source.

`/status` may be reused only within its existing readonly contract unless a
later gate explicitly authorizes a contract-safe extension.

## Allowed Level 0 Data Categories

The first implementation slice may plan to display only safe summary data such
as:

- server identity and version
- readonly mode
- active profile label
- safe transport metadata only if it is already allowed by the current status
  contract and does not expose filesystem paths, raw local paths, root paths,
  secrets, tokens, credentials, or mutable local config
- bounded limits
- audit-safe root metadata:
  - root exists
  - root is directory
  - root realpath resolved as boolean only
  - deny pattern count

If transport metadata is ambiguous, display only a safe transport label or
omit it.

## Future-Only Concepts

The following remain docs-derived future-only concepts unless separately
contracted later:

- governance status summaries
- proposal/review queue semantics
- approval boundary indicators
- execution gate indicators
- read-only audit summary artifacts
- root metadata enrichments beyond the initial safe fields

## Forbidden Level 0 Display Data

Level 0 must not display:

- raw local root paths
- realpath strings
- secrets
- tokens
- credentials
- Git branch, commit, or remote state
- dirty baseline details
- executor state
- orchestrator runtime state
- write capability
- root-management controls
- multi-profile switching
- local config mutation surfaces
- Workflow Automation Layer state
- Level 1 internal-surface state

## Data Boundary Interpretation

Level 0 data must remain:

- localhost-only
- metadata-only
- non-mutating
- safe for a personal local console

This contract defines display-safe inputs only. It does not define the final
implementation schema or authorize any runtime surface expansion.
