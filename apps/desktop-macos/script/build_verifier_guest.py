#!/usr/bin/env python3
"""Build a deterministic fixed-function initrd from preacquired pinned sources.
This packaging tool has no network or dependency installer and is never run by
Desktop runtime. Kernel package and Alpine initramfs versions may differ only
because the initramfs supplies userspace; all selected modules match the kernel.
"""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import stat
import struct

MODULES = {
    "kernel/fs/9p/9p.ko.gz", "kernel/net/9p/9pnet.ko.gz",
    "kernel/net/9p/9pnet_virtio.ko.gz", "kernel/fs/netfs/netfs.ko.gz",
    "kernel/drivers/firmware/qemu_fw_cfg.ko.gz", "kernel/drivers/virtio/virtio_mmio.ko.gz",
}

def sha(data):
    return hashlib.sha256(data).hexdigest()


def newc(rows):
    output = bytearray()
    for ino, (name, mode, data) in enumerate(rows + [("TRAILER!!!", stat.S_IFREG, b"")], 1):
        encoded = name.encode() + b"\0"
        fields = [ino, mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(encoded), 0]
        output += b"070701" + b"".join(f"{value:08x}".encode() for value in fields)
        output += encoded
        output += b"\0" * ((-len(output)) % 4)
        output += data
        output += b"\0" * ((-len(output)) % 4)
    return bytes(output)


def build(userspace, kernel_package, harness, output):
    # Input roots must already be extracted verified official artifacts.
    rows = {}
    for path in sorted(userspace.rglob("*")):
        name = path.relative_to(userspace).as_posix()
        if name == "init" or name.startswith(("lib/modules/", "usr/lib/modules/")) or name in ("lib/modules", "usr/lib/modules"):
            continue
        mode = path.lstat().st_mode
        if stat.S_ISREG(mode): data = path.read_bytes()
        elif stat.S_ISLNK(mode): data = os.readlink(path).encode()
        elif stat.S_ISDIR(mode): data = b""
        else: continue  # /dev is populated with devtmpfs at boot.
        rows[name] = (mode, data)
    versions = sorted((kernel_package / "lib/modules").iterdir())
    if len(versions) != 1: raise ValueError("exactly one kernel version required")
    version = versions[0]
    # The verified Alpine minirootfs keeps /lib as a real directory rather
    # than linking it to /usr/lib. kmod therefore discovers guest modules
    # under /lib/modules, matching the paths used by the init harness.
    prefix = "lib/modules/" + version.name
    rows["lib/modules"] = (stat.S_IFDIR | 0o755, b"")
    rows[prefix] = (stat.S_IFDIR | 0o755, b"")
    for name in sorted(MODULES):
        path = version / name
        if not path.is_file() or path.is_symlink(): raise ValueError("module unavailable: " + name)
        relative = prefix + "/" + name
        for parent in Path(relative).parents:
            if str(parent) != ".": rows.setdefault(str(parent), (stat.S_IFDIR | 0o755, b""))
        rows[relative] = (stat.S_IFREG | 0o644, path.read_bytes())
    deps = (version / "modules.dep").read_text()
    selected = [line for line in deps.splitlines() if line.split(":", 1)[0] in MODULES]
    if len(selected) != len(MODULES): raise ValueError("module dependency closure incomplete")
    for line in selected:
        if any(dep not in MODULES for dep in line.split(":", 1)[1].split()):
            raise ValueError("unclosed module dependency")
    rows[prefix + "/modules.dep"] = (stat.S_IFREG | 0o644, ("\n".join(selected) + "\n").encode())
    for name in ["modules.alias", "modules.softdep", "modules.builtin", "modules.builtin.modinfo"]:
        if (version / name).is_file(): rows[prefix + "/" + name] = (stat.S_IFREG | 0o644, (version / name).read_bytes())
    # Delete binary caches: kmod uses the filtered text dependency closure.
    rows["init"] = (stat.S_IFREG | 0o755, harness.read_bytes())
    cpio = newc([(name, *rows[name]) for name in sorted(rows)])
    initrd = gzip.compress(cpio, compresslevel=9, mtime=0)
    output.mkdir(parents=True, exist_ok=True)
    kernel = (kernel_package / "boot/vmlinuz-virt").read_bytes()
    (output / "vmlinuz-virt").write_bytes(kernel)
    (output / "initramfs.cpio.gz").write_bytes(initrd)
    manifest = {"schemaVersion": 1, "kernelVersion": version.name, "modules": sorted(MODULES),
                "harnessSha256": sha(harness.read_bytes()), "kernelSha256": sha(kernel),
                "initrdSha256": sha(initrd), "initrdUncompressedByteLength": len(cpio),
                "initrdByteLength": len(initrd), "function": "candidate-content-identity-and-readonly-tree-integrity-only"}
    (output / "guest-build-provenance.json").write_text(json.dumps(manifest, sort_keys=True, indent=2) + "\n")
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--userspace", required=True, type=Path)
    parser.add_argument("--kernel-package", required=True, type=Path)
    parser.add_argument("--harness", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.userspace.resolve(), args.kernel_package.resolve(), args.harness.resolve(), args.output.resolve()), sort_keys=True))
