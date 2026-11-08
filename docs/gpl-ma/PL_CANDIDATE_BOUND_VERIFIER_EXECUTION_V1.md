# Candidate-Bound Verifier Execution V1

This source seam joins a current Cloud contract and exact retained terminal
candidate to a packaging-owned verifier implementation. Local tests use a
synthetic application bundle and a mocked process; they do not prove a real
QEMU product runtime.

## Boundaries

- `CandidateVerifierMaterializerV1` accepts the already registered local
  `RepoRoot`, verifies its live Git root and normalized `origin` against that
  registration, and requires the exact baseline commit to exist in that repo.
  It rebuilds the complete baseline tree from that commit in a private local
  clone, verifies the checked-out blobs, and applies only a patch whose exact
  path set matches the escrow changed-path set.
- The final filesystem tree is checked against Git index blob identities and
  modes. Unchanged baseline files must remain byte-identical; changed files
  must match the exact escrow bytes; deleted and rename-source paths must be
  absent. Patch paths outside the accepted set, missing commits, unsupported
  baseline modes, and any output mismatch fail closed. The `.git` metadata is
  removed before the full read-only tree is passed to QEMU.
- Before a verifier starts, the materializer recomputes
  `CandidateContentIdentityV1` from the baseline commit, exact binary patch,
  and exact changed-file bytes.
- Deleted paths are represented as empty candidate entries and removed from
  the complete tree. Renames require an explicit deleted source path and a
  supported renamed destination. Baseline symlinks/submodules, unsupported
  modes, path escapes, and normalization collisions fail closed.
- `ProductVerifierRuntimeRegistryV1` reads the fixed manifest from the
  application's `Resources/Runtime/verifier-runtime-manifest.json`, reusing
  `BundleRuntimeLocator`. The manifest has exact versioned keys, verifier
  tuple, runtime profile, and executable/image SHA-256 identities. Paths are
  fixed by product source, never supplied by a Goal or Cloud JSON.
- `RegisteredVerifierResolverV1` accepts the tuple
  `planloop.qemu.readonly.candidate.v1` / `1.0.0` /
  `readonly-candidate-v1`, exactly one functional parameter `timeoutMs`
  (100–300000), and expected `status=PASS`. Goal-supplied executable paths,
  hashes, guest paths, mount/network policy, commands, and unknown parameters
  are rejected. `freeFormCommand` is always rejected.
- `QemuReadonlyVerifierRunnerV1` reuses `ManagedProcess`, checks the exact
  QEMU and guest-image digests, exposes the candidate through a read-only
  virtfs mount, exposes a separate writable scratch mount, bounds output, and
  accepts only the deterministic `PLANLOOP_VERIFIER_RESULT_V1` record.
  The profile includes `-nic none`. Mount paths containing comma/LF/CR are
  rejected before process creation; each run has its own private scratch
  directory. These source checks do not prove actual guest isolation.
- `VerifierResultV1` is a bounded local result. It is not Cloud Test Evidence,
  authority, a checkpoint, or a fast-path decision.

## Formal product composition

After validated terminal proof, lease terminal release, successful Cloud Job
result persistence, and bounded context retention, `DesktopStore` schedules
`CandidateBoundVerifierProductV1`. An in-memory queue retains up to 32 exact
contexts while another candidate is being verified; duplicate/conflicting
job/run facts cannot overwrite one another.

`DesktopIdentityLifecycleService` first rejoins the live Cloud repository
discovery and exact DeviceRepositoryLocation with the selected local RepoRoot
(logical repository, normalized remote, default branch, canonical path hash).
It then calls the capability-authenticated, no-store GET:

`/v1/control-capabilities/goal-repo-bindings/current/:sessionId/candidate-verifier?jobId=...&executionRunId=...`

The Cloud service composes only existing authorities: active session,
membership/device/repository assignment, current GoalRepoBinding, immutable
GoalVersion contract bytes and digest, completed Job result, and immutable
WriterLease terminal ledger. It performs no writes and adds no schema.
The existing binding readback V1/V2 response shapes remain unchanged.

The Desktop caller validates the complete Goal/version/binding/session/
membership/device/Job/run/lease/epoch/fencing/terminal/candidate tuple. It
opens only that E1 object using the existing verified local readback, derives
deletion state from its unchanged patch in a private baseline index, and
passes the exact bytes to the frozen full-tree materializer. Raw bytes remain
inside the short-lived callback and are cleared on exit, not retained in the
terminal context or result. A second fresh authority read must equal the
initial snapshot before bounded local results are accepted.

The caller supports V1 criteria and explicitly selected V2 TEST obligations.
V2 uses `verificationPolicy.executableVerifierBindingsV1` inside the existing
immutable GoalVersion contract. Each selection references one exact applicable
proof obligation and reuses `GoalVerificationContract`. Cloud projects
`criterionId = obligationId` plus the exact claim correlation; Desktop executes
all explicitly selected V2 contracts and rejects unsupported selections before
opening E1. The result retains the obligation/claim identifiers, and the second
fresh Cloud read must match these mappings too. Semantic prose and TEST alone
remain non-executable: absent explicit bindings still produce
`CANDIDATE_VERIFIER_CONTRACT_UNAVAILABLE`. See
[the V2 mapping contract](PL_V2_EXECUTABLE_VERIFIER_MAPPING_V1.md).

## Deliberate proof ceiling

This phase does not download, install, package, update, or distribute QEMU or
guest images. It does not enable ACC-2 or general ACC-3 reduction, activate a
fast path, or touch Custody, schema, dependencies, push, deploy, or production
state. The current local source contains a Desktop caller and a Cloud
Candidate Integrity Evidence producer/readback path. The producer requires an
approved runtime configuration and signed Desktop proof; source wiring does
not establish a live Cloud write or receipt.
If the required QEMU or guest image is not
already present in the product bundle with the exact packaging-owned digest, the runtime lane remains
blocked at `RUNTIME_DISTRIBUTION_MATERIAL_GATE`.

The candidate review retains exact evidence as a shadow reuse proposal. It
does not suppress Normal QEMU execution. The review reports
activationDisposition = NOT_PROVEN and executionControl = NONE; candidate
evidence availability alone does not establish reuse quality, regression
safety, or an ACC Fast Path. Candidate Integrity proof does not create general
product TEST Evidence.

The Desktop caller and Cloud GET/POST routes are source-wired, with fixture
coverage for HTTP, authority, E1, and mocked QEMU behavior. No authenticated
live Cloud join, approved packaged QEMU/image, bootable guest, real product
execution, live Candidate Integrity receipt, general TEST Evidence production,
Custody POST, or production result is claimed. No runtime artifacts are
installed by this phase. Missing package artifacts fail before candidate
materialization. Fixture PASS cannot promote product runtime proof.

The canonical Cloud workspace typecheck resolves an incomplete installed
shared-contracts projection in this environment. Its index references new
exports, but the corresponding new declaration/module files are absent from
the installed pnpm package copy. Workspace dist contains those files.
Source-mapped validation is reported separately; no dependency reinstall or
lockfile mutation is performed.
