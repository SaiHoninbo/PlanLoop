# Personal Security Hardening

## Purpose

This guide defines the minimum safety rules for long-term personal use of the
completed GPT to Codex acceleration CLI.

It is intentionally scoped to personal local use. It is not an enterprise
security model, not a team permission system, and not a DMG or menu bar app
specification.

## Product Boundary

This hardening guide is limited to:

- personal-use security boundaries
- secret and sensitive path denylist expectations
- artifact no-secret and redaction expectations
- safe repo visibility and handoff consumption rules
- local runtime and output directory safety notes

This guide does not define:

- enterprise or team permissions
- runtime server redesign
- MCP public API changes
- DMG or installer behavior
- Cloudflare tunnel lifecycle productization

## Personal Threat Model

Assume:

- the user is operating on a personal local machine
- the machine may contain tokens, SSH keys, npm credentials, Cloudflare credentials, or local config secrets
- generated artifacts may be copied, reviewed, or shared later
- the primary risk is accidental disclosure through context packs, handoff artifacts, or reusable pattern storage

The main rule is:

- planning artifacts should carry safe context, not secrets

## Secret And Sensitive Path Rules

Personal-safe operation should block or exclude obvious secret material before
it enters generated artifacts.

Examples include:

- `.env*`
- `.npmrc`
- `.pypirc`
- `.netrc`
- `id_rsa`
- `id_ed25519`
- `cloudflared/tunnel-token.txt`
- `cloudflared/credentials.json`
- `*.pem`
- `*.key`
- `*.p12`
- `*.pfx`

If a path is likely to contain credentials, tokens, or private keys, it should
be blocked rather than inlined.

## Artifact No-Secret Boundary

All planning artifacts should preserve these rules:

- not authorization
- not live repo truth
- no secret transport
- no token shuttling between planning and execution

This applies to:

- repo visibility packs
- codex execution handoff
- pattern library output

If a secret appears in a generated artifact, the artifact should be treated as
unsafe and regenerated after the source boundary is fixed.

## Safe Repo Visibility Rules

Repo visibility packs should remain safe by default:

- block sensitive paths instead of inlining them
- exclude binary and oversized files
- avoid symlink escape
- keep generated pack directories out of later scans
- use repo-external output paths for ad hoc preview when possible

## Safe Handoff Consumption Rules

Codex should treat all planning artifacts as hints, not proof.

Before execution:

- validate live repo truth again
- confirm exact allowed files
- confirm forbidden scope
- stop if source artifacts appear to contain secrets
- narrow or block if repo-local rules conflict with the planning artifacts

## Local Runtime And Output Directory Notes

For personal local use:

- keep generated artifacts in predictable locations
- avoid mixing runtime state, secrets, and planning artifacts in the same directory
- do not treat local helper directories as safe to share by default
- prefer review before copying artifacts outside the machine

## Long-Term Personal Use Checklist

- sensitive paths are blocked or excluded before context generation
- planning artifacts clearly say not authorization
- planning artifacts do not carry secrets
- Codex still revalidates live repo truth before execution
- closure and pattern artifacts do not preserve token material
