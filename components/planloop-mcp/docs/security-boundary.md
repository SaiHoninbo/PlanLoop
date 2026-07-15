# Security Boundary

## Purpose

This document defines the operator/admin security boundary for PlanLoopMCP RC1.

It is a docs-only security model. It does not implement authentication,
authorization, access policies, audit logging, or network controls.

## Security Model

PlanLoopMCP RC1 is primarily a local, repo-adjacent tool with explicit human
approval boundaries.

Security posture is based on:

- least privilege
- narrow authority
- explicit execution gates
- explicit human approval
- separation between documented configuration and sensitive local secrets
- separation between local-only use and externally exposed use

## Trust Boundaries

### Local Machine

The local machine is the primary trust boundary for RC1. Local configuration,
credentials, scripts, and filesystem access must be treated as sensitive and
must not be exposed by documentation or automation assumptions.

### Repository

The repository contains code, docs, and governance artifacts, but it is not a
safe place for secrets, raw tunnel credentials, or unreviewed machine-specific
configuration.

### MCP Root Surface

MCP root access is a sensitive capability because it can expose filesystem
content and repository-adjacent data. Root access must be scoped, documented,
and bounded by explicit approval and future policy enforcement.

### Tunnel Exposure

Tunnel exposure moves the trust boundary beyond localhost. Once a service is
reachable outside the local machine, authentication, authorization, audit
logging, and access restrictions become mandatory.

### Admin Web Surface

A future admin web surface is higher risk than local CLI or documentation-only
use. It must not be exposed publicly without identity-aware access control and
clear separation between view-only actions and change proposals.

### Future Organization / Account Boundary

Any future organization boundary or account boundary is outside RC1 and must be
treated as a future system design problem, not an implied current feature.

## Required Protections For Future External Exposure

Any future externally exposed operator/admin surface must require:

- authentication
- authorization
- Cloudflare Access or equivalent identity-aware access control
- audit logging
- least privilege
- no secret display
- no raw token exposure
- explicit administrative action boundaries

Future exposed surfaces must not inherit trust from local development defaults.

## Forbidden Behavior

The following behavior is forbidden by this boundary:

- exposing local filesystem MCP access publicly without access control
- committing tunnel URLs, secrets, or credential material
- reading local secret config during docs-only batches
- auto-running operator scripts from documentation or admin surfaces
- auto-mutating repository state
- bypassing execution gates
- bypassing explicit human approval

## Localhost-Only vs External Exposure

RC1 default posture is localhost-only or local-operator-controlled use.

Localhost-only personal/internal use may rely on the local machine trust
boundary, but it still must not normalize secrets into versioned artifacts or
treat docs as execution authorization.

Externally exposed use requires a stronger posture:

- identity-based login
- restricted access policy
- auditable admin actions
- explicit separation from local secret material
- explicit review of tenant or organization boundaries

## Secret Handling Boundary

Sensitive files such as real tunnel config, local root config, credential
material, and machine-specific operator assets must remain outside docs-only
batches unless a dedicated security-reviewed lane explicitly allows handling
them.

Template/example files may be documented, but real local config must remain
redacted and out of scope.

## Relationship to Execution Governance

Security posture does not replace execution governance.

Execution gates, human approval, and final reports remain required even when an
operator/admin surface has view access. Security controls must reduce exposure,
not silently grant mutation authority.

## RC1 Boundary Statement

This document is a specification only.

It does not authorize:

- shipping an admin UI
- exposing a public admin endpoint
- adding runtime auth code
- changing repo or local config handling
- introducing Workflow Automation Layer docs or implementation
