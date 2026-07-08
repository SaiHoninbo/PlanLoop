# Operator Admin Root Metadata Contract

## Purpose

This docs-only contract defines the exact Level 0 root metadata display
boundary.

It is a display contract only. It does not define root management.

## Allowed Root Metadata Fields

Level 0 may display only:

- `root_label`
- root availability status
- root directory validity
- root classification-safe summary
- root safety state
- deny-pattern count
- realpath resolution success or failure as boolean only

## Forbidden Root Metadata Fields

Level 0 must not display:

- raw root path
- realpath string
- mutable root config
- root add, remove, or edit actions
- root alias management
- `mcp-roots.conf` content
- operator scripts
- root proposal mutation
- secret-bearing root metadata
- credentials
- tokens

## Required Interpretation

- `realpath resolved` must be treated only as a boolean safety signal.
- It must not expose the realpath string.
- `root_label` must be a safe label, not a raw filesystem path.
- `deny-pattern count` may be shown as a count only, not as pattern contents
  when the patterns could reveal local config details.

## Contract Statement

The root metadata contract allows Level 0 to describe whether a configured
root appears available and safe to summarize. It does not expose raw local
paths, mutable root configuration, or root-management controls.
