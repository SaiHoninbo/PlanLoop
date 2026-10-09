#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d /private/tmp/planloop-oauth-callback-bundle.XXXXXX)"
trap 'rm -rf "$TEMP_ROOT"' EXIT
chmod 700 "$TEMP_ROOT"

PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true source "$ROOT_DIR/script/build_and_run.sh"
APP_CONTENTS="$TEMP_ROOT/PlanLoop Desktop.app/Contents"
INFO_PLIST="$APP_CONTENTS/Info.plist"
mkdir -p "$APP_CONTENTS"
write_info_plist

[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INFO_PLIST")" == "com.planloop.desktop" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :LSUIElement' "$INFO_PLIST")" == "true" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleTypeRole' "$INFO_PLIST")" == "Editor" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLName' "$INFO_PLIST")" == "com.planloop.desktop.oauth" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$INFO_PLIST")" == "com.planloop.desktop" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes' "$INFO_PLIST" | grep -c 'Dict {')" -eq 2 ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes' "$INFO_PLIST" | grep -c 'com.planloop.desktop')" -eq 1 ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:1:CFBundleURLName' "$INFO_PLIST")" == "com.planloop.desktop.genesis" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:1:CFBundleURLSchemes' "$INFO_PLIST" | grep -c 'planloop')" -eq 1 ]]
! /usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes' "$INFO_PLIST" | grep -Eq '(^|[^[:alnum:].-]])(https?|\*)($|[^[:alnum:].-]])'
PLIST_JSON="$(plutil -convert json -o - "$INFO_PLIST")"
[[ "$(jq -r '.CFBundleIdentifier' <<<"$PLIST_JSON")" == "com.planloop.desktop" ]]
[[ "$(jq -r '.LSUIElement' <<<"$PLIST_JSON")" == "true" ]]
[[ "$(jq -r '.CFBundleURLTypes | length' <<<"$PLIST_JSON")" == "2" ]]
[[ "$(jq -r '.CFBundleURLTypes[0].CFBundleTypeRole' <<<"$PLIST_JSON")" == "Editor" ]]
[[ "$(jq -r '.CFBundleURLTypes[0].CFBundleURLName' <<<"$PLIST_JSON")" == "com.planloop.desktop.oauth" ]]
[[ "$(jq -c '.CFBundleURLTypes[0].CFBundleURLSchemes' <<<"$PLIST_JSON")" == '["com.planloop.desktop"]' ]]
[[ "$(jq -c '.CFBundleURLTypes[0] | keys | sort' <<<"$PLIST_JSON")" == '["CFBundleTypeRole","CFBundleURLName","CFBundleURLSchemes"]' ]]
[[ "$(jq -r '.CFBundleURLTypes[1].CFBundleTypeRole' <<<"$PLIST_JSON")" == "Editor" ]]
[[ "$(jq -r '.CFBundleURLTypes[1].CFBundleURLName' <<<"$PLIST_JSON")" == "com.planloop.desktop.genesis" ]]
[[ "$(jq -c '.CFBundleURLTypes[1].CFBundleURLSchemes' <<<"$PLIST_JSON")" == '["planloop"]' ]]
[[ "$(jq -c '.CFBundleURLTypes[1] | keys | sort' <<<"$PLIST_JSON")" == '["CFBundleTypeRole","CFBundleURLName","CFBundleURLSchemes"]' ]]

echo "OAuth callback bundle registration test passed."
