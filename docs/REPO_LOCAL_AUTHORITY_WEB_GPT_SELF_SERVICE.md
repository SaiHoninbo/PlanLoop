# Repo-local authority and Web GPT self-service

## Current Goal and authority revalidation

For the current Group6 governance revalidation, the authoritative PlanLoop
Goal identity is the stored `thread_goals.goal_id`
(`9c64dd6a-2c1c-490a-9953-e804b2037c9e`). The current task's transport
`thread_id` (`01a00962-8bf0-73a0-8dcd-04cb860dc67f`) is not a Goal ID and must
not be used as one. Any repository, session, device, or capability binding
must revalidate the stored Goal identity, expected canonical HEAD
`a9fb50ae9abe29e47e7f585c410a3080698777d0`, and the applicable authority
revision before a request is accepted.

The fallback boundary is promotion-only. If managed authority cannot be
revalidated, the request remains read-only or blocked; no fallback may grant
source-write authority, select the first or ambient repository root, switch
repositories, or turn metadata returned to Web GPT into a filesystem path.

The Web GPT/PM and Codex responsibilities remain separate. Web GPT/PM owns
request-scope selection, stored-Goal authority review, and the PM acceptance
decision. Codex performs only the bounded, request-scoped inspection and
evidence preparation authorized for the active Goal; Codex output, a provider
thread, or a transport `thread_id` cannot grant authority, select a source
root, or declare PM acceptance. Cloud and PlanLoop authority records remain
the source of capability facts.

This promoted contract separates logical repository identity, local filesystem
identity, and execution binding identity.

Cloud authorizes the active organization/workspace/membership, Desktop lease,
device declaration, LogicalRepository, canonical alias, path digest, and
location/registry revisions. Desktop validates strict discovery authority and
materializes a private local mapping plus approval ledger. A local dev/inode
observation detects replacement of a checkout at the same canonical path.

The public flow is:

1. Desktop declares or refreshes each repository through authenticated Cloud
   authority; `MembershipRepositoryAssignment` is not discovery authority.
2. Web GPT calls `list_repositories` or `resolve_repository` against the fixed
   connector and receives metadata only.
3. A filesystem request names one explicit canonical alias.
4. Cloud exchanges the assertion for a short-lived capability bound to exactly
   one current session/device/repository/Goal authority snapshot.
5. PlanLoopMCP revalidates the selected local mapping, approval, realpath,
   path digest, dev/inode, and Cloud revisions, then creates one
   `BOUND_REPOSITORY` request context.
6. The read-only tool runs only inside that root. The capability cannot cross
   repositories or survive authority drift.

The process profile may retain exactly one canonical `planloop` bootstrap root
and report `root_count=1`; that bootstrap is non-authoritative. Many managed
repositories remain request-scoped and are never mounted as ambient roots.

No first-root fallback or global root switching is permitted. Unknown,
ambiguous, stale, inactive, cross-device, cross-workspace, replaced-filesystem,
or unapproved aliases fail closed without blocking independently valid aliases.
Cloud and discovery responses never include absolute local paths.

Repository deactivation is pending a separate authenticated operation when no
existing safe API is available. Public listener/tunnel/Cloudflare/DNS/token
cutover remains a separate operational gate from source promotion.
