# Cloudflare Access Setup

## Purpose

This document explains the minimum safe guidance for future external access to
PlanLoopMCP-related operator/admin surfaces.

It is a setup-oriented specification. It does not configure Cloudflare,
generate credentials, or authorize exposing a service publicly.

## Default Recommendation

The default recommendation for RC1 is localhost-only operation.

If a local or internal operator can complete the work without external
exposure, prefer localhost-only access over a public or semi-public tunnel.

## When Cloudflare Access Is Required

Cloudflare Access or an equivalent identity-aware protection layer is required
when an operator/admin surface is reachable outside the local machine.

That includes cases such as:

- remote teammate access
- cross-device access outside localhost
- exposure through a named tunnel
- any future internal admin web surface
- any future organization-facing or customer-facing admin surface

## Tunnel Exposure Risk

Tunnel exposure expands the attack surface. A tunnel alone is not a safe admin
boundary.

Exposing an admin or operator surface without identity-aware access control is
not acceptable for future external use.

## Minimum Safe External Access Pattern

Any future externally reachable operator/admin surface should require:

- Cloudflare Tunnel
- Cloudflare Access policy
- identity-based login
- restricted email, domain, or user allowlist
- no public unauthenticated admin access

This is a minimum baseline, not a full security review.

## User-Facing Checklist

Before enabling any future external access, confirm:

- localhost-only operation is insufficient for the intended use
- the exposed service is documented and intentionally scoped
- Cloudflare Access policy is configured before exposure
- allowed identities are restricted to approved users or domains
- audit expectations are documented
- no admin action is treated as implicit repo or script authority

## What Must Not Be Committed

Do not commit:

- tunnel tokens
- credentials JSON files
- real tunnel config
- hostnames if they are private/internal
- local root config
- other machine-specific secrets or credentials

`cloudflared/config.yml.example` may be used as a template/example artifact.

The real `cloudflared/config.yml` is local sensitive config and remains
forbidden for docs-only handling.

## Relationship to RC1

RC1 does not guarantee a production-ready externally exposed admin surface.

This document only defines the safe minimum expectations for a later, separate
implementation lane.

## Non-Goals

This document does not:

- expose a real endpoint
- define a complete Zero Trust deployment
- replace a security review
- authorize customer-facing production use
- authorize reading local tunnel credentials
