# Orchestrator Review-Pack Export

Create a bounded reviewer-consumable export bundle from an existing completed
PlanLoopMCP execution-handoff run.

This MVP is export only:

- readonly source consumption only
- not authorization
- not execution
- not control surface
- does not modify upstream run artifacts
- does not rewrite final reports in place

## Purpose

The review-pack export bundles live repo truth, gate-state summary, verification
evidence, changed-file scope references, handoff snapshot, and final-report
reference metadata into one stable reviewer-facing directory.

Primary output target:

`.orchestrator/review-packs/<run-id>/`

Generated artifacts:

- `repo-truth.md`
- `gate-summary.md`
- `verification.md`
- `changed-files.md`
- `handoff-snapshot.md`
- `final-report-reference.md`
- `review-pack-manifest.json`

## Command

```bash
npm run orchestrator:review-pack-export -- --run .orchestrator/runs/<run-id>
```

Optional final-report reference:

```bash
npm run orchestrator:review-pack-export -- \
  --run .orchestrator/runs/<run-id> \
  --final-report closure.md
```

Optional explicit output path:

```bash
npm run orchestrator:review-pack-export -- \
  --run .orchestrator/runs/<run-id> \
  --output /tmp/planloop-review-pack-preview
```

## Inputs

Required:

- `--run <run-dir>`

Optional:

- `--final-report <markdown-file>`
- `--output <directory>`

The exporter expects a completed execution-handoff run with the existing
orchestrator artifacts already present and verification-compatible.

## Output Semantics

### `repo-truth.md`

Export-time git evidence:

- current branch
- current HEAD
- `origin/main` if available, otherwise `UNAVAILABLE`
- `git status --short --untracked-files=all`
- `git diff --name-status`
- `git diff --cached --name-status`

### `gate-summary.md`

Reviewer-facing summary of:

- review result
- `safe_to_proceed`
- recommended next gate
- decision outcome
- route type / route reason
- transport provenance

### `verification.md`

Fresh export-time evidence from the existing artifact-verification contract.

### `changed-files.md`

If `--final-report` is supplied, this file records:

- declared `changed_files`
- declared verification PASS lines

Without `--final-report`, the file records that execution closeout scope is not
yet available.

### `handoff-snapshot.md`

Reviewer snapshot of the current handoff state, including:

- review result
- decision outcome
- route type
- route reason
- execution-prep boundary reminder

### `final-report-reference.md`

Reference only:

- final report path
- `result`
- `formal_state`

If no final report is supplied, the file records that it is unavailable.

## Safety Boundary

This exporter must not:

- execute any gate
- approve execution
- mutate source handoff artifacts
- rewrite final reports
- expose raw root paths, tokens, credentials, tunnel URLs, or raw config
- add runtime control surface
- add Level 1 console routes

## Preview Guidance

If you only want to preview the exporter during local development, prefer an
output directory outside the repo such as `/tmp/...` so the generated bundle
does not become an unexpected untracked baseline.
