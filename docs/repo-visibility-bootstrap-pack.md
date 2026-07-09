# Repo Visibility Bootstrap Pack

## Purpose

This capability adds a GPT-initiated bootstrap step for personal local
development use.

GPT starts the loop by asking Codex to generate a repo visibility pack.
Codex then produces a stable read-only pack inside the target repo so GPT can
read full safe development context before deeper routing, acceleration, or
planning.

This capability is Step 0 context acquisition only.

## CLI Entry Point

Use:

```bash
npm run orchestrator:repo-visibility-pack -- --root . --mode personal-full
```

Optional:

```bash
--output <dir>
```

The default output directory is:

```text
.orchestrator/repo-visibility/<timestamp>/
```

## Pack Contents

The pack writes:

- `repo-truth.md`
- `repo-tree.txt`
- `safe-files-index.json`
- `full-repo-context-part-001.md`
- additional `full-repo-context-part-*.md` files if needed
- `excluded-files.md`
- `sensitive-paths-blocked.md`
- `bootstrap-summary.md`

## Product Boundary

This capability:

- gives GPT stable repo context when direct MCP file view is partial or unreliable
- stays read-only
- avoids secret and generated junk paths
- keeps Codex responsible for live repo truth and execution

This capability does not:

- authorize implementation
- change MCP public API
- enforce target repo governance
- execute across repos
- change runtime server behavior

## Safety Rules

- `repo-truth.md` must be collected before creating the output directory
- `.orchestrator/repo-visibility/**` must be excluded from scans
- denied sensitive paths only appear as path plus blocked reason
- binary files are never inlined
- symlinks that escape the repo root are blocked
- oversized files are indexed but not inlined

The pack must explicitly say:

- read context only
- not authorization
- Codex still owns live repo truth and execution
