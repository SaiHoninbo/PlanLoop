# Codex observability integration map

Donor baseline inspected read-only: `CodexUsageStatus` v2.4.136,
commit `74ec461e69769da1d235b5d4e94cede7d74f8050`.

## PlanLoop integration

| Donor area | PlanLoop adaptation |
| --- | --- |
| `AppDelegate.swift` status item/popover setup | `PlanLoopCodexUsageRuntimeController` owns one `NSStatusItem`, one 430 pt `NSPopover`, first-click hosting, dynamic height, outside-click close, and tab selection inside PlanLoop Desktop. Donor `AppDelegate` and `AppMain` are excluded. |
| `UsagePopoverView.swift` and `Popover/*` | Donor overview, history, account, settings, quota, Reset Credit, and quick-action presentation are used. The header is branded PlanLoop Desktop. The PlanLoop status summary is injected into Overview. |
| `OverviewTabView.swift` execution/Turn rows | `activeExecutionsSection`, `overviewTurnActivity`, and their rendering helpers are removed. Overview composes alerts, update notice, quota, PlanLoop status, Reset Credit, and quick actions. |
| `UsageViewModel.swift`, `CodexLocalUsageObserver.swift`, `ChatExecutionTracking.swift` | One PlanLoop-owned model starts the donor read-only observer and HUD tracking projection. It accepts the normal `~/.codex` root and profile-scoped managed roots while retaining root/profile/source identity. |
| `HUD/CodexFloatingHUDView.swift`, `FloatingHUDPanelController.swift`, HUD policies | Donor card, ETA V1, token-rate presentation, completion retention, dismissal, recovery, and geometry/scroll behavior are wired to the same model. The HUD remains the only surface containing Chat execution details. |
| donor persistence and lifecycle | The donor app entry point, standalone delegate, and destructive retired-feature cleanup are excluded. History, profiles, token activity, and token ledger use PlanLoop-owned paths. Automatic donor release checks/install and Login Item registration are not started. |

The observation data root is:

```text
~/Library/Application Support/PlanLoop/codex-observability/
```

History, profiles, token activity, local token ledger, update receipt, HUD
preferences, and logging use PlanLoop identity. Codex rollout/session files are
read-only observation inputs. No donor data import or dual writer is enabled.

`PlanLoopDesktopStatusSection` reads existing PlanLoop projections. It never
shows raw IDs, digests, credentials, or protocol tokens. Writer Lease currently
has no compact display projection in `DesktopStore`, so the row reports that
the value is unavailable rather than inferring a lease state.

## Window and product ownership

- PlanLoop keeps `.regular` activation and owns the only app lifecycle and bundle.
- Launch creates the Menu Bar surface and HUD; it does not open the Full Workspace.
- The Full Workspace is created only after an explicit PlanLoop action and stays
  available after its window closes.
- The app continues running after the Full Workspace closes.
- `MenuBarExtra` and the previous placeholder Popover/HUD shell are removed.
- The package has an internal SwiftPM target for the copied Swift 5 donor runtime;
  no external package or lockfile dependency was added.

## Acceptance status

Source composition and storage boundary checks are in
`Tests/PlanLoopDesktopTests/CodexObservabilityBoundaryTests.swift`. These checks
do not substitute for PlanLoop runtime screenshots or observed 0/1/3 Chat runs.
The candidate remains unready until native runtime evidence is captured and
the factual active-Chat cases available on this machine are recorded.
