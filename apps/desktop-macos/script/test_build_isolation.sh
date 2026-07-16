#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$ROOT_DIR/../.." && pwd)"

capture_forbidden_status() {
  git -C "$REPO_DIR" status --porcelain=v1 --ignored --untracked-files=all -- \
    components/planloop-mcp \
    apps/browser-extension \
    migration/SOURCE_IMPORT_REGISTRY.yaml
}

before="$(capture_forbidden_status)"
"$ROOT_DIR/script/build_and_run.sh" --package
after="$(capture_forbidden_status)"

if [[ "$before" != "$after" ]]; then
  echo "Forbidden repository scope changed during Desktop packaging." >&2
  diff -u <(printf '%s\n' "$before") <(printf '%s\n' "$after") >&2 || true
  exit 1
fi

echo "Desktop packaging isolation: PASS"
