#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PLANLOOP_BUILD_AND_RUN_SOURCE_ONLY=true
source "$ROOT_DIR/script/build_and_run.sh"

verification_output=$'valid on disk\nsatisfies its Designated Requirement'
signature_details=$'Identifier=codex\nAuthority=Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)\nTeamIdentifier=2DC432GLL2'
designated_requirement='designated => identifier codex and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "2DC432GLL2"'

codex_runtime_signature_identity_matches "$verification_output" "$signature_details" "$designated_requirement" || {
  echo "Signature identity predicate rejected a strict-valid OpenAI designated requirement with unavailable display Authority." >&2
  exit 1
}

expect_rejected() {
  local label="$1" verification="$2" details="$3" requirement="$4"
  if codex_runtime_signature_identity_matches "$verification" "$details" "$requirement"; then
    echo "Signature identity predicate accepted invalid $label." >&2
    exit 1
  fi
}

expect_rejected "Authority unavailable" "$verification_output" "${signature_details/Authority=Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)/Authority=(unavailable)}" "$designated_requirement"
expect_rejected "TeamIdentifier" "$verification_output" "${signature_details/TeamIdentifier=2DC432GLL2/TeamIdentifier=EVILTEAMID}" "$designated_requirement"
expect_rejected "Apple anchor" "$verification_output" "$signature_details" "${designated_requirement/anchor apple generic/anchor self-signed}"
bad_developer_id_requirement='designated => identifier codex and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.7] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "2DC432GLL2"'
expect_rejected "Developer ID certificate OID" "$verification_output" "$signature_details" "$bad_developer_id_requirement"
expect_rejected "designated requirement result" "valid on disk" "$signature_details" "$designated_requirement"

echo "Codex runtime signature identity predicate: PASS"
echo "Expected OpenAI Developer ID Authority, Team ID, strict verification, and Apple-anchored designated requirement: PASS"
