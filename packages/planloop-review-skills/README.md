# PlanLoop Review Skills

Phase 1 provides a platform-neutral, deterministic review contract resolver.
Repo signal collection belongs to the caller. The core package does not read a
repository, cwd, environment variables, network, clock, or shell.

`docs/gpl-ma/**` remains the sole GPL-MA governance authority. This package
stores only governance contract IDs and canonical relative paths; governance
integrity checks require an explicitly supplied `--governance-root`.

`PASS` means that a review request was resolved to a skill/profile contract. It
does not mean that a plan, implementation, execution package, or acceptance
decision passed.
