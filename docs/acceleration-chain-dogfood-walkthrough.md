# Acceleration Chain Dogfood Walkthrough

## Purpose

This walkthrough is a low-risk dogfood flow for the completed PlanLoopMCP
acceleration chain.

It exists to validate:

- artifact sequence
- artifact naming stability
- Codex handoff consumability
- friction points in the completed GPT to Codex acceleration workflow

It does not add a new core acceleration module.

## Completed Chain

The completed chain is:

1. GPT starts with a user objective.
2. Codex generates a repo visibility bootstrap pack.
3. GPT or Codex generate or consume an acceleration candidate pack.
4. Repo adapter profile provides routing prior.
5. Execution mode selector writes `execution-mode-decision.md`.
6. Codex handoff compiler writes `codex-execution-handoff.md`.
7. Codex validates live repo truth before any execution.
8. Execution feedback intake captures closeout.
9. Pattern library records reusable acceleration patterns for later routing.

## Product Boundary

This dogfood flow is intentionally narrow:

- not authorization
- not live repo truth
- not target repo governance enforcement
- not cross-repo execution
- Codex still validates target repo state before execution

The chain produces planning, handoff, feedback, and pattern artifacts.
Execution still depends on repo-local truth and repo-local rules at the moment
Codex actually enters the target repo.

## Minimal Inputs

You need:

- a `request.md` file containing the real objective
- a chosen target repo
- optional repo-specific routing hints for `repo-adapter-profile.md`
- a Codex closure record after execution so `execution-feedback-summary.md` can be generated

## Command Sequence

### 1. Generate repo visibility bootstrap pack

```bash
npm run orchestrator:repo-visibility-pack -- --root . --mode personal-full
```

Expected artifacts:

- `.orchestrator/repo-visibility/<timestamp>/repo-truth.md`
- `.orchestrator/repo-visibility/<timestamp>/repo-tree.txt`
- `.orchestrator/repo-visibility/<timestamp>/safe-files-index.json`
- `.orchestrator/repo-visibility/<timestamp>/full-repo-context-part-*.md`
- `.orchestrator/repo-visibility/<timestamp>/excluded-files.md`
- `.orchestrator/repo-visibility/<timestamp>/sensitive-paths-blocked.md`
- `.orchestrator/repo-visibility/<timestamp>/bootstrap-summary.md`

### 2. Generate acceleration candidate pack

```bash
npm run orchestrator:cross-repo-pack -- --request request.md
```

Expected artifact:

- `cross-repo-acceleration-candidate-pack.md`

### 3. Generate repo adapter profile

Example:

```bash
npm run orchestrator:repo-adapter-profile -- --repo PlanLoopMCP
```

Expected artifact:

- `repo-adapter-profile.md`

### 4. Generate execution mode decision

```bash
npm run orchestrator:execution-mode-selector -- --request request.md
```

Expected artifact:

- `execution-mode-decision.md`

Typical optional inputs:

- `--repo-adapter-profile repo-adapter-profile.md`
- `--acceleration-candidate-pack cross-repo-acceleration-candidate-pack.md`
- `--repo-visibility-summary .orchestrator/repo-visibility/<timestamp>/bootstrap-summary.md`

The decision artifact may also include Fast Lane assessment metadata. Fast Lane
is selector-level guidance only:

- it is not `FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`
- it maps eligible low-risk work to `COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`
- it does not certify live repo truth

### 5. Compile Codex execution handoff

```bash
npm run orchestrator:codex-handoff-compiler -- --request request.md
```

Expected artifact:

- `codex-execution-handoff.md`

Typical optional inputs:

- `--repo-adapter-profile repo-adapter-profile.md`
- `--acceleration-candidate-pack cross-repo-acceleration-candidate-pack.md`
- `--repo-visibility-summary .orchestrator/repo-visibility/<timestamp>/bootstrap-summary.md`
- `--execution-mode-decision execution-mode-decision.md`

### 6. Codex validates live repo truth and executes

This step is intentionally not replaced by PlanLoopMCP artifacts.

Codex must still validate:

- current branch
- `HEAD`
- `origin/main`
- tracked dirty files
- staged files
- allowed-files boundary
- repo-local rules
- verification requirements

### 7. Generate execution feedback summary

After Codex closes the slice and produces a closure record:

```bash
npm run orchestrator:feedback-intake -- --closure closure.md
```

Expected artifact:

- `execution-feedback-summary.md`

### 8. Generate pattern library update

```bash
npm run orchestrator:pattern-library -- --request request.md
```

Expected artifact:

- `pattern-library.md`

Typical optional inputs:

- `--execution-feedback-summary execution-feedback-summary.md`
- `--acceleration-candidate-pack cross-repo-acceleration-candidate-pack.md`
- `--execution-mode-decision execution-mode-decision.md`
- `--codex-execution-handoff codex-execution-handoff.md`

## Artifact Naming Reference

The intended names in the completed chain are:

- `request.md`
- `repo-adapter-profile.md`
- `cross-repo-acceleration-candidate-pack.md`
- `execution-mode-decision.md`
- `codex-execution-handoff.md`
- `closure.md`
- `execution-feedback-summary.md`
- `pattern-library.md`

Repo visibility output remains the only timestamped path because it is a
bootstrap pack directory, not a single markdown artifact.

## Handoff Consumption Rule

The handoff is considered consumable if Codex can read:

- objective
- selected candidate mode
- fallback mode
- Fast Lane decision and mapping or rejection context
- allowed-files candidate
- forbidden scope candidate
- stop conditions
- required validation

without requiring extra clarification before repo-local validation begins.

## Friction Log

Record dogfood issues here rather than silently changing scope:

- command friction:
- artifact naming confusion:
- missing input assumptions:
- handoff ambiguity:
- repo-local validation mismatch:
- closure capture friction:
- pattern reuse ambiguity:

## Success Criteria

Dogfood is successful if:

- the acceleration chain can be followed from `request.md` to `codex-execution-handoff.md` without reopening governance discussion
- artifact names and sequence remain clear
- Codex can consume the handoff directly after live repo truth validation
- feedback and pattern artifacts can be generated without inventing new core modules
- friction points are documented explicitly instead of patched outside the slice
