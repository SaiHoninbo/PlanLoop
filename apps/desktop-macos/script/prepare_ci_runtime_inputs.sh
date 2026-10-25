#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PACKAGE_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"
REPO_DIR="$(cd "$PACKAGE_DIR/../.." && pwd -P)"
MANIFEST="$PACKAGE_DIR/Runtime/runtime-manifest.json"

[[ -f "$MANIFEST" ]] || {
  echo "Missing Desktop runtime manifest." >&2
  exit 1
}
[[ -n "${GITHUB_ENV:-}" ]] || {
  echo "This helper is only for the macOS GitHub Actions build job." >&2
  exit 1
}

TOOL_ROOT="$(mktemp -d /private/tmp/planloop-ci-runtime-inputs.XXXXXX)"
chmod 700 "$TOOL_ROOT"
mkdir -p "$TOOL_ROOT/node" "$TOOL_ROOT/cloudflared" "$TOOL_ROOT/ripgrep"

NODE_SOURCE="$(jq -er '.node.source' "$MANIFEST")"
NODE_ARCHIVE_NAME="$(jq -er '.node.archive' "$MANIFEST")"
NODE_ARCHIVE_SHA="$(jq -er '.node.archive_sha256' "$MANIFEST")"
NODE_VERSION="$(jq -er '.node.version' "$MANIFEST")"
NODE_ARCH="$(jq -er '.node.architecture' "$MANIFEST")"
CLOUDFLARED_SOURCE="$(jq -er '.cloudflared.source' "$MANIFEST")"
CLOUDFLARED_ARCHIVE_NAME="$(jq -er '.cloudflared.archive' "$MANIFEST")"
CLOUDFLARED_ARCHIVE_SHA="$(jq -er '.cloudflared.archive_sha256' "$MANIFEST")"
CLOUDFLARED_VERSION="$(jq -er '.cloudflared.version' "$MANIFEST")"
CLOUDFLARED_ARCH="$(jq -er '.cloudflared.architecture' "$MANIFEST")"
RIPGREP_SOURCE="$(jq -er '.ripgrep.source' "$MANIFEST")"
RIPGREP_ASSET="$(jq -er '.ripgrep.asset' "$MANIFEST")"
RIPGREP_VERSION="$(jq -er '.ripgrep.version' "$MANIFEST")"
RIPGREP_ARCHIVE_SHA="$(jq -er '.ripgrep.archive_sha256' "$MANIFEST")"
RIPGREP_ARCH="$(jq -er '.ripgrep.architecture' "$MANIFEST")"
NODE_BINARY_SHA="$(jq -er '.node.sha256' "$MANIFEST")"
CLOUDFLARED_BINARY_SHA="$(jq -er '.cloudflared.sha256' "$MANIFEST")"
RIPGREP_BINARY_SHA="$(jq -er '.ripgrep.sha256' "$MANIFEST")"

[[ "$NODE_SOURCE" == "Node.js official release:"* ]] || {
  echo "Runtime manifest has an unsupported Node source." >&2
  exit 1
}
[[ "$CLOUDFLARED_SOURCE" == "Cloudflare official release:"* ]] || {
  echo "Runtime manifest has an unsupported cloudflared source." >&2
  exit 1
}
[[ "$RIPGREP_SOURCE" == "GitHub:BurntSushi/ripgrep release $RIPGREP_VERSION" ]] || {
  echo "Runtime manifest has an unsupported ripgrep source." >&2
  exit 1
}
[[ "$NODE_ARCH" == arm64 && "$CLOUDFLARED_ARCH" == arm64 && "$RIPGREP_ARCH" == arm64 ]] || {
  echo "macOS CI runtime manifest must pin arm64 runtime tools." >&2
  exit 1
}
[[ "$NODE_ARCHIVE_NAME" == "$(basename "$NODE_ARCHIVE_NAME")" \
  && "$CLOUDFLARED_ARCHIVE_NAME" == "$(basename "$CLOUDFLARED_ARCHIVE_NAME")" \
  && "$RIPGREP_ASSET" == "$(basename "$RIPGREP_ASSET")" ]] || {
  echo "Runtime manifest contains an invalid archive name." >&2
  exit 1
}

NODE_URL="$(printf '%s' "$NODE_SOURCE" | sed 's/^[^:]*://')"
CLOUDFLARED_URL="$(printf '%s' "$CLOUDFLARED_SOURCE" | sed 's/^[^:]*://')"
RIPGREP_URL="https://github.com/BurntSushi/ripgrep/releases/download/$RIPGREP_VERSION/$RIPGREP_ASSET"
[[ "$NODE_URL" == "https://nodejs.org/dist/$NODE_VERSION/$NODE_ARCHIVE_NAME" ]] || {
  echo "Runtime manifest Node URL does not match the pinned official release." >&2
  exit 1
}
[[ "$CLOUDFLARED_VERSION" =~ ^[0-9]{4}\.[0-9]+\.[0-9]+$ \
  && "$CLOUDFLARED_URL" == "https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/$CLOUDFLARED_ARCHIVE_NAME" ]] || {
  echo "Runtime manifest Cloudflare URL does not match the pinned official release." >&2
  exit 1
}
[[ "$RIPGREP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo "Runtime manifest ripgrep version is invalid." >&2
  exit 1
}
[[ "$RIPGREP_ASSET" == "ripgrep-$RIPGREP_VERSION-aarch64-apple-darwin.tar.gz" ]] || {
  echo "Runtime manifest ripgrep asset does not match the pinned arm64 release." >&2
  exit 1
}
NODE_ARCHIVE="$TOOL_ROOT/$NODE_ARCHIVE_NAME"
CLOUDFLARED_ARCHIVE="$TOOL_ROOT/$CLOUDFLARED_ARCHIVE_NAME"
RIPGREP_ARCHIVE="$TOOL_ROOT/$RIPGREP_ASSET"

download_pinned_archive() {
  local url="$1" destination="$2" expected_sha="$3" actual_sha
  [[ "$url" == https://* && "$expected_sha" =~ ^[0-9a-f]{64}$ ]] || {
    echo "Invalid pinned runtime download metadata." >&2
    return 1
  }
  curl --fail --location --proto '=https' --tlsv1.2 --retry 2 \
    --connect-timeout 20 --max-time 600 "$url" --output "$destination"
  actual_sha="$(shasum -a 256 "$destination" | awk '{print $1}')"
  [[ "$actual_sha" == "$expected_sha" ]] || {
    echo "Pinned runtime archive SHA-256 mismatch: $(basename "$destination")." >&2
    return 1
  }
}

download_pinned_archive "$NODE_URL" "$NODE_ARCHIVE" "$NODE_ARCHIVE_SHA"
download_pinned_archive "$CLOUDFLARED_URL" "$CLOUDFLARED_ARCHIVE" "$CLOUDFLARED_ARCHIVE_SHA"
download_pinned_archive "$RIPGREP_URL" "$RIPGREP_ARCHIVE" "$RIPGREP_ARCHIVE_SHA"

tar -xzf "$NODE_ARCHIVE" -C "$TOOL_ROOT/node"
tar -xzf "$CLOUDFLARED_ARCHIVE" -C "$TOOL_ROOT/cloudflared"
tar -xzf "$RIPGREP_ARCHIVE" -C "$TOOL_ROOT/ripgrep"

NODE_BIN="$(find "$TOOL_ROOT/node" -type f -path '*/bin/node' -print -quit)"
CLOUDFLARED_BIN="$(find "$TOOL_ROOT/cloudflared" -type f -name cloudflared -print -quit)"
RIPGREP_BIN="$(find "$TOOL_ROOT/ripgrep" -type f -name rg -print -quit)"
[[ -n "$NODE_BIN" && -n "$CLOUDFLARED_BIN" && -n "$RIPGREP_BIN" ]] || {
  echo "A pinned runtime archive did not contain its expected executable." >&2
  exit 1
}
chmod 755 "$NODE_BIN" "$CLOUDFLARED_BIN" "$RIPGREP_BIN"

NODE_BIN_DIR="$(cd "$(dirname "$NODE_BIN")" && pwd -P)"
export PATH="$NODE_BIN_DIR:$PATH"
[[ "$("$NODE_BIN" --version)" == "$NODE_VERSION" ]] || {
  echo "Pinned Node runtime version does not match the manifest." >&2
  exit 1
}
[[ "$(lipo -archs "$NODE_BIN")" == "$NODE_ARCH" ]] || {
  echo "Pinned Node runtime architecture does not match the manifest." >&2
  exit 1
}
[[ "$(shasum -a 256 "$NODE_BIN" | awk '{print $1}')" == "$NODE_BINARY_SHA" ]] || {
  echo "Pinned Node runtime executable SHA-256 does not match the manifest." >&2
  exit 1
}
[[ "$(shasum -a 256 "$CLOUDFLARED_BIN" | awk '{print $1}')" == "$CLOUDFLARED_BINARY_SHA" ]] || {
  echo "Pinned cloudflared executable SHA-256 does not match the manifest." >&2
  exit 1
}
[[ "$(shasum -a 256 "$RIPGREP_BIN" | awk '{print $1}')" == "$RIPGREP_BINARY_SHA" ]] || {
  echo "Pinned ripgrep executable SHA-256 does not match the manifest." >&2
  exit 1
}

# The packager rebuilds these committed runtime closures with npm --offline.
# Prime the same lockfile artifacts in this runner's npm cache first.
npm ci --ignore-scripts --no-audit --no-fund --prefix "$REPO_DIR/packages/shared-contracts"
npm ci --ignore-scripts --no-audit --no-fund --prefix "$REPO_DIR/packages/planloop-review-skills"
npm ci --ignore-scripts --no-audit --no-fund --prefix "$REPO_DIR/components/planloop-mcp"
npm ci --ignore-scripts --no-audit --no-fund --prefix "$REPO_DIR/runtimes/codex-companion"

{
  printf 'PLANLOOP_NODE_RUNTIME_ARCHIVE=%s\n' "$NODE_ARCHIVE"
  printf 'PLANLOOP_CLOUDFLARED_BIN=%s\n' "$CLOUDFLARED_BIN"
  printf 'PLANLOOP_RIPGREP_BIN=%s\n' "$RIPGREP_BIN"
} >> "$GITHUB_ENV"

echo "Pinned macOS runtime inputs downloaded, hash-checked, and npm cache primed."
