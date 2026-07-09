# Execution Mode Selector

## Purpose

This capability turns planning inputs into a deterministic
`execution-mode-decision.md` artifact.

It exists to reduce repeated human debate about whether the next slice should
run as fast, combined, plan-then-implement, split, or blocked.

## CLI Entry Point

Use:

```bash
npm run orchestrator:execution-mode-selector -- --request request.md
```

Optional inputs:

```bash
--repo-adapter-profile repo-adapter-profile.md
--acceleration-candidate-pack cross-repo-acceleration-candidate-pack.md
--repo-visibility-summary bootstrap-summary.md
--risk-input "small scope"
--stop-condition "allowed files need expansion beyond the declared slice"
--output execution-mode-decision.md
```

## Artifact Output

The selector writes:

- `execution-mode-decision.md`

The artifact includes at minimum:

- selected candidate mode
- fallback mode
- rejected modes
- risk inputs
- repo-profile hints used
- required Codex validation
- stop conditions
- non-authorization boundary

## Candidate Modes

- `FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`
- `COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`
- `PLAN_THEN_IMPLEMENT`
- `SPLIT_GATE_ONLY_WHEN_NEEDED`
- `BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK`

## Product Boundary

This capability:

- is a suggestion artifact only
- helps GPT and Codex converge on one likely execution shape faster
- keeps deterministic rejection reasoning in one reusable artifact

This capability does not:

- authorize execution
- replace live repo truth
- enforce target repo governance
- execute across repos
- validate the selected mode inside the target repo

Codex must still validate the selected mode inside the target repo before any
implementation work begins.
