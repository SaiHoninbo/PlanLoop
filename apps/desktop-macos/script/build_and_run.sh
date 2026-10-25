#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-run}"
APP_NAME="PlanLoopDesktop"
APP_PROFILE="production"
BUNDLE_ID="com.planloop.desktop"
STAGING_VERIFICATION_PROFILE_ID="2a7e6afc-2f21-40c5-91a5-b892d659ee14"
STAGING_VERIFICATION_CLOUD_URL="https://planloop-cloud-e2e-staging.up.railway.app"
if [[ "$MODE" == "staging-package" || "$MODE" == "--staging-package" ]]; then
  APP_PROFILE="staging-verification"
  BUNDLE_ID="com.planloop.desktop.staging-verification"
fi
MIN_SYSTEM_VERSION="14.0"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$ROOT_DIR/../.." && pwd)"
DIST_DIR="${PLANLOOP_APP_DIST_DIR:-$ROOT_DIR/dist}"
if [[ -n "${PLANLOOP_APP_DIST_DIR:-}" ]]; then
  [[ "$DIST_DIR" == /private/tmp/* ]] || {
    echo "PLANLOOP_APP_DIST_DIR must be under /private/tmp." >&2
    exit 1
  }
  mkdir -p "$DIST_DIR"
  DIST_DIR="$(cd "$DIST_DIR" && pwd -P)"
  [[ "$DIST_DIR" == /private/tmp/* ]] || {
    echo "PLANLOOP_APP_DIST_DIR resolves outside /private/tmp." >&2
    exit 1
  }
fi
SWIFTPM_HANDOFF_RECEIPT="${PLANLOOP_SWIFTPM_HANDOFF_RECEIPT:-}"
SWIFTPM_BUILD_ARGUMENTS=()
resolved_swiftpm_scratch=""
if [[ -n "${PLANLOOP_SWIFTPM_SCRATCH_PATH:-}" || "$DIST_DIR" == /private/tmp/* ]]; then
  requested_swiftpm_scratch="${PLANLOOP_SWIFTPM_SCRATCH_PATH:-$DIST_DIR/.swiftpm-scratch}"
  [[ "$requested_swiftpm_scratch" == /private/tmp/* ]] || {
    echo "PLANLOOP_SWIFTPM_SCRATCH_PATH must be under /private/tmp." >&2
    exit 1
  }
  mkdir -p "$requested_swiftpm_scratch"
  resolved_swiftpm_scratch="$(cd "$requested_swiftpm_scratch" && pwd -P)"
  [[ "$resolved_swiftpm_scratch" == /private/tmp/* ]] || {
    echo "PLANLOOP_SWIFTPM_SCRATCH_PATH resolves outside /private/tmp." >&2
    exit 1
  }
  SWIFTPM_BUILD_ARGUMENTS=(--scratch-path "$resolved_swiftpm_scratch")
fi
# Packaging controls are consumed by this wrapper and must not leak into
# SwiftPM plugins or runtime packaging subprocesses.
unset PLANLOOP_APP_DIST_DIR PLANLOOP_SWIFTPM_SCRATCH_PATH
APP_BUNDLE="$DIST_DIR/PlanLoop Desktop.app"
APP_CONTENTS="$APP_BUNDLE/Contents"
APP_MACOS="$APP_CONTENTS/MacOS"
APP_RESOURCES="$APP_CONTENTS/Resources/Runtime"
APP_LIB="$APP_CONTENTS/Resources/lib"
APP_BINARY="$APP_MACOS/$APP_NAME"
INFO_PLIST="$APP_CONTENTS/Info.plist"
MCP_SOURCE="$REPO_DIR/components/planloop-mcp"
MCP_MANIFEST="$ROOT_DIR/Runtime/runtime-manifest.json"
MCP_SOURCE_REPO="$REPO_DIR"
MCP_SOURCE_OVERRIDE_ACTIVE="false"
MCP_SOURCE_SNAPSHOT_ACTIVE="false"
MCP_SOURCE_SNAPSHOT_DIGEST_BEFORE=""
COMPANION_SOURCE_SNAPSHOT_DIGEST_BEFORE=""
MCP_BUILD_DIR=""
MCP_BUILD_SOURCE_DIR=""
MCP_TOOL_SURFACE_OUTPUT=""
MCP_SOURCE_HEAD_CONTEXT=""
MCP_SOURCE_COMMIT=""
MCP_SOURCE_TREE=""
MCP_SOURCE_SNAPSHOT_DIGEST=""
MCP_REVIEW_SOURCE_COMMIT=""
MCP_REVIEW_SOURCE_TREE=""
MCP_SHARED_SOURCE_COMMIT=""
MCP_SHARED_SOURCE_TREE=""
MCP_SHARED_PACKAGE_LOCK_SHA256=""
MCP_RUNTIME_MODULE_GRAPH_DIGEST=""
COMPANION_BUILD_SOURCE_DIR=""
COMPANION_SOURCE_COMMIT=""
COMPANION_SOURCE_TREE=""
COMPANION_SOURCE_SNAPSHOT_DIGEST=""
COMPANION_PACKAGE_LOCK_SHA256=""
COMPANION_ARTIFACT_SHA256=""
COMPANION_ENTRYPOINT="dist/src/companionProcess.js"
REVIEW_SKILLS_INPUT_DIR=""
REVIEW_SKILLS_SOURCE_DIR=""
REVIEW_SKILLS_BUILD_DIR=""
SHARED_CONTRACTS_INPUT_DIR=""
SHARED_CONTRACTS_SOURCE_DIR=""
FORBIDDEN_STATUS_BEFORE=""

NODE_RUNTIME_BIN="${PLANLOOP_NODE_RUNTIME:-}"
NODE_RUNTIME_ARCHIVE="${PLANLOOP_NODE_RUNTIME_ARCHIVE:-}"
NODE_RUNTIME_EXTRACT_DIR=""
CODEX_RELEASE_TAG="rust-v0.157.1"
CODEX_VERSION="0.157.1"
CODEX_ARCHIVE_NAME="codex-aarch64-apple-darwin.tar.gz"
CODEX_ARCHIVE_URL="https://github.com/openai/codex/releases/download/$CODEX_RELEASE_TAG/$CODEX_ARCHIVE_NAME"
CODEX_ARCHIVE_SHA256="3c45b162b7a76f51325015b1d0a8112c73219b7a9b59cd5762c37c9ba55894fa"
CODEX_ARCHIVE_MEMBER="codex-aarch64-apple-darwin"
CODEX_RUNTIME_RELATIVE_PATH="codex/bin/codex"
CODEX_RUNTIME_ARCHIVE_INPUT="${PLANLOOP_CODEX_RUNTIME_ARCHIVE:-}"
CODEX_RUNTIME_TEMP_DIR=""
CODEX_RUNTIME_ARCHIVE_PATH=""
CODEX_RUNTIME_BIN=""
CODEX_RUNTIME_BINARY_SHA256=""
CLOUDFLARED_BIN="${PLANLOOP_CLOUDFLARED_BIN:-$(command -v cloudflared 2>/dev/null || true)}"
RIPGREP_BIN="${PLANLOOP_RIPGREP_BIN:-$(command -v rg 2>/dev/null || true)}"
NODE_DEPENDENCY_ROOTS_RAW="${PLANLOOP_NODE_DEPENDENCY_ROOTS:-}"
NODE_DEPENDENCY_ROOTS=()

cleanup_mcp_snapshot() {
  if [[ -n "$NODE_RUNTIME_EXTRACT_DIR" && -d "$NODE_RUNTIME_EXTRACT_DIR" ]]; then
    rm -rf "$NODE_RUNTIME_EXTRACT_DIR"
  fi
  if [[ -n "$MCP_BUILD_DIR" && -d "$MCP_BUILD_DIR" ]]; then
    rm -rf "$MCP_BUILD_DIR"
  fi
  if [[ -n "$REVIEW_SKILLS_BUILD_DIR" && -d "$REVIEW_SKILLS_BUILD_DIR" ]]; then
    rm -rf "$REVIEW_SKILLS_BUILD_DIR"
  fi
  cleanup_content_addressed_snapshot_dependencies
  if [[ -n "$MCP_TOOL_SURFACE_OUTPUT" && -f "$MCP_TOOL_SURFACE_OUTPUT" ]]; then
    rm -f "$MCP_TOOL_SURFACE_OUTPUT"
  fi
  if [[ -n "$CODEX_RUNTIME_TEMP_DIR" && -d "$CODEX_RUNTIME_TEMP_DIR" ]]; then
    rm -rf "$CODEX_RUNTIME_TEMP_DIR"
  fi
}

cleanup_content_addressed_snapshot_dependencies() {
  [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" && "$MCP_SOURCE_REPO" == /private/tmp/* ]] || return 0
  rm -rf \
    "$MCP_SOURCE_REPO/components/planloop-mcp/node_modules" \
    "$MCP_SOURCE_REPO/components/planloop-mcp/dist" \
    "$MCP_SOURCE_REPO/packages/planloop-review-skills/node_modules" \
    "$MCP_SOURCE_REPO/packages/planloop-review-skills/dist" \
    "$MCP_SOURCE_REPO/packages/shared-contracts/node_modules" \
    "$MCP_SOURCE_REPO/packages/shared-contracts/dist" \
    "$MCP_SOURCE_REPO/runtimes/codex-companion/node_modules" \
    "$MCP_SOURCE_REPO/runtimes/codex-companion/dist"
  rm -f "$MCP_SOURCE_REPO/packages/shared-contracts/shared-contracts"
}

trap cleanup_mcp_snapshot EXIT

if [[ "${PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY:-false}" != "true" \
  && "$MODE" != package \
  && "$MODE" != --package \
  && "$MODE" != staging-package \
  && "$MODE" != --staging-package ]]; then
  pkill -x "$APP_NAME" >/dev/null 2>&1 || true
fi

sha256_file() {
  shasum -a 256 "$1" | awk '{print $1}'
}

verify_swiftpm_build_handoff() {
  [[ -n "$SWIFTPM_HANDOFF_RECEIPT" ]] || {
    echo "Verified SwiftPM handoff receipt is required for this packaging path." >&2
    return 1
  }
  [[ -n "$resolved_swiftpm_scratch" ]] || {
    echo "Verified SwiftPM packaging requires an explicit isolated scratch path." >&2
    return 1
  }
  local candidate_binary="${1:-}"
  local output_mode="${2:-}"
  local verifier_args=(
    verify
    --receipt "$SWIFTPM_HANDOFF_RECEIPT"
    --planloop-repo "$REPO_DIR"
    --donor-repo "$ROOT_DIR/../../../CodexUsageStatus"
    --planloop-package "$ROOT_DIR"
    --expected-scratch "$resolved_swiftpm_scratch"
    --producer-script "$ROOT_DIR/script/produce_swiftpm_build_handoff.zsh"
    --consumer-script "$ROOT_DIR/script/build_and_run.sh"
  )
  if [[ -n "$candidate_binary" ]]; then
    verifier_args+=(--candidate-binary "$candidate_binary")
  fi
  if [[ "$output_mode" == "print-binary-path" ]]; then
    verifier_args+=(--print-binary-path)
  fi
  /usr/bin/python3 "$ROOT_DIR/script/verified_swiftpm_build_handoff.py" "${verifier_args[@]}"
}

compute_runtime_module_graph_digest() {
  local root_dir="$1" entrypoint="$2" digest
  digest="$($NODE_RUNTIME_BIN "$ROOT_DIR/script/compute_runtime_module_graph_digest.mjs" "$root_dir" "$entrypoint")"
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || {
    echo "Runtime module graph digest is not an exact SHA-256 value." >&2
    exit 1
  }
  printf '%s\n' "$digest"
}

runtime_data_sha256() {
  local source="$1"
  (
    cd "$source"
    find compatibility skills profiles schemas -type f -print | LC_ALL=C sort | xargs shasum -a 256
  ) | shasum -a 256 | awk '{print $1}'
}

binary_architecture() {
  lipo -archs "$1" 2>/dev/null | tr ' ' '\n' | sort | paste -sd, -
}

cloudflared_version() {
  "$1" --version 2>&1 | awk 'NR == 1 { for (i = 1; i <= NF; i++) if ($i == "version") { print $(i + 1); exit } }'
}

ripgrep_version() {
  "$1" --version 2>&1 | awk 'NR == 1 && $1 == "ripgrep" { print $2; exit }'
}

prepare_node_dependency_roots() {
  NODE_DEPENDENCY_ROOTS=()
  [[ -n "$NODE_DEPENDENCY_ROOTS_RAW" ]] || return 0

  local requested resolved owner mode mode_value
  IFS=':' read -r -a requested_roots <<< "$NODE_DEPENDENCY_ROOTS_RAW"
  for requested in "${requested_roots[@]}"; do
    [[ -n "$requested" && "$requested" == /private/tmp/* && ! "$requested" =~ [[:cntrl:]] ]] || {
      echo "Invalid private Node dependency root." >&2
      exit 1
    }
    [[ -d "$requested" && ! -L "$requested" ]] || {
      echo "Invalid private Node dependency root." >&2
      exit 1
    }
    resolved="$(realpath "$requested")"
    [[ "$resolved" == /private/tmp/* && -d "$resolved" ]] || {
      echo "Private Node dependency root escapes its allowed boundary." >&2
      exit 1
    }
    owner="$(stat -f '%u' "$resolved")"
    mode="$(stat -f '%Lp' "$resolved")"
    [[ "$owner" == "$(id -u)" && "$mode" =~ ^[0-7]{3,4}$ ]] || {
      echo "Private Node dependency root metadata is invalid." >&2
      exit 1
    }
    mode_value=$((8#$mode))
    (( (mode_value & 077) == 0 && (mode_value & 0500) == 0500 )) || {
      echo "Private Node dependency root must be owner-only." >&2
      exit 1
    }
    NODE_DEPENDENCY_ROOTS+=("$resolved")
  done
}

node_runtime_version() {
  local runtime="$1" output joined root
  if output="$("$runtime" --version 2>/dev/null)"; then
    printf '%s\n' "$output"
    return 0
  fi
  [[ "${#NODE_DEPENDENCY_ROOTS[@]}" -gt 0 ]] || return 1
  joined=""
  for root in "${NODE_DEPENDENCY_ROOTS[@]}"; do
    joined="${joined:+$joined:}$root"
  done
  env DYLD_LIBRARY_PATH="$joined" "$runtime" --version 2>/dev/null
}

manifest_value() {
  jq -er "$1" "$MCP_MANIFEST"
}

prepare_node_runtime_input() {
  if [[ -n "$NODE_RUNTIME_ARCHIVE" ]]; then
    [[ "$NODE_RUNTIME_ARCHIVE" == /private/tmp/* && -f "$NODE_RUNTIME_ARCHIVE" && ! -L "$NODE_RUNTIME_ARCHIVE" ]] || {
      echo "PLANLOOP_NODE_RUNTIME_ARCHIVE must be a regular file under /private/tmp." >&2
      exit 1
    }
    local archive_resolved expected_archive_sha actual_archive_sha extracted_node
    archive_resolved="$(realpath "$NODE_RUNTIME_ARCHIVE")"
    [[ "$archive_resolved" == /private/tmp/* ]] || {
      echo "PLANLOOP_NODE_RUNTIME_ARCHIVE resolves outside /private/tmp." >&2
      exit 1
    }
    expected_archive_sha="$(manifest_value '.node.archive_sha256')"
    actual_archive_sha="$(sha256_file "$archive_resolved")"
    [[ "$actual_archive_sha" == "$expected_archive_sha" ]] || {
      echo "Node runtime archive SHA-256 mismatch." >&2
      exit 1
    }
    NODE_RUNTIME_EXTRACT_DIR="$(mktemp -d /private/tmp/planloop-node-runtime.XXXXXX)"
    tar -xzf "$archive_resolved" -C "$NODE_RUNTIME_EXTRACT_DIR"
    local extracted_nodes=()
    while IFS= read -r extracted_node; do
      extracted_nodes+=("$extracted_node")
    done < <(find "$NODE_RUNTIME_EXTRACT_DIR" -type f -path '*/bin/node' -print | LC_ALL=C sort)
    [[ "${#extracted_nodes[@]}" -eq 1 ]] || {
      echo "Node runtime archive must contain exactly one bin/node." >&2
      exit 1
    }
    extracted_node="${extracted_nodes[0]}"
    [[ -x "$extracted_node" ]] || {
      echo "Node runtime archive contains a non-executable bin/node." >&2
      exit 1
    }
    NODE_RUNTIME_BIN="$extracted_node"
    return 0
  fi

  [[ -n "$NODE_RUNTIME_BIN" ]] || {
    echo "Missing immutable Node runtime input. Set PLANLOOP_NODE_RUNTIME_ARCHIVE to the pinned archive." >&2
    exit 1
  }
  [[ "$NODE_RUNTIME_BIN" == /private/tmp/* && -x "$NODE_RUNTIME_BIN" && ! -L "$NODE_RUNTIME_BIN" ]] || {
    echo "PLANLOOP_NODE_RUNTIME must be an executable regular file under /private/tmp." >&2
    exit 1
  }
  NODE_RUNTIME_BIN="$(realpath "$NODE_RUNTIME_BIN")"
  [[ "$NODE_RUNTIME_BIN" == /private/tmp/* ]] || {
    echo "PLANLOOP_NODE_RUNTIME resolves outside /private/tmp." >&2
    exit 1
  }
}

verify_codex_runtime_binary() {
  local binary="$1" signature_details version_output actual_sha
  [[ -f "$binary" && ! -L "$binary" && -x "$binary" ]] || {
    echo "Pinned Codex runtime is not an executable regular file." >&2
    exit 1
  }
  lipo -verify_arch arm64 "$binary" >/dev/null || {
    echo "Pinned Codex runtime is not arm64." >&2
    exit 1
  }
  codesign --verify --strict --verbose=2 "$binary" >/dev/null 2>&1 || {
    echo "Pinned Codex runtime signature verification failed." >&2
    exit 1
  }
  signature_details="$(codesign -dv --verbose=4 "$binary" 2>&1)"
  [[ "$signature_details" == *"Authority=Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)"* && "$signature_details" == *"TeamIdentifier=2DC432GLL2"* ]] || {
    echo "Pinned Codex runtime is not signed by the expected OpenAI Developer ID." >&2
    exit 1
  }
  mkdir -p "$CODEX_RUNTIME_TEMP_DIR/home" "$CODEX_RUNTIME_TEMP_DIR/codex-home"
  chmod 700 "$CODEX_RUNTIME_TEMP_DIR/home" "$CODEX_RUNTIME_TEMP_DIR/codex-home"
  version_output="$(env -i PATH=/usr/bin:/bin HOME="$CODEX_RUNTIME_TEMP_DIR/home" CODEX_HOME="$CODEX_RUNTIME_TEMP_DIR/codex-home" "$binary" --version 2>/dev/null)"
  [[ "$version_output" == "codex-cli $CODEX_VERSION" ]] || {
    echo "Pinned Codex runtime version mismatch." >&2
    exit 1
  }
  actual_sha="$(sha256_file "$binary")"
  [[ "$actual_sha" =~ ^[a-f0-9]{64}$ ]] || {
    echo "Pinned Codex runtime binary SHA-256 is invalid." >&2
    exit 1
  }
  CODEX_RUNTIME_BINARY_SHA256="$actual_sha"
}

prepare_codex_runtime_input() {
  local archive_path archive_listing verbose_listing archive_sha
  CODEX_RUNTIME_TEMP_DIR="$(mktemp -d /private/tmp/planloop-codex-runtime.XXXXXX)"
  chmod 700 "$CODEX_RUNTIME_TEMP_DIR"

  if [[ -n "$CODEX_RUNTIME_ARCHIVE_INPUT" ]]; then
    [[ "$CODEX_RUNTIME_ARCHIVE_INPUT" == /private/tmp/* && -f "$CODEX_RUNTIME_ARCHIVE_INPUT" && ! -L "$CODEX_RUNTIME_ARCHIVE_INPUT" ]] || {
      echo "PLANLOOP_CODEX_RUNTIME_ARCHIVE must be a regular file under /private/tmp." >&2
      exit 1
    }
    CODEX_RUNTIME_ARCHIVE_PATH="$(realpath "$CODEX_RUNTIME_ARCHIVE_INPUT")"
    [[ "$CODEX_RUNTIME_ARCHIVE_PATH" == /private/tmp/* ]] || {
      echo "PLANLOOP_CODEX_RUNTIME_ARCHIVE resolves outside /private/tmp." >&2
      exit 1
    }
  else
    CODEX_RUNTIME_ARCHIVE_PATH="$CODEX_RUNTIME_TEMP_DIR/$CODEX_ARCHIVE_NAME"
    curl --fail --location --proto '=https' --tlsv1.2 --retry 2 --connect-timeout 20 --max-time 600 \
      "$CODEX_ARCHIVE_URL" --output "$CODEX_RUNTIME_ARCHIVE_PATH"
  fi

  archive_sha="$(sha256_file "$CODEX_RUNTIME_ARCHIVE_PATH")"
  [[ "$archive_sha" == "$CODEX_ARCHIVE_SHA256" ]] || {
    echo "Pinned Codex release archive SHA-256 mismatch." >&2
    exit 1
  }
  archive_listing="$(tar -tzf "$CODEX_RUNTIME_ARCHIVE_PATH")"
  verbose_listing="$(tar -tvzf "$CODEX_RUNTIME_ARCHIVE_PATH")"
  [[ "$archive_listing" == "$CODEX_ARCHIVE_MEMBER" && "$verbose_listing" == -* && "$verbose_listing" != *$'\n'* ]] || {
    echo "Pinned Codex release archive has an unexpected payload." >&2
    exit 1
  }

  CODEX_RUNTIME_BIN="$CODEX_RUNTIME_TEMP_DIR/$CODEX_ARCHIVE_MEMBER"
  tar -xOzf "$CODEX_RUNTIME_ARCHIVE_PATH" "$CODEX_ARCHIVE_MEMBER" > "$CODEX_RUNTIME_BIN"
  chmod 755 "$CODEX_RUNTIME_BIN"
  verify_codex_runtime_binary "$CODEX_RUNTIME_BIN"
}

run_npm() {
  local node_bin_dir
  node_bin_dir="$(cd "$(dirname "$NODE_RUNTIME_BIN")" && pwd)"
  env PATH="$node_bin_dir:${PATH:-/usr/bin:/bin}" "$node_bin_dir/npm" "$@"
}

runtime_source_content_digest() {
  local source="$1"
  shift
  local closure_path
  local closure_paths=("$@")
  [[ ${#closure_paths[@]} -gt 0 ]] || {
    echo "Runtime source closure paths are empty." >&2
    return 1
  }
  [[ -d "$source" ]] || {
    echo "Snapshot source directory is missing: $source" >&2
    return 1
  }
  for closure_path in "${closure_paths[@]}"; do
    [[ -d "$source/$closure_path" ]] || {
      echo "Runtime closure subtree is missing: $closure_path" >&2
      return 1
    }
  done
  (
    cd "$source"
    # Enumerate tracked files plus untracked, non-ignored source files. This
    # keeps dirty candidate source visible while excluding ignored runtime
    # state, local credentials, and generated bytes without a process spawn per
    # file. Explicit output exclusions remain defense in depth for a tracked
    # generated file.
    {
      git ls-files --cached -z -- "${closure_paths[@]}"
      git ls-files --others --exclude-standard -z -- "${closure_paths[@]}"
    } | LC_ALL=C sort -zu | while IFS= read -r -d '' path; do
      case "$path" in
        */node_modules/*|*/dist/*|*/.mcp-runtime/*|*/.codebase-memory/*|*/mcp-roots.conf|*/cloudflared/config.yml|*/cloudflared/tunnel-token.txt|*.log|*.pid|*/.DS_Store|*.zip)
      continue
      ;;
      esac
      [[ -f "$path" ]] || {
        echo "Runtime closure source file is missing: $path" >&2
        exit 1
      }
      {
        shasum -a 256 "$path"
      }
    done
  ) | shasum -a 256 | awk '{print $1}'
}

snapshot_content_digest() {
  # This identity covers the MCP runtime and its shared/review build inputs.
  runtime_source_content_digest "$1" \
    components/planloop-mcp \
    packages/planloop-review-skills \
    packages/shared-contracts
}

companion_source_digest() {
  runtime_source_content_digest "$1" runtimes/codex-companion
}

assert_runtime_source_snapshot_has_no_symlinks() {
  local source="$1" symlink
  symlink="$(find \
    "$source/components/planloop-mcp" \
    "$source/packages/planloop-review-skills" \
    "$source/packages/shared-contracts" \
    "$source/runtimes/codex-companion" \
    -type d \( -name node_modules -o -name dist -o -name .mcp-runtime -o -name .codebase-memory \) -prune \
    -o -type l -print -quit)"
  [[ -z "$symlink" ]] || {
    echo "Content-addressed runtime source contains a symlink: $symlink" >&2
    return 1
  }
}

assert_runtime_source_snapshot_has_no_generated_outputs() {
  local source="$1" generated_path
  local generated_paths=(
    components/planloop-mcp/node_modules
    components/planloop-mcp/dist
    packages/planloop-review-skills/node_modules
    packages/planloop-review-skills/dist
    packages/shared-contracts/node_modules
    packages/shared-contracts/dist
    packages/shared-contracts/shared-contracts
    runtimes/codex-companion/node_modules
    runtimes/codex-companion/dist
  )
  for generated_path in "${generated_paths[@]}"; do
    if [[ -e "$source/$generated_path" || -L "$source/$generated_path" ]]; then
      echo "Content-addressed runtime source already contains a generated build output: $generated_path" >&2
      return 1
    fi
  done
}

assert_mcp_snapshot_unchanged() {
  [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" ]] || return 0
  local after companion_after
  after="$(snapshot_content_digest "$MCP_SOURCE_REPO")"
  [[ "$after" == "$MCP_SOURCE_SNAPSHOT_DIGEST_BEFORE" ]] || {
    echo "Content-addressed MCP snapshot changed during packaging." >&2
    exit 1
  }
  companion_after="$(companion_source_digest "$MCP_SOURCE_REPO")"
  [[ "$companion_after" == "$COMPANION_SOURCE_SNAPSHOT_DIGEST_BEFORE" ]] || {
    echo "Content-addressed Companion snapshot changed during packaging." >&2
    exit 1
  }
}

resolve_mcp_source_repo() {
  local snapshot_requested="${PLANLOOP_MCP_SOURCE_SNAPSHOT:-}"
  if [[ -n "$snapshot_requested" ]]; then
    [[ "$snapshot_requested" == /private/tmp/* ]] || {
      echo "PLANLOOP_MCP_SOURCE_SNAPSHOT must be under /private/tmp." >&2
      exit 1
    }
    local snapshot_resolved
    snapshot_resolved="$(cd "$snapshot_requested" && pwd -P)"
    [[ "$snapshot_resolved" == /private/tmp/* ]] || {
      echo "PLANLOOP_MCP_SOURCE_SNAPSHOT resolves outside /private/tmp." >&2
      exit 1
    }
    [[ -d "$snapshot_resolved/components/planloop-mcp" ]] || {
      echo "Content-addressed MCP snapshot is missing components/planloop-mcp." >&2
      exit 1
    }
    [[ -d "$snapshot_resolved/packages/planloop-review-skills" ]] || {
      echo "Content-addressed MCP snapshot is missing packages/planloop-review-skills." >&2
      exit 1
    }
    [[ -d "$snapshot_resolved/packages/shared-contracts" ]] || {
      echo "Content-addressed MCP snapshot is missing packages/shared-contracts." >&2
      exit 1
    }
    [[ -d "$snapshot_resolved/runtimes/codex-companion" ]] || {
      echo "Content-addressed runtime snapshot is missing runtimes/codex-companion." >&2
      exit 1
    }
    assert_runtime_source_snapshot_has_no_generated_outputs "$snapshot_resolved" || exit 1
    assert_runtime_source_snapshot_has_no_symlinks "$snapshot_resolved" || exit 1
    MCP_SOURCE_REPO="$snapshot_resolved"
    MCP_SOURCE_OVERRIDE_ACTIVE="false"
    MCP_SOURCE_SNAPSHOT_ACTIVE="true"
    return 0
  fi

  local requested="${PLANLOOP_MCP_SOURCE_REPO:-}"
  MCP_SOURCE_REPO="$REPO_DIR"
  MCP_SOURCE_OVERRIDE_ACTIVE="false"
  [[ -z "$requested" ]] && return 0

  [[ "$requested" == /private/tmp/* ]] || {
    echo "PLANLOOP_MCP_SOURCE_REPO must be under /private/tmp." >&2
    exit 1
  }
  [[ -d "$requested" ]] || {
    echo "PLANLOOP_MCP_SOURCE_REPO is not a directory." >&2
    exit 1
  }

  local resolved git_root
  resolved="$(cd "$requested" && pwd -P)"
  [[ "$resolved" == /private/tmp/* ]] || {
    echo "PLANLOOP_MCP_SOURCE_REPO resolves outside /private/tmp." >&2
    exit 1
  }
  git_root="$(git -C "$resolved" rev-parse --show-toplevel 2>/dev/null || true)"
  [[ "$git_root" == "$resolved" ]] || {
    echo "PLANLOOP_MCP_SOURCE_REPO is not an independent Git repository." >&2
    exit 1
  }

  MCP_SOURCE_REPO="$resolved"
  MCP_SOURCE_OVERRIDE_ACTIVE="true"
}

capture_forbidden_status() {
  git -C "$REPO_DIR" status --porcelain=v1 --ignored --untracked-files=all -- \
    components/planloop-mcp \
    apps/browser-extension \
    migration/SOURCE_IMPORT_REGISTRY.yaml
}

assert_forbidden_scope_unchanged() {
  local after
  after="$(capture_forbidden_status)"
  if [[ "$after" != "$FORBIDDEN_STATUS_BEFORE" ]]; then
    echo "Imported or forbidden repository scope changed during packaging." >&2
    diff -u <(printf '%s\n' "$FORBIDDEN_STATUS_BEFORE") <(printf '%s\n' "$after") >&2 || true
    exit 1
  fi
}

verify_runtime_inputs() {
  resolve_mcp_source_repo
  prepare_node_dependency_roots
  [[ -f "$MCP_MANIFEST" ]] || { echo "Missing runtime manifest: $MCP_MANIFEST" >&2; exit 1; }
  prepare_node_runtime_input
  [[ -x "$NODE_RUNTIME_BIN" ]] || { echo "Missing Node runtime input. Set PLANLOOP_NODE_RUNTIME." >&2; exit 1; }
  [[ -x "$CLOUDFLARED_BIN" ]] || { echo "Missing cloudflared input. Set PLANLOOP_CLOUDFLARED_BIN." >&2; exit 1; }
  [[ -x "$RIPGREP_BIN" ]] || { echo "Missing ripgrep input. Set PLANLOOP_RIPGREP_BIN." >&2; exit 1; }
  prepare_codex_runtime_input

  local expected_node_version expected_node_arch expected_node_sha
  local expected_cloudflared_version expected_cloudflared_arch expected_cloudflared_sha
  local expected_ripgrep_version expected_ripgrep_arch expected_ripgrep_sha
  local actual_node_version actual_node_arch actual_node_sha
  local actual_cloudflared_version actual_cloudflared_arch actual_cloudflared_sha
  local actual_ripgrep_version actual_ripgrep_arch actual_ripgrep_sha
  expected_node_version="$(manifest_value '.node.version')"
  expected_node_arch="$(manifest_value '.node.architecture')"
  expected_node_sha="$(manifest_value '.node.sha256')"
  expected_cloudflared_version="$(manifest_value '.cloudflared.version')"
  expected_cloudflared_arch="$(manifest_value '.cloudflared.architecture')"
  expected_cloudflared_sha="$(manifest_value '.cloudflared.sha256')"
  expected_ripgrep_version="$(manifest_value '.ripgrep.version')"
  expected_ripgrep_arch="$(manifest_value '.ripgrep.architecture')"
  expected_ripgrep_sha="$(manifest_value '.ripgrep.sha256')"
  actual_node_version="$(node_runtime_version "$NODE_RUNTIME_BIN")"
  actual_node_arch="$(binary_architecture "$NODE_RUNTIME_BIN")"
  actual_node_sha="$(sha256_file "$NODE_RUNTIME_BIN")"
  actual_cloudflared_version="$(cloudflared_version "$CLOUDFLARED_BIN")"
  actual_cloudflared_arch="$(binary_architecture "$CLOUDFLARED_BIN")"
  actual_cloudflared_sha="$(sha256_file "$CLOUDFLARED_BIN")"
  actual_ripgrep_version="$(ripgrep_version "$RIPGREP_BIN")"
  actual_ripgrep_arch="$(binary_architecture "$RIPGREP_BIN")"
  actual_ripgrep_sha="$(sha256_file "$RIPGREP_BIN")"

  [[ "$actual_node_version" == "$expected_node_version" ]] || { echo "Node version mismatch: $actual_node_version != $expected_node_version" >&2; exit 1; }
  [[ "$actual_node_arch" == "$expected_node_arch" ]] || { echo "Node architecture mismatch: $actual_node_arch != $expected_node_arch" >&2; exit 1; }
  [[ "$actual_node_sha" == "$expected_node_sha" ]] || { echo "Node SHA-256 mismatch." >&2; exit 1; }
  [[ "$actual_cloudflared_version" == "$expected_cloudflared_version" ]] || { echo "cloudflared version mismatch: $actual_cloudflared_version != $expected_cloudflared_version" >&2; exit 1; }
  [[ "$actual_cloudflared_arch" == "$expected_cloudflared_arch" ]] || { echo "cloudflared architecture mismatch: $actual_cloudflared_arch != $expected_cloudflared_arch" >&2; exit 1; }
  [[ "$actual_cloudflared_sha" == "$expected_cloudflared_sha" ]] || { echo "cloudflared SHA-256 mismatch." >&2; exit 1; }
  [[ "$actual_ripgrep_version" == "$expected_ripgrep_version" ]] || { echo "ripgrep version mismatch: $actual_ripgrep_version != $expected_ripgrep_version" >&2; exit 1; }
  [[ "$actual_ripgrep_arch" == "$expected_ripgrep_arch" ]] || { echo "ripgrep architecture mismatch: $actual_ripgrep_arch != $expected_ripgrep_arch" >&2; exit 1; }
  [[ "$actual_ripgrep_sha" == "$expected_ripgrep_sha" ]] || { echo "ripgrep SHA-256 mismatch." >&2; exit 1; }

  local expected_repo_head actual_repo_head
  expected_repo_head="$(git -C "$MCP_SOURCE_REPO" rev-parse HEAD)"
  if [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" ]]; then
    [[ "$(manifest_value '.planloop_mcp.source_identity_type')" == "CLEAN_GIT_DERIVED_RUNTIME_CLOSURE" ]] || {
      echo "Runtime manifest does not declare a clean Git-derived MCP runtime closure." >&2
      exit 1
    }
    [[ "$(manifest_value '.planloop_mcp.runtime_closure_paths | join("|")')" == "components/planloop-mcp|packages/planloop-review-skills|packages/shared-contracts" ]] || {
      echo "Runtime manifest runtime closure paths are not exact." >&2
      exit 1
    }
    [[ "$(manifest_value '.planloop_mcp.source_head_context')" == "$expected_repo_head" ]] || {
      echo "Content-addressed MCP snapshot HEAD context mismatch." >&2
      exit 1
    }
    MCP_SOURCE_SNAPSHOT_DIGEST_BEFORE="$(snapshot_content_digest "$MCP_SOURCE_REPO")"
    MCP_SOURCE_SNAPSHOT_DIGEST="$MCP_SOURCE_SNAPSHOT_DIGEST_BEFORE"
    [[ "$MCP_SOURCE_SNAPSHOT_DIGEST_BEFORE" == "$(manifest_value '.planloop_mcp.source_snapshot_digest')" ]] || {
      echo "Content-addressed MCP snapshot digest mismatch." >&2
      exit 1
    }
    COMPANION_SOURCE_SNAPSHOT_DIGEST_BEFORE="$(companion_source_digest "$MCP_SOURCE_REPO")"
    COMPANION_SOURCE_SNAPSHOT_DIGEST="$COMPANION_SOURCE_SNAPSHOT_DIGEST_BEFORE"
    [[ "$COMPANION_SOURCE_SNAPSHOT_DIGEST_BEFORE" == "$(manifest_value '.companion.source_snapshot_digest')" ]] || {
      echo "Content-addressed Companion snapshot digest mismatch." >&2
      exit 1
    }
  else
    actual_repo_head="$(git -C "$MCP_SOURCE_REPO" rev-parse HEAD)"
    [[ "$actual_repo_head" == "$expected_repo_head" ]] || { echo "MCP source repository HEAD mismatch." >&2; exit 1; }
    COMPANION_SOURCE_SNAPSHOT_DIGEST_BEFORE=""
    COMPANION_SOURCE_SNAPSHOT_DIGEST=""
  fi

  MCP_SOURCE_HEAD_CONTEXT="$expected_repo_head"
  MCP_SOURCE_COMMIT="$(git -C "$MCP_SOURCE_REPO" log -1 --format=%H -- components/planloop-mcp)"
  MCP_SOURCE_TREE="$(git -C "$MCP_SOURCE_REPO" rev-parse HEAD:components/planloop-mcp)"
  MCP_REVIEW_SOURCE_COMMIT="$(git -C "$MCP_SOURCE_REPO" log -1 --format=%H -- packages/planloop-review-skills)"
  MCP_REVIEW_SOURCE_TREE="$(git -C "$MCP_SOURCE_REPO" rev-parse HEAD:packages/planloop-review-skills)"
  MCP_SHARED_SOURCE_COMMIT="$(git -C "$MCP_SOURCE_REPO" log -1 --format=%H -- packages/shared-contracts)"
  MCP_SHARED_SOURCE_TREE="$(git -C "$MCP_SOURCE_REPO" rev-parse HEAD:packages/shared-contracts)"
  MCP_SHARED_PACKAGE_LOCK_SHA256="$(sha256_file "$MCP_SOURCE_REPO/packages/shared-contracts/package-lock.json")"
  [[ "$MCP_SOURCE_HEAD_CONTEXT" =~ ^[0-9a-f]{40}$ && "$MCP_SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ && "$MCP_SOURCE_TREE" =~ ^[0-9a-f]{40}$ ]] || {
    echo "MCP source provenance is not exact-HEAD content addressed." >&2
    exit 1
  }
  [[ "$MCP_SHARED_SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ && "$MCP_SHARED_SOURCE_TREE" =~ ^[0-9a-f]{40}$ && "$MCP_SHARED_PACKAGE_LOCK_SHA256" =~ ^[0-9a-f]{64}$ ]] || {
    echo "Shared Contracts source provenance is not exact-HEAD content addressed." >&2
    exit 1
  }

  [[ "$MCP_SOURCE_COMMIT" == "$(manifest_value '.planloop_mcp.source_commit')" ]] || { echo "PlanLoopMCP source commit mismatch." >&2; exit 1; }
  [[ "$MCP_SOURCE_TREE" == "$(manifest_value '.planloop_mcp.source_tree')" ]] || { echo "PlanLoopMCP source tree mismatch." >&2; exit 1; }
  [[ "$MCP_REVIEW_SOURCE_COMMIT" == "$(manifest_value '.review_skills.source_commit')" ]] || { echo "Review Skills source commit mismatch." >&2; exit 1; }
  [[ "$MCP_REVIEW_SOURCE_TREE" == "$(manifest_value '.review_skills.source_tree')" ]] || { echo "Review Skills source tree mismatch." >&2; exit 1; }

  local review_lock_sha
  REVIEW_SKILLS_INPUT_DIR="$MCP_SOURCE_REPO/packages/planloop-review-skills"
  [[ -f "$REVIEW_SKILLS_INPUT_DIR/package.json" && -f "$REVIEW_SKILLS_INPUT_DIR/package-lock.json" ]] || { echo "Review Skills source package is incomplete." >&2; exit 1; }
  review_lock_sha="$(sha256_file "$REVIEW_SKILLS_INPUT_DIR/package-lock.json")"
  [[ "$review_lock_sha" == "$(manifest_value '.review_skills.package_lock_sha256')" ]] || { echo "Review Skills package-lock SHA-256 mismatch." >&2; exit 1; }
  [[ "$MCP_REVIEW_SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ && "$MCP_REVIEW_SOURCE_TREE" =~ ^[0-9a-f]{40}$ ]] || {
    echo "Review Skills source provenance is not exact-HEAD content addressed." >&2
    exit 1
  }
  if [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" ]]; then
    :
  elif [[ "$MCP_SOURCE_OVERRIDE_ACTIVE" == "true" ]]; then
    git -C "$MCP_SOURCE_REPO" diff --quiet || { echo "MCP override repository is dirty." >&2; exit 1; }
    git -C "$MCP_SOURCE_REPO" diff --cached --quiet || { echo "MCP override repository index is dirty." >&2; exit 1; }
  else
    git -C "$REPO_DIR" diff --quiet -- components/planloop-mcp || { echo "PlanLoopMCP working tree is dirty." >&2; exit 1; }
    git -C "$REPO_DIR" diff --cached --quiet -- components/planloop-mcp || { echo "PlanLoopMCP index is dirty." >&2; exit 1; }
  fi
}

build_desktop_binary() {
  mkdir -p "$APP_MACOS"
  if [[ -n "$SWIFTPM_HANDOFF_RECEIPT" ]]; then
    local verified_swiftpm_binary expected_binary_sha
    verified_swiftpm_binary="$(verify_swiftpm_build_handoff "" print-binary-path)"
    cp "$verified_swiftpm_binary" "$APP_BINARY"
    expected_binary_sha="$(jq -er '.artifact.sha256' "$SWIFTPM_HANDOFF_RECEIPT")"
    [[ "$(sha256_file "$APP_BINARY")" == "$expected_binary_sha" ]] || {
      echo "Copied Desktop executable differs from the verified SwiftPM handoff." >&2
      return 1
    }
    chmod +x "$APP_BINARY"
    return 0
  fi
  if ! swift build -c debug --package-path "$ROOT_DIR" "${SWIFTPM_BUILD_ARGUMENTS[@]}"; then
    echo "SwiftPM failed; refusing to create an incomplete Desktop candidate without its declared package dependencies." >&2
    return 1
  fi
  local swift_bin_path
  swift_bin_path="$(swift build --show-bin-path --configuration debug --package-path "$ROOT_DIR" "${SWIFTPM_BUILD_ARGUMENTS[@]}")"
  [[ -x "$swift_bin_path/$APP_NAME" ]] || {
    echo "SwiftPM completed without the expected Desktop executable; refusing to create an incomplete candidate." >&2
    return 1
  }
  cp "$swift_bin_path/$APP_NAME" "$APP_BINARY"
  chmod +x "$APP_BINARY"
}

prepare_review_skills_runtime() {
  [[ -n "$REVIEW_SKILLS_INPUT_DIR" ]] || REVIEW_SKILLS_INPUT_DIR="$MCP_SOURCE_REPO/packages/planloop-review-skills"
  REVIEW_SKILLS_SOURCE_DIR="$REVIEW_SKILLS_INPUT_DIR"
  [[ -f "$REVIEW_SKILLS_SOURCE_DIR/package.json" && -f "$REVIEW_SKILLS_SOURCE_DIR/package-lock.json" ]] || {
    echo "Review Skills source package is incomplete." >&2
    exit 1
  }
  echo "Installing Review Skills dependencies in isolated snapshot..."
  (cd "$REVIEW_SKILLS_SOURCE_DIR" && run_npm ci --ignore-scripts --offline)
  echo "Checking Review Skills package..."
  (cd "$REVIEW_SKILLS_SOURCE_DIR" && run_npm run check)
  echo "Building Review Skills package..."
  (cd "$REVIEW_SKILLS_SOURCE_DIR" && run_npm run build)
  echo "Testing Review Skills package..."
  (cd "$REVIEW_SKILLS_SOURCE_DIR" && run_npm test)

  local artifact_sha runtime_sha
  artifact_sha="$(sha256_file "$REVIEW_SKILLS_SOURCE_DIR/dist/index.js")"
  runtime_sha="$(runtime_data_sha256 "$REVIEW_SKILLS_SOURCE_DIR")"
  [[ "$artifact_sha" == "$(manifest_value '.review_skills.artifact_sha256')" ]] || { echo "Review Skills artifact SHA-256 mismatch." >&2; exit 1; }
  [[ "$runtime_sha" == "$(manifest_value '.review_skills.runtime_data_sha256')" ]] || { echo "Review Skills runtime data SHA-256 mismatch." >&2; exit 1; }
}

prepare_shared_contracts_runtime() {
  [[ -n "$SHARED_CONTRACTS_INPUT_DIR" ]] || SHARED_CONTRACTS_INPUT_DIR="$MCP_SOURCE_REPO/packages/shared-contracts"
  SHARED_CONTRACTS_SOURCE_DIR="$SHARED_CONTRACTS_INPUT_DIR"
  [[ -f "$SHARED_CONTRACTS_SOURCE_DIR/package.json" && -f "$SHARED_CONTRACTS_SOURCE_DIR/package-lock.json" ]] || {
    echo "Shared Contracts source package is incomplete." >&2
    exit 1
  }
  # An exact-HEAD archive intentionally excludes ignored build output. Build
  # this dependency inside the same disposable source fixture so the MCP
  # package's file:../../packages/shared-contracts link never escapes the
  # content-addressed build root.
  # Every MCP build input is disposable by the time this function runs:
  # either a content-addressed snapshot, a private override, or the archive
  # created for the canonical repository. Rebuild the generated output for
  # all of those inputs so a prebuilt dist directory can never bypass the
  # pinned source/lockfile checks.
  if [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" || "$MCP_SOURCE_OVERRIDE_ACTIVE" == "true" || -n "$MCP_BUILD_DIR" ]]; then
    # Generated output is never trusted from an inherited or prebuilt source
    # tree. Recreate it from the pinned lockfile and the source-only closure.
    rm -rf "$SHARED_CONTRACTS_SOURCE_DIR/dist"
    echo "Installing Shared Contracts dependencies in isolated snapshot..."
    (cd "$SHARED_CONTRACTS_SOURCE_DIR" && run_npm ci --ignore-scripts --offline)
    echo "Checking Shared Contracts package..."
    (cd "$SHARED_CONTRACTS_SOURCE_DIR" && run_npm run check)
    echo "Building Shared Contracts package..."
    (cd "$SHARED_CONTRACTS_SOURCE_DIR" && run_npm run build)
  fi
  [[ -d "$SHARED_CONTRACTS_SOURCE_DIR/dist" ]] || {
    echo "Temporary MCP source is missing built Shared Contracts." >&2
    exit 1
  }
}

materialize_mcp_local_dependencies() {
  # npm represents the workspace `file:` entries in package-lock.json as
  # symlinks. That is correct for the source workspace but is not reliable in
  # the artifact-local test boundary: npm ci may leave a link absent/broken
  # before the package is copied into the bundle. Materialize the already
  # built packages as regular directories in the disposable MCP fixture.
  # Never run this against the canonical worktree.
  [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" || "$MCP_SOURCE_OVERRIDE_ACTIVE" == "true" || -n "$MCP_BUILD_DIR" ]] || return 0

  local destination source

  source="${SHARED_CONTRACTS_SOURCE_DIR:-$MCP_SOURCE_REPO/packages/shared-contracts}"
  destination="$MCP_BUILD_SOURCE_DIR/node_modules/@planloop/shared-contracts"
  [[ -f "$source/package.json" && -d "$source/dist" ]] || {
    echo "Temporary MCP source is missing built Shared Contracts for local dependency materialization." >&2
    exit 1
  }
  rm -rf "$destination"
  mkdir -p "$destination"
  cp "$source/package.json" "$destination/"
  cp -R "$source/dist" "$destination/dist"

  source="${REVIEW_SKILLS_SOURCE_DIR:-$MCP_SOURCE_REPO/packages/planloop-review-skills}"
  destination="$MCP_BUILD_SOURCE_DIR/node_modules/@planloop/review-skills"
  [[ -f "$source/package.json" && -f "$source/package-lock.json" && -d "$source/dist" ]] || {
    echo "Temporary MCP source is missing built Review Skills for local dependency materialization." >&2
    exit 1
  }
  rm -rf "$destination"
  mkdir -p "$destination"
  cp "$source/package.json" "$source/package-lock.json" "$destination/"
  cp -R "$source/dist" "$destination/dist"
  for directory in compatibility skills profiles schemas; do
    cp -R "$source/$directory" "$destination/$directory"
  done
}

prepare_mcp_runtime() {
  verify_runtime_inputs
  if [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" ]]; then
    MCP_BUILD_SOURCE_DIR="$MCP_SOURCE_REPO/components/planloop-mcp"
  elif [[ "$MCP_SOURCE_OVERRIDE_ACTIVE" == "true" ]]; then
    MCP_BUILD_SOURCE_DIR="$MCP_SOURCE_REPO/components/planloop-mcp"
  else
    MCP_BUILD_DIR="$(mktemp -d "${TMPDIR:-/private/tmp}/planloop-mcp-build.XXXXXX")"
    # Preserve the committed package-relative workspace expected by file
    # dependencies and Review Skills governance-integrity tests. This is only
    # a disposable test fixture; stage_runtime copies the declared three-path
    # runtime closure into the bundle and never carries Cloud source/runtime.
    git -C "$MCP_SOURCE_REPO" archive --format=tar HEAD | tar -x -C "$MCP_BUILD_DIR"
    MCP_BUILD_SOURCE_DIR="$MCP_BUILD_DIR/components/planloop-mcp"
    REVIEW_SKILLS_INPUT_DIR="$MCP_BUILD_DIR/packages/planloop-review-skills"
    SHARED_CONTRACTS_INPUT_DIR="$MCP_BUILD_DIR/packages/shared-contracts"
  fi
  [[ -f "$MCP_BUILD_SOURCE_DIR/package.json" && -f "$MCP_BUILD_SOURCE_DIR/package-lock.json" ]] || {
    echo "PlanLoopMCP committed snapshot is incomplete." >&2
    exit 1
  }
  prepare_shared_contracts_runtime
  prepare_review_skills_runtime
  echo "Installing PlanLoopMCP dependencies in isolated snapshot..."
  (cd "$MCP_BUILD_SOURCE_DIR" && run_npm ci --ignore-scripts --offline)
  materialize_mcp_local_dependencies
  echo "Checking PlanLoopMCP package..."
  (cd "$MCP_BUILD_SOURCE_DIR" && run_npm run check)
  echo "Building PlanLoopMCP in isolated snapshot..."
  (cd "$MCP_BUILD_SOURCE_DIR" && run_npm run build)
  echo "Testing artifact-local PlanLoopMCP package..."
  (cd "$MCP_BUILD_SOURCE_DIR" && run_npm run test:artifact-local)
  assert_mcp_snapshot_unchanged

  MCP_RUNTIME_MODULE_GRAPH_DIGEST="$(compute_runtime_module_graph_digest "$MCP_BUILD_SOURCE_DIR" "dist/index.js")"
  [[ "$MCP_RUNTIME_MODULE_GRAPH_DIGEST" =~ ^[0-9a-f]{64}$ ]] || {
    echo "Runtime module graph digest is missing after the emitted build." >&2
    exit 1
  }

  local lock_sha artifact_sha
  lock_sha="$(sha256_file "$MCP_BUILD_SOURCE_DIR/package-lock.json")"
  artifact_sha="$(sha256_file "$MCP_BUILD_SOURCE_DIR/dist/index.js")"
  [[ "$lock_sha" == "$(manifest_value '.planloop_mcp.package_lock_sha256')" ]] || { echo "PlanLoopMCP package-lock SHA-256 mismatch." >&2; exit 1; }
  [[ "$artifact_sha" == "$(manifest_value '.planloop_mcp.artifact_sha256')" ]] || { echo "PlanLoopMCP artifact SHA-256 mismatch." >&2; exit 1; }
}

prepare_companion_runtime() {
  if [[ "$MCP_SOURCE_SNAPSHOT_ACTIVE" == "true" || "$MCP_SOURCE_OVERRIDE_ACTIVE" == "true" ]]; then
    COMPANION_BUILD_SOURCE_DIR="$MCP_SOURCE_REPO/runtimes/codex-companion"
  else
    COMPANION_BUILD_SOURCE_DIR="$MCP_BUILD_DIR/runtimes/codex-companion"
  fi
  [[ -f "$COMPANION_BUILD_SOURCE_DIR/package.json" && -f "$COMPANION_BUILD_SOURCE_DIR/package-lock.json" ]] || {
    echo "PlanLoop Companion committed snapshot is incomplete." >&2
    exit 1
  }
  echo "Installing PlanLoop Companion dependencies in isolated snapshot..."
  (cd "$COMPANION_BUILD_SOURCE_DIR" && run_npm ci --ignore-scripts --offline)
  echo "Checking PlanLoop Companion package..."
  (cd "$COMPANION_BUILD_SOURCE_DIR" && run_npm run check)
  echo "Building PlanLoop Companion package..."
  (cd "$COMPANION_BUILD_SOURCE_DIR" && run_npm run build)
  echo "Testing PlanLoop Companion package..."
  (cd "$COMPANION_BUILD_SOURCE_DIR" && run_npm test)
  [[ -f "$COMPANION_BUILD_SOURCE_DIR/$COMPANION_ENTRYPOINT" ]] || {
    echo "PlanLoop Companion entrypoint is missing after build." >&2
    exit 1
  }
  COMPANION_SOURCE_COMMIT="$(git -C "$MCP_SOURCE_REPO" log -1 --format=%H -- runtimes/codex-companion)"
  COMPANION_SOURCE_TREE="$(git -C "$MCP_SOURCE_REPO" rev-parse HEAD:runtimes/codex-companion)"
  COMPANION_PACKAGE_LOCK_SHA256="$(sha256_file "$COMPANION_BUILD_SOURCE_DIR/package-lock.json")"
  local expected_companion_lock_sha
  expected_companion_lock_sha="$(git -C "$MCP_SOURCE_REPO" show HEAD:runtimes/codex-companion/package-lock.json | shasum -a 256 | awk '{print $1}')"
  [[ "$COMPANION_PACKAGE_LOCK_SHA256" == "$expected_companion_lock_sha" ]] || {
    echo "PlanLoop Companion package-lock changed from the exact source snapshot." >&2
    exit 1
  }
  COMPANION_ARTIFACT_SHA256="$(sha256_file "$COMPANION_BUILD_SOURCE_DIR/$COMPANION_ENTRYPOINT")"
  [[ "$COMPANION_SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ && "$COMPANION_SOURCE_TREE" =~ ^[0-9a-f]{40}$ && "$COMPANION_PACKAGE_LOCK_SHA256" =~ ^[0-9a-f]{64}$ && "$COMPANION_ARTIFACT_SHA256" =~ ^[0-9a-f]{64}$ ]] || {
    echo "PlanLoop Companion provenance digest is invalid." >&2
    exit 1
  }
  assert_mcp_snapshot_unchanged
}

write_staged_mcp_manifest() {
  local destination="$APP_RESOURCES/runtime-manifest.json"
  local temporary="$destination.tmp"
  local artifact_sha lock_sha
  artifact_sha="$(sha256_file "$MCP_BUILD_SOURCE_DIR/dist/index.js")"
  lock_sha="$(sha256_file "$MCP_BUILD_SOURCE_DIR/package-lock.json")"
  if [[ -n "$MCP_SOURCE_SNAPSHOT_DIGEST" ]]; then
    jq \
      --arg head "$MCP_SOURCE_HEAD_CONTEXT" \
      --arg commit "$MCP_SOURCE_COMMIT" \
      --arg tree "$MCP_SOURCE_TREE" \
      --arg snapshot "$MCP_SOURCE_SNAPSHOT_DIGEST" \
      --arg review_commit "$MCP_REVIEW_SOURCE_COMMIT" \
      --arg review_tree "$MCP_REVIEW_SOURCE_TREE" \
      --arg shared_commit "$MCP_SHARED_SOURCE_COMMIT" \
      --arg shared_tree "$MCP_SHARED_SOURCE_TREE" \
      --arg shared_lock "$MCP_SHARED_PACKAGE_LOCK_SHA256" \
      --arg module_graph_digest "$MCP_RUNTIME_MODULE_GRAPH_DIGEST" \
      --arg companion_commit "$COMPANION_SOURCE_COMMIT" \
      --arg companion_tree "$COMPANION_SOURCE_TREE" \
      --arg companion_snapshot "$COMPANION_SOURCE_SNAPSHOT_DIGEST" \
      --arg companion_lock "$COMPANION_PACKAGE_LOCK_SHA256" \
      --arg companion_entrypoint "$COMPANION_ENTRYPOINT" \
      --arg companion_artifact "$COMPANION_ARTIFACT_SHA256" \
      --arg artifact "$artifact_sha" \
      --arg lock "$lock_sha" \
      '.planloop_mcp.source_head_context = $head | .planloop_mcp.source_commit = $commit | .planloop_mcp.source_tree = $tree | .planloop_mcp.source_snapshot_digest = $snapshot | .planloop_mcp.package_lock_sha256 = $lock | .planloop_mcp.artifact_sha256 = $artifact | .planloop_mcp.runtime_module_graph_digest = $module_graph_digest | .companion = {source_identity_type: "CONTENT_ADDRESSED_SOURCE_SNAPSHOT", source_head_context: $head, source_commit: $companion_commit, source_tree: $companion_tree, source_snapshot_digest: $companion_snapshot, package_lock_sha256: $companion_lock, closure_paths: ["runtimes/codex-companion"], entrypoint: ("codex-companion/" + $companion_entrypoint), artifact_sha256: $companion_artifact} | .shared_contracts.source_commit = $shared_commit | .shared_contracts.source_tree = $shared_tree | .shared_contracts.package_lock_sha256 = $shared_lock | .review_skills.source_commit = $review_commit | .review_skills.source_tree = $review_tree' \
      "$destination" > "$temporary"
  else
    jq \
      --arg head "$MCP_SOURCE_HEAD_CONTEXT" \
      --arg commit "$MCP_SOURCE_COMMIT" \
      --arg tree "$MCP_SOURCE_TREE" \
      --arg review_commit "$MCP_REVIEW_SOURCE_COMMIT" \
      --arg review_tree "$MCP_REVIEW_SOURCE_TREE" \
      --arg shared_commit "$MCP_SHARED_SOURCE_COMMIT" \
      --arg shared_tree "$MCP_SHARED_SOURCE_TREE" \
      --arg shared_lock "$MCP_SHARED_PACKAGE_LOCK_SHA256" \
      --arg module_graph_digest "$MCP_RUNTIME_MODULE_GRAPH_DIGEST" \
      --arg companion_commit "$COMPANION_SOURCE_COMMIT" \
      --arg companion_tree "$COMPANION_SOURCE_TREE" \
      --arg companion_lock "$COMPANION_PACKAGE_LOCK_SHA256" \
      --arg companion_entrypoint "$COMPANION_ENTRYPOINT" \
      --arg companion_artifact "$COMPANION_ARTIFACT_SHA256" \
      --arg artifact "$artifact_sha" \
      --arg lock "$lock_sha" \
      'del(.planloop_mcp.source_snapshot_digest) | .planloop_mcp.source_identity_type = "GIT_EXACT_HEAD" | .planloop_mcp.source_head_context = $head | .planloop_mcp.source_commit = $commit | .planloop_mcp.source_tree = $tree | .planloop_mcp.package_lock_sha256 = $lock | .planloop_mcp.artifact_sha256 = $artifact | .planloop_mcp.runtime_module_graph_digest = $module_graph_digest | .companion = {source_identity_type: "GIT_EXACT_HEAD", source_head_context: $head, source_commit: $companion_commit, source_tree: $companion_tree, package_lock_sha256: $companion_lock, closure_paths: ["runtimes/codex-companion"], entrypoint: ("codex-companion/" + $companion_entrypoint), artifact_sha256: $companion_artifact} | .shared_contracts.source_commit = $shared_commit | .shared_contracts.source_tree = $shared_tree | .shared_contracts.package_lock_sha256 = $shared_lock | .review_skills.source_commit = $review_commit | .review_skills.source_tree = $review_tree' \
      "$destination" > "$temporary"
  fi
  mv "$temporary" "$destination"
}

write_staged_codex_runtime_manifest() {
  local destination="$APP_RESOURCES/runtime-manifest.json"
  local temporary="$destination.tmp"
  local staged_sha
  staged_sha="$(sha256_file "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH")"
  [[ "$staged_sha" == "$CODEX_RUNTIME_BINARY_SHA256" ]] || {
    echo "Staged Codex bytes differ from the verified release executable." >&2
    exit 1
  }
  jq \
    --arg version "$CODEX_VERSION" \
    --arg source "$CODEX_ARCHIVE_URL" \
    --arg relative_path "$CODEX_RUNTIME_RELATIVE_PATH" \
    --arg artifact "$staged_sha" \
    '.codex_runtime = {status: "INCLUDED", relative_path: $relative_path, version: $version, source_release_url: $source, artifact_sha256: $artifact}' \
    "$destination" > "$temporary"
  mv "$temporary" "$destination"
}

write_desktop_build_identity_manifest() {
  local destination="$APP_RESOURCES/runtime-manifest.json"
  local temporary="$destination.tmp"
  if [[ -n "$SWIFTPM_HANDOFF_RECEIPT" ]]; then
    verify_swiftpm_build_handoff "$APP_BINARY" >/dev/null
    local receipt_json
    receipt_json="$(cat "$SWIFTPM_HANDOFF_RECEIPT")"
    jq \
      --argjson receipt "$receipt_json" \
      '.desktop = {
        source_commit: $receipt.sources.planloop.commit,
        source_tree: $receipt.sources.planloop.tree,
        source_content_sha256: $receipt.sources.planloop.swift_package.content_sha256,
        package_manifest_sha256: $receipt.sources.planloop.swift_package.package_manifest_sha256,
        package_resolved_sha256: $receipt.sources.planloop.swift_package.package_resolved_sha256,
        working_tree_status_sha256: $receipt.sources.planloop.status_sha256,
        dirty_path_count: $receipt.sources.planloop.status_entry_count,
        staged_diff_sha256: $receipt.sources.planloop.staged_diff_sha256,
        worktree_diff_sha256: $receipt.sources.planloop.worktree_diff_sha256,
        head_to_worktree_diff_sha256: $receipt.sources.planloop.head_to_worktree_diff_sha256
      }
      | .codex_usage_status = {
        source_commit: $receipt.sources.codex_usage_status.commit,
        source_tree: $receipt.sources.codex_usage_status.tree,
        source_content_sha256: $receipt.sources.codex_usage_status.swift_package.content_sha256,
        package_manifest_sha256: $receipt.sources.codex_usage_status.swift_package.package_manifest_sha256,
        package_resolved_sha256: $receipt.sources.codex_usage_status.swift_package.package_resolved_sha256,
        working_tree_status_sha256: $receipt.sources.codex_usage_status.status_sha256,
        dirty_path_count: $receipt.sources.codex_usage_status.status_entry_count,
        staged_diff_sha256: $receipt.sources.codex_usage_status.staged_diff_sha256,
        worktree_diff_sha256: $receipt.sources.codex_usage_status.worktree_diff_sha256,
        head_to_worktree_diff_sha256: $receipt.sources.codex_usage_status.head_to_worktree_diff_sha256
      }
      | .swiftpm_build_handoff = {
        handoff_id: $receipt.handoff_id,
        artifact_sha256: $receipt.artifact.sha256,
        artifact_size_bytes: $receipt.artifact.size_bytes,
        architectures: $receipt.artifact.architectures,
        package_path: $receipt.build.package_path,
        scratch_path: $receipt.build.scratch_path,
        build_log_sha256: $receipt.build.log_sha256,
        swift_path: $receipt.producer.toolchain.swift_path,
        swift_sha256: $receipt.producer.toolchain.swift_sha256,
        swift_version: $receipt.producer.toolchain.swift_version,
        producer_script_sha256: $receipt.producer.script_sha256,
        consumer_script_sha256: $receipt.producer.consumer_script_sha256
      }' \
      "$destination" > "$temporary"
    mv "$temporary" "$destination"
    jq -e \
      --argjson receipt "$receipt_json" \
      '.desktop.source_commit == $receipt.sources.planloop.commit
        and .desktop.source_tree == $receipt.sources.planloop.tree
        and .desktop.source_content_sha256 == $receipt.sources.planloop.swift_package.content_sha256
        and .codex_usage_status.source_commit == $receipt.sources.codex_usage_status.commit
        and .codex_usage_status.source_tree == $receipt.sources.codex_usage_status.tree
        and .codex_usage_status.source_content_sha256 == $receipt.sources.codex_usage_status.swift_package.content_sha256
        and .swiftpm_build_handoff.handoff_id == $receipt.handoff_id
        and .swiftpm_build_handoff.artifact_sha256 == $receipt.artifact.sha256' \
      "$destination" >/dev/null || {
      echo "Dual-repository SwiftPM handoff manifest readback mismatch." >&2
      exit 1
    }
    return 0
  fi
  local desktop_status source_commit source_tree
  desktop_status="$(git -C "$REPO_DIR" status --short --untracked-files=all -- apps/desktop-macos)"
  [[ -z "$desktop_status" ]] || {
    echo "Desktop source is dirty; refusing to claim an exact committed build identity." >&2
    exit 1
  }
  source_commit="$(git -C "$REPO_DIR" rev-parse --verify 'HEAD^{commit}')"
  source_tree="$(git -C "$REPO_DIR" rev-parse --verify 'HEAD^{tree}')"
  [[ "$source_commit" =~ ^[a-f0-9]{40}$ && "$source_tree" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Desktop source provenance is not exact-HEAD content addressed." >&2
    exit 1
  }
  jq \
    --arg source_commit "$source_commit" \
    --arg source_tree "$source_tree" \
    '.desktop = {source_commit: $source_commit, source_tree: $source_tree}' \
    "$destination" > "$temporary"
  mv "$temporary" "$destination"
  [[ "$(jq -er '.desktop.source_commit' "$destination")" == "$source_commit" && "$(jq -er '.desktop.source_tree' "$destination")" == "$source_tree" ]] || {
    echo "Desktop source identity manifest readback mismatch." >&2
    exit 1
  }
}

stage_runtime() {
  prepare_mcp_runtime
  prepare_companion_runtime
  # BSD mktemp only substitutes a template when the X run is the final
  # component; keep the generated descriptor path collision-free across
  # repeated package runs.
  MCP_TOOL_SURFACE_OUTPUT="$(mktemp /private/tmp/planloop-mcp-tool-surface.XXXXXX)"
  PLANLOOP_SOURCE_HEAD_CONTEXT="$MCP_SOURCE_HEAD_CONTEXT" \
  PLANLOOP_SOURCE_COMMIT="$MCP_SOURCE_COMMIT" \
  PLANLOOP_SOURCE_TREE="$MCP_SOURCE_TREE" \
  PLANLOOP_SOURCE_SNAPSHOT_DIGEST="$MCP_SOURCE_SNAPSHOT_DIGEST" \
  PLANLOOP_APP_VERSION="0.1.0" \
    "$NODE_RUNTIME_BIN" "$ROOT_DIR/script/generate_mcp_tool_surface.mjs" --source "$MCP_BUILD_SOURCE_DIR" --output "$MCP_TOOL_SURFACE_OUTPUT"
  rm -rf "$APP_RESOURCES"
  rm -rf "$APP_LIB"
  mkdir -p "$APP_RESOURCES/planloop-mcp" "$APP_RESOURCES/codex-companion" "$APP_RESOURCES/codex/bin" "$APP_LIB"
  cp "$NODE_RUNTIME_BIN" "$APP_RESOURCES/node"
  cp "$CLOUDFLARED_BIN" "$APP_RESOURCES/cloudflared"
  cp "$RIPGREP_BIN" "$APP_RESOURCES/rg"
  cp "$CODEX_RUNTIME_BIN" "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH"
  chmod +x "$APP_RESOURCES/node" "$APP_RESOURCES/cloudflared" "$APP_RESOURCES/rg"
  bundle_node_dependencies
  relocate_staged_node_dependencies
  sign_staged_node_dependency_closure
  verify_staged_node_dependency_closure
  cp -R "$MCP_BUILD_SOURCE_DIR/dist" "$APP_RESOURCES/planloop-mcp/dist"
  cp -R "$COMPANION_BUILD_SOURCE_DIR/dist" "$APP_RESOURCES/codex-companion/dist"
  cp "$COMPANION_BUILD_SOURCE_DIR/package.json" "$COMPANION_BUILD_SOURCE_DIR/package-lock.json" "$APP_RESOURCES/codex-companion/"
  cp "$MCP_TOOL_SURFACE_OUTPUT" "$APP_RESOURCES/mcp-tool-surface.json"
  cp -R "$MCP_BUILD_SOURCE_DIR/node_modules" "$APP_RESOURCES/planloop-mcp/node_modules"
  materialize_review_skills_dependency
  materialize_shared_contracts_dependency
  materialize_companion_shared_contracts_dependency
  cp "$MCP_BUILD_SOURCE_DIR/package.json" "$MCP_BUILD_SOURCE_DIR/package-lock.json" "$APP_RESOURCES/planloop-mcp/"
  assert_no_broken_bundle_symlinks
  cp "$MCP_MANIFEST" "$APP_RESOURCES/runtime-manifest.json"
  write_staged_mcp_manifest
  write_staged_codex_runtime_manifest
  write_desktop_build_identity_manifest
  [[ "$(jq -er '.shared_contracts.source_commit' "$APP_RESOURCES/runtime-manifest.json")" == "$MCP_SHARED_SOURCE_COMMIT" ]] || {
    echo "Staged Shared Contracts source commit mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.shared_contracts.source_tree' "$APP_RESOURCES/runtime-manifest.json")" == "$MCP_SHARED_SOURCE_TREE" ]] || {
    echo "Staged Shared Contracts source tree mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.shared_contracts.package_lock_sha256' "$APP_RESOURCES/runtime-manifest.json")" == "$MCP_SHARED_PACKAGE_LOCK_SHA256" ]] || {
    echo "Staged Shared Contracts package-lock SHA-256 mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.planloop_mcp.runtime_module_graph_digest' "$APP_RESOURCES/runtime-manifest.json")" == "$MCP_RUNTIME_MODULE_GRAPH_DIGEST" ]] || {
    echo "Staged runtime manifest module graph digest mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.companion.source_commit' "$APP_RESOURCES/runtime-manifest.json")" == "$COMPANION_SOURCE_COMMIT" ]] || {
    echo "Staged Companion source commit mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.companion.source_tree' "$APP_RESOURCES/runtime-manifest.json")" == "$COMPANION_SOURCE_TREE" ]] || {
    echo "Staged Companion source tree mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.companion.package_lock_sha256' "$APP_RESOURCES/runtime-manifest.json")" == "$COMPANION_PACKAGE_LOCK_SHA256" ]] || {
    echo "Staged Companion package-lock SHA-256 mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.companion.artifact_sha256' "$APP_RESOURCES/runtime-manifest.json")" == "$COMPANION_ARTIFACT_SHA256" ]] || {
    echo "Staged Companion artifact SHA-256 mismatch." >&2
    exit 1
  }
  [[ "$(jq -er '.companion.source_snapshot_digest // empty' "$APP_RESOURCES/runtime-manifest.json")" == "$COMPANION_SOURCE_SNAPSHOT_DIGEST" ]] || {
    echo "Staged Companion source snapshot digest mismatch." >&2
    exit 1
  }
}

materialize_review_skills_dependency() {
  local destination="$APP_RESOURCES/planloop-mcp/node_modules/@planloop/review-skills"
  local source="$REVIEW_SKILLS_SOURCE_DIR"
  [[ -f "$source/package.json" && -f "$source/package-lock.json" && -d "$source/dist" ]] || {
    echo "Temporary MCP source is missing built Review Skills." >&2
    exit 1
  }
  rm -rf "$destination"
  mkdir -p "$destination"
  cp "$source/package.json" "$source/package-lock.json" "$destination/"
  cp -R "$source/dist" "$destination/dist"
  for directory in compatibility skills profiles schemas; do
    cp -R "$source/$directory" "$destination/$directory"
  done
}

materialize_shared_contracts_dependency() {
  local destination="$APP_RESOURCES/planloop-mcp/node_modules/@planloop/shared-contracts"
  [[ -L "$destination" ]] || return 0

  local source="${SHARED_CONTRACTS_SOURCE_DIR:-$MCP_SOURCE_REPO/packages/shared-contracts}"
  [[ -f "$source/package.json" && -d "$source/dist" ]] || {
    echo "Temporary MCP source is missing built Shared Contracts." >&2
    exit 1
  }
  rm -f "$destination"
  mkdir -p "$destination"
  cp "$source/package.json" "$destination/"
  cp -R "$source/dist" "$destination/dist"
}

materialize_companion_shared_contracts_dependency() {
  local destination="$APP_RESOURCES/codex-companion/node_modules/@planloop/shared-contracts"
  local source="${SHARED_CONTRACTS_SOURCE_DIR:-$MCP_SOURCE_REPO/packages/shared-contracts}"
  [[ -f "$source/package.json" && -d "$source/dist" ]] || {
    echo "Temporary source is missing built Shared Contracts for Companion." >&2
    exit 1
  }
  rm -rf "$destination"
  mkdir -p "$destination"
  cp "$source/package.json" "$destination/"
  cp -R "$source/dist" "$destination/dist"
}

assert_no_broken_bundle_symlinks() {
  local link
  while IFS= read -r link; do
    [[ -e "$link" ]] || {
      echo "Bundle contains broken symlink: $link" >&2
      exit 1
    }
  done < <(find "$APP_RESOURCES" -type l -print)
}

resolve_node_dependency() {
  local dependency="$1"
  local basename="$(basename "$dependency")"
  if [[ "$dependency" == /opt/homebrew/* || "$dependency" == /usr/local/* ]]; then
    if [[ -e "$dependency" ]]; then
      local system_resolved
      system_resolved="$(realpath "$dependency")"
      if manifest_declares_private_node_dependency "$dependency"; then
        verify_private_node_dependency "$dependency" "$system_resolved" || return 1
      fi
      printf '%s\n' "$system_resolved"
      return 0
    fi
  fi
  if [[ "$dependency" == @rpath/* || "$dependency" == @loader_path/* ]]; then
    local node_prefix="$(cd "$(dirname "$NODE_RUNTIME_BIN")/.." && pwd)"
    local system_match
    system_match="$(find -L "$node_prefix" /opt/homebrew/opt /usr/local/opt -name "$basename" \( -type f -o -type l \) -print -quit 2>/dev/null)"
    [[ -z "$system_match" ]] || { realpath "$system_match"; return 0; }
  fi

  local candidates=() candidate_count=0 root candidate resolved existing seen
  for root in "${NODE_DEPENDENCY_ROOTS[@]}"; do
    while IFS= read -r candidate; do
      [[ -n "$candidate" ]] || continue
      resolved="$(realpath "$candidate")"
      [[ "$resolved" == "$root"/* && -f "$resolved" && ! -L "$resolved" ]] || continue
      seen="false"
      for existing in "${candidates[@]-}"; do
        [[ "$existing" == "$resolved" ]] && seen="true"
      done
      if [[ "$seen" != "true" ]]; then
        candidates[$candidate_count]="$resolved"
        candidate_count=$((candidate_count + 1))
      fi
    done < <(find "$root" -name "$basename" \( -type f -o -type l \) -print)
  done
  [[ "$candidate_count" -eq 1 ]] || return 1
  verify_private_node_dependency "$dependency" "${candidates[0]}" || return 1
  printf '%s\n' "${candidates[0]}"
}

manifest_declares_private_node_dependency() {
  local dependency="$1"
  jq -e --arg install_name "$dependency" '.node.private_dependencies // [] | any(.install_name == $install_name)' "$MCP_MANIFEST" >/dev/null
}

verify_private_node_dependency() {
  local dependency="$1" candidate="$2"
  local owner links expected_basename expected_arch expected_sha actual_arch actual_sha
  owner="$(stat -f '%u' "$candidate")"
  links="$(stat -f '%l' "$candidate")"
  [[ -f "$candidate" && ! -L "$candidate" && "$owner" == "$(id -u)" && "$links" == "1" ]] || return 1
  expected_basename="$(jq -er --arg install_name "$dependency" '.node.private_dependencies[] | select(.install_name == $install_name) | .resolved_basename' "$MCP_MANIFEST")" || return 1
  expected_arch="$(jq -er --arg install_name "$dependency" '.node.private_dependencies[] | select(.install_name == $install_name) | .architecture' "$MCP_MANIFEST")" || return 1
  expected_sha="$(jq -er --arg install_name "$dependency" '.node.private_dependencies[] | select(.install_name == $install_name) | .sha256' "$MCP_MANIFEST")" || return 1
  [[ "$(basename "$candidate")" == "$expected_basename" ]] || return 1
  actual_arch="$(binary_architecture "$candidate")"
  actual_sha="$(sha256_file "$candidate")"
  [[ "$actual_arch" == "$expected_arch" && "$actual_sha" == "$expected_sha" ]] || return 1
}

bundle_one_node_dependency() {
  local source="$1"
  local basename="$(basename "$source")"
  local destination="$APP_LIB/$basename"
  if [[ -f "$destination" ]]; then
    [[ -f "$APP_LIB/.source-sha256.$basename" && "$(<"$APP_LIB/.source-sha256.$basename")" == "$(sha256_file "$source")" ]] || {
      echo "Node dependency basename collision." >&2
      exit 1
    }
    return 0
  fi
  cp "$source" "$destination"
  sha256_file "$source" > "$APP_LIB/.source-sha256.$basename"
  chmod 644 "$destination"
  install_name_tool -id "@rpath/$basename" "$destination" >/dev/null 2>&1 || true
  install_name_tool -add_rpath "@loader_path/../lib" "$destination" >/dev/null 2>&1 || true

  while IFS= read -r dependency; do
    [[ -z "$dependency" || "$dependency" == /usr/lib/* || "$dependency" == /System/* ]] && continue
    [[ "$dependency" == @rpath/* && "$(basename "$dependency")" == "$basename" ]] && continue
    local resolved
    resolved="$(resolve_node_dependency "$dependency" || true)"
    [[ -n "$resolved" && -e "$resolved" ]] || {
      echo "Unresolved non-system Node dependency: $(basename "$dependency")" >&2
      exit 1
    }
    bundle_one_node_dependency "$resolved"
    install_name_tool -change "$dependency" "@rpath/$(basename "$resolved")" "$destination" >/dev/null
  done < <(otool -L "$destination" | sed -n '2,$ s/^[[:space:]]*\([^[:space:]]*\).*$/\1/p')
}

bundle_node_dependencies() {
  install_name_tool -add_rpath "@loader_path/../lib" "$APP_RESOURCES/node" >/dev/null 2>&1 || true
  while IFS= read -r dependency; do
    [[ -z "$dependency" || "$dependency" == /usr/lib/* || "$dependency" == /System/* ]] && continue
    local resolved
    resolved="$(resolve_node_dependency "$dependency" || true)"
    [[ -n "$resolved" && -e "$resolved" ]] || {
      echo "Unresolved non-system Node dependency: $(basename "$dependency")" >&2
      exit 1
    }
    bundle_one_node_dependency "$resolved"
    install_name_tool -change "$dependency" "@rpath/$(basename "$resolved")" "$APP_RESOURCES/node" >/dev/null
  done < <(otool -L "$APP_RESOURCES/node" | sed -n '2,$ s/^[[:space:]]*\([^[:space:]]*\).*$/\1/p')
  find "$APP_LIB" -name '.source-sha256.*' -type f -delete
}

relocate_staged_node_dependencies() {
  local target dependency basename resolved resolved_basename
  for target in "$APP_RESOURCES/node" "$APP_LIB"/*.dylib; do
    [[ -f "$target" ]] || continue
    install_name_tool -add_rpath "@loader_path/../lib" "$target" >/dev/null 2>&1 || true
    while IFS= read -r dependency; do
      [[ -z "$dependency" || "$dependency" == /usr/lib/* || "$dependency" == /System/* ]] && continue
      basename="$(basename "$dependency")"
      if [[ "$dependency" == @rpath/* || "$dependency" == @loader_path/* ]]; then
        [[ -f "$APP_LIB/$basename" ]] && continue
      fi
      resolved="$(resolve_node_dependency "$dependency" || true)"
      [[ -n "$resolved" && -e "$resolved" ]] || continue
      resolved_basename="$(basename "$resolved")"
      [[ -f "$APP_LIB/$resolved_basename" ]] || continue
      install_name_tool -change "$dependency" "@rpath/$resolved_basename" "$target" >/dev/null
    done < <(otool -L "$target" | sed -n '2,$ s/^[[:space:]]*\([^[:space:]]*\).*$/\1/p')
  done
  stage_verifier_runtime_if_configured
}

stage_verifier_runtime_if_configured() {
  [[ -n "${PLANLOOP_VERIFIER_PRESEALED_CONTENTS:-}" ]] || return 0
  local verifier_readback
  verifier_readback="$(python3 "$ROOT_DIR/script/stage_verifier_runtime.py" \
    --presealed-contents "$PLANLOOP_VERIFIER_PRESEALED_CONTENTS" \
    --contents "$APP_BUNDLE/Contents")"
  VERIFIER_RUNTIME_MINIMUM_SYSTEM_VERSION="$(printf '%s' "$verifier_readback" | jq -er '.minimumMacOS')"
  [[ "$VERIFIER_RUNTIME_MINIMUM_SYSTEM_VERSION" != NOT_PROVEN ]] || {
    echo "Verifier minimum macOS is unproven; refusing packaging." >&2
    exit 1
  }
}

sign_staged_node_dependency_closure() {
  local target
  for target in "$APP_RESOURCES/node" "$APP_LIB"/*.dylib; do
    [[ -f "$target" ]] || continue
    codesign --force --sign - --timestamp=none "$target" >/dev/null
  done
}

verify_staged_node_dependency_closure() {
  local target dependency basename expected_version actual_version
  for target in "$APP_RESOURCES/node" "$APP_LIB"/*.dylib; do
    [[ -f "$target" ]] || continue
    while IFS= read -r dependency; do
      [[ -z "$dependency" || "$dependency" == /usr/lib/* || "$dependency" == /System/* ]] && continue
      if [[ "$dependency" == @rpath/* || "$dependency" == @loader_path/* ]]; then
        basename="$(basename "$dependency")"
        [[ -f "$APP_LIB/$basename" ]] || {
          echo "Staged Node dependency closure is incomplete." >&2
          exit 1
        }
        continue
      fi
      echo "Staged Node dependency escapes the app bundle." >&2
      exit 1
    done < <(otool -L "$target" | sed -n '2,$ s/^[[:space:]]*\([^[:space:]]*\).*$/\1/p')
  done

  expected_version="$(manifest_value '.node.version')"
  actual_version="$(env -i PATH=/usr/bin:/bin HOME="${HOME:-/private/tmp}" TMPDIR="${TMPDIR:-/private/tmp}" "$APP_RESOURCES/node" --version)"
  [[ "$actual_version" == "$expected_version" ]] || {
    echo "Staged Node runtime failed its sanitized launch check." >&2
    exit 1
  }
}

write_info_plist() {
  rm -f "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string $APP_NAME" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleName string PlanLoop Desktop" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleInfoDictionaryVersion string 6.0" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string 0.1.0" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundleVersion string 0.1.0" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :CFBundlePackageType string APPL" "$INFO_PLIST"
  local declared_minimum="$MIN_SYSTEM_VERSION"
  if [[ -n "${VERIFIER_RUNTIME_MINIMUM_SYSTEM_VERSION:-}" ]]; then
    declared_minimum="$(python3 -c 'import sys; print(max(sys.argv[1:], key=lambda v: tuple(map(int,v.split(".")))))' "$MIN_SYSTEM_VERSION" "$VERIFIER_RUNTIME_MINIMUM_SYSTEM_VERSION")"
  fi
  /usr/libexec/PlistBuddy -c "Add :LSMinimumSystemVersion string $declared_minimum" "$INFO_PLIST"
  /usr/libexec/PlistBuddy -c "Add :NSPrincipalClass string NSApplication" "$INFO_PLIST"
  if [[ "$APP_PROFILE" == "staging-verification" ]]; then
    /usr/libexec/PlistBuddy -c "Add :PlanLoopStagingVerificationProfileID string $STAGING_VERIFICATION_PROFILE_ID" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :PlanLoopStagingVerificationCloudURL string $STAGING_VERIFICATION_CLOUD_URL" "$INFO_PLIST"
  else
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleTypeRole string Editor" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string com.planloop.desktop.oauth" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string com.planloop.desktop" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:1 dict" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:1:CFBundleTypeRole string Editor" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:1:CFBundleURLName string com.planloop.desktop.genesis" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:1:CFBundleURLSchemes array" "$INFO_PLIST"
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:1:CFBundleURLSchemes:0 string planloop" "$INFO_PLIST"
  fi
}

sign_local_bundle() {
  if [[ -n "${PLANLOOP_VERIFIER_PRESEALED_CONTENTS:-}" ]]; then
    python3 "$ROOT_DIR/script/stage_verifier_runtime.py" --contents "$APP_BUNDLE/Contents" --verify-only >/dev/null
  fi
  codesign --force --sign - --timestamp=none "$APP_RESOURCES/node" >/dev/null
  codesign --force --sign - --timestamp=none "$APP_RESOURCES/cloudflared" >/dev/null
  codesign --force --sign - --timestamp=none "$APP_RESOURCES/rg" >/dev/null
  for library in "$APP_LIB"/*.dylib; do
    [[ -f "$library" ]] || continue
    codesign --force --sign - --timestamp=none "$library" >/dev/null
  done
  local node_sha cloudflared_sha artifact_sha companion_artifact_sha codex_artifact_sha
  node_sha="$(sha256_file "$APP_RESOURCES/node")"
  cloudflared_sha="$(sha256_file "$APP_RESOURCES/cloudflared")"
  artifact_sha="$(sha256_file "$APP_RESOURCES/planloop-mcp/dist/index.js")"
  companion_artifact_sha="$(sha256_file "$APP_RESOURCES/codex-companion/$COMPANION_ENTRYPOINT")"
  codex_artifact_sha="$(sha256_file "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH")"
  local ripgrep_sha
  ripgrep_sha="$(sha256_file "$APP_RESOURCES/rg")"
  [[ "$codex_artifact_sha" == "$CODEX_RUNTIME_BINARY_SHA256" ]] || {
    echo "Codex executable changed before app signing." >&2
    exit 1
  }
  [[ "$(jq -er '.codex_runtime.artifact_sha256' "$APP_RESOURCES/runtime-manifest.json")" == "$codex_artifact_sha" ]] || {
    echo "Codex runtime manifest does not describe the staged executable bytes." >&2
    exit 1
  }
  jq \
    --arg node "$node_sha" \
    --arg cloudflared "$cloudflared_sha" \
    --arg ripgrep "$ripgrep_sha" \
    --arg artifact "$artifact_sha" \
    --arg companion_artifact "$companion_artifact_sha" \
    '.packaged_sha256 = {node: $node, cloudflared: $cloudflared, ripgrep: $ripgrep, planloop_mcp_artifact: $artifact, companion_artifact: $companion_artifact}' \
    "$APP_RESOURCES/runtime-manifest.json" > "$APP_RESOURCES/runtime-manifest.json.tmp"
  mv "$APP_RESOURCES/runtime-manifest.json.tmp" "$APP_RESOURCES/runtime-manifest.json"
  # Nested executables are signed before the app. Do not use --deep here:
  # re-signing upstream Codex would change its bytes and discard OpenAI's signature.
  codesign --force --sign - --timestamp=none "$APP_BUNDLE" >/dev/null
  codesign --verify --strict --verbose=2 "$APP_BUNDLE" >/dev/null 2>&1 || {
    echo "Packaged Desktop app signature verification failed." >&2
    exit 1
  }
  codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE" >/dev/null 2>&1 || {
    echo "Packaged Desktop nested signature verification failed." >&2
    exit 1
  }
  verify_codex_runtime_binary "$APP_RESOURCES/$CODEX_RUNTIME_RELATIVE_PATH"
  [[ "$CODEX_RUNTIME_BINARY_SHA256" == "$(jq -er '.codex_runtime.artifact_sha256' "$APP_RESOURCES/runtime-manifest.json")" ]] || {
    echo "Final Codex executable bytes differ from the runtime manifest after app signing." >&2
    exit 1
  }
  if [[ -n "${PLANLOOP_VERIFIER_PRESEALED_CONTENTS:-}" ]]; then
    python3 "$ROOT_DIR/script/stage_verifier_runtime.py" --contents "$APP_BUNDLE/Contents" --verify-only >/dev/null
  fi
}

build_bundle() {
  rm -rf "$APP_BUNDLE"
  mkdir -p "$APP_MACOS"
  build_desktop_binary
  stage_runtime
  write_info_plist
  sign_local_bundle
  if [[ -n "$SWIFTPM_HANDOFF_RECEIPT" ]]; then
    # The unsigned executable bytes were matched to the SwiftPM handoff when
    # write_desktop_build_identity_manifest staged the receipt. Ad-hoc signing
    # changes the Mach-O signature blob, so revalidate receipt/source identity
    # here without comparing the now-signed executable to the unsigned digest.
    verify_swiftpm_build_handoff >/dev/null
  fi
}

open_app() {
  /usr/bin/open -n "$APP_BUNDLE"
}

if [[ "${PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY:-false}" == "true" ]]; then
  return 0 2>/dev/null || exit 0
fi

case "$MODE" in
  run)
    FORBIDDEN_STATUS_BEFORE="$(capture_forbidden_status)"
    build_bundle
    cleanup_content_addressed_snapshot_dependencies
    assert_forbidden_scope_unchanged
    open_app
    ;;
  package|--package)
    FORBIDDEN_STATUS_BEFORE="$(capture_forbidden_status)"
    build_bundle
    cleanup_content_addressed_snapshot_dependencies
    assert_forbidden_scope_unchanged
    echo "PlanLoop Desktop bundle created and imported subtree unchanged."
    ;;
  staging-package|--staging-package)
    FORBIDDEN_STATUS_BEFORE="$(capture_forbidden_status)"
    build_bundle
    cleanup_content_addressed_snapshot_dependencies
    assert_forbidden_scope_unchanged
    echo "PlanLoop Desktop Staging Verification bundle created without OAuth URL registrations."
    ;;
  --debug|debug)
    build_bundle
    lldb -- "$APP_BINARY"
    ;;
  --logs|logs)
    build_bundle
    open_app
    /usr/bin/log stream --info --style compact --predicate "process == \"$APP_NAME\""
    ;;
  --telemetry|telemetry)
    build_bundle
    open_app
    /usr/bin/log stream --info --style compact --predicate "subsystem == \"$BUNDLE_ID\""
    ;;
  --verify|verify)
    FORBIDDEN_STATUS_BEFORE="$(capture_forbidden_status)"
    build_bundle
    cleanup_content_addressed_snapshot_dependencies
    assert_forbidden_scope_unchanged
    open_app
    sleep 2
    pgrep -x "$APP_NAME" >/dev/null
    echo "PlanLoop Desktop launched successfully."
    ;;
  *)
    echo "usage: $0 [run|package|--debug|--logs|--telemetry|--verify]" >&2
    exit 2
    ;;
esac
