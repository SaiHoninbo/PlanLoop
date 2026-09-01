# Runtime Capability Matrix

## Purpose

This document records the RC1 runtime capability closure matrix for the
PlanLoopMCP local read-only MCP runtime. It reflects the current implemented
behavior after the multi-root runtime lane was verified and pushed.

This is documentation only. It does not change runtime behavior or authorize
future source edits.

## Runtime Scope

The runtime capability surface covered by Batch A is:

- `read_file`
- `read_files`
- `list_dir`
- `search_text`
- config roots and alias validation
- policy containment
- deny patterns
- allowed hosts
- single-root legacy paths
- multi-root alias-scoped paths

## Capability Matrix

| Capability | Current Behavior | Verification Status | RC1 Notes |
| --- | --- | --- | --- |
| `read_file` | Reads safe text files under the selected configured root. Rejects empty or root-only file paths. Returns structured content with `path_scope`, `path`, content, byte length, warnings, and errors. | Covered by `tests/multiRoot.test.ts` and full `npm test`. | In single-root mode, legacy unscoped paths are preserved. In multi-root mode, file paths must be alias-scoped. |
| `read_files` | Reads an ordered batch of up to eight safe text files under one repository binding. Each item is bounded to 8 KB by default and 16 KB maximum; aggregate structured output is capped at 64 KB. | Covered by `tests/readFiles.test.ts`. | Item failures are returned without leaking bytes from denied, binary, or oversized files. |
| `list_dir` | Lists entries under a safe directory path, filters deny-patterned children, sorts entries by name, and reports hidden-entry warnings when deny patterns hide entries. | Covered by `tests/multiRoot.test.ts` and full `npm test`. | In multi-root mode, `.` returns a virtual root listing of aliases. Alias-scoped paths route to the selected root. |
| `search_text` | Searches safe text files with literal matching via ripgrep when available and falls back to literal filesystem search when ripgrep is unavailable. Returns match path, line, column, preview, and total match count. | Covered by `tests/multiRoot.test.ts` and `tests/searchEngine.test.ts`. | `--fixed-strings`, `--no-config`, and `--` prevent regex/config/option interpretation. |
| Config roots | Supports legacy `--root` single-root mode, direct `--root-map alias=path`, and `MCP_ROOTS` mappings. | Covered by `tests/config.test.ts`. | Multi-root config switches `rootLabel` to `MULTI_ROOT`; the first configured root remains the primary compatibility root. |
| Alias validation | Root aliases allow letters, numbers, `_`, and `-`; duplicate aliases are rejected. | Covered by `tests/config.test.ts`. | Alias-required routing is the RC1 multi-root contract outside virtual root listing. |
| Policy containment | Resolves configured roots with realpaths and rejects symlink escapes outside the selected root. | Covered by `tests/multiRoot.test.ts` and policy use in tool tests. | Containment is enforced per selected root, not only against the primary root. |
| Deny patterns | Blocks configured sensitive patterns such as `.env`, keys, `.git`, `node_modules`, build outputs, and Next.js outputs. | Covered indirectly through policy and tool behavior. | `list_dir` hides denied children; file and search access skip or reject denied targets depending on operation path. |
| Allowed hosts | Supports explicit allowed host configuration and rejects unknown host headers. | Covered by `tests/multiRoot.test.ts`. | Host policy is runtime HTTP boundary behavior, not an auth replacement. |
| Single-root legacy behavior | Preserves legacy unscoped path behavior for tools. | Covered by `tests/multiRoot.test.ts`. | Single-root output remains unscoped; `formatScopedPath` does not add aliases when only one root exists. |
| Multi-root alias-scoped behavior | Requires `<alias>/<path>` for file/search/list operations except virtual root listing with `.`. Missing and unknown aliases produce explicit errors. | Covered by `tests/multiRoot.test.ts`. | There is no fallback to primary root in multi-root mode. |

## Search Output Contract

`search_text` has two execution paths:

- ripgrep path, selected once at startup from `MCP_RG_BIN`, the bundled
  runtime sibling, or a scanned system `PATH`
- filesystem fallback path, used when `rg` is unavailable

Both paths share the same public output contract:

- `path` is the display path for the matched file
- single-root display paths are legacy unscoped relative paths
- multi-root display paths are alias-scoped paths in the form
  `<alias>/<file path relative to selected root>`
- paths must not be absolute
- paths must not include traversal artifacts such as `../`
- aliases must not be double-prefixed

The ripgrep path normalizes match paths before formatting display paths so the
public contract matches fallback search output.

## Error And Boundary Contract

| Condition | Runtime Result |
| --- | --- |
| Empty `search_text` query | `empty_query` policy error |
| Query exceeds maximum length | `query_too_long` policy error |
| Absolute path input | `absolute_path` policy error |
| Path traversal input | `path_traversal` policy error |
| Missing alias in multi-root mode | `missing_root_alias` policy error |
| Unknown alias in multi-root mode | `unknown_root_alias` policy error |
| Symlink escapes selected root | `symlink_escape` policy error |
| Binary file read/search target | rejected or skipped according to tool path |
| File exceeds configured maximum | rejected or skipped according to tool path |

## Windows Path Note

Windows path behavior is best-effort for RC1. The current implementation
normalizes backslashes in user-provided relative paths and uses Node path
utilities, but Windows-specific runtime behavior is not an RC1 guarantee unless
it is covered by tests.

## Batch A Closure

Current runtime behavior is sufficient for RC1 documentation closure based on
the prior verified runtime lane:

- targeted multi-root/config tests passed
- full npm test passed
- multi-root `search_text` alias-scoped display path was verified

If a future audit finds runtime behavior that contradicts this matrix, the
correct next result is:

```text
PLANLOOP_BATCH_A_RUNTIME_FIX_REQUIRED_SPLIT
```

Runtime fixes must be split from Batch A.
