#!/usr/bin/env python3
"""Create and verify a content-bound handoff for a direct SwiftPM build.

The producer script invokes SwiftPM directly from zsh, then this module records
the exact build result. The official Bash packager may consume that result only
while both Swift package source snapshots, the toolchain, and the binary still
match.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid


SCHEMA_VERSION = 1
PRODUCT_NAME = "PlanLoopDesktop"
DONOR_RELATIVE_PATH = "../../../CodexUsageStatus"
DONOR_PRODUCT = "CodexUsageStatusCore"
DONOR_SYMBOL_MARKERS = (
    "FloatingHUDPanelController",
    "CodexUsageProjectionProvider",
)
GENERATED_DIRECTORY_NAMES = {
    ".build",
    ".git",
    ".pnpm-store",
    ".swiftpm",
    "DerivedData",
    "__pycache__",
    "dist",
    "node_modules",
}


class HandoffRejected(RuntimeError):
    pass


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run_bytes(argv: list[str], cwd: Path | None = None) -> bytes:
    completed = subprocess.run(
        argv,
        cwd=str(cwd) if cwd else None,
        check=False,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if completed.returncode != 0:
        detail = completed.stderr.decode("utf-8", "replace").strip()
        raise HandoffRejected(
            f"command failed ({completed.returncode}): {argv[0]}"
            + (f": {detail[-500:]}" if detail else "")
        )
    return completed.stdout


def git_bytes(repo: Path, *args: str) -> bytes:
    return run_bytes(["/usr/bin/git", "-C", str(repo), *args])


def git_text(repo: Path, *args: str) -> str:
    return git_bytes(repo, *args).decode("utf-8", "strict").strip()


def package_content_snapshot(package_root: Path) -> dict:
    if not package_root.is_dir():
        raise HandoffRejected(f"Swift package directory is missing: {package_root}")
    manifest = package_root / "Package.swift"
    if not manifest.is_file():
        raise HandoffRejected(f"Swift package manifest is missing: {manifest}")

    entries: list[dict[str, object]] = []
    for current, directory_names, file_names in os.walk(package_root, followlinks=False):
        current_path = Path(current)
        directory_names[:] = sorted(
            name
            for name in directory_names
            if name not in GENERATED_DIRECTORY_NAMES
        )
        for name in sorted(file_names):
            if name == ".DS_Store":
                continue
            path = current_path / name
            relative = path.relative_to(package_root).as_posix()
            if path.is_symlink():
                payload = os.readlink(path).encode("utf-8", "surrogateescape")
                entry = {"path": relative, "kind": "symlink", "sha256": sha256_bytes(payload)}
            elif path.is_file():
                entry = {
                    "path": relative,
                    "kind": "file",
                    "mode": stat.S_IMODE(path.stat().st_mode),
                    "size": path.stat().st_size,
                    "sha256": sha256_file(path),
                }
            else:
                continue
            entries.append(entry)

    resolved = package_root / "Package.resolved"
    resolved_sha = sha256_file(resolved) if resolved.is_file() else None
    manifest_sha = sha256_file(manifest)
    canonical = json.dumps(entries, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return {
        "package_root": str(package_root.resolve()),
        "package_manifest_sha256": manifest_sha,
        "package_resolved_sha256": resolved_sha,
        "content_sha256": sha256_bytes(canonical),
        "file_count": len(entries),
    }


def repository_snapshot(repo_root: Path, package_root: Path) -> dict:
    repo_root = repo_root.resolve(strict=True)
    package_root = package_root.resolve(strict=True)
    try:
        package_root.relative_to(repo_root)
    except ValueError as error:
        raise HandoffRejected("Swift package root must be inside its Git repository") from error

    status = git_bytes(repo_root, "status", "--porcelain=v1", "--untracked-files=all", "-z")
    staged_diff = git_bytes(repo_root, "diff", "--cached", "--binary", "HEAD")
    worktree_diff = git_bytes(repo_root, "diff", "--binary")
    full_diff = git_bytes(repo_root, "diff", "--binary", "HEAD")
    status_entries = [entry for entry in status.split(b"\0") if entry]
    return {
        "repo_root": str(repo_root),
        "branch": git_text(repo_root, "branch", "--show-current"),
        "commit": git_text(repo_root, "rev-parse", "--verify", "HEAD^{commit}"),
        "tree": git_text(repo_root, "rev-parse", "--verify", "HEAD^{tree}"),
        "status_sha256": sha256_bytes(status),
        "status_entry_count": len(status_entries),
        "staged_diff_sha256": sha256_bytes(staged_diff),
        "worktree_diff_sha256": sha256_bytes(worktree_diff),
        "head_to_worktree_diff_sha256": sha256_bytes(full_diff),
        "swift_package": package_content_snapshot(package_root),
    }


def capture_sources(planloop_repo: Path, donor_repo: Path, planloop_package: Path) -> dict:
    donor_package = (planloop_package / DONOR_RELATIVE_PATH).resolve(strict=True)
    if donor_package != donor_repo.resolve(strict=True):
        raise HandoffRejected("PlanLoop Package.swift donor path does not resolve to the supplied donor repository")
    manifest_text = (planloop_package / "Package.swift").read_text(encoding="utf-8")
    compact_manifest = "".join(manifest_text.split())
    path_declared = '.package(path:"../../../CodexUsageStatus")' in compact_manifest
    product_declared = '.product(name:"CodexUsageStatusCore",package:"codexusagestatus")' in compact_manifest
    if not path_declared or not product_declared:
        raise HandoffRejected("PlanLoop manifest no longer declares the verified local donor product")
    return {
        "planloop": repository_snapshot(planloop_repo, planloop_package),
        "codex_usage_status": repository_snapshot(donor_repo, donor_repo),
    }


def toolchain_snapshot(swift_path: Path) -> dict:
    swift_path = swift_path.resolve(strict=True)
    swiftc_path = Path("/usr/bin/swiftc").resolve(strict=True)
    developer_dir = run_bytes(["/usr/bin/xcode-select", "-p"]).decode().strip()
    swift_version = run_bytes(["/usr/bin/swift", "--version"]).decode("utf-8", "replace").strip()
    swiftc_version = run_bytes(["/usr/bin/swiftc", "--version"]).decode("utf-8", "replace").strip()
    return {
        "swift_path": "/usr/bin/swift",
        "swift_resolved_path": str(swift_path),
        "swift_sha256": sha256_file(swift_path),
        "swift_version": swift_version,
        "swiftc_path": "/usr/bin/swiftc",
        "swiftc_resolved_path": str(swiftc_path),
        "swiftc_sha256": sha256_file(swiftc_path),
        "swiftc_version": swiftc_version,
        "developer_directory": developer_dir,
    }


def inspect_binary(binary: Path) -> dict:
    binary = binary.resolve(strict=True)
    if not binary.is_file() or not os.access(binary, os.X_OK):
        raise HandoffRejected("SwiftPM output is not an executable file")
    architectures = sorted(
        run_bytes(["/usr/bin/lipo", "-archs", str(binary)]).decode("utf-8", "replace").split()
    )
    if architectures != ["arm64"]:
        raise HandoffRejected(f"SwiftPM output architecture is not arm64-only: {architectures}")
    contents = binary.read_bytes()
    validate_donor_linkage(contents)
    return {
        "path": str(binary),
        "sha256": sha256_bytes(contents),
        "size_bytes": len(contents),
        "architectures": architectures,
        "donor_linkage_markers": list(DONOR_SYMBOL_MARKERS),
    }


def validate_donor_linkage(contents: bytes) -> None:
    missing = [marker for marker in DONOR_SYMBOL_MARKERS if marker.encode() not in contents]
    if missing:
        raise HandoffRejected("SwiftPM output is missing donor linkage markers: " + ", ".join(missing))


def require_successful_build(build: dict) -> None:
    if build.get("exit_code") != 0:
        raise HandoffRejected("SwiftPM build did not succeed")
    if build.get("configuration") != "debug" or build.get("product") != PRODUCT_NAME:
        raise HandoffRejected("handoff build configuration or product does not match")


def require_same_sources(expected: dict, actual: dict) -> None:
    if expected != actual:
        raise HandoffRejected("PlanLoop or donor source identity changed after SwiftPM build")


def require_same_artifact(expected: dict, actual: dict) -> None:
    if expected != actual:
        raise HandoffRejected("SwiftPM executable differs from the verified producer artifact")


def write_json_atomic(destination: Path, value: dict) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(destination.name + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    temporary.chmod(0o600)
    temporary.replace(destination)
    destination.chmod(0o600)


def require_under(path: Path, root: Path, label: str) -> Path:
    path = path.resolve(strict=True)
    root = root.resolve(strict=True)
    try:
        path.relative_to(root)
    except ValueError as error:
        raise HandoffRejected(f"{label} escapes its approved directory") from error
    return path


def attest(args: argparse.Namespace) -> dict:
    before = json.loads(args.before.read_text(encoding="utf-8"))
    current_sources = capture_sources(args.planloop_repo, args.donor_repo, args.planloop_package)
    require_same_sources(before, current_sources)

    handoff_root = args.handoff_dir.resolve(strict=True)
    scratch = require_under(args.scratch_dir, handoff_root, "SwiftPM scratch path")
    if not str(handoff_root).startswith("/private/tmp/"):
        raise HandoffRejected("handoff directory must be under /private/tmp")
    if not str(scratch).startswith(str(handoff_root) + "/"):
        raise HandoffRejected("SwiftPM scratch must be a child of the unique handoff directory")
    bin_path = require_under(args.bin_path, scratch, "SwiftPM bin path")
    if bin_path.name.lower() != "debug":
        raise HandoffRejected("SwiftPM build configuration is not debug")
    binary_path = require_under(bin_path / PRODUCT_NAME, scratch, "SwiftPM executable")
    if binary_path.stat().st_mtime_ns < args.build_started_ns:
        raise HandoffRejected("SwiftPM output predates this handoff build")
    log_path = require_under(args.build_log, handoff_root, "SwiftPM build log")
    log_bytes = log_path.read_bytes()
    if not log_bytes:
        raise HandoffRejected("SwiftPM build log is empty")

    swift_path = Path("/usr/bin/swift")
    toolchain = toolchain_snapshot(swift_path)
    artifact = inspect_binary(binary_path)
    producer_script = args.producer_script.resolve(strict=True)
    consumer_script = args.consumer_script.resolve(strict=True)
    verifier_script = Path(__file__).resolve(strict=True)
    handoff_id = str(uuid.uuid4())
    completed_ns = __import__("time").time_ns()
    receipt = {
        "schema_version": SCHEMA_VERSION,
        "handoff_id": handoff_id,
        "producer": {
            "kind": "direct-swiftpm-zsh-producer-v1",
            "pid": args.producer_pid,
            "script_path": str(producer_script),
            "script_sha256": sha256_file(producer_script),
            "consumer_script_path": str(consumer_script),
            "consumer_script_sha256": sha256_file(consumer_script),
            "verifier_path": str(verifier_script),
            "verifier_sha256": sha256_file(verifier_script),
            "toolchain": toolchain,
        },
        "build": {
            "exit_code": 0,
            "configuration": "debug",
            "product": PRODUCT_NAME,
            "package_path": str(args.planloop_package.resolve(strict=True)),
            "scratch_path": str(scratch),
            "bin_path": str(bin_path),
            "command": [
                "/usr/bin/swift",
                "build",
                "-c",
                "debug",
                "--package-path",
                str(args.planloop_package.resolve(strict=True)),
                "--scratch-path",
                str(scratch),
            ],
            "started_at_epoch_ns": args.build_started_ns,
            "completed_at_epoch_ns": completed_ns,
            "log_path": str(log_path),
            "log_sha256": sha256_bytes(log_bytes),
        },
        "sources": current_sources,
        "artifact": artifact,
    }
    write_json_atomic(args.output, receipt)
    return receipt


def verify_receipt(
    receipt_path: Path,
    planloop_repo: Path,
    donor_repo: Path,
    planloop_package: Path,
    expected_scratch: Path,
    producer_script: Path,
    consumer_script: Path,
    candidate_binary: Path | None = None,
) -> dict:
    receipt_path = receipt_path.resolve(strict=True)
    handoff_root = receipt_path.parent
    if not str(handoff_root).startswith("/private/tmp/"):
        raise HandoffRejected("handoff receipt must be under /private/tmp")
    if receipt_path.stat().st_mode & 0o077:
        raise HandoffRejected("handoff receipt permissions must be owner-only")
    try:
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise HandoffRejected("handoff receipt is unreadable or invalid JSON") from error

    if receipt.get("schema_version") != SCHEMA_VERSION:
        raise HandoffRejected("unsupported handoff receipt version")
    try:
        uuid.UUID(receipt.get("handoff_id", ""))
    except (ValueError, AttributeError) as error:
        raise HandoffRejected("handoff identity is invalid") from error
    if receipt.get("producer", {}).get("kind") != "direct-swiftpm-zsh-producer-v1":
        raise HandoffRejected("handoff was not produced by the direct SwiftPM producer")
    require_successful_build(receipt.get("build", {}))

    expected_package = planloop_package.resolve(strict=True)
    expected_scratch = expected_scratch.resolve(strict=True)
    expected_producer = producer_script.resolve(strict=True)
    expected_consumer = consumer_script.resolve(strict=True)
    if Path(receipt["build"].get("package_path", "")).resolve(strict=True) != expected_package:
        raise HandoffRejected("handoff package path differs from the official package")
    if Path(receipt["build"].get("scratch_path", "")).resolve(strict=True) != expected_scratch:
        raise HandoffRejected("handoff scratch path differs from the official package invocation")
    if expected_scratch.parent != handoff_root:
        raise HandoffRejected("handoff scratch path is not owned by this unique handoff")
    if receipt["build"].get("command") != [
        "/usr/bin/swift",
        "build",
        "-c",
        "debug",
        "--package-path",
        str(expected_package),
        "--scratch-path",
        str(expected_scratch),
    ]:
        raise HandoffRejected("handoff build command differs from the approved SwiftPM invocation")

    producer = receipt["producer"]
    verifier_script = Path(__file__).resolve(strict=True)
    if producer.get("script_path") != str(expected_producer) or producer.get("script_sha256") != sha256_file(expected_producer):
        raise HandoffRejected("SwiftPM producer script identity changed")
    if producer.get("consumer_script_path") != str(expected_consumer) or producer.get("consumer_script_sha256") != sha256_file(expected_consumer):
        raise HandoffRejected("official package consumer script identity changed")
    if producer.get("verifier_path") != str(verifier_script) or producer.get("verifier_sha256") != sha256_file(verifier_script):
        raise HandoffRejected("handoff verifier script identity changed")
    if producer.get("toolchain") != toolchain_snapshot(Path("/usr/bin/swift")):
        raise HandoffRejected("Swift toolchain identity changed after build")

    current_sources = capture_sources(planloop_repo, donor_repo, planloop_package)
    require_same_sources(receipt.get("sources", {}), current_sources)

    build = receipt["build"]
    scratch = require_under(expected_scratch, handoff_root, "SwiftPM scratch path")
    bin_path = require_under(Path(build.get("bin_path", "")), scratch, "SwiftPM bin path")
    if bin_path.name.lower() != "debug":
        raise HandoffRejected("SwiftPM bin path is not a debug product directory")
    artifact_path = require_under(Path(receipt["artifact"].get("path", "")), scratch, "SwiftPM executable")
    if artifact_path != require_under(bin_path / PRODUCT_NAME, scratch, "SwiftPM executable"):
        raise HandoffRejected("SwiftPM executable path does not match the reported bin path")
    log_path = require_under(Path(build.get("log_path", "")), handoff_root, "SwiftPM build log")
    if sha256_file(log_path) != build.get("log_sha256"):
        raise HandoffRejected("SwiftPM build log changed after handoff")
    actual_artifact = inspect_binary(artifact_path)
    require_same_artifact(receipt.get("artifact", {}), actual_artifact)
    if candidate_binary is not None:
        candidate = candidate_binary.resolve(strict=True)
        if sha256_file(candidate) != actual_artifact["sha256"]:
            raise HandoffRejected("candidate executable differs from the verified SwiftPM artifact")
    return receipt


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    commands = result.add_subparsers(dest="command", required=True)

    snapshot = commands.add_parser("snapshot")
    snapshot.add_argument("--planloop-repo", type=Path, required=True)
    snapshot.add_argument("--donor-repo", type=Path, required=True)
    snapshot.add_argument("--planloop-package", type=Path, required=True)
    snapshot.add_argument("--output", type=Path, required=True)

    attest_parser = commands.add_parser("attest")
    for option in ("planloop-repo", "donor-repo", "planloop-package", "handoff-dir", "scratch-dir", "bin-path", "build-log", "producer-script", "consumer-script", "before", "output"):
        attest_parser.add_argument("--" + option, type=Path, required=True)
    attest_parser.add_argument("--producer-pid", type=int, required=True)
    attest_parser.add_argument("--build-started-ns", type=int, required=True)

    verify_parser = commands.add_parser("verify")
    for option in ("receipt", "planloop-repo", "donor-repo", "planloop-package", "expected-scratch", "producer-script", "consumer-script"):
        verify_parser.add_argument("--" + option, type=Path, required=True)
    verify_parser.add_argument("--candidate-binary", type=Path)
    verify_parser.add_argument("--print-binary-path", action="store_true")
    verify_parser.add_argument("--json", action="store_true")
    return result


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        if args.command == "snapshot":
            value = capture_sources(args.planloop_repo, args.donor_repo, args.planloop_package)
            write_json_atomic(args.output, value)
            return 0
        if args.command == "attest":
            receipt = attest(args)
            print(f"SWIFTPM_HANDOFF_RECEIPT={args.output.resolve()}")
            print(f"SWIFTPM_HANDOFF_ID={receipt['handoff_id']}")
            return 0
        receipt = verify_receipt(
            args.receipt,
            args.planloop_repo,
            args.donor_repo,
            args.planloop_package,
            args.expected_scratch,
            args.producer_script,
            args.consumer_script,
            args.candidate_binary,
        )
        if args.print_binary_path:
            print(receipt["artifact"]["path"])
        elif args.json:
            print(json.dumps(receipt, ensure_ascii=False, sort_keys=True))
        else:
            print("SWIFTPM_HANDOFF_VERIFICATION=PASS")
        return 0
    except (HandoffRejected, OSError, KeyError, TypeError, ValueError) as error:
        print(f"SWIFTPM_HANDOFF_REJECTED={error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
