#!/usr/bin/env python3
"""Focused rejection tests for the SwiftPM build handoff contract."""

from __future__ import annotations

import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verified_swiftpm_build_handoff as handoff  # noqa: E402


def git(root: Path, *args: str) -> str:
    return subprocess.check_output(["/usr/bin/git", "-C", str(root), *args], text=True).strip()


def write(root: Path, relative: str, contents: str) -> Path:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(contents, encoding="utf-8")
    return path


class SwiftPMHandoffTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="planloop-handoff-test-", dir="/private/tmp")
        self.root = Path(self.temp.name)
        self.planloop = self.root / "PlanLoop"
        self.package = self.planloop / "apps/desktop-macos"
        self.donor = self.root / "CodexUsageStatus"
        self.initialize_repo(
            self.planloop,
            {
                "apps/desktop-macos/Package.swift": """let package = Package(
 dependencies: [.package(url: "https://github.com/SaiHoninbo/CodexUsageStatus.git", revision: "0000000000000000000000000000000000000000")],
 targets: [.executableTarget(dependencies: [.product(name: "CodexUsageStatusCore", package: "codexusagestatus")])]
)\n""",
                "apps/desktop-macos/Package.resolved": '{"pins":[{"identity":"codexusagestatus","kind":"remoteSourceControl","location":"https://github.com/SaiHoninbo/CodexUsageStatus.git","state":{"revision":"0000000000000000000000000000000000000000"}}]}',
                "apps/desktop-macos/Sources/PlanLoopDesktop/main.swift": "print(\"PlanLoop\")\n",
            },
        )
        self.initialize_repo(
            self.donor,
            {
                "Package.swift": "let package = Package(name: \"CodexUsageStatus\")\n",
                "Sources/CodexUsageStatusCore/Source.swift": "public struct DonorCore {}\n",
            },
        )

        revision = git(self.donor, "rev-parse", "HEAD")
        for name in ("Package.swift", "Package.resolved"):
            path = self.package / name
            path.write_text(path.read_text().replace("0" * 40, revision), encoding="utf-8")
        git(self.planloop, "add", ".")
        git(self.planloop, "commit", "-qm", "pin donor")

    def tearDown(self) -> None:
        self.temp.cleanup()

    @staticmethod
    def initialize_repo(root: Path, files: dict[str, str]) -> None:
        root.mkdir(parents=True, exist_ok=True)
        git(root, "init", "-q")
        git(root, "config", "user.email", "handoff-test@example.invalid")
        git(root, "config", "user.name", "Handoff Test")
        for relative, contents in files.items():
            write(root, relative, contents)
        git(root, "add", ".")
        git(root, "commit", "-qm", "source")

    def source_snapshot(self) -> dict:
        return handoff.capture_sources(self.planloop, self.donor, self.package)

    def test_failed_swiftpm_build_cannot_produce_evidence(self) -> None:
        scratch = self.root / "scratch"
        scratch.mkdir()
        log = self.root / "build.log"
        result = subprocess.CompletedProcess([], 7)
        with patch.object(handoff.subprocess, "run", return_value=result) as run:
            with self.assertRaisesRegex(handoff.HandoffRejected, "build failed with exit status 7"):
                handoff.run_swiftpm_build({"swift_path": "/fixed/swift"}, self.package, scratch, log)
        self.assertEqual(run.call_count, 1)
        self.assertFalse((self.root / "handoff.json").exists())

    def test_swiftpm_bin_path_must_come_from_successful_query(self) -> None:
        scratch = self.root / "scratch"
        scratch.mkdir()
        log = self.root / "build.log"
        results = [subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 3, b"")]
        with patch.object(handoff.subprocess, "run", side_effect=results):
            with self.assertRaisesRegex(handoff.HandoffRejected, "bin-path query failed"):
                handoff.run_swiftpm_build({"swift_path": "/fixed/swift"}, self.package, scratch, log)

    def test_resolved_donor_pin_mismatch_is_rejected(self) -> None:
        resolved = self.package / "Package.resolved"
        revision = handoff.pinned_donor_revision(self.package)
        resolved.write_text(resolved.read_text().replace(revision, "0" * 40), encoding="utf-8")
        with self.assertRaisesRegex(handoff.HandoffRejected, "resolved pin differs"):
            self.source_snapshot()

    def test_donor_checkout_must_match_pinned_source(self) -> None:
        scratch = self.root / "scratch"
        (scratch / "checkouts").mkdir(parents=True)
        checkout = scratch / "checkouts" / "CodexUsageStatus"
        subprocess.run(["/usr/bin/git", "clone", "-q", str(self.donor), str(checkout)], check=True)
        sources = self.source_snapshot()
        handoff.verify_swiftpm_donor_checkout(scratch, sources)
        write(checkout, "Sources/CodexUsageStatusCore/Source.swift", "changed")
        with self.assertRaisesRegex(handoff.HandoffRejected, "differs from the pinned"):
            handoff.verify_swiftpm_donor_checkout(scratch, sources)

    def test_dirty_source_is_bound_and_source_change_rejects_old_snapshot(self) -> None:
        before = self.source_snapshot()
        source = self.package / "Sources/PlanLoopDesktop/main.swift"
        source.write_text("print(\"changed\")\n", encoding="utf-8")
        after = self.source_snapshot()
        self.assertNotEqual(before["planloop"]["swift_package"]["content_sha256"], after["planloop"]["swift_package"]["content_sha256"])
        with self.assertRaisesRegex(handoff.HandoffRejected, "source identity changed"):
            handoff.require_same_sources(before, after)

    def test_finder_metadata_does_not_change_swift_package_identity(self) -> None:
        before = self.source_snapshot()
        write(self.package, ".DS_Store", "finder metadata v1")
        write(self.package, "Sources/PlanLoopDesktop/.DS_Store", "nested finder metadata v1")
        after_create = self.source_snapshot()
        self.assertEqual(
            before["planloop"]["swift_package"]["content_sha256"],
            after_create["planloop"]["swift_package"]["content_sha256"],
        )

        write(self.package, ".DS_Store", "finder metadata changed")
        write(self.package, "Sources/PlanLoopDesktop/.DS_Store", "nested finder metadata changed")
        after_update = self.source_snapshot()
        self.assertEqual(
            before["planloop"]["swift_package"]["content_sha256"],
            after_update["planloop"]["swift_package"]["content_sha256"],
        )

    def test_producer_consumer_artifact_mismatch_rejects(self) -> None:
        producer_artifact = {"path": "/private/tmp/build/debug/PlanLoopDesktop", "sha256": "a" * 64}
        consumer_artifact = {"path": "/private/tmp/build/debug/PlanLoopDesktop", "sha256": "b" * 64}
        with self.assertRaisesRegex(handoff.HandoffRejected, "differs from the verified producer"):
            handoff.require_same_artifact(producer_artifact, consumer_artifact)

    def test_donor_linkage_missing_rejects(self) -> None:
        with self.assertRaisesRegex(handoff.HandoffRejected, "missing donor linkage markers"):
            handoff.validate_donor_linkage(b"PlanLoopDesktop only")

    def test_failed_swiftpm_build_cannot_be_consumed(self) -> None:
        with self.assertRaisesRegex(handoff.HandoffRejected, "did not succeed"):
            handoff.require_successful_build({"exit_code": 1, "configuration": "debug", "product": "PlanLoopDesktop"})

    def test_success_receipt_requires_exact_package_and_build_product(self) -> None:
        handoff.require_successful_build({"exit_code": 0, "configuration": "debug", "product": "PlanLoopDesktop"})
        with self.assertRaises(handoff.HandoffRejected):
            handoff.require_successful_build({"exit_code": 0, "configuration": "release", "product": "PlanLoopDesktop"})


if __name__ == "__main__":
    unittest.main()
