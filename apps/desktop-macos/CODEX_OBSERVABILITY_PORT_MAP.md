# Codex observability port map

Donor baseline inspected read-only: `CodexUsageStatus` tag `v2.4.136`, commit
`74ec461e69769da1d235b5d4e94cede7d74f8050`.

| Donor area | Reuse intent | PlanLoop status |
| --- | --- | --- |
| `CodexLocalUsageObserver.swift` | Read-only rollout observation, source roots, thread lineage, recovery | Not ported or started yet |
| `ChatExecutionTracking.swift` | Top-level Chat admission, retained completion, token-rate window, manual HUD dismissal | Not ported or started yet |
| `ExecutionEstimation.swift` | Elapsed-conditioned ETA V1 and out-of-support handling | Not ported or started yet |
| `LocalTokenUsageLedger.swift`, `TokenActivityStore.swift` | Local token history and rate presentation | Not ported; no shared writer created |
| `UsageViewModel.swift`, `CodexAppServerClient.swift`, account/profile stores | Usage/account projections and refresh behavior | Not ported; no account claims shown |
| `HUD/CodexFloatingHUDView.swift`, `FloatingHUDPanelController.swift`, `HUDMetrics.swift`, `HUDPlacementPolicy.swift` | HUD card design, fixed-base geometry, scroll handling | Integration shell only; donor HUD behavior is not yet present |
| `Popover/OverviewTabView.swift`, `HistoryTabView.swift`, `AccountTabView.swift`, `SettingsTabView.swift` | Mature information display and interaction patterns | Replaced by PlanLoop-owned compact surface structure; data adapters remain absent |
| `AppMain.swift`, `AppDelegate.swift`, app settings/persistence ownership | Standalone app shell and donor persistence owner | Excluded from port |

PlanLoop's reserved storage root follows the existing Application Support
convention: `PlanLoop Desktop/codex-observability/`. It is separate from the
donor suite `com.openai.codex-usage-status`. This change does not yet start an
observer or create persistent files.

## Boundaries

- `MenuBarExtra` owns usage/status/control navigation only and has no Chat list.
- The separate HUD window is the intended detailed Chat surface, but currently
  reports that observation is not connected.
- No UI state changes Cloud, Writer Lease, execution admission, Goal closure,
  Git custody, or identity authority.
- Usage values, Chat counts, account identities and health history are not
  fabricated while their PlanLoop-owned projections are unavailable.
