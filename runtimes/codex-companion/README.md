# PlanLoop Codex Companion

This package is the PlanLoop-owned execution-host boundary for Desktop-managed
Codex runs. It is intentionally separate from `components/planloop-mcp`:
PlanLoopMCP remains a read-only engineering surface, while this runtime owns
the child `codex app-server --stdio` process and its PlanLoop-bound thread and
turn lifecycle.

## Safety boundary

Every turn is admitted with all of the following bound in memory:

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
not persist Cloud custody or bypass PlanLoop Cloud authority; a production
Desktop integration must supply the authoritative adapter before admitting a
mutation-capable turn.

## Verification

The unit suite covers exact binding, stale HEAD/lease rejection, fence and
late-event races, process-death fail-closed behavior, and replacement floors.
`realAppServer.test.ts` is opt-in (`PLANLOOP_COMPANION_REAL_APP_SERVER=1`) and
uses a disposable Git repository to verify the actual local Codex app-server
handshake, owned thread, exact turn interrupt, matching terminal event, and
unchanged worktree.
