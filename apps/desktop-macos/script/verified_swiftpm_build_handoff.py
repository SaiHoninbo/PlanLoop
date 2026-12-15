#!/usr/bin/env python3
"""Create and verify a content-bound handoff for a direct SwiftPM build.

The producer owns the SwiftPM subprocess, its log and the bin-path query.
The packager verifies the pinned sources, toolchain and artifact before use.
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
import time
import uuid


SCHEMA_VERSION = 1
PRODUCT_NAME = "PlanLoopDesktop"
DONOR_RELATIVE_PATH = "../../../CodexUsageStatus"
DONOR_PRODUCT = "CodexUsageStatusCore"
DONOR_SYMBOL_MARKERS = (
    "SecureUnixRequestResponseTransport",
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


def run_bytes(argv: list[str], cwd: Path | None = None, env: dict | None = None) -> bytes:
    completed = subprocess.run(
        argv,
        cwd=str(cwd) if cwd else None,
        env=env,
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
    env = build_environment()
    env["GIT_OPTIONAL_LOCKS"] = "0"
    return run_bytes(["/usr/bin/git", "-C", str(repo), *args], env=env)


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
    if Path(git_text(repo_root, "rev-parse", "--show-toplevel")).resolve() != repo_root:
        raise HandoffRejected("Git repository root differs from the supplied source root")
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


def pinned_donor_revision(planloop_package: Path) -> str:
    manifest = "".join((planloop_package / "Package.swift").read_text(encoding="utf-8").split())
    match = re.search(
        r'\.package\(url:"https://github\.com/SaiHoninbo/CodexUsageStatus\.git",revision:"([0-9a-f]{40})"\)',
        manifest,
    )
    if not match or '.product(name:"CodexUsageStatusCore",package:"codexusagestatus")' not in manifest:
        raise HandoffRejected("PlanLoop manifest must declare the pinned CodexUsageStatusCore dependency")
    try:
        resolved = json.loads((planloop_package / "Package.resolved").read_text(encoding="utf-8"))
        pins = [p for p in resolved["pins"] if p.get("identity") == "codexusagestatus"]
        if (len(pins) != 1 or pins[0].get("kind") != "remoteSourceControl"
                or pins[0].get("location") != "https://github.com/SaiHoninbo/CodexUsageStatus.git"
                or pins[0].get("state", {}).get("revision") != match.group(1)):
            raise HandoffRejected("CodexUsageStatus resolved pin differs from the manifest")
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise HandoffRejected("CodexUsageStatus resolved pin is unavailable") from error
    return match.group(1)


def capture_sources(planloop_repo: Path, donor_repo: Path, planloop_package: Path) -> dict:
    revision = pinned_donor_revision(planloop_package)
    donor = repository_snapshot(donor_repo, donor_repo)
    if donor["commit"] != revision or donor["status_sha256"] != sha256_bytes(b""):
        raise HandoffRejected("CodexUsageStatus source must be clean at the existing resolved revision")
    return {
        "planloop": repository_snapshot(planloop_repo, planloop_package),
        "codex_usage_status": donor,
        "donor_revision": revision,
    }


def verify_swiftpm_donor_checkout(scratch: Path, sources: dict) -> dict:
    checkouts = scratch / "checkouts"
    matches = [p for p in checkouts.iterdir() if p.name.lower() == "codexusagestatus" and p.is_dir()]
    if len(matches) != 1:
        raise HandoffRejected("SwiftPM must contain exactly one CodexUsageStatus checkout")
    checkout = require_under(matches[0], scratch, "SwiftPM donor checkout")
    if Path(git_text(checkout, "rev-parse", "--show-toplevel")).resolve() != checkout:
        raise HandoffRejected("SwiftPM donor checkout is not an independent Git working tree")
    actual = repository_snapshot(checkout, checkout)
    expected = sources["codex_usage_status"]
    if (actual["commit"] != sources["donor_revision"]
            or actual["tree"] != expected["tree"]
            or actual["status_sha256"] != sha256_bytes(b"")
            or actual["swift_package"]["content_sha256"] != expected["swift_package"]["content_sha256"]):
        raise HandoffRejected("SwiftPM donor checkout differs from the pinned donor source")
    return {
        "path": str(checkout),
        "commit": actual["commit"],
        "tree": actual["tree"],
        "content_sha256": actual["swift_package"]["content_sha256"],
    }


def build_environment() -> dict:
    # Keep toolchain selection reproducible and exclude compiler overrides.
    names = ("HOME", "TMPDIR", "DEVELOPER_DIR", "LANG", "LC_ALL")
    env = {name: os.environ[name] for name in names if name in os.environ}
    env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
    return env


def toolchain_snapshot() -> dict:
    env = build_environment()

    def output(*argv: str) -> str:
        return run_bytes(list(argv), env=env).decode("utf-8", "strict").strip()

    executables = {}
    for name in ("swift", "swiftc", "swift-frontend"):
        selected = Path(output("/usr/bin/xcrun", "--find", name))
        if not selected.is_absolute() or not selected.is_file():
            raise HandoffRejected(f"xcrun did not resolve {name} to an executable")
        resolved = selected.resolve(strict=True)
        executables[name] = {
            "path": str(selected),
            "resolved_path": str(resolved),
            "sha256": sha256_file(resolved),
        }
    swift = executables["swift"]["path"]
    swiftc = executables["swiftc"]["path"]
    return {
        "swift_path": swift,
        "swift_sha256": executables["swift"]["sha256"],
        "swift_version": output(swift, "--version"),
        "swiftc_path": swiftc,
        "swiftc_sha256": executables["swiftc"]["sha256"],
        "swiftc_version": output(swiftc, "--version"),
        "executables": executables,
        "developer_directory": output("/usr/bin/xcode-select", "-p"),
        "developer_dir_override": env.get("DEVELOPER_DIR"),
        "sdk_path": output("/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"),
        "sdk_version": output("/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"),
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


def swift_build_command(toolchain: dict, package: Path, scratch: Path) -> list[str]:
    return [
        toolchain["swift_path"], "build", "-c", "debug",
        "--only-use-versions-from-resolved-file",
        "--package-path", str(package), "--scratch-path", str(scratch),
    ]


def swift_bin_path_command(toolchain: dict, package: Path, scratch: Path) -> list[str]:
    return [
        toolchain["swift_path"], "build", "--show-bin-path", "--configuration", "debug",
        "--only-use-versions-from-resolved-file",
        "--package-path", str(package), "--scratch-path", str(scratch),
    ]


def run_swiftpm_build(toolchain: dict, package: Path, scratch: Path, log_path: Path) -> dict:
    command = swift_build_command(toolchain, package, scratch)
    env = build_environment()
    started = time.time_ns()
    # The log is created exclusively in the private handoff directory.
    with os.fdopen(os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as log:
        result = subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, env=env, check=False)
        if result.returncode != 0:
            raise HandoffRejected(f"SwiftPM build failed with exit status {result.returncode}; log: {log_path}")
        query = swift_bin_path_command(toolchain, package, scratch)
        located = subprocess.run(query, stdout=subprocess.PIPE, stderr=log, env=env, check=False)
        if located.returncode != 0:
            raise HandoffRejected(f"SwiftPM bin-path query failed with exit status {located.returncode}")
    lines = located.stdout.decode("utf-8", "strict").strip().splitlines()
    if len(lines) != 1 or not Path(lines[0]).is_absolute():
        raise HandoffRejected("SwiftPM did not report one absolute bin path")
    bin_path = require_under(Path(lines[0]), scratch, "SwiftPM bin path")
    return {
        "exit_code": result.returncode,
        "configuration": "debug",
        "product": PRODUCT_NAME,
        "package_path": str(package),
        "scratch_path": str(scratch),
        "bin_path": str(bin_path),
        "command": command,
        "bin_path_command": query,
        "bin_path_exit_code": located.returncode,
        "started_at_epoch_ns": started,
        "completed_at_epoch_ns": time.time_ns(),
        "log_path": str(log_path),
        "log_sha256": sha256_file(log_path),
    }


def produce(args: argparse.Namespace) -> dict:
    handoff_root = args.handoff_dir.resolve(strict=True)
    scratch = require_under(args.scratch_dir, handoff_root, "SwiftPM scratch path")
    if (not str(handoff_root).startswith("/private/tmp/") or scratch.parent != handoff_root
            or handoff_root.stat().st_uid != os.getuid() or handoff_root.stat().st_mode & 0o077
            or scratch.stat().st_uid != os.getuid() or scratch.stat().st_mode & 0o077):
        raise HandoffRejected("handoff directory and scratch must be private, owned, and isolated")
    if any(scratch.iterdir()):
        raise HandoffRejected("SwiftPM scratch must be empty before the producer builds")
    output = handoff_root / "handoff.json"
    if args.output.absolute() != output or output.exists() or output.is_symlink():
        raise HandoffRejected("handoff output must be a new handoff.json in the private directory")
    package = args.planloop_package.resolve(strict=True)
    sources = capture_sources(args.planloop_repo, args.donor_repo, package)
    toolchain = toolchain_snapshot()
    build = run_swiftpm_build(toolchain, package, scratch, handoff_root / "swift-build.log")
    if toolchain_snapshot() != toolchain:
        raise HandoffRejected("Swift toolchain changed during the build")
    require_same_sources(sources, capture_sources(args.planloop_repo, args.donor_repo, package))
    bin_path = require_under(Path(build["bin_path"]), scratch, "SwiftPM bin path")
    if bin_path.name.lower() != "debug":
        raise HandoffRejected("SwiftPM build configuration is not debug")
    binary_path = require_under(bin_path / PRODUCT_NAME, scratch, "SwiftPM executable")
    if binary_path.stat().st_mtime_ns < build["started_at_epoch_ns"]:
        raise HandoffRejected("SwiftPM output predates this handoff build")
    if not Path(build["log_path"]).stat().st_size:
        raise HandoffRejected("SwiftPM build log is empty")
    build["donor_checkout"] = verify_swiftpm_donor_checkout(scratch, sources)
    producer_script = args.producer_script.resolve(strict=True)
    consumer_script = args.consumer_script.resolve(strict=True)
    verifier_script = Path(__file__).resolve(strict=True)
    receipt = {
        "schema_version": SCHEMA_VERSION,
        "handoff_id": str(uuid.uuid4()),
        "producer": {
            "kind": "direct-swiftpm-producer-v1",
            "pid": os.getpid(),
            "script_path": str(producer_script),
            "script_sha256": sha256_file(producer_script),
            "consumer_script_path": str(consumer_script),
            "consumer_script_sha256": sha256_file(consumer_script),
            "verifier_path": str(verifier_script),
            "verifier_sha256": sha256_file(verifier_script),
            "toolchain": toolchain,
        },
        "build": build,
        "sources": sources,
        "artifact": inspect_binary(binary_path),
    }
    write_json_atomic(output, receipt)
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
    if (handoff_root.stat().st_uid != os.getuid() or handoff_root.stat().st_mode & 0o077
            or receipt_path.stat().st_uid != os.getuid()):
        raise HandoffRejected("handoff directory and receipt must be owned and private")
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
    if receipt.get("producer", {}).get("kind") != "direct-swiftpm-producer-v1":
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
    expected_toolchain = receipt.get("producer", {}).get("toolchain", {})
    if receipt["build"].get("command") != swift_build_command(expected_toolchain, expected_package, expected_scratch):
        raise HandoffRejected("handoff build command differs from the approved SwiftPM invocation")
    if (receipt["build"].get("bin_path_command") != swift_bin_path_command(expected_toolchain, expected_package, expected_scratch)
            or receipt["build"].get("bin_path_exit_code") != 0):
        raise HandoffRejected("handoff bin-path query differs from the approved SwiftPM invocation")
    started = receipt["build"].get("started_at_epoch_ns")
    completed = receipt["build"].get("completed_at_epoch_ns")
    if not isinstance(started, int) or not isinstance(completed, int) or completed < started:
        raise HandoffRejected("handoff build timing is invalid")

    producer = receipt["producer"]
    verifier_script = Path(__file__).resolve(strict=True)
    if producer.get("script_path") != str(expected_producer) or producer.get("script_sha256") != sha256_file(expected_producer):
        raise HandoffRejected("SwiftPM producer script identity changed")
    if producer.get("consumer_script_path") != str(expected_consumer) or producer.get("consumer_script_sha256") != sha256_file(expected_consumer):
        raise HandoffRejected("official package consumer script identity changed")
    if producer.get("verifier_path") != str(verifier_script) or producer.get("verifier_sha256") != sha256_file(verifier_script):
        raise HandoffRejected("handoff verifier script identity changed")
    if producer.get("toolchain") != toolchain_snapshot():
        raise HandoffRejected("Swift toolchain identity changed after build")

    current_sources = capture_sources(planloop_repo, donor_repo, planloop_package)
    require_same_sources(receipt.get("sources", {}), current_sources)

    build = receipt["build"]
    scratch = require_under(expected_scratch, handoff_root, "SwiftPM scratch path")
    if scratch.stat().st_uid != os.getuid() or scratch.stat().st_mode & 0o077:
        raise HandoffRejected("SwiftPM scratch must be owned and private")
    bin_path = require_under(Path(build.get("bin_path", "")), scratch, "SwiftPM bin path")
    if bin_path.name.lower() != "debug":
        raise HandoffRejected("SwiftPM bin path is not a debug product directory")
    artifact_path = require_under(Path(receipt["artifact"].get("path", "")), scratch, "SwiftPM executable")
    if artifact_path != require_under(bin_path / PRODUCT_NAME, scratch, "SwiftPM executable"):
        raise HandoffRejected("SwiftPM executable path does not match the reported bin path")
    log_path = require_under(Path(build.get("log_path", "")), handoff_root, "SwiftPM build log")
    if not log_path.stat().st_size or sha256_file(log_path) != build.get("log_sha256"):
        raise HandoffRejected("SwiftPM build log changed after handoff")
    if build.get("donor_checkout") != verify_swiftpm_donor_checkout(scratch, current_sources):
        raise HandoffRejected("SwiftPM donor checkout changed after handoff")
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
    producer = commands.add_parser("produce")
    for option in ("planloop-repo", "donor-repo", "planloop-package", "handoff-dir",
                   "scratch-dir", "producer-script", "consumer-script", "output"):
        producer.add_argument("--" + option, type=Path, required=True)
    verifier = commands.add_parser("verify")
    for option in ("receipt", "planloop-repo", "donor-repo", "planloop-package",
                   "expected-scratch", "producer-script", "consumer-script"):
        verifier.add_argument("--" + option, type=Path, required=True)
    verifier.add_argument("--candidate-binary", type=Path)
    verifier.add_argument("--print-binary-path", action="store_true")
    verifier.add_argument("--json", action="store_true")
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
