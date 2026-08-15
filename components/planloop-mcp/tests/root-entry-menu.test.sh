#!/usr/bin/env bash

set -euo pipefail

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENTRY="$SOURCE_ROOT/MCP Root Manager.command"
MENU="$SOURCE_ROOT/scripts/mcp-root-manager-menu.sh"

grep -Fq 'scripts/mcp-root-manager-menu.sh' "$ENTRY"
if grep -Fq 'scripts/start-mcp-local.sh' "$ENTRY"; then
  echo ".command must route through the selectable entry menu." >&2
  exit 1
fi

grep -Fq '1. 啟動 mcp-local temporary local readonly (8787)' "$MENU"
grep -Fq '4. 顯示 mcp-local repo 清單' "$MENU"
grep -Fq '5. 新增 mcp-local repo（手動輸入）' "$MENU"
grep -Fq '6. 新增 mcp-local repo（剪貼簿路徑）' "$MENU"
grep -Fq '7. 移除 mcp-local repo' "$MENU"
grep -Fq '8. 編輯 mcp-roots.conf' "$MENU"
grep -Fq '9. 清空 mcp-local repo 清單' "$MENU"
grep -Fq 'D1. 啟動 Desktop managed MCP server（server-only / local 8788）' "$MENU"
grep -Fq 'manage-mcp-roots.sh' "$MENU"
grep -Fq '請先選 1 啟動' "$MENU"
if grep -Fq '請先選 L1 啟動' "$MENU"; then
  echo "local health guidance must point to the numeric local option 1." >&2
  exit 1
fi

MENU_OUTPUT="$(printf '13\n' | bash "$MENU" 2>&1 || true)"
grep -Fq 'mcp-local：127.0.0.1:8787' <<<"$MENU_OUTPUT"
grep -Fq 'Desktop managed：127.0.0.1:8788' <<<"$MENU_OUTPUT"
grep -Fq '1. 啟動 mcp-local temporary local readonly (8787)' <<<"$MENU_OUTPUT"
grep -Fq 'D1. 啟動 Desktop managed MCP server（server-only / local 8788）' <<<"$MENU_OUTPUT"
grep -Fq 'D13. 離開' <<<"$MENU_OUTPUT"
grep -Fq '請選擇 [1-9 / D1-D13]' "$MENU"

OVERRIDE_OUTPUT="$(printf '2\n\n13\n' | LEGACY_LOCAL_PORT=9999 bash "$MENU" 2>&1 || true)"
if grep -Fq '127.0.0.1:9999' <<<"$OVERRIDE_OUTPUT"; then
  echo "entry menu must keep mcp-local health on fixed port 8787." >&2
  exit 1
fi
grep -Fq 'http://127.0.0.1:8787/health' <<<"$OVERRIDE_OUTPUT"

FORMAL_OUTPUT="$(printf 'D3\n\n13\n' | bash "$MENU" 2>&1 || true)"
if grep -Fq '無效選項' <<<"$FORMAL_OUTPUT"; then
  echo "formal options must pause before returning to the combined menu." >&2
  exit 1
fi

LOCAL_TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "$LOCAL_TEST_ROOT"' EXIT
LOCAL_REPO="$LOCAL_TEST_ROOT/repo"
LOCAL_CONFIG="$LOCAL_TEST_ROOT/mcp-roots.conf"
LOCAL_OUTPUT="$LOCAL_TEST_ROOT/menu-output.txt"
mkdir -p "$LOCAL_REPO"
printf '5\n%s\nlegacy\n\n4\n\n7\n1\n\n13\n' "$LOCAL_REPO" |
  MCP_ROOTS_FILE="$LOCAL_CONFIG" bash "$MENU" >"$LOCAL_OUTPUT" 2>&1
grep -Fq "已加入：legacy -> $LOCAL_REPO" "$LOCAL_OUTPUT"
grep -Fq "1. legacy -> $LOCAL_REPO" "$LOCAL_OUTPUT"
grep -Fq '已刪除 legacy local compatibility 設定：legacy' "$LOCAL_OUTPUT"
if [[ -f "$LOCAL_CONFIG" ]] && grep -Ev '^[[:space:]]*(#|$)' "$LOCAL_CONFIG" | grep -q .; then
  echo "local menu add/remove flow must leave the mapping empty after removal." >&2
  exit 1
fi

echo "root entry menu contract test passed."
