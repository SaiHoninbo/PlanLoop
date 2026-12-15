#!/bin/zsh
set -euo pipefail

SCRIPT_PATH="${(%):-%N}"
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd -P)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"
REPO_DIR="$(cd "$ROOT_DIR/../.." && pwd -P)"
DONOR_DIR="$(cd "$ROOT_DIR/../../../CodexUsageStatus" && pwd -P)"
VERIFIER="$SCRIPT_DIR/verified_swiftpm_build_handoff.py"

HANDOFF_DIR="$(/usr/bin/mktemp -d /private/tmp/planloop-swiftpm-build-handoff.XXXXXX)"
chmod 700 "$HANDOFF_DIR"
SCRATCH_DIR="$HANDOFF_DIR/scratch"
mkdir -m 700 "$SCRATCH_DIR"
RECEIPT="$HANDOFF_DIR/handoff.json"

# The verifier owns the build subprocess and derives the log and artifact path.
# No caller-supplied exit status, PID, log or binary path is accepted.
/usr/bin/python3 "$VERIFIER" produce \
  --planloop-repo "$REPO_DIR" \
  --donor-repo "$DONOR_DIR" \
  --planloop-package "$ROOT_DIR" \
  --handoff-dir "$HANDOFF_DIR" \
  --scratch-dir "$SCRATCH_DIR" \
  --producer-script "$SCRIPT_PATH" \
  --consumer-script "$SCRIPT_DIR/build_and_run.sh" \
  --output "$RECEIPT"

echo "SWIFTPM_HANDOFF_DIR=$HANDOFF_DIR"
echo "SWIFTPM_HANDOFF_SCRATCH=$SCRATCH_DIR"
