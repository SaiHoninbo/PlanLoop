# Local Verifier Runtime Artifact Closure V1

Updated: 2026-10-05 (Asia/Taipei). This records the locally authorized artifact
closure. It does not authorize deployment, publication, credentials, repository
commit/push, or Cloud/production mutations.

## Checkpoint and evidence ceiling

| Node | Result |
| --- | --- |
| Official QEMU source signature | VERIFIED with pinned release-key fingerprint |
| Darwin arm64 QEMU build and private library closure | PASS_LOCAL |
| Fixed Linux AArch64 guest boot, mounts, PASS/FAIL and hostile probes | PASS_LOCAL |
| Final packaged artifact hashes and nested ad hoc signatures | PASS_LOCAL |
| Formal Swift product caller using the actual packaged QEMU/guest | PASS_LOCAL_WITH_REAL_RUNTIME_AND_FIXTURE_AUTHORITY |
| Authenticated live Cloud product E2E | NOT_PROVEN |
| Generic project TEST execution or functional correctness | NOT_PROVEN |
| TEST Evidence publication, Custody mutation and Fast Path | NOT_DONE / OFF |
| Internal production on company Apple Silicon Macs | Requires authenticated live acceptance |

The product caller test uses the real `CandidateBoundVerifierProductV1`, E1
readback, full materializer, product registry and QEMU process. Its Cloud
readAuthority closure returns an explicitly labelled local V2 authority fixture.
Each successful case requires fresh authority readback before and after the run.
This proves the local product execution path; it does not prove authenticated
Cloud transport or production authority.

The verifier has one fixed function: **Candidate Content Identity V1 and full
candidate-tree integrity, plus mount/network isolation checks**. It never runs
candidate code or a Goal-provided command. A PASS is not an arbitrary Goal TEST
or a project unit-test result. Baseline and binary-patch identities originate in
the validated host input; the guest hashes the actual changed-file bytes and
reads the complete final tree, including untouched baseline files and Git
executable bits.

## Sources and build records

QEMU 11.1.2 official source archive SHA-256:

```text
731b5681e4bb18be313231579b8efd0296c5b015fa36dc533874b639ba838016
```

Pinned primary release-key fingerprint:

```text
CEACC9E15534EBABB82D3FA03353C9CEF108B584
```

The OpenPGP v4 RSA signature was verified against this fingerprint and the
archive bytes. Independent readonly review reconstructed the signature input
and obtained OpenSSL `Verified OK`. Build configuration, compiler/SDK, source
hashes, signature/key hashes and the actual temporary Meson diff are retained
under `/private/tmp/planloop-verifier-runtime-closure-v1/provenance`.

The headless build targets `aarch64-softmmu`, uses TCG only, and enables the Darwin
9P backend. Temporary source changes exclude upstream QEMU tests from runtime
configuration and unavailable Apple PV graphics from this headless build.
They are recorded as an actual diff; they are not unreported upstream changes.
No reproducible-build claim is made.

The minimal guest combines pinned Alpine userspace with the exact matching
Linux 6.18.54 modules. Its builder creates deterministic newc/gzip data with
mtime zero and embeds the product harness. The source archives, archive hashes,
kernel configuration, selected module set, harness and recipe hashes are joined
to the output hashes in `guest-source-and-build.json`.

Alpine acquisition and local byte pinning are recorded separately from signature
verification. Alpine package/repository signatures were not verified in this
closure. The earlier minirootfs download is not an input to the final minimal
initrd. Official QEMU source, local notices and a 33-library inventory are
retained; complete release source/license closure is not proven.

## Product-owned runtime profile

```text
verifierId            = planloop.qemu.readonly.candidate.v1
verifierVersion       = 1.1.0
verifierPolicyVersion = readonly-candidate-v2
runtimeProfile        = qemu-virt-direct-kernel-readonly-candidate-v2
manifestSchemaVersion = 2
```

The explicit version/policy update distinguishes the implemented fixed guest
function and direct-kernel boot profile from the previous placeholder profile.
Old or unregistered tuples reject; a Goal cannot select artifact paths/hashes,
CPU, boot assets, network, mounts, arbitrary commands or host executables.

Fixed runtime parameters:

- `virt` machine, `cortex-a72`, single-thread TCG, 256 MiB RAM.
- Product-pinned Linux kernel and initrd; `rdinit=/init`, bounded host timeout.
- Candidate 9P export read-only; private scratch read/write; input descriptor
  read-only. Virtio PCI support is built into the selected kernel.
- No NIC or monitor; no host home, Keychain or repository export.
- No interactive guest stdin. The fixed harness exits by poweroff.

## Bundle and identity seal

| Artifact | Fixed bundle location |
| --- | --- |
| QEMU executable | `Contents/Helpers/PlanLoopVerifier/qemu-system-aarch64` |
| 33 private dylibs | `Contents/Frameworks/PlanLoopVerifier` |
| Guest kernel | `Contents/Resources/Runtime/verifier/guest/vmlinuz-virt` |
| Guest initrd | `Contents/Resources/Runtime/verifier/guest/initramfs.cpio.gz` |
| Dependency manifest | `Contents/Resources/Runtime/verifier/qemu-dependency-manifest.json` |
| Registry manifest | `Contents/Resources/Runtime/verifier-runtime-manifest.json` |

Every private Mach-O dependency resolves within the packaged `@loader_path`
closure. No Homebrew load path or external runtime search path remains. Code
is signed inside out with a local ad hoc identity, and hashes are calculated
from the final signed bytes. The enclosing app is signed afterward and the
inner hashes/signatures are checked again. No `--deep` signing is used.

The maximum actual Mach-O minimum OS of this historical closure is
**macOS 27.0**. M2-C targets internal production on company Apple Silicon
Macs running the current stable macOS. The Desktop bundle declares macOS
27.0 as its deployment floor. Packaging rejects a Verifier closure with
a higher minimum before staging and verifies the signed closure again
after staging. Validate the actual bundle on the company Mac. Prior local
fixture results do not grant Cloud authority.

Use upstream-maintained executables and trusted guest materials where a
reviewed closure is available. Retained, digest-pinned artifacts can be
reused for local evidence. Formal use requires the existing Cloud approval
for the exact executable, dependency manifest, kernel, and initrd digests.

The local `.app` records `DIRTY_UNCOMMITTED` source state plus source-file hashes.
It is a verifier artifact bundle, not a complete installable Desktop release or
an exact committed-source candidate. The existing production packaging seam
can copy and revalidate this presealed closure at build time. It never downloads
or discovers a runtime on application startup.

Final runtime identities:

```text
QEMU:
1f0d5c3845bbfd440606f7b0bd7dfcf4c5e77dd90ce43a64ba861819464989f7

Private dependency manifest:
ca85cc2398cf7161e79ba5a191cf41a04c83928320b72fbf709af1b9eeb462ce

Kernel:
29de2da2ea7aa1d95da37c947278caca65ef3ad211dbb92ac75a6b962f96d0d2

Initrd:
cb12774dc8ead498f392dda9fa080c7021624a777d8f318623d61f723f091bfc
```

## Runtime and hostile verification

The guest recomputes the existing identity serializer from observed changed-file
lengths and hashes, including Unicode, binary, zero-byte and absent/deleted
entries. A separate complete-tree manifest checks untouched baseline files and
executable-bit identities. The host checks the complete tree again after QEMU.
Short-lived descriptors are private local data and are removed after the run.
No candidate raw bytes enter Desktop terminal-context persistence.

Mutation probes attempt overwrite, append, remove, rename, chmod, new files,
directories, child-process writes and client-side remount/write. Results are
measured from actual before/after tree, mode and existence changes. Command
success alone is not effective mutation evidence. All stdin is `/dev/null` and
remove/rename probes use noninteractive flags. Probe paths are chosen from at
most 64 absent slots; if all slots are occupied, the harness conservatively
returns `PROBE_LOCATION_UNAVAILABLE` rather than accepting an untested probe.

Network checks require no non-loopback interface and no IPv4 route entries;
both empty and header-only proc route files are valid empty observations. They
do not infer absence from pseudo-file stat size. The fixed QEMU launch has no
network backend.

The host output reader has one drain owner through EOF and publishes completion
only after the final bytes are read. Serial CRLF is split by newline scalars,
not Swift Character comparison. Duplicate, oversized, malformed or unexpected
protocol data reject. Cancellation and timeout stop QEMU before cleanup.

### Actual execution cases

| Case | Expected and observed result |
| --- | --- |
| Good content, readonly 0444 files and an existing probe-like name | PASS; no host mutation |
| Altered bytes with the same supplied expected candidate digest | FAIL; observed digest differs |
| Missing scratch export | FAIL closed |
| Swift formal product MODIFY | PASS |
| Swift formal product Unicode/binary ADD | PASS |
| Swift formal product zero-byte file | PASS |
| Swift formal product DELETE | PASS |
| Swift formal product RENAME | PASS |

The affected Swift suites passed **30 tests**, including actual QEMU product
execution, CRLF regression, artifact/dependency drift, descriptor and observed
identity drift, network rejection, cancellation, output bounds and authority
freshness/mismatch. Host test invocation used `--disable-sandbox` because the
SwiftPM test environment requires it; this does not change product policy.
No Cloud/Custody/Acceleration full suite was rerun.

Evidence is retained as `real-guest-probes.json`, `swift-real-product.json`,
packaging/signature readbacks and the final artifact closure record in the
private temporary staging directory. It remains local execution evidence and
is not a Cloud EvidenceItem or an acceleration proof.
