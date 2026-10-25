#!/bin/zsh
set -euo pipefail

SCRIPT_PATH="${(%):-%N}"
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd -P)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"
REPO_DIR="$(cd "$ROOT_DIR/../.." && pwd -P)"
DONOR_DIR="$(cd "$ROOT_DIR/../../../CodexUsageStatus" && pwd -P)"
VERIFIER="$SCRIPT_DIR/verified_swiftpm_build_handoff.py"
SWIFT_BIN="/usr/bin/swift"

HANDOFF_DIR="$(/usr/bin/mktemp -d /private/tmp/planloop-swiftpm-build-handoff.XXXXXX)"
chmod 700 "$HANDOFF_DIR"
SCRATCH_DIR="$HANDOFF_DIR/scratch"
mkdir -m 700 "$SCRATCH_DIR"
BEFORE="$HANDOFF_DIR/source-before.json"
BUILD_LOG="$HANDOFF_DIR/swift-build.log"
RECEIPT="$HANDOFF_DIR/handoff.json"
PRODUCER_PID="$$"
BUILD_STARTED_NS="$(/usr/bin/python3 -c 'import time; print(time.time_ns())')"

/usr/bin/python3 "$VERIFIER" snapshot \
  --planloop-repo "$REPO_DIR" \
  --donor-repo "$DONOR_DIR" \
  --planloop-package "$ROOT_DIR" \
  --output "$BEFORE"

if "$SWIFT_BIN" build -c debug \
  --package-path "$ROOT_DIR" \
  --scratch-path "$SCRATCH_DIR" \
  >"$BUILD_LOG" 2>&1; then
  :
else
  build_status=$?
  echo "Direct SwiftPM producer failed with exit status $build_status; no handoff receipt was created." >&2
  tail -n 30 "$BUILD_LOG" >&2 || true
  exit "$build_status"
fi

BIN_PATH="$("$SWIFT_BIN" build --show-bin-path --configuration debug \
  --package-path "$ROOT_DIR" \
  --scratch-path "$SCRATCH_DIR" 2>>"$BUILD_LOG")"

/usr/bin/python3 "$VERIFIER" attest \
  --planloop-repo "$REPO_DIR" \
  --donor-repo "$DONOR_DIR" \
  --planloop-package "$ROOT_DIR" \
  --handoff-dir "$HANDOFF_DIR" \
  --scratch-dir "$SCRATCH_DIR" \
  --bin-path "$BIN_PATH" \
  --build-log "$BUILD_LOG" \
  --before "$BEFORE" \
  --producer-script "$SCRIPT_PATH" \
  --consumer-script "$SCRIPT_DIR/build_and_run.sh" \
  --producer-pid "$PRODUCER_PID" \
  --build-started-ns "$BUILD_STARTED_NS" \
  --output "$RECEIPT"

echo "SWIFTPM_HANDOFF_DIR=$HANDOFF_DIR"
echo "SWIFTPM_HANDOFF_SCRATCH=$SCRATCH_DIR"
