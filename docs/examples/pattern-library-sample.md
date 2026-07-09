# Pattern Library

## Objective Context
Preserve reusable acceleration patterns from prior slices.

## Purpose
This artifact distills reusable acceleration patterns from prior planning, handoff, and feedback artifacts.
It is meant to speed up the next GPT to Codex loop by preserving what already worked and what should be avoided.

## Product Boundary
- reusable pattern artifact only
- not authorization
- not live repo truth
- not target repo governance enforcement
- not cross-repo execution
- Codex still validates target repo state before execution

## Source Artifacts Used
- Execution feedback summary: execution-feedback-summary.md
- Execution mode decision: execution-mode-decision.md
- Codex execution handoff: codex-execution-handoff.md

## Reusable Patterns
### Combined bounded slice
- applies_when: The slice is bounded, low-to-medium risk, and exact allowed files can stay stable through closeout.
- reuse_rule: Prefer a combined implementation batch when repo-local truth is clean and verification is explicit.
- avoid_rule: Do not reuse this pattern when allowed files expand, high-risk contracts enter scope, or repo-local rules require split handling.

### Browser evidence fallback hygiene
- applies_when: UI-adjacent work closes with tests or HTTP verification but live browser evidence is unavailable.
- reuse_rule: Record blocked browser smoke explicitly and keep substitute evidence separate from browser-evidence claims.
- avoid_rule: Do not label HTTP route verification or automated tests as browser evidence.

## Library Usage Rule
Use this library as a routing and acceleration hint only.
If live repo truth or repo-local constraints conflict with a stored pattern, Codex must narrow, split, or block based on the current repo state.

## Non-Authorization Boundary
This library stores reusable patterns.
It does not authorize execution and does not replace repo-local validation.
