#!/usr/bin/env python3
"""Validate and materialize one exact preverified Desktop runtime closure.

This is a packaging seam for a previously completed canonical runtime stage,
not a test bypass. The ordinary packaging path remains mandatory when the
presealed Contents path is unset.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile


IDENTITY_FIELDS = (
    "planloop_mcp.source_head_context",
    "planloop_mcp.source_commit",
    "planloop_mcp.source_tree",
    "planloop_mcp.source_snapshot_digest",
    "planloop_mcp.package_lock_sha256",
    "planloop_mcp.artifact_sha256",
    "planloop_mcp.runtime_module_graph_digest",
    "review_skills.source_commit",
    "review_skills.source_tree",
    "review_skills.package_lock_sha256",
    "review_skills.artifact_sha256",
    "review_skills.runtime_data_sha256",
    "shared_contracts.source_commit",
    "shared_contracts.source_tree",
    "shared_contracts.package_lock_sha256",
    "companion.source_head_context",
    "companion.source_commit",
    "companion.source_tree",
    "companion.source_snapshot_digest",
    "companion.package_lock_sha256",
    "companion.artifact_sha256",
)
TOOL_NAMES = (
    "list_dir", "list_repositories", "planloop_context_get", "planloop_engineering_work_status_get",
    "planloop_genesis_admission_intent_prepare", "planloop_goal_state_get",
    "planloop_implementation_gap_get", "planloop_project_state_get", "planloop_review_packet_get",
    "planloop_run_get", "planloop_runs_list", "planloop_source_change_summary_get", "read_file",
    "read_files", "repo_git_snapshot_get", "resolve_repository", "review_skills_list",
    "review_skills_resolve", "review_skills_validate", "search_text",
)


class ReuseRejected(ValueError):
    pass


def sha256_file(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def value_at(document: dict, dotted: str):
    value = document
    for component in dotted.split("."):
        if not isinstance(value, dict) or component not in value:
            raise ReuseRejected(f"missing exact reuse identity: {dotted}")
        value = value[component]
    if value is None or value == "":
        raise ReuseRejected(f"empty exact reuse identity: {dotted}")
    return value


def verify_manifest_identity(actual: dict, expected: dict) -> None:
    if actual.get("manifest_version") != 1 or expected.get("manifest_version") != 1:
        raise ReuseRejected("runtime manifest version is unsupported")
    for dotted in IDENTITY_FIELDS:
        actual_value = value_at(actual, dotted)
        expected_value = value_at(expected, dotted)
        if actual_value != expected_value:
            raise ReuseRejected(f"runtime identity mismatch: {dotted}")


def canonical_temp_contents(path_value: str) -> Path:
    supplied = Path(path_value).absolute()
    try:
        resolved = supplied.resolve(strict=True)
    except OSError as error:
        raise ReuseRejected("presealed Contents path does not exist") from error
    if supplied != resolved or not resolved.is_dir():
        raise ReuseRejected("presealed Contents path is not a canonical directory")
    if not resolved.is_relative_to(Path("/private/tmp")):
        raise ReuseRejected("presealed Contents path must remain under /private/tmp")
    return resolved


def assert_internal_symlinks(root: Path) -> None:
    resolved_root = root.resolve(strict=True)
    for path in root.rglob("*"):
        if not path.is_symlink():
            continue
        target = Path(os.readlink(path))
        if target.is_absolute():
            raise ReuseRejected(f"absolute runtime symlink rejected: {path.relative_to(root)}")
        try:
            resolved_target = path.resolve(strict=True)
        except OSError as error:
            raise ReuseRejected(f"broken runtime symlink: {path.relative_to(root)}") from error
        if not resolved_target.is_relative_to(resolved_root):
            raise ReuseRejected(f"runtime symlink escapes closure: {path.relative_to(root)}")


def runtime_data_digest(root: Path) -> str:
    files = []
    for directory in ("compatibility", "skills", "profiles", "schemas"):
        base = root / directory
        if not base.is_dir() or base.is_symlink():
            raise ReuseRejected(f"Review Skills runtime data is incomplete: {directory}")
        files.extend(path for path in base.rglob("*") if path.is_file() and not path.is_symlink())
    rows = []
    for path in sorted(files, key=lambda item: item.relative_to(root).as_posix()):
        relative = path.relative_to(root).as_posix()
        rows.append(f"{sha256_file(path)}  {relative}\n")
    return hashlib.sha256("".join(rows).encode()).hexdigest()


def tree_digest(root: Path) -> str:
    rows = []
    for path in sorted(root.rglob("*"), key=lambda item: item.relative_to(root).as_posix()):
        relative = path.relative_to(root).as_posix()
        if path.is_symlink():
            rows.append(f"link\0{relative}\0{os.readlink(path)}\n")
        elif path.is_file():
            rows.append(f"file\0{relative}\0{sha256_file(path)}\n")
        elif path.is_dir():
            rows.append(f"dir\0{relative}\n")
    return hashlib.sha256("".join(rows).encode()).hexdigest()


def canonical(value):
    if isinstance(value, list):
        return [canonical(item) for item in value]
    if isinstance(value, dict):
        return {key: canonical(value[key]) for key in sorted(value)}
    return value


def canonical_json(value) -> bytes:
    return json.dumps(canonical(value), ensure_ascii=False, separators=(",", ":")).encode()


def verify_tool_surface(path: Path, expected_manifest: dict, mcp_package: Path,
                        mcp_lock: Path, mcp_artifact: Path) -> None:
    require_file(path)
    try:
        descriptor = json.loads(path.read_text())
        package = json.loads(mcp_package.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ReuseRejected("MCP tool surface descriptor is missing or malformed") from error

    expected_artifact = value_at(expected_manifest, "planloop_mcp.artifact_sha256")
    expected_lock = value_at(expected_manifest, "planloop_mcp.package_lock_sha256")
    expected_head = value_at(expected_manifest, "planloop_mcp.source_head_context")
    expected_commit = value_at(expected_manifest, "planloop_mcp.source_commit")
    expected_tree = value_at(expected_manifest, "planloop_mcp.source_tree")
    expected_snapshot = value_at(expected_manifest, "planloop_mcp.source_snapshot_digest")
    if sha256_file(mcp_artifact) != expected_artifact or sha256_file(mcp_lock) != expected_lock:
        raise ReuseRejected("MCP tool surface inputs do not match the pinned artifact identities")
    source_identity = hashlib.sha256(
        canonical_json(package) + b"\n" + mcp_lock.read_bytes() + b"\n" + mcp_artifact.read_bytes()
    ).hexdigest()
    runtime_identity = f"{package.get('name', 'readonly-filesystem-mcp')}@0.1.0:{expected_artifact}"
    surface_digest = hashlib.sha256(canonical_json(descriptor.get("tools"))).hexdigest()
    tool_names = [tool.get("name") for tool in descriptor.get("tools", []) if isinstance(tool, dict)]
    per_tool = [
        {"name": tool["name"], "digest": hashlib.sha256(canonical_json(tool)).hexdigest()}
        for tool in descriptor.get("tools", [])
        if isinstance(tool, dict) and isinstance(tool.get("name"), str)
    ]
    release_key = hashlib.sha256(
        f"0.1.0|{runtime_identity}|{source_identity}|planloop-mcp-tool-surface-v1|{surface_digest}".encode()
    ).hexdigest()
    fixed = {
        "schema_version": 1,
        "algorithm": "PLANLOOP_MCP_TOOL_SURFACE_V1",
        "canonicalization": "planloop-mcp-tool-surface-v1",
        "app_version": "0.1.0",
        "server_name": package.get("name", "readonly-filesystem-mcp"),
        "server_version": package.get("version", "0.1.0"),
        "minimum_supported_runtime": package.get("version", "0.1.0"),
        "maximum_tested_runtime": package.get("version", "0.1.0"),
        "source_identity": source_identity,
        "source_head_context": expected_head,
        "source_commit": expected_commit,
        "source_tree": expected_tree,
        "source_snapshot_digest": expected_snapshot,
        "built_artifact_sha256": expected_artifact,
        "package_lock_sha256": expected_lock,
        "runtime_identity": runtime_identity,
        "release_key": release_key,
        "protocol_parity": {"legacy_modern_exact": True},
        "tool_count": len(TOOL_NAMES),
        "tool_names": list(TOOL_NAMES),
        "per_tool_digests": per_tool,
        "tool_surface_digest": surface_digest,
    }
    if len(tool_names) != len(TOOL_NAMES) or tuple(tool_names) != TOOL_NAMES:
        raise ReuseRejected("MCP tool surface does not declare the frozen tool set")
    for key, expected_value in fixed.items():
        if descriptor.get(key) != expected_value:
            raise ReuseRejected(f"MCP tool surface identity mismatch: {key}")


def require_file(path: Path) -> None:
    if path.is_symlink() or not path.is_file() or path.resolve() != path:
        raise ReuseRejected(f"required runtime file is missing or non-regular: {path}")


def require_hash(path: Path, expected: str, label: str) -> None:
    require_file(path)
    if sha256_file(path) != expected:
        raise ReuseRejected(f"runtime artifact hash mismatch: {label}")


def matches_staged_node_transform(staged: Path, verified_input: Path, expected_sha: str) -> bool:
    """Recreate the packager's rpath edit and ad-hoc signature without launch."""
    if sha256_file(staged) == expected_sha:
        return True
    with tempfile.TemporaryDirectory(prefix="planloop-runtime-signature-check.", dir="/private/tmp") as temp:
        recreated = Path(temp) / staged.name
        shutil.copy2(verified_input, recreated)
        subprocess.run(
            ["/usr/bin/install_name_tool", "-add_rpath", "@loader_path/../lib", str(recreated)],
            capture_output=True,
            text=True,
            check=False,
        )
        result = subprocess.run(
            ["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", str(recreated)],
            capture_output=True,
            text=True,
            check=False,
        )
        return result.returncode == 0 and sha256_file(recreated) == sha256_file(staged)


def verify_source_git_identity(source_root: Path, expected: dict, snapshot_digest: str,
                               companion_snapshot_digest: str) -> None:
    if not source_root.is_dir() or source_root.is_symlink():
        raise ReuseRejected("exact MCP source snapshot is unavailable")

    def git(*args: str) -> str:
        return subprocess.check_output(["git", "-C", str(source_root), *args], text=True).strip()

    head = git("rev-parse", "HEAD")
    if head != value_at(expected, "planloop_mcp.source_head_context"):
        raise ReuseRejected("MCP source head context mismatch")
    if head != value_at(expected, "companion.source_head_context"):
        raise ReuseRejected("Companion source head context mismatch")
    path_map = (
        ("components/planloop-mcp", "planloop_mcp"),
        ("packages/planloop-review-skills", "review_skills"),
        ("packages/shared-contracts", "shared_contracts"),
        ("runtimes/codex-companion", "companion"),
    )
    for source_path, group in path_map:
        commit = git("log", "-1", "--format=%H", "--", source_path)
        tree = git("rev-parse", f"HEAD:{source_path}")
        if commit != value_at(expected, f"{group}.source_commit"):
            raise ReuseRejected(f"source commit mismatch: {group}")
        if tree != value_at(expected, f"{group}.source_tree"):
            raise ReuseRejected(f"source tree mismatch: {group}")
    if snapshot_digest != value_at(expected, "planloop_mcp.source_snapshot_digest"):
        raise ReuseRejected("MCP source snapshot digest mismatch")
    if companion_snapshot_digest != value_at(expected, "companion.source_snapshot_digest"):
        raise ReuseRejected("Companion source snapshot digest mismatch")


def verify_and_copy(args: argparse.Namespace) -> dict:
    contents = canonical_temp_contents(args.presealed_contents)
    runtime = contents / "Resources" / "Runtime"
    libraries = contents / "Resources" / "lib"
    if not runtime.is_dir() or runtime.is_symlink() or not libraries.is_dir() or libraries.is_symlink():
        raise ReuseRejected("presealed Runtime or lib closure is incomplete")
    assert_internal_symlinks(runtime)
    assert_internal_symlinks(libraries)
    runtime_digest = tree_digest(runtime)
    library_digest = tree_digest(libraries)

    manifest_path = runtime / "runtime-manifest.json"
    require_file(manifest_path)
    try:
        actual = json.loads(manifest_path.read_text())
        expected = json.loads(Path(args.expected_manifest).read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ReuseRejected("runtime reuse manifest is missing or malformed") from error
    verify_manifest_identity(actual, expected)
    verify_source_git_identity(
        Path(args.source_root).resolve(strict=True),
        expected,
        args.snapshot_digest,
        args.companion_snapshot_digest,
    )

    if args.module_graph_digest != value_at(expected, "planloop_mcp.runtime_module_graph_digest"):
        raise ReuseRejected("MCP runtime module graph digest mismatch")

    required = (
        "node", "cloudflared", "rg", "mcp-tool-surface.json",
        "planloop-mcp/package.json", "planloop-mcp/package-lock.json",
        "planloop-mcp/dist/index.js", "planloop-mcp/node_modules/@planloop/review-skills/package.json",
        "planloop-mcp/node_modules/@planloop/review-skills/package-lock.json",
        "planloop-mcp/node_modules/@planloop/review-skills/dist/index.js",
        "planloop-mcp/node_modules/@planloop/shared-contracts/package.json",
        "planloop-mcp/node_modules/@planloop/shared-contracts/dist/index.js",
        "codex-companion/package.json", "codex-companion/package-lock.json",
        "codex-companion/dist/src/companionProcess.js",
        "codex-companion/node_modules/@planloop/shared-contracts/package.json",
        "codex-companion/node_modules/@planloop/shared-contracts/dist/index.js",
    )
    for relative in required:
        require_file(runtime / relative)

    if value_at(actual, "planloop_mcp.runtime_closure_paths") != [
        "components/planloop-mcp", "packages/planloop-review-skills", "packages/shared-contracts"
    ]:
        raise ReuseRejected("MCP runtime closure paths are not exact")
    if value_at(actual, "companion.closure_paths") != ["runtimes/codex-companion"]:
        raise ReuseRejected("Companion runtime closure paths are not exact")

    mcp_source = Path(args.source_root) / "components/planloop-mcp"
    review_source = Path(args.source_root) / "packages/planloop-review-skills"
    shared_source = Path(args.source_root) / "packages/shared-contracts"
    companion_source = Path(args.source_root) / "runtimes/codex-companion"
    mcp_runtime = runtime / "planloop-mcp"
    review_runtime = mcp_runtime / "node_modules/@planloop/review-skills"
    shared_runtime = mcp_runtime / "node_modules/@planloop/shared-contracts"
    companion_runtime = runtime / "codex-companion"
    companion_shared = companion_runtime / "node_modules/@planloop/shared-contracts"

    require_hash(mcp_runtime / "package-lock.json", value_at(expected, "planloop_mcp.package_lock_sha256"), "PlanLoopMCP package lock")
    require_hash(mcp_runtime / "package-lock.json", sha256_file(mcp_source / "package-lock.json"), "current PlanLoopMCP source lock")
    require_hash(mcp_runtime / "dist/index.js", value_at(expected, "planloop_mcp.artifact_sha256"), "PlanLoopMCP entrypoint")
    require_hash(review_runtime / "package-lock.json", value_at(expected, "review_skills.package_lock_sha256"), "Review Skills package lock")
    require_hash(review_runtime / "package-lock.json", sha256_file(review_source / "package-lock.json"), "current Review Skills source lock")
    require_hash(review_runtime / "dist/index.js", value_at(expected, "review_skills.artifact_sha256"), "Review Skills entrypoint")
    if runtime_data_digest(review_runtime) != value_at(expected, "review_skills.runtime_data_sha256"):
        raise ReuseRejected("Review Skills runtime data digest mismatch")
    require_hash(companion_runtime / "package-lock.json", value_at(expected, "companion.package_lock_sha256"), "Companion package lock")
    require_hash(companion_runtime / "package-lock.json", sha256_file(companion_source / "package-lock.json"), "current Companion source lock")
    require_hash(runtime / value_at(actual, "companion.entrypoint"), value_at(expected, "companion.artifact_sha256"), "Companion entrypoint")

    require_hash(shared_source / "package-lock.json", value_at(expected, "shared_contracts.package_lock_sha256"), "current Shared Contracts source lock")
    for packaged_shared in (shared_runtime, companion_shared):
        require_file(packaged_shared / "package.json")
        require_file(packaged_shared / "dist/index.js")
        if sha256_file(packaged_shared / "package.json") != sha256_file(shared_source / "package.json"):
            raise ReuseRejected("Shared Contracts package metadata mismatch")
    if sha256_file(review_runtime / "package.json") != sha256_file(review_source / "package.json"):
        raise ReuseRejected("Review Skills package metadata mismatch")
    if sha256_file(companion_runtime / "package.json") != sha256_file(companion_source / "package.json"):
        raise ReuseRejected("Companion package metadata mismatch")

    verify_tool_surface(
        runtime / "mcp-tool-surface.json",
        expected,
        mcp_runtime / "package.json",
        mcp_runtime / "package-lock.json",
        mcp_runtime / "dist/index.js",
    )

    inputs = {
        "node": (Path(args.node_bin), runtime / "node"),
        "cloudflared": (Path(args.cloudflared_bin), runtime / "cloudflared"),
        "ripgrep": (Path(args.ripgrep_bin), runtime / "rg"),
    }
    for group, (current, staged) in inputs.items():
        require_file(current)
        source_hash = value_at(expected, f"{group}.sha256")
        require_hash(current, source_hash, f"verified current {group}")
        if group == "node":
            if not matches_staged_node_transform(staged, current, source_hash):
                raise ReuseRejected("staged Node bytes do not match the verified runtime transformation")
        else:
            require_hash(staged, source_hash, f"staged {group}")
        if not (staged.stat().st_mode & stat.S_IXUSR):
            raise ReuseRejected(f"staged {group} is not executable")

    codex_source = Path(args.codex_bin)
    codex_relative = value_at(actual, "codex_runtime.relative_path")
    codex_staged = runtime / codex_relative
    codex_sha = value_at(actual, "codex_runtime.artifact_sha256")
    if value_at(actual, "codex_runtime.version") != args.codex_version:
        raise ReuseRejected("Codex runtime version mismatch")
    if value_at(actual, "codex_runtime.source_release_url") != args.codex_source:
        raise ReuseRejected("Codex runtime release source mismatch")
    if codex_relative != args.codex_relative_path:
        raise ReuseRejected("Codex runtime relative path mismatch")
    require_hash(codex_source, codex_sha, "verified current Codex runtime")
    require_hash(codex_staged, codex_sha, "staged Codex runtime")

    private_dependencies = value_at(actual, "node.private_dependencies")
    if private_dependencies:
        raise ReuseRejected("preverified runtime reuse requires the pinned empty Node private-dependency set")
    expected_library_names = set()
    for dependency in private_dependencies:
        name = dependency.get("resolved_basename")
        digest = dependency.get("sha256")
        if not name or not digest:
            raise ReuseRejected("Node private dependency identity is incomplete")
        expected_library_names.add(name)
        require_hash(libraries / name, digest, f"private Node dependency {name}")
        marker = libraries / f".source-sha256.{name}"
        require_file(marker)
        if marker.read_text().strip() != digest:
            raise ReuseRejected(f"private Node dependency source marker mismatch: {name}")
    actual_library_names = {path.name for path in libraries.glob("*.dylib") if path.is_file()}
    if actual_library_names != expected_library_names:
        raise ReuseRejected("private Node library closure is incomplete or unexpected")

    runtime_destination = Path(args.runtime_destination)
    library_destination = Path(args.lib_destination)
    if runtime_destination.exists() or library_destination.exists():
        raise ReuseRejected("runtime destinations must be empty before materialization")
    runtime_destination.parent.mkdir(parents=True, exist_ok=True)
    library_destination.parent.mkdir(parents=True, exist_ok=True)
    temporary_runtime = runtime_destination.parent / f".Runtime.preverified.{os.getpid()}"
    temporary_lib = library_destination.parent / f".lib.preverified.{os.getpid()}"
    try:
        shutil.copytree(runtime, temporary_runtime, symlinks=True, copy_function=shutil.copy2)
        shutil.copytree(libraries, temporary_lib, symlinks=True, copy_function=shutil.copy2)
        if tree_digest(temporary_runtime) != runtime_digest or tree_digest(temporary_lib) != library_digest:
            raise ReuseRejected("runtime closure changed during materialization")
        os.replace(temporary_runtime, runtime_destination)
        os.replace(temporary_lib, library_destination)
    except Exception:
        shutil.rmtree(temporary_runtime, ignore_errors=True)
        shutil.rmtree(temporary_lib, ignore_errors=True)
        shutil.rmtree(runtime_destination, ignore_errors=True)
        shutil.rmtree(library_destination, ignore_errors=True)
        raise

    return {
        "applicability": "REUSABLE",
        "runtime_tree_sha256": runtime_digest,
        "runtime_file_count": sum(1 for path in runtime.rglob("*") if path.is_file()),
        "lib_tree_sha256": library_digest,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--presealed-contents", required=True)
    parser.add_argument("--expected-manifest", required=True)
    parser.add_argument("--source-root", required=True)
    parser.add_argument("--snapshot-digest", required=True)
    parser.add_argument("--companion-snapshot-digest", required=True)
    parser.add_argument("--module-graph-digest", required=True)
    parser.add_argument("--node-bin", required=True)
    parser.add_argument("--cloudflared-bin", required=True)
    parser.add_argument("--ripgrep-bin", required=True)
    parser.add_argument("--codex-bin", required=True)
    parser.add_argument("--codex-version", required=True)
    parser.add_argument("--codex-source", required=True)
    parser.add_argument("--codex-relative-path", required=True)
    parser.add_argument("--runtime-destination", required=True)
    parser.add_argument("--lib-destination", required=True)
    args = parser.parse_args()
    try:
        result = verify_and_copy(args)
    except (OSError, subprocess.CalledProcessError, ReuseRejected, json.JSONDecodeError) as error:
        print(f"Preverified runtime reuse rejected: {error}", file=os.sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
