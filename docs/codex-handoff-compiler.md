# Codex Handoff Compiler

## Purpose

This capability compiles existing planning artifacts into one
`codex-execution-handoff.md` file that Codex can use as a narrowed execution
starting point.

It exists to reduce repeated handoff stitching after the repo visibility,
candidate pack, repo profile, feedback, and mode decision layers already exist.

## CLI Entry Point

Use:

```bash
npm run orchestrator:codex-handoff-compiler -- --request request.md
```

Optional inputs:

```bash
--repo-adapter-profile repo-adapter-profile.md
--acceleration-candidate-pack cross-repo-acceleration-candidate-pack.md
--repo-visibility-summary bootstrap-summary.md
--execution-mode-decision execution-mode-decision.md
--output codex-execution-handoff.md
```

## Artifact Output

The compiler writes:

- `codex-execution-handoff.md`

The handoff contains at minimum:

- objective
- selected candidate mode
- fallback mode
- Fast Lane assessment and guidance
- narrowed allowed-files candidate
- forbidden scope candidate
- risk inputs
- stop conditions
- required Codex validation
- non-authorization boundary

## Product Boundary

This capability:

- is a handoff artifact only
- compiles prior planning artifacts into one Codex-facing document
- reduces repeated manual stitching between planning and execution
- may carry Fast Lane guidance as selector metadata only

This capability does not:

- authorize execution
- replace live repo truth
- enforce target repo governance
- execute across repos

Codex must still validate target repo state before execution.

## Fast Lane Guidance

When `execution-mode-decision.md` marks Fast Lane as eligible, the compiled
handoff should preserve:

- `fast_lane_decision: ELIGIBLE`
- `fast_lane_repo_truth_requirement: REQUIRED_AT_EXECUTION_PREFLIGHT`
- `fast_lane_mapping: COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`
- the fixed combined closeout checklist:
  - precheck repo truth
  - lock allowed files
  - implement within allowed files only
  - verify
  - forbidden diff / scope check
  - commit
  - push
  - final closeout evidence

When Fast Lane is rejected, the handoff should preserve the rejection code and
fallback guidance without claiming any live repo truth certification or
execution authority.
