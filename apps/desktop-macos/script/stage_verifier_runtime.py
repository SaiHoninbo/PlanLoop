#!/usr/bin/env python3
"""Build-time staging for prebuilt, reviewed verifier artifacts. No downloads.
Relocate/sign the private Mach-O closure, then hash the final bytes. The runtime
registry consumes only the exact-key manifest; provenance is separate data.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

PROFILE = "qemu-virt-direct-kernel-readonly-candidate-v2"
ID = "planloop.qemu.readonly.candidate.v1"
VERSION = "1.1.0"
POLICY = "readonly-candidate-v2"
QEMU = "Helpers/PlanLoopVerifier/qemu-system-aarch64"
LIBRARIES = "Frameworks/PlanLoopVerifier"
RUNTIME = "Resources/Runtime"


def command(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.STDOUT)


def sha(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def dependencies(path):
    own_id = command("/usr/bin/otool", "-D", str(path)).splitlines()[1:]
    return [line.strip().split(" (", 1)[0] for line in command("/usr/bin/otool", "-L", str(path)).splitlines()[1:]
            if line.strip().split(" (", 1)[0] not in own_id]


def rpaths(path):
    lines = command("/usr/bin/otool", "-l", str(path)).splitlines()
    values = []
    for index, line in enumerate(lines):
        if line.strip() == "cmd LC_RPATH":
            value = lines[index + 2].strip()
            values.append(value.split(" (offset", 1)[0].removeprefix("path "))
    return values


def system(dependency):
    return dependency.startswith(("/usr/lib/", "/System/Library/"))


def resolve(dependency, owner):
    if dependency.startswith("@loader_path/"):
        candidates = [owner.parent / dependency.removeprefix("@loader_path/")]
    elif dependency.startswith("@rpath/"):
        suffix = dependency.removeprefix("@rpath/")
        candidates = [Path(value.replace("@loader_path", str(owner.parent))) / suffix for value in rpaths(owner)]
    elif dependency.startswith("/"):
        candidates = [Path(dependency)]
    else:
        raise ValueError("unsupported private dependency: " + dependency)
    for candidate in candidates:
        if candidate.is_file(): return candidate.resolve()
    raise ValueError("unresolved private dependency: " + dependency)


def regular(path):
    if path.is_symlink() or not path.is_file() or path.resolve() != path:
        raise ValueError("artifact must be a canonical regular file: " + str(path))


def clean_xattrs(path):
    command("/usr/bin/xattr", "-c", str(path))


def json_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, sort_keys=True, separators=(",", ":")) + "\n")


def manifests(contents):
    runtime = contents / RUNTIME
    libs = contents / LIBRARIES
    entries = []
    for path in sorted(libs.iterdir()):
        regular(path)
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,180}\.dylib", path.name):
            raise ValueError("invalid library name")
        entries.append({"name": path.name, "sha256": sha(path)})
    if len(entries) > 128: raise ValueError("private closure too large")
    deps = runtime / "verifier/qemu-dependency-manifest.json"
    json_write(deps, {"schemaVersion": 1, "libraries": entries})
    json_write(runtime / "verifier-runtime-manifest.json", {
        "schemaVersion": 2, "verifierId": ID, "verifierVersion": VERSION,
        "verifierPolicyVersion": POLICY, "runtimeProfile": PROFILE,
        "qemuExecutableSha256": sha(contents / QEMU),
        "qemuDependencyManifestSha256": sha(deps),
        "guestKernelSha256": sha(runtime / "verifier/guest/vmlinuz-virt"),
        "guestInitrdSha256": sha(runtime / "verifier/guest/initramfs.cpio.gz"),
    })


def macos_version_tuple(value):
    if not re.fullmatch(r"\d+\.\d+(?:\.\d+)?", value):
        raise ValueError("invalid macOS version: " + value)
    parts = tuple(map(int, value.split(".")))
    return parts + (0,) * (3 - len(parts))


def minimum_macos(load_commands):
    values = []
    active = None
    for line in load_commands.splitlines():
        stripped = line.strip()
        if stripped.startswith("Load command "): active = None
        if stripped.startswith("cmd "): active = stripped.removeprefix("cmd ")
        if active == "LC_BUILD_VERSION" and stripped.startswith("minos "):
            values.append(stripped.removeprefix("minos "))
        if active == "LC_VERSION_MIN_MACOSX" and stripped.startswith("version "):
            values.append(stripped.removeprefix("version "))
    if not values or any(not re.fullmatch(r"\d+\.\d+(?:\.\d+)?", value) for value in values):
        raise ValueError("minimum macOS not proven")
    return max(values, key=macos_version_tuple)


def verify(contents, *, maximum_macos=None):
    contents = contents.resolve()
    runtime = contents / RUNTIME
    manifest = json.loads((runtime / "verifier-runtime-manifest.json").read_bytes())
    expected = {"schemaVersion", "verifierId", "verifierVersion", "verifierPolicyVersion", "runtimeProfile",
                "qemuExecutableSha256", "qemuDependencyManifestSha256", "guestKernelSha256", "guestInitrdSha256"}
    if set(manifest) != expected or manifest["schemaVersion"] != 2 or manifest["verifierId"] != ID or manifest["verifierVersion"] != VERSION or manifest["verifierPolicyVersion"] != POLICY or manifest["runtimeProfile"] != PROFILE:
        raise ValueError("invalid registry manifest")
    paths = {"qemuExecutableSha256": contents / QEMU,
             "qemuDependencyManifestSha256": runtime / "verifier/qemu-dependency-manifest.json",
             "guestKernelSha256": runtime / "verifier/guest/vmlinuz-virt",
             "guestInitrdSha256": runtime / "verifier/guest/initramfs.cpio.gz"}
    for key, path in paths.items():
        regular(path)
        if sha(path) != manifest[key]: raise ValueError("final artifact identity mismatch: " + key)
    deps = json.loads(paths["qemuDependencyManifestSha256"].read_bytes())
    if set(deps) != {"schemaVersion", "libraries"} or deps["schemaVersion"] != 1: raise ValueError("bad dependency manifest")
    names = [row["name"] for row in deps["libraries"]]
    libs = contents / LIBRARIES
    if len(names) != len(set(names)) or sorted(names) != sorted(p.name for p in libs.iterdir()): raise ValueError("library set mismatch")
    for row in deps["libraries"]:
        if set(row) != {"name", "sha256"} or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,180}\.dylib", row["name"]): raise ValueError("library entry rejected")
        path = libs / row["name"]
        regular(path)
        if sha(path) != row["sha256"]: raise ValueError("private library identity mismatch")
    targets = [contents / QEMU] + [libs / name for name in names]
    minimums = []
    for path in targets:
        load_commands = command("/usr/bin/otool", "-l", str(path))
        minimums.append(minimum_macos(load_commands))
        command("/usr/bin/codesign", "--verify", "--strict", str(path))
        if command("/usr/bin/lipo", "-archs", str(path)).strip() != "arm64": raise ValueError("unexpected Mach-O architecture")
        for dep in dependencies(path):
            if system(dep): continue
            if not dep.startswith("@loader_path/"): raise ValueError("unsealed load dependency: " + dep)
            actual = (path.parent / dep.removeprefix("@loader_path/")).resolve()
            if actual.parent != libs or actual.name not in names: raise ValueError("load dependency escapes closure")
        if any(not value.startswith("@loader_path") for value in rpaths(path)):
            raise ValueError("external runtime search path")
    minimum = max(minimums, key=macos_version_tuple)
    if maximum_macos is not None and macos_version_tuple(minimum) > macos_version_tuple(maximum_macos):
        raise ValueError(f"Verifier runtime requires macOS {minimum}; Desktop supports macOS {maximum_macos} and later")
    version = subprocess.check_output([str(contents / QEMU), "--version"], env={"LC_ALL": "C", "LANG": "C"}, text=True)
    return {"manifest": manifest, "libraryCount": len(names), "privateLibraryBytes": sum((libs / name).stat().st_size for name in names),
            "qemuBytes": (contents / QEMU).stat().st_size,
            "kernelBytes": paths["guestKernelSha256"].stat().st_size,
            "initrdBytes": paths["guestInitrdSha256"].stat().st_size,
            "qemuVersion": version.splitlines()[0],
            "minimumMacOS": minimum}


def stage(qemu, guest, contents):
    qemu = qemu.resolve(); guest = guest.resolve(); contents = contents.resolve()
    regular(qemu)
    closure = {}
    edges = {}
    pending = [qemu]
    while pending:
        owner = pending.pop()
        if owner in edges: continue
        edges[owner] = []
        for dep in dependencies(owner):
            if system(dep): continue
            resolved = resolve(dep, owner)
            if resolved.name in closure and closure[resolved.name] != resolved and sha(closure[resolved.name]) != sha(resolved):
                raise ValueError("private library basename collision")
            closure[resolved.name] = resolved
            edges[owner].append((dep, resolved.name))
            pending.append(resolved)
    # Only these verifier-owned staging locations may be replaced.
    for relative in ["Helpers/PlanLoopVerifier", LIBRARIES, RUNTIME + "/verifier"]:
        destination = contents / relative
        if destination.exists(): shutil.rmtree(destination)
        destination.mkdir(parents=True)
    targets = {qemu: contents / QEMU}
    for name, path in closure.items(): targets[path] = contents / LIBRARIES / name
    for source, dest in targets.items():
        shutil.copyfile(source, dest)
        os.chmod(dest, 0o755)
        clean_xattrs(dest)
        for dep, name in edges[source]:
            prefix = "@loader_path/../../Frameworks/PlanLoopVerifier/" if source == qemu else "@loader_path/"
            command("/usr/bin/install_name_tool", "-change", dep, prefix + name, str(dest))
        for value in rpaths(dest): command("/usr/bin/install_name_tool", "-delete_rpath", value, str(dest))
        if source != qemu: command("/usr/bin/install_name_tool", "-id", "@rpath/" + dest.name, str(dest))
    for name in ["vmlinuz-virt", "initramfs.cpio.gz"]:
        source = guest / name; regular(source)
        dest = contents / RUNTIME / "verifier/guest" / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest); os.chmod(dest, 0o644)
    # Inner code first, then the helper. All manifest hashes are post-signing.
    for path in sorted((contents / LIBRARIES).iterdir()) + [contents / QEMU]:
        command("/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", str(path))
    manifests(contents)
    provenance = {"schemaVersion": 1, "sourceQemuSha256": sha(qemu),
                  "privateSources": [{"name": name, "sourcePath": str(path), "sourceSha256": sha(path)} for name, path in sorted(closure.items())],
                  "signing": "AD_HOC_LOCAL_ONLY", "minimumOSClaim": "HOST_LOCAL_NOT_MACOS14_RELEASE", "verification": verify(contents)}
    json_write(contents / RUNTIME / "verifier-build-provenance.json", provenance)
    return provenance["verification"]


def copy_presealed(source, contents, *, maximum_macos=None):
    # Validate the complete closure and its deployment floor before copying.
    verify(source, maximum_macos=maximum_macos)
    for relative in ["Helpers/PlanLoopVerifier", LIBRARIES, RUNTIME + "/verifier"]:
        destination = contents / relative
        if destination.exists(): shutil.rmtree(destination)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(source / relative, destination)
    for relative in ["verifier-runtime-manifest.json", "verifier-build-provenance.json"]:
        shutil.copyfile(source / RUNTIME / relative, contents / RUNTIME / relative)
    return verify(contents, maximum_macos=maximum_macos)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--contents", required=True, type=Path)
    parser.add_argument("--qemu", type=Path)
    parser.add_argument("--guest", type=Path)
    parser.add_argument("--presealed-contents", type=Path)
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument("--maximum-macos", help="Maximum deployment floor for a presealed or verified closure")
    args = parser.parse_args()
    contents = args.contents.resolve()
    if args.verify_only:
        result = verify(contents, maximum_macos=args.maximum_macos)
    elif args.presealed_contents:
        result = copy_presealed(args.presealed_contents.resolve(), contents, maximum_macos=args.maximum_macos)
    elif args.qemu and args.guest and args.maximum_macos is None:
        result = stage(args.qemu, args.guest, contents)
    else:
        parser.error("provide presealed contents, --verify-only, or exact qemu and guest artifacts without --maximum-macos")
    print(json.dumps(result, sort_keys=True))
