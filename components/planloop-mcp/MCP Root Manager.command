#!/bin/bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Finder launches .command files with a minimal PATH. Keep both runtime lanes
# selectable while preserving the temporary/local versus formal/Desktop split.
export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH:-/usr/bin:/bin}"

cd "$ROOT_DIR"

exec bash "$ROOT_DIR/scripts/mcp-root-manager-menu.sh" "$@"
