# PlanLoop Codex Companion

This package contains PlanLoop's local execution coordination code and a
retained Codex App Server adapter. The adapter is an optional legacy/diagnostic
path, not the standard Desktop execution dependency. The standard Desktop
bundle declares `codex_runtime.status: NOT_INCLUDED` and does not require Codex
binaries for Desktop startup or managed readonly MCP transport.

Official Codex Desktop/CLI remains the user's engineering client and owns the
user's account, subscription and active session. This adapter's own
App-Server-created thread is not evidence of the user's active official Codex
Goal/Thread, and a successful adapter fixture cannot satisfy M2-C provider
identity, production execution or Writer acceptance. OpenAI currently marks
`codex app-server` experimental and unsupported for production workloads; do
not treat this adapter as the production bridge for M2-C. See the [App Server
documentation](https://learn.chatgpt.com/docs/app-server).

The package is intentionally separate from `components/planloop-mcp`, which
remains the MCP engineering tool surface. Preserve the adapter code and tests
for compatibility and local diagnostics; use an officially supported
integration path only after its identity and authority contract is proven.

## Safety boundary

When the optional adapter is exercised in an isolated diagnostic or fixture,
each turn is admitted with all of the following bound in memory:

- Goal version, repository binding, and execution run;
- expected repository HEAD;
- lease ID, epoch, and fencing token;
- the PlanLoop-owned app-server thread and exact active turn;
- a deterministic binding digest.

The host refuses `thread/start` and `turn/start` when the injected authority
port does not prove an exact active lease and matching HEAD. A fence blocks
new turns and permits only the exact interrupt for the currently bound turn.
The interrupt RPC is not terminal evidence: the host waits for the matching
`turn/completed` notification. If the child exits first, the host enters
`NOT_PROVEN` and replacement remains blocked.

Replacement admission requires terminal proof, a fresh repository readback,
and a strictly higher fencing token. The package does not control arbitrary
Desktop-created tasks and does not claim atomic thread stop.

`CodexExecutionAdmission` is an injected authority port. This package does
not persist Cloud custody or bypass PlanLoop Cloud authority. A fixture-level
admission port and adapter-owned thread do not prove a production Desktop
integration or bind the user's active Codex session. No mutation-capable turn
may be admitted until a supported executor and its authoritative identity
adapter satisfy the existing Cloud, Goal, Repo, Job and Writer contracts.

## Verification

The unit suite covers the adapter's exact binding, stale HEAD/lease rejection,
fence and late-event races, process-death fail-closed behavior, and replacement
floors. `realAppServer.test.ts` is opt-in
(`PLANLOOP_COMPANION_REAL_APP_SERVER=1`) and uses a disposable Git repository
to diagnose the local App Server handshake, adapter-owned thread, exact turn
interrupt, matching terminal event, and unchanged worktree. It is not a
production support assertion or evidence for the user's active official
Codex session.
