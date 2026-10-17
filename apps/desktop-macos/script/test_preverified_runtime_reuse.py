#!/usr/bin/env python3
"""Small fixtures for the exact preverified runtime reuse seam."""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_preverified_runtime as reuse  # noqa: E402


def write(path: Path, content: bytes | str, executable: bool = False) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, str):
        content = content.encode()
    path.write_bytes(content)
    if executable:
        path.chmod(0o755)
    return path


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def git(root: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


class RuntimeFixture:
    def __init__(self, root: Path):
        self.root = root
        self.source = root / "source"
        self.contents = root / "Previous.app" / "Contents"
        self.runtime = self.contents / "Resources/Runtime"
        self.libraries = self.contents / "Resources/lib"
        self.destination_runtime = root / "Output.app/Contents/Resources/Runtime"
        self.destination_lib = root / "Output.app/Contents/Resources/lib"
        self.codex_url = "https://example.invalid/codex.tar.gz"
        self.codex_version = "codex-cli 0.157.1"
        self.codex_relative_path = "codex/bin/codex"
        self.source.mkdir(parents=True)
        git(self.source, "init", "-q")
        git(self.source, "config", "user.email", "fixture@example.invalid")
        git(self.source, "config", "user.name", "Fixture")

        self.source_files = {
            "components/planloop-mcp/package.json": '{"name":"planloop-mcp"}\n',
            "components/planloop-mcp/package-lock.json": '{"name":"planloop-mcp","lockfileVersion":3}\n',
            "packages/planloop-review-skills/package.json": '{"name":"@planloop/review-skills"}\n',
            "packages/planloop-review-skills/package-lock.json": '{"name":"@planloop/review-skills","lockfileVersion":3}\n',
            "packages/planloop-review-skills/compatibility/example.json": '{"ok":true}\n',
            "packages/planloop-review-skills/skills/example.md": "fixture skill\n",
            "packages/planloop-review-skills/profiles/example.json": '{"profile":"fixture"}\n',
            "packages/planloop-review-skills/schemas/example.json": '{"schema":"fixture"}\n',
            "packages/shared-contracts/package.json": '{"name":"@planloop/shared-contracts"}\n',
            "packages/shared-contracts/package-lock.json": '{"name":"@planloop/shared-contracts","lockfileVersion":3}\n',
            "runtimes/codex-companion/package.json": '{"name":"codex-companion"}\n',
            "runtimes/codex-companion/package-lock.json": '{"name":"codex-companion","lockfileVersion":3}\n',
        }
        for relative, content in self.source_files.items():
            write(self.source / relative, content)
        git(self.source, "add", ".")
        git(self.source, "commit", "-qm", "fixture source")
        head = git(self.source, "rev-parse", "HEAD")

        mcp_artifact = b"fixture-mcp-entrypoint\n"
        review_artifact = b"fixture-review-entrypoint\n"
        companion_artifact = b"fixture-companion-entrypoint\n"
        node = write(root / "inputs/node", b"fixture-node\n", executable=True)
        cloudflared = write(root / "inputs/cloudflared", b"fixture-cloudflared\n", executable=True)
        ripgrep = write(root / "inputs/rg", b"fixture-rg\n", executable=True)
        codex = write(root / "inputs/codex", b"fixture-codex\n", executable=True)

        review_source = self.source / "packages/planloop-review-skills"
        runtime_data_root = self.runtime / "planloop-mcp/node_modules/@planloop/review-skills"
        review_runtime_data = runtime_data_root
        for directory in ("compatibility", "skills", "profiles", "schemas"):
            source_dir = review_source / directory
            target_dir = runtime_data_root / directory
            for item in source_dir.rglob("*"):
                if item.is_file():
                    write(target_dir / item.relative_to(source_dir), item.read_bytes())

        self.runtime.mkdir(parents=True, exist_ok=True)
        self.libraries.mkdir(parents=True, exist_ok=True)
        write(self.runtime / "node", node.read_bytes(), executable=True)
        write(self.runtime / "cloudflared", cloudflared.read_bytes(), executable=True)
        write(self.runtime / "rg", ripgrep.read_bytes(), executable=True)
        write(self.runtime / self.codex_relative_path, codex.read_bytes(), executable=True)

        mcp_package = self.source / "components/planloop-mcp"
        review_package = self.source / "packages/planloop-review-skills"
        shared_package = self.source / "packages/shared-contracts"
        companion_package = self.source / "runtimes/codex-companion"
        mcp_runtime = self.runtime / "planloop-mcp"
        companion_runtime = self.runtime / "codex-companion"

        for relative in ("package.json", "package-lock.json"):
            write(mcp_runtime / relative, (mcp_package / relative).read_bytes())
            write(review_runtime_data / relative, (review_package / relative).read_bytes())
            write(companion_runtime / relative, (companion_package / relative).read_bytes())
        write(mcp_runtime / "dist/index.js", mcp_artifact)
        write(review_runtime_data / "dist/index.js", review_artifact)
        write(companion_runtime / "dist/src/companionProcess.js", companion_artifact)

        mcp_shared = mcp_runtime / "node_modules/@planloop/shared-contracts"
        companion_shared = companion_runtime / "node_modules/@planloop/shared-contracts"
        for target in (mcp_shared, companion_shared):
            write(target / "package.json", (shared_package / "package.json").read_bytes())
            write(target / "dist/index.js", b"fixture-shared-contracts\n")

        self.expected = {
            "manifest_version": 1,
            "node": {"version": "v26.5.0", "architecture": "arm64", "sha256": sha(node), "private_dependencies": []},
            "cloudflared": {"version": "2026.6.1", "architecture": "arm64", "sha256": sha(cloudflared)},
            "ripgrep": {"version": "15.1.0", "architecture": "arm64", "sha256": sha(ripgrep)},
            "codex_runtime": {"status": "NOT_INCLUDED"},
            "planloop_mcp": {
                "source_head_context": head,
                "source_commit": git(self.source, "log", "-1", "--format=%H", "--", "components/planloop-mcp"),
                "source_tree": git(self.source, "rev-parse", f"HEAD:components/planloop-mcp"),
                "source_snapshot_digest": "a" * 64,
                "package_lock_sha256": sha(mcp_package / "package-lock.json"),
                "artifact_sha256": sha(write(root / "hashes/mcp.js", mcp_artifact)),
                "runtime_module_graph_digest": "b" * 64,
                "runtime_closure_paths": ["components/planloop-mcp", "packages/planloop-review-skills", "packages/shared-contracts"],
            },
            "review_skills": {
                "source_commit": git(self.source, "log", "-1", "--format=%H", "--", "packages/planloop-review-skills"),
                "source_tree": git(self.source, "rev-parse", "HEAD:packages/planloop-review-skills"),
                "package_lock_sha256": sha(review_package / "package-lock.json"),
                "artifact_sha256": sha(write(root / "hashes/review.js", review_artifact)),
                "runtime_data_sha256": reuse.runtime_data_digest(runtime_data_root),
            },
            "shared_contracts": {
                "source_commit": git(self.source, "log", "-1", "--format=%H", "--", "packages/shared-contracts"),
                "source_tree": git(self.source, "rev-parse", "HEAD:packages/shared-contracts"),
                "package_lock_sha256": sha(shared_package / "package-lock.json"),
            },
            "companion": {
                "source_head_context": head,
                "source_commit": git(self.source, "log", "-1", "--format=%H", "--", "runtimes/codex-companion"),
                "source_tree": git(self.source, "rev-parse", "HEAD:runtimes/codex-companion"),
                "source_snapshot_digest": "c" * 64,
                "package_lock_sha256": sha(companion_package / "package-lock.json"),
                "artifact_sha256": sha(write(root / "hashes/companion.js", companion_artifact)),
                "closure_paths": ["runtimes/codex-companion"],
                "entrypoint": "codex-companion/dist/src/companionProcess.js",
            },
        }

        tools = [{"name": name, "description": "fixture"} for name in reuse.TOOL_NAMES]
        mcp_package_json = json.loads((mcp_package / "package.json").read_text())
        mcp_lock = (mcp_package / "package-lock.json").read_bytes()
        mcp_artifact_bytes = (mcp_runtime / "dist/index.js").read_bytes()
        source_identity = hashlib.sha256(
            reuse.canonical_json(mcp_package_json) + b"\n" + mcp_lock + b"\n" + mcp_artifact_bytes
        ).hexdigest()
        runtime_identity = f"{mcp_package_json.get('name', 'readonly-filesystem-mcp')}@0.1.0:{self.expected['planloop_mcp']['artifact_sha256']}"
        tool_surface_digest = hashlib.sha256(reuse.canonical_json(tools)).hexdigest()
        per_tool = [
            {"name": tool["name"], "digest": hashlib.sha256(reuse.canonical_json(tool)).hexdigest()}
            for tool in tools
        ]
        release_key = hashlib.sha256(
            f"0.1.0|{runtime_identity}|{source_identity}|planloop-mcp-tool-surface-v1|{tool_surface_digest}".encode()
        ).hexdigest()
        tool_surface = {
            "schema_version": 1,
            "algorithm": "PLANLOOP_MCP_TOOL_SURFACE_V1",
            "canonicalization": "planloop-mcp-tool-surface-v1",
            "app_version": "0.1.0",
            "minimum_supported_runtime": "0.1.0",
            "maximum_tested_runtime": "0.1.0",
            "server_name": mcp_package_json.get("name", "readonly-filesystem-mcp"),
            "server_version": mcp_package_json.get("version", "0.1.0"),
            "source_identity": source_identity,
            "source_head_context": head,
            "source_commit": self.expected["planloop_mcp"]["source_commit"],
            "source_tree": self.expected["planloop_mcp"]["source_tree"],
            "source_snapshot_digest": self.expected["planloop_mcp"]["source_snapshot_digest"],
            "built_artifact_sha256": self.expected["planloop_mcp"]["artifact_sha256"],
            "package_lock_sha256": self.expected["planloop_mcp"]["package_lock_sha256"],
            "runtime_identity": runtime_identity,
            "release_key": release_key,
            "protocol_parity": {"legacy_modern_exact": True},
            "tool_count": len(tools),
            "tool_names": [tool["name"] for tool in tools],
            "per_tool_digests": per_tool,
            "tool_surface_digest": tool_surface_digest,
            "tools": tools,
        }
        write(self.runtime / "mcp-tool-surface.json", json.dumps(reuse.canonical(tool_surface), indent=2) + "\n")

        actual = copy.deepcopy(self.expected)
        actual["codex_runtime"] = {
            "status": "INCLUDED",
            "relative_path": self.codex_relative_path,
            "version": "0.157.1",
            "source_release_url": self.codex_url,
            "artifact_sha256": sha(codex),
        }
        write(self.runtime / "runtime-manifest.json", json.dumps(actual))
        self.args = argparse.Namespace(
            presealed_contents=str(self.contents),
            expected_manifest=str(self.write_expected_manifest()),
            source_root=str(self.source),
            snapshot_digest="a" * 64,
            companion_snapshot_digest="c" * 64,
            module_graph_digest="b" * 64,
            node_bin=str(node),
            cloudflared_bin=str(cloudflared),
            ripgrep_bin=str(ripgrep),
            codex_bin=str(codex),
            codex_version="0.157.1",
            codex_source=self.codex_url,
            codex_relative_path=self.codex_relative_path,
            runtime_destination=str(self.destination_runtime),
            lib_destination=str(self.destination_lib),
        )

    @property
    def review_runtime(self) -> Path:
        return self.runtime / "planloop-mcp/node_modules/@planloop/review-skills"

    def write_expected_manifest(self) -> Path:
        path = self.root / "expected-runtime-manifest.json"
        write(path, json.dumps(self.expected))
        return path


class PreverifiedRuntimeReuseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="planloop-runtime-reuse-test.", dir="/private/tmp")
        self.root = Path(self.temp.name)
        self.fixture = RuntimeFixture(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def mutate_runtime_manifest(self, dotted: str, value):
        path = self.fixture.runtime / "runtime-manifest.json"
        document = json.loads(path.read_text())
        parent = document
        components = dotted.split(".")
        for component in components[:-1]:
            parent = parent[component]
        parent[components[-1]] = value
        path.write_text(json.dumps(document))

    def test_exact_closure_is_accepted_and_copied(self):
        result = reuse.verify_and_copy(self.fixture.args)
        self.assertEqual(result["applicability"], "REUSABLE")
        self.assertTrue((self.fixture.destination_runtime / "planloop-mcp/dist/index.js").is_file())
        self.assertEqual(reuse.tree_digest(self.fixture.runtime), reuse.tree_digest(self.fixture.destination_runtime))

    def test_mcp_commit_mismatch_rejected(self):
        self.mutate_runtime_manifest("planloop_mcp.source_commit", "f" * 40)
        with self.assertRaisesRegex(reuse.ReuseRejected, "source_commit"):
            reuse.verify_and_copy(self.fixture.args)

    def test_mcp_tree_mismatch_rejected(self):
        self.mutate_runtime_manifest("planloop_mcp.source_tree", "f" * 40)
        with self.assertRaisesRegex(reuse.ReuseRejected, "source_tree"):
            reuse.verify_and_copy(self.fixture.args)

    def test_lockfile_mismatch_rejected(self):
        self.mutate_runtime_manifest("planloop_mcp.package_lock_sha256", "f" * 64)
        with self.assertRaisesRegex(reuse.ReuseRejected, "package_lock_sha256"):
            reuse.verify_and_copy(self.fixture.args)

    def test_artifact_mismatch_rejected(self):
        write(self.fixture.runtime / "planloop-mcp/dist/index.js", b"changed artifact\n")
        with self.assertRaisesRegex(reuse.ReuseRejected, "PlanLoopMCP entrypoint"):
            reuse.verify_and_copy(self.fixture.args)

    def test_module_graph_mismatch_rejected(self):
        self.fixture.args.module_graph_digest = "d" * 64
        with self.assertRaisesRegex(reuse.ReuseRejected, "module graph"):
            reuse.verify_and_copy(self.fixture.args)

    def test_review_skills_mismatch_rejected(self):
        self.mutate_runtime_manifest("review_skills.runtime_data_sha256", "f" * 64)
        with self.assertRaisesRegex(reuse.ReuseRejected, "review_skills.runtime_data_sha256"):
            reuse.verify_and_copy(self.fixture.args)

    def test_shared_contracts_mismatch_rejected(self):
        self.mutate_runtime_manifest("shared_contracts.package_lock_sha256", "f" * 64)
        with self.assertRaisesRegex(reuse.ReuseRejected, "shared_contracts.package_lock_sha256"):
            reuse.verify_and_copy(self.fixture.args)

    def test_companion_mismatch_rejected(self):
        self.mutate_runtime_manifest("companion.source_snapshot_digest", "f" * 64)
        with self.assertRaisesRegex(reuse.ReuseRejected, "companion.source_snapshot_digest"):
            reuse.verify_and_copy(self.fixture.args)

    def test_runtime_binary_mismatch_rejected(self):
        write(self.fixture.runtime / "rg", b"different binary\n", executable=True)
        with self.assertRaisesRegex(reuse.ReuseRejected, "staged ripgrep"):
            reuse.verify_and_copy(self.fixture.args)

    def test_incomplete_closure_rejected(self):
        (self.fixture.runtime / "codex-companion/dist/src/companionProcess.js").unlink()
        with self.assertRaisesRegex(reuse.ReuseRejected, "required runtime file"):
            reuse.verify_and_copy(self.fixture.args)

    def test_mcp_tool_surface_digest_mismatch_rejected(self):
        path = self.fixture.runtime / "mcp-tool-surface.json"
        descriptor = json.loads(path.read_text())
        descriptor["tool_surface_digest"] = "f" * 64
        path.write_text(json.dumps(descriptor))
        with self.assertRaisesRegex(reuse.ReuseRejected, "tool_surface_digest"):
            reuse.verify_and_copy(self.fixture.args)

    def test_missing_reuse_identity_rejected(self):
        self.mutate_runtime_manifest("planloop_mcp.source_head_context", "")
        with self.assertRaisesRegex(reuse.ReuseRejected, "source_head_context"):
            reuse.verify_and_copy(self.fixture.args)

    def test_default_packaging_path_keeps_normal_verification(self):
        source = (Path(__file__).parent / "build_and_run.sh").read_text()
        stage = source.split("stage_runtime() {", 1)[1].split("\n}", 1)[0]
        self.assertIn('if [[ -n "${PLANLOOP_RUNTIME_PRESEALED_CONTENTS:-}" ]]', stage)
        self.assertIn("stage_preverified_runtime", stage)
        self.assertIn("prepare_mcp_runtime", stage)
        self.assertIn("prepare_companion_runtime", stage)
        self.assertIn('run_npm run test:artifact-local', source)
        self.assertIn('run_npm test', source)


if __name__ == "__main__":
    unittest.main()
