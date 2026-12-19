# Component Ownership

Ownership below describes intended monorepo ownership. The Browser Extension
1.0 follow-up working-tree sync has passed current-content reconciliation and
has been committed in the monorepo; its historical sync-time boundary remains
recorded as unproven.

| Component | Future owner | Current source | Current state |
| --- | --- | --- | --- |
| Cloud backend / Zeabur | PlanLoop Cloud | `apps/cloud` | internal-beta metadata foundation implemented; deployment not performed |
| Browser Extension | PlanLoop Cloud client surface | `apps/browser-extension` | 1.0 reconciled and committed; 3 referenced assets included; 5 unreferenced assets preserved outside closeout |
| macOS App / DMG | PlanLoop Desktop | `apps/desktop-macos` | baseline, OAuth PKCE, enrollment, heartbeat client implemented; distribution not closed |
| PlanLoopMCP | Transitional mixed component | `components/planloop-mcp` (source: `/Users/md/Antigravity MD/PlanLoopMCP`) | runtime remains exact committed snapshot; 2 canonical docs reconciled; 36 source working-tree docs preserved in non-canonical archive; source working tree remains external |
| Codex Companion | PlanLoop Desktop coordination capability | `runtimes/codex-companion` | optional legacy isolated App Server adapter; active-session Goal binding is not proven |
| Official Codex Desktop / CLI | User and OpenAI | external official client | owns account, subscription, model selection and engineering session; not bundled by the standard Desktop package |
| Local Reader | PlanLoop Desktop capability | partially documented in PlanLoopMCP | `PLANLOOP_DESKTOP_CAPABILITY`; source boundary not confirmed |
| Tunnel Runtime | PlanLoop Desktop capability | embedded in PlanLoopMCP | retained embedded for first import; no separate destination |
| Shared Contracts | PlanLoop Cloud / Desktop integration boundary | `packages/shared-contracts` | Contract V1.1 canonical; golden vectors committed |
| Pixiu safety concepts | Desktop / Cloud selective migration | `/Users/md/Antigravity MD/Pixiu Harness 3280 Swarm Mode` | full repository import forbidden |

## Boundary rules

- PlanLoopMCP is not classified as only a PlanLoop Desktop runtime. Its
  current source shape combines runtime, orchestrator, evidence, and related
  documentation concerns.
- PlanLoopMCP archive documents under
  `components/planloop-mcp/docs/superpowers/archive/` are provenance and
  handoff history only. They are not runtime authority, current product
  specification, or execution authorization.
- The complete PlanLoopMCP document reconciliation inventory is owned by
  `migration/SOURCE_IMPORT_REGISTRY.yaml`; migration prose is a human-readable
  summary and must not duplicate the full item list.
- Local Reader remains a PlanLoop Desktop capability and keeps filesystem
  authority in the PlanLoopMCP runtime until a later boundary review.
- Tunnel Runtime remains embedded in PlanLoopMCP for the first import; no
  separate Tunnel Runtime destination is established.
- The original committed import remains preserved as history; the Browser
  Extension destination now includes the reconciled external 1.0 working-tree
  changes plus destination-local changes.
- Browser Extension has passed its component-specific import gate.
- Cloud and Desktop are now monorepo-authored implementation surfaces. Cloud
  deployment and Desktop distribution remain separate gates.
- Official Codex Desktop/CLI remains the user's engineering executor. PlanLoop
  owns governance, context, authority and evidence; the Desktop standard bundle
  does not require Codex binaries. The latest isolated `NOT_INCLUDED` package
  candidate is source snapshot `1cd27d356316d001b39d4a513e9916c920668981`,
  tree `16d7021726e58c49a0d393143cd1bb6efa7dddf4`, based on `0760476e`; it is
  not an upstream/main commit. Its package receipt records Release packaging
  and ad-hoc signature verification, with `installed: false` and
  `launched: false` at packaging time. A later one-time startup diagnostic
  attempted direct launch and LaunchServices open: direct launch aborted in
  AppKit/HIServices `RegisterApplication`, `open -a` returned
  `kLSNoExecutableErr`, and targeted `lsregister` operations failed from the
  Spotlight scan. Pre/post registry dumps contained no candidate registration;
  port 8888 remained idle and the existing 8787 process was preserved. The
  candidate has not passed runtime startup or 8888 acceptance. Local native
  OAuth and Cloud readback changes remain uncommitted and undeployed.
- The Cloud Native PM OAuth route now locally allowlists the official Codex
  stable CIMD client while retaining the existing ChatGPT client. A route smoke
  passed against the local implementation; lockfile-exact Cloud tests and
  production OAuth verification remain NOT_PROVEN.
- Hooks and MCP calls are observations/tool transport, not Cloud authority or
  Writer permission. Cloud attestation still requires the existing Cloud Goal
  identity, provider Thread identity, device signature, fresh observation and
  current Goal/Repo/Session binding.
- The public Codex `ThreadGoal` schema exposes a thread ID and Goal contents,
  but no separate Goal ID. Cloud's current GoalRepoBinding readback exposes the
  persisted `codexGoalId`/`legacyActiveGoalRef`; it does not expose the active
  ProviderThreadBinding. The lifecycle readback only carries provider IDs from
  a terminal disposition. Thus the Cloud Goal identity exists, while current
  official Codex Thread/Goal observation and its correlation to that identity
  remain NOT_PROVEN. Hooks expose session/turn observations, not Goal authority;
  never treat a session ID as a provider Goal ID or read private Codex SQLite.
- OpenAI documents `codex app-server` as experimental and not supported for
  production workloads. It may be used for local diagnostics, but not as the
  production dependency for M2-C active-session Goal binding. See the [App
  Server documentation](https://learn.chatgpt.com/docs/app-server) and [CLI
  command maturity](https://learn.chatgpt.com/docs/developer-commands).
- A local read-only probe of the current official Codex CLI thread returned an
  `active` Goal whose objective mentions M2-C but omits the original PlanLoop
  Goal ID and Intent ID; the public response has no separate Goal ID field.
  This is diagnostic evidence only and does not prove Cloud Goal/Session
  binding. Do not repeat the probe without new evidence or an authorized API
  version change.
- The legacy `codexGoalAdoption.ts` adapter creates a dedicated metadata thread
  and reads private Codex `goals_1.sqlite` state. That is not active-session
  adoption evidence and must not satisfy M2-C attestation.
- SIWC plan-usage approval applies only if PlanLoop itself initiates model
  inference; it is not a prerequisite for PlanLoop governance or MCP tools.
- Current local Cloud readback changes keep the saved GoalVersion contract
  separate from active Session/Binding execution authority. Stale Session r5 /
  Binding r4 data is exposed only as a workspace-scoped `NOT_PROVEN` diagnostic
  projection; the separate Owner/Admin contract read verifies saved identity,
  schema and digest while explicitly returning
  `executionAuthority: false` and `bindingAuthority: NOT_EVALUATED`. Local
  isolated typecheck/build and HTTP contract checks passed. The routes remain
  undeployed, the connected Cloud readback tools are unavailable in this
  session, and no live GoalVersion/Binding or Writer authority is proven.
- Other source repositories remain external until their own import gates pass.
