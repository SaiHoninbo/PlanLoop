#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_SOURCE="$ROOT_DIR/Sources/PlanLoopDesktop/App/PlanLoopDesktopApp.swift"
MENU_SOURCE="$ROOT_DIR/Sources/PlanLoopDesktop/Views/MenuBarView.swift"
HUD_SOURCE="$ROOT_DIR/Sources/PlanLoopDesktop/Views/HUDView.swift"
ACTION_SOURCE="$ROOT_DIR/Sources/PlanLoopDesktop/Views/HumanActionPresenters.swift"
HUD_BRIDGE="$ROOT_DIR/Sources/PlanLoopDesktop/App/HUDWindowController.swift"
PLIST_BUILDER="$ROOT_DIR/script/build_and_run.sh"
NATIVE_VERIFIER="$ROOT_DIR/script/native_desktop_verifier.swift"

[[ ! -e "$ROOT_DIR/Sources/PlanLoopDesktop/Views/ContentView.swift" ]]
! rg -n 'WindowGroup?\("PlanLoop Desktop"|id: "main"|openWindow\(id: "main"\)|完整工作區|HomeView|ProjectsView|NavigationSplitView' \
  "$APP_SOURCE" "$MENU_SOURCE" "$HUD_SOURCE" "$ACTION_SOURCE" >/dev/null
rg -q 'MenuBarExtra\("PlanLoop"' "$APP_SOURCE"
rg -q 'Window\("設定", id: "settings"\)' "$APP_SOURCE"
rg -q 'Window\("進階診斷", id: "diagnostics"\)' "$APP_SOURCE"
rg -q 'setActivationPolicy\(\.accessory\)' "$APP_SOURCE"
! rg -q 'setActivationPolicy\(\.regular\)|activate\(ignoringOtherApps: true\)' "$APP_SOURCE"
rg -q 'MenuBarView\(store: store\)' "$APP_SOURCE"
rg -q 'HUDView\(store: store\)' "$HUD_BRIDGE"
rg -q '@ObservedObject var store: DesktopStore' "$HUD_SOURCE"
rg -q 'RepositoryAliasConfirmationView' "$HUD_SOURCE"
rg -q 'GenesisAdmissionConfirmationView' "$HUD_SOURCE"
rg -q 'MaterialApprovalCardView' "$HUD_SOURCE"
rg -q 'requestExecutionAdmissionForActiveCompanion' "$ACTION_SOURCE"
rg -q 'resolveTrustedExecutionIntentForActiveCompanion' "$ACTION_SOURCE"
rg -q 'executeTrustedDirectiveForActiveCompanion' "$ACTION_SOURCE"
rg -q 'LSUIElement bool true' "$PLIST_BUILDER"
rg -q 'expected-source-commit.*expected-source-tree' "$NATIVE_VERIFIER"
rg -q 'Contents/Resources/Runtime/runtime-manifest.json' "$NATIVE_VERIFIER"
rg -q 'legacyMainWorkspacePresent' "$NATIVE_VERIFIER"
! rg -q 'native main window disappeared|a normal native window was not observed' "$NATIVE_VERIFIER"

echo "Desktop Menu Bar + HUD product contract: PASS"
