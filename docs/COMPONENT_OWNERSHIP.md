# Component Ownership

Ownership below describes intended monorepo ownership. It does not transfer
authority from any current source repository.

| Component | Future owner | Current source | Current state |
| --- | --- | --- | --- |
| Cloud backend / Zeabur | PlanLoop Cloud | UNKNOWN | source not confirmed |
| Browser Extension | PlanLoop Cloud client surface | `/Users/md/Antigravity MD/PlanLoopExtension` | import blocked by dirty baseline |
| macOS App / DMG | PlanLoop Desktop | UNKNOWN | source not confirmed |
| PlanLoopMCP | Transitional mixed component | `/Users/md/Antigravity MD/PlanLoopMCP` | internal classification pending; import blocked by dirty baseline |
| Codex Companion | PlanLoop Desktop internal runtime | UNKNOWN | source not confirmed |
| Local Reader | PlanLoop Desktop capability | partially documented in PlanLoopMCP | `PLANLOOP_DESKTOP_CAPABILITY`; source boundary not confirmed |
| Tunnel Runtime | PlanLoop Desktop capability | embedded in PlanLoopMCP | retained embedded for first import; no separate destination |
| Shared Contracts | PlanLoop Cloud / Desktop integration boundary | NONE | no canonical package yet |
| Pixiu safety concepts | Desktop / Cloud selective migration | `/Users/md/Antigravity MD/Pixiu Harness 3280 Swarm Mode` | full repository import forbidden |

## Boundary rules

- PlanLoopMCP is not classified as only a PlanLoop Desktop runtime. Its
  current source shape combines runtime, orchestrator, evidence, and related
  documentation concerns.
- Local Reader remains a PlanLoop Desktop capability and keeps filesystem
  authority in the PlanLoopMCP runtime until a later boundary review.
- Tunnel Runtime remains embedded in PlanLoopMCP for the first import; no
  separate Tunnel Runtime destination is established.
- Current source repository authority is not transferred by this document.
- No component listed here is imported by the skeleton or correction batch.
  Ownership becomes effective only after a component-specific import gate
  passes.
