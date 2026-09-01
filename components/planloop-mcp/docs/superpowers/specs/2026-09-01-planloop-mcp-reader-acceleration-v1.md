# PlanLoop MCP Reader Acceleration V1

## Status

Current implementation specification for the readonly filesystem reader. This
document describes the 17-tool surface; historical compatibility evidence in
the archive remains unchanged.

## Reader contract

`read_file` keeps its existing whole-file request shape and accepts additive
`start_line`, `max_lines`, `max_bytes`, and `preview` fields. Line numbers are
1-based and inclusive. Byte, line, preview, and server output limits compose by
the most restrictive bound. UTF-8 projections never emit a partial character;
`byte_length` is the source file size and `returned_byte_length` is the payload
size.

`read_files` accepts one repository binding and an ordered batch of one to
eight file requests. Each item defaults to an 8 KiB projection and has a 16
KiB hard limit. The aggregate structured response is capped at 64 KiB. Item
errors are isolated and denied, binary, oversized, and non-file items never
return file bytes.

Filesystem policy remains responsible for path containment, deny patterns,
symlink checks, binary classification, and file-size limits. The shared reader
only performs bounded text projection.

## Search contract

`search_text` remains literal-only. The ripgrep implementation uses
`--fixed-strings`, `--no-config`, and `--` so query text cannot become a regex,
load user configuration, or be interpreted as an option. The filesystem
fallback uses the same literal matching semantics and existing work/output
budgets.

## Registration and authority

`read_files` is registered by legacy, modern, and controlled server builders.
The MCP surface remains readonly; no source-write, shell, Git, Cloud, or
approval authority is introduced. Local filesystem results do not synthesize
Cloud repository, Goal, or PM acceptance authority.

## Verification

The candidate is verified with bounded reader unit tests, mixed batch and
negative security cases, exact 17-tool registration checks, literal search
parity tests, and a disposable synthetic multi-root runtime. The production
8787/8788 lanes, Cloudflare route, and public connector are not changed by
this operation.
