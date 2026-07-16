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
| Codex Companion | PlanLoop Desktop internal runtime | UNKNOWN | source not confirmed |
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
- Other source repositories remain external until their own import gates pass.
