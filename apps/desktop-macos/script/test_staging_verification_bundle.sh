#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d /private/tmp/planloop-staging-verification-bundle.XXXXXX)"
chmod 700 "$TEMP_ROOT"

PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true source "$ROOT_DIR/script/build_and_run.sh" --staging-package
trap 'rm -rf "$TEMP_ROOT"' EXIT

PROFILE_SOURCE="$ROOT_DIR/Sources/PlanLoopDesktop/Services/DisposableDesktopStagingProfile.swift"
SOURCE_BUNDLE_ID="$(sed -n 's/^[[:space:]]*static let stagingVerificationBundleIdentifier = "\([^"]*\)".*/\1/p' "$PROFILE_SOURCE")"
SOURCE_PROFILE_ID="$(sed -n 's/^[[:space:]]*static let stagingVerificationProfileID = "\([^"]*\)".*/\1/p' "$PROFILE_SOURCE")"
SOURCE_CLOUD_URL="$(sed -n 's/^[[:space:]]*static let stagingVerificationCloudURL = "\([^"]*\)".*/\1/p' "$PROFILE_SOURCE")"

APP_CONTENTS="$TEMP_ROOT/PlanLoop Desktop Staging Verification.app/Contents"
INFO_PLIST="$APP_CONTENTS/Info.plist"
mkdir -p "$APP_CONTENTS"
write_info_plist

[[ "$APP_PROFILE" == "staging-verification" ]]
[[ "$BUNDLE_ID" == "$SOURCE_BUNDLE_ID" ]]
[[ "$STAGING_VERIFICATION_PROFILE_ID" == "$SOURCE_PROFILE_ID" ]]
[[ "$STAGING_VERIFICATION_CLOUD_URL" == "$SOURCE_CLOUD_URL" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INFO_PLIST")" == "$BUNDLE_ID" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :PlanLoopStagingVerificationProfileID' "$INFO_PLIST")" == "$STAGING_VERIFICATION_PROFILE_ID" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :PlanLoopStagingVerificationCloudURL' "$INFO_PLIST")" == "$STAGING_VERIFICATION_CLOUD_URL" ]]
if /usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes' "$INFO_PLIST" >/dev/null 2>&1; then
  echo "Staging verification bundles must not register OAuth callback URL schemes." >&2
  exit 1
fi

PLIST_JSON="$(plutil -convert json -o - "$INFO_PLIST")"
[[ "$(jq -r '.CFBundleIdentifier' <<<"$PLIST_JSON")" == "com.planloop.desktop.staging-verification" ]]
[[ "$(jq -r '.PlanLoopStagingVerificationProfileID' <<<"$PLIST_JSON")" == "$STAGING_VERIFICATION_PROFILE_ID" ]]
[[ "$(jq -r '.PlanLoopStagingVerificationCloudURL' <<<"$PLIST_JSON")" == "$STAGING_VERIFICATION_CLOUD_URL" ]]
[[ "$(jq -r 'has("CFBundleURLTypes")' <<<"$PLIST_JSON")" == "false" ]]

BUILD_SCRIPT="$ROOT_DIR/script/build_and_run.sh"
grep -Fq 'SWIFTPM_HANDOFF_RECEIPT="${PLANLOOP_SWIFTPM_HANDOFF_RECEIPT:-}"' "$BUILD_SCRIPT"
grep -Fq 'verify_swiftpm_build_handoff "$APP_BINARY" >/dev/null' "$BUILD_SCRIPT"
BUILD_BUNDLE_BODY="$(sed -n '/^build_bundle() {/,/^}/p' "$BUILD_SCRIPT")"
grep -Fq 'verify_swiftpm_build_handoff >/dev/null' <<<"$BUILD_BUNDLE_BODY"
if grep -Fq 'verify_swiftpm_build_handoff "$APP_BINARY"' <<<"$BUILD_BUNDLE_BODY"; then
  echo "Post-sign Staging verification must not compare signed executable bytes to the unsigned SwiftPM artifact." >&2
  exit 1
fi
if grep -Fq 'compile_with_swiftc_fallback' "$BUILD_SCRIPT"; then
  echo "Staging candidate packaging must not fall back to a partial direct swiftc build." >&2
  exit 1
fi

echo "Staging verification bundle metadata and verified SwiftPM handoff tests passed."
