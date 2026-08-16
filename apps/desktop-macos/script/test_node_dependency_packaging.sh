#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d /private/tmp/planloop-node-dependency-test.XXXXXX)"
trap 'rm -rf "$TEMP_ROOT"' EXIT
chmod 700 "$TEMP_ROOT"

cat > "$TEMP_ROOT/dependency.c" <<'SOURCE'
int planloop_private_dependency_fixture(void) { return 1; }
SOURCE

cc -dynamiclib \
  -install_name /opt/homebrew/opt/planloop-test/lib/libplanloop-test.1.dylib \
  -o "$TEMP_ROOT/libplanloop-test.1.2.3.dylib" \
  "$TEMP_ROOT/dependency.c"
ln -s libplanloop-test.1.2.3.dylib "$TEMP_ROOT/libplanloop-test.1.dylib"

ARCH="$(lipo -archs "$TEMP_ROOT/libplanloop-test.1.2.3.dylib")"
SHA="$(shasum -a 256 "$TEMP_ROOT/libplanloop-test.1.2.3.dylib" | awk '{print $1}')"
MANIFEST="$TEMP_ROOT/runtime-manifest.json"
jq -n \
  --arg arch "$ARCH" \
  --arg sha "$SHA" \
  '{node:{private_dependencies:[{
    install_name:"/opt/homebrew/opt/planloop-test/lib/libplanloop-test.1.dylib",
    resolved_basename:"libplanloop-test.1.2.3.dylib",
    architecture:$arch,
    sha256:$sha
  }]}}' > "$MANIFEST"

PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true source "$ROOT_DIR/script/build_and_run.sh"
MCP_MANIFEST="$MANIFEST"
NODE_DEPENDENCY_ROOTS_RAW="$TEMP_ROOT"
prepare_node_dependency_roots

DEPENDENCY="/opt/homebrew/opt/planloop-test/lib/libplanloop-test.1.dylib"
RESOLVED="$(resolve_node_dependency "$DEPENDENCY")"
[[ "$RESOLVED" == "$TEMP_ROOT/libplanloop-test.1.2.3.dylib" ]]

jq '.node.private_dependencies[0].sha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"' "$MANIFEST" > "$MANIFEST.tampered"
mv "$MANIFEST.tampered" "$MANIFEST"
if resolve_node_dependency "$DEPENDENCY" >/dev/null 2>&1; then
  echo "Tampered dependency digest must fail closed." >&2
  exit 1
fi
jq --arg sha "$SHA" '.node.private_dependencies[0].sha256 = $sha | .node.private_dependencies[0].resolved_basename = "wrong.dylib"' "$MANIFEST" > "$MANIFEST.tampered"
mv "$MANIFEST.tampered" "$MANIFEST"
if resolve_node_dependency "$DEPENDENCY" >/dev/null 2>&1; then
  echo "Wrong dependency basename must fail closed." >&2
  exit 1
fi
jq --arg sha "$SHA" '.node.private_dependencies[0].sha256 = $sha | .node.private_dependencies[0].resolved_basename = "libplanloop-test.1.2.3.dylib"' "$MANIFEST" > "$MANIFEST.tampered"
mv "$MANIFEST.tampered" "$MANIFEST"

if resolve_node_dependency "/opt/homebrew/opt/planloop-test/lib/missing.dylib" >/dev/null 2>&1; then
  echo "Missing private dependency must fail closed." >&2
  exit 1
fi

SECOND_ROOT="$(mktemp -d /private/tmp/planloop-node-dependency-ambiguous.XXXXXX)"
chmod 700 "$SECOND_ROOT"
cp "$TEMP_ROOT/libplanloop-test.1.2.3.dylib" "$SECOND_ROOT/libplanloop-test.1.2.3.dylib"
ln -s libplanloop-test.1.2.3.dylib "$SECOND_ROOT/libplanloop-test.1.dylib"
NODE_DEPENDENCY_ROOTS_RAW="$TEMP_ROOT:$SECOND_ROOT"
prepare_node_dependency_roots
if resolve_node_dependency "$DEPENDENCY" >/dev/null 2>&1; then
  echo "Ambiguous private dependency must fail closed." >&2
  exit 1
fi
rm -rf "$SECOND_ROOT"

HARDLINK_ROOT="$(mktemp -d /private/tmp/planloop-node-dependency-hardlink.XXXXXX)"
chmod 700 "$HARDLINK_ROOT"
ln "$TEMP_ROOT/libplanloop-test.1.2.3.dylib" "$HARDLINK_ROOT/libplanloop-test.1.2.3.dylib"
ln -s libplanloop-test.1.2.3.dylib "$HARDLINK_ROOT/libplanloop-test.1.dylib"
NODE_DEPENDENCY_ROOTS_RAW="$HARDLINK_ROOT"
prepare_node_dependency_roots
if resolve_node_dependency "$DEPENDENCY" >/dev/null 2>&1; then
  echo "Hardlinked private dependency must fail closed." >&2
  exit 1
fi
rm -rf "$HARDLINK_ROOT"

chmod 755 "$TEMP_ROOT"
NODE_DEPENDENCY_ROOTS_RAW="$TEMP_ROOT"
if (prepare_node_dependency_roots >/dev/null 2>&1); then
  echo "Non-private dependency root mode must fail closed." >&2
  exit 1
fi

echo "Private Node dependency resolver tests passed."
