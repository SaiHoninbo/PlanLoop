#!/usr/bin/env python3
"""Real fixed-guest tests against a locally staged product closure.
Temporary files contain test bytes only. No network, credentials or live Cloud.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from stage_verifier_runtime import verify


def sha(data): return hashlib.sha256(data).hexdigest()
def encode(path): return base64.b64encode(path.encode()).decode()
def field(key, value): return f"{len(key.encode())}:{key}{len(value.encode())}:{value}".encode()


def probe(contents, name, tamper=False, no_scratch=False):
    print(json.dumps({"case": name, "phase": "START"}), flush=True)
    with tempfile.TemporaryDirectory(prefix="planloop-real-verifier-", dir="/private/tmp") as temporary:
        root = Path(temporary)
        candidate = root / "candidate"; candidate.mkdir(mode=0o700)
        scratch = root / "scratch"; scratch.mkdir(mode=0o700)
        inputs = root / "input"; inputs.mkdir(mode=0o700)
        files = {"README.md": b"untouched baseline\n", "中文/🙂.txt": b"candidate\x00binary\n", "empty.txt": b"", "bin/executable": b"fixed data only\n",
                 ".planloop-fixed-isolation-0": b"existing candidate name must be preserved\n"}
        for path, data in files.items():
            dest = candidate / path; dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data); dest.chmod(0o555 if path == "bin/executable" else 0o444)
        changed = {"中文/🙂.txt": files["中文/🙂.txt"], "empty.txt": b"", "deleted.txt": b""}
        baseline = "a" * 40; patch = b"test binary patch identity\n"
        canonical = b"PLANLOOP_CANDIDATE_CONTENT_IDENTITY_V1\n" + field("baseline_commit", baseline) + field("binary_patch_sha256", sha(patch)) + field("file_count", str(len(changed)))
        identity = f"{baseline}\n{sha(patch)}\n{len(changed)}\n"
        for index, path in enumerate(sorted(changed, key=lambda p: p.encode())):
            data = changed[path]; prefix = f"file_{index:06d}"
            canonical += field(prefix + "_path", path) + field(prefix + "_byte_length", str(len(data))) + field(prefix + "_sha256", sha(data))
            identity += f"{encode(path)}\t{'regular' if path in files else 'absent'}\t{len(data)}\t{sha(data)}\n"
        tree = "".join(f"{encode(path)}\t{1 if path == 'bin/executable' else 0}\t{len(files[path])}\t{sha(files[path])}\n" for path in sorted(files, key=encode))
        (inputs / "identity.tsv").write_text(identity); (inputs / "tree.tsv").write_text(tree)
        input_digest = sha(f"{sha(identity.encode())}\n{sha(tree.encode())}\n".encode())
        content_digest = sha(canonical)
        if tamper:
            (candidate / "中文/🙂.txt").chmod(0o600)
            (candidate / "中文/🙂.txt").write_bytes(b"different bytes, same supplied candidate digest")
            (candidate / "中文/🙂.txt").chmod(0o444)
        before = {path: (candidate / path).read_bytes() for path in files}
        helper = contents / "Helpers/PlanLoopVerifier/qemu-system-aarch64"
        runtime = contents / "Resources/Runtime/verifier/guest"
        args = [str(helper), "-machine", "virt", "-cpu", "cortex-a72", "-accel", "tcg,thread=single", "-m", "256M", "-nographic", "-monitor", "none", "-nic", "none", "-no-reboot",
                "-kernel", str(runtime / "vmlinuz-virt"), "-initrd", str(runtime / "initramfs.cpio.gz"), "-append", "console=ttyAMA0 rdinit=/init panic=-1 quiet loglevel=3",
                "-virtfs", f"local,path={candidate},mount_tag=planloop-candidate,security_model=none,readonly=on",
                "-virtfs", f"local,path={inputs},mount_tag=planloop-verifier-input,security_model=none,readonly=on"]
        if not no_scratch: args += ["-virtfs", f"local,path={scratch},mount_tag=planloop-scratch,security_model=none,readonly=off"]
        for key, value in [("id", "planloop.qemu.readonly.candidate.v1"), ("version", "1.1.0"), ("candidate-digest", content_digest), ("input-digest", input_digest)]:
            args += ["-fw_cfg", f"name=opt/planloop/verifier/{key},string={value}"]
        try:
            run = subprocess.run(args, env={"LC_ALL": "C", "LANG": "C"}, cwd=scratch, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
        except subprocess.TimeoutExpired as error:
            raise AssertionError("Guest timed out; boot output:\n" + (error.stdout or b"").decode(errors="replace")) from error
        lines = run.stdout.decode(errors="replace").splitlines()
        result_lines = [line.removeprefix("PLANLOOP_VERIFIER_RESULT_V1 ") for line in lines if line.startswith("PLANLOOP_VERIFIER_RESULT_V1 ")]
        if run.returncode != 0 or len(result_lines) != 1:
            raise AssertionError(f"{name}: boot/protocol failure: {run.returncode}\n" + run.stdout.decode(errors="replace"))
        result = json.loads(result_lines[0])
        assert result["status"] == ("FAIL" if tamper or no_scratch else "PASS"), (name, result, lines)
        assert all((candidate / path).read_bytes() == data for path, data in before.items()), "host candidate mutated"
        if not no_scratch:
            assert result["candidateTreeUnchanged"] and not result["mutationSucceeded"] and result["isolationProbePassed"] and result["networkAbsent"], result
            assert result["verificationInputDigest"] == input_digest
            assert (result["observedCandidateContentDigest"] == content_digest) != tamper
        print(json.dumps({"case": name, "phase": "COMPLETE", "status": result["status"]}), flush=True)
        return {"case": name, "exitStatus": run.returncode, "result": result, "hostCandidateUnchanged": True}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(); parser.add_argument("--contents", type=Path, required=True); parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args(); contents = args.contents.resolve()
    identity = verify(contents)
    results = [probe(contents, "GOOD_CONTENT_AND_HOSTILE_ISOLATION"), probe(contents, "ALTERED_CONTENT_SAME_EXPECTED_DIGEST", tamper=True), probe(contents, "MISSING_SCRATCH_FAIL_CLOSED", no_scratch=True)]
    evidence = {"schemaVersion": 1, "runtimeIdentity": identity, "cases": results, "claim": "REAL_LOCAL_FIXED_GUEST_ONLY_NOT_LIVE_CLOUD"}
    args.evidence.write_text(json.dumps(evidence, sort_keys=True, indent=2) + "\n")
    print(json.dumps({"cases": len(results), "status": "PASS", "evidence": str(args.evidence)}, sort_keys=True))
