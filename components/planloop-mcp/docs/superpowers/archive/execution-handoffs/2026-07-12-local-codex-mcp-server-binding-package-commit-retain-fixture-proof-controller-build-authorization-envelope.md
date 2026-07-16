# COMMIT_RETAIN_FIXTURE_PROOF_CONTROLLER_BUILD_AUTHORIZATION_ENVELOPE

## Envelope state

```yaml
artifact: COMMIT_RETAIN_FIXTURE_PROOF_CONTROLLER_BUILD_AUTHORIZATION_ENVELOPE
formal_state: FIXTURE_PROOF_CONTROLLER_BUILD_AUTHORIZATION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
controller_source_materialized: false
fault_injection_source_materialized: false
controller_binary_built: false
fault_injection_binary_built: false
fixture_roots_created: false
fixture_proof_executed: false
evidence_created: false
binding_package_rebuild_retry_authorized: false
binding_package_mutation: false
phase_1_execution_authorized: false
codex_or_mcp_invocation: false
b1_rerun_authorized: false
git_stage_commit_push: false
```

This envelope belongs to lane
`2_local_codex_mcp_disposable_capability`. It defines a synthetic
commit/retain fixture-proof controller only. It is not the lane-3 bounded
procedure runner, does not dispatch arbitrary procedures, and does not
authorize any fixture, writer, package, Phase 1, B1, Codex/MCP, or Git action.

## Immutable proof inputs

```yaml
fixture_proof_envelope:
  path: docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-fixture-proof-authorization-envelope.md
  byte_length: 18116
  sha256: fe6addb9daa0e0bbfcaf5715c2e03a3513bce0bebc17986bfc3ca611da123eb0
  mutation_forbidden: true

writer_binary:
  realpath: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  file_type: REGULAR_FILE
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"
  invocation_before_identity_revalidation: forbidden

writer_build_attestation:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/evidence/commit-retain-writer-build-attestation.json
  byte_length: 4434
  sha256: 1950075a60b13e09d2bab713197416fb8fe3b29be28fe56def8f351fb499e253
  state: IMMUTABLE_BUILD_EVIDENCE
  mutation_forbidden: true

writer_source:
  byte_length: 20479
  sha256: 9398ea767b5c17bcf8df383339e14a759febb8e48922087b35e1c1351308112a
  mutation_forbidden: true
```

Before a separate execution authorization is issued, the controller must
revalidate all four input identities, the writer realpath, regular-file type,
device, inode, mode, and the writer attestation's internal bindings. Any
mismatch is `BLOCKED_FAIL_CLOSED` before controller build-root creation.

At fixture-proof execution time, the controller must also capture the exact
realpath, regular-file type, mode, device, inode, byte length, and SHA-256 of
the already-built fault-injection library before creating any fixture root.
The captured writer and shim identities are revalidated immediately before
each writer spawn. The writer identity must equal the immutable values above;
the shim identity must equal the exact post-build binary identity bound by the
separate fixture-proof authorization. A path-only `access()` check is not an
identity binding and is forbidden.

## Exact disposable controller build paths

```yaml
controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712

controller_source_path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/src/fixture-proof-controller.c
controller_binary_path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/bin/fixture-proof-controller
fault_injection_source_path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/src/fault-injection-shim.c
fault_injection_binary_path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/bin/fault-injection-shim.dylib
controller_evidence_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/evidence
controller_tmp_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/build

preconditions:
  controller_build_root_absent: required
  controller_source_path_absent: required
  controller_binary_path_absent: required
  fault_injection_source_path_absent: required
  fault_injection_binary_path_absent: required
  controller_evidence_root_absent: required
  controller_tmp_root_absent: required
```

No path above may be replaced by a caller-supplied path. The controller build
root is separate from the existing writer build root and from every fixture
root. This envelope does not create any of these paths.

## Embedded controller source authority

The controller source is the exact UTF-8 byte sequence between the `c` fence
markers below, including the fence-adjacent leading LF and final LF, and
excluding the Markdown fence markers. No normalization, formatting, source
fallback, YAML reserialization, or line-ending conversion is permitted.

```yaml
controller_source:
  authority: EMBEDDED_EXACT_BYTES
  encoding: UTF8_LITERAL_CODE_BLOCK_CONTENT_WITH_FENCE_ADJACENT_LEADING_LF
  normalization: forbidden
  byte_length: 51775
  sha256: 392051be57aaf80fc10c96a45addb1e99296a1f304fd0d6cbad1b2c7b5f670e8
  materialized_before_authorization: false
```

```c
#define _DARWIN_C_SOURCE 1
#include <CommonCrypto/CommonDigest.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/stdio.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <sys/xattr.h>
#include <unistd.h>

static const char *const fixture_base = "/private/tmp/planloop-commit-retain-writer-fixture-proof.20260712";
static const char *const writer_path = "/private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer";
static const char *const shim_path = "/private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/bin/fault-injection-shim.dylib";
static const char *const evidence_base = "/private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence";
static const char *const controller_home = "/private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712";
static const char *const controller_tmp_root = "/private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/build";
static const char *const controller_source_path = "/private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/src/fixture-proof-controller.c";
static const char *const fault_source_path = "/private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/src/fault-injection-shim.c";
static const char *const controller_static_review_path = "/private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/evidence/controller-static-review.json";
static const char *const fault_static_review_path = "/private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/evidence/fault-injection-static-review.json";
static const char *const gate_sha256 = "71aad81fe836fcdb7c3e57fd6fc3ae59f0db51a8e0317d5ffa42cfbb65c1d44c";
static const char *const build_envelope_sha256 = "49ec26402d103f648d1c6a0fe14da0f4b161b15fdca4c5ad45158b8e45b008d7";
static const char *const writer_source_sha256 = "9398ea767b5c17bcf8df383339e14a759febb8e48922087b35e1c1351308112a";
static const char *const writer_attestation_sha256 = "1950075a60b13e09d2bab713197416fb8fe3b29be28fe56def8f351fb499e253";
static const char *const writer_expected_sha256 = "0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815";
static const uint64_t writer_expected_length = 35864;
static const dev_t writer_expected_device = (dev_t)16777231;
static const ino_t writer_expected_inode = (ino_t)162316995;
static const mode_t bound_executable_mode = (mode_t)0755;

typedef struct { dev_t device; ino_t inode; } Identity;
typedef struct {
  Identity identity;
  uint64_t length;
  uint64_t mode;
  uint64_t uid;
  uint64_t gid;
  uint64_t flags;
  char acl_sha256[65];
  char xattr_sha256[65];
} MetadataRecord;
typedef struct {
  Identity identity;
  uint64_t length;
  uint64_t mode;
  char sha256[65];
} FileIdentity;
typedef struct { uint32_t operation; uint32_t phase; uint32_t ordinal; int32_t error_number; } FaultPlan;

enum { PHASE_PRE_COMMIT = 1, PHASE_POST_COMMIT = 2 };
enum { FAULT_NONE = 0, FAULT_FSYNC = 1, FAULT_UNLINKAT = 2, FAULT_RENAMEATX = 3, FAULT_FSTATAT = 4, FAULT_READ = 5 };

static const char *const scenario_names[] = {
  "success", "target-drift-after-post", "displaced-preimage-drift",
  "target-symlink-replacement", "displaced-symlink-replacement",
  "no-clobber-revalidation", "target-file-fsync-failure",
  "unlink-failure-before-removal", "rollback-failure",
  "parent-directory-fsync-failure", "final-target-hash-failure",
  "final-target-metadata-failure", "displaced-absence-failure",
  "temporary-absence-failure"
};

static int fail_operation(const char *operation) {
  fprintf(stderr, "BLOCKED_FAIL_CLOSED:%s:%s\n", operation, strerror(errno));
  return 2;
}

static int exact_name(const char *name) {
  return name != NULL && name[0] != '\0' && strcmp(name, ".") != 0 && strcmp(name, "..") != 0 && strchr(name, '/') == NULL;
}

static int require_absent(const char *path) {
  struct stat state;
  if (lstat(path, &state) == 0) { errno = EEXIST; return fail_operation("preexisting_bound_path"); }
  if (errno != ENOENT) return fail_operation("bound_path_absence_check");
  return 0;
}

static int parent_identity_matches(int parent_fd, Identity expected) {
  struct stat state;
  return fstat(parent_fd, &state) == 0 && S_ISDIR(state.st_mode) &&
         state.st_dev == expected.device && state.st_ino == expected.inode;
}

static int require_parent_identity(int parent_fd, Identity expected) {
  if (parent_identity_matches(parent_fd, expected)) return 0;
  errno = EBUSY;
  return fail_operation("parent_directory_identity");
}

static int mkdir_exact(const char *path) {
  if (mkdir(path, 0700) != 0) return fail_operation("mkdir_bound_fixture_root");
  return 0;
}

static int write_all(int fd, const unsigned char *bytes, size_t length) {
  size_t offset = 0;
  while (offset < length) {
    ssize_t written = write(fd, bytes + offset, length - offset);
    if (written <= 0) return fail_operation("write_bound_fixture");
    offset += (size_t)written;
  }
  return 0;
}

static int create_exact_file(int parent_fd, const char *name, const char *contents, mode_t mode) {
  if (!exact_name(name)) { errno = EINVAL; return fail_operation("fixture_name"); }
  int fd = openat(parent_fd, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode);
  if (fd < 0) return fail_operation("create_bound_fixture_file");
  int result = write_all(fd, (const unsigned char *)contents, strlen(contents));
  if (result == 0 && fsync(fd) != 0) result = fail_operation("fixture_file_fsync");
  int saved = errno;
  close(fd);
  errno = saved;
  return result;
}

static int set_fixture_xattr(int parent_fd, const char *name) {
  int fd = openat(parent_fd, name, O_WRONLY | O_NOFOLLOW);
  if (fd < 0) return fail_operation("open_fixture_xattr_target");
  static const char value[] = "PLANLOOP_FIXTURE_XATTR_V1";
  int result = fsetxattr(fd, "com.planloop.fixture", value, sizeof(value) - 1, 0, 0);
  if (result != 0) result = fail_operation("set_fixture_xattr");
  if (result == 0 && fsync(fd) != 0) result = fail_operation("fixture_xattr_fsync");
  int saved = errno;
  close(fd);
  errno = saved;
  return result;
}

static int copy_acl_opaque(int parent_fd, const char *source_name, const char *target_name) {
  int source_fd = openat(parent_fd, source_name, O_RDONLY | O_NOFOLLOW);
  int target_fd = openat(parent_fd, target_name, O_WRONLY | O_NOFOLLOW);
  if (source_fd < 0 || target_fd < 0) {
    int saved = errno;
    if (source_fd >= 0) close(source_fd);
    if (target_fd >= 0) close(target_fd);
    errno = saved;
    return fail_operation("open_fixture_acl_pair");
  }
  acl_t acl = acl_get_fd(source_fd);
  if (acl == NULL) {
    int saved = errno;
    close(source_fd);
    close(target_fd);
    if (saved == ENOATTR || saved == EINVAL || saved == ENOTSUP) return 0;
    errno = saved;
    return fail_operation("get_fixture_acl");
  }
  int result = acl_set_fd(target_fd, acl);
  int saved = errno;
  acl_free(acl);
  if (result != 0) {
    close(source_fd);
    close(target_fd);
    errno = saved;
    return fail_operation("set_fixture_acl");
  }
  if (fsync(target_fd) != 0) result = fail_operation("fixture_acl_fsync");
  close(source_fd);
  close(target_fd);
  return result;
}

static int copy_xattrs_opaque(int parent_fd, const char *source_name, const char *target_name) {
  int source_fd = openat(parent_fd, source_name, O_RDONLY | O_NOFOLLOW);
  int target_fd = openat(parent_fd, target_name, O_WRONLY | O_NOFOLLOW);
  if (source_fd < 0 || target_fd < 0) {
    int saved = errno;
    if (source_fd >= 0) close(source_fd);
    if (target_fd >= 0) close(target_fd);
    errno = saved;
    return fail_operation("open_fixture_xattr_pair");
  }
  ssize_t names_length = flistxattr(source_fd, NULL, 0, XATTR_NOFOLLOW);
  if (names_length < 0) {
    int saved = errno;
    close(source_fd);
    close(target_fd);
    if (saved == ENOATTR || saved == ENOTSUP) return 0;
    errno = saved;
    return fail_operation("list_fixture_xattrs");
  }
  char *names = names_length == 0 ? NULL : calloc(1, (size_t)names_length);
  if (names_length > 0 && names == NULL) {
    close(source_fd);
    close(target_fd);
    errno = ENOMEM;
    return fail_operation("allocate_fixture_xattrs");
  }
  int result = 0;
  if (names_length > 0 && flistxattr(source_fd, names, (size_t)names_length, XATTR_NOFOLLOW) != names_length) {
    result = fail_operation("reread_fixture_xattrs");
  }
  for (size_t offset = 0; result == 0 && offset < (size_t)names_length;) {
    const char *name = names + offset;
    size_t name_length = strnlen(name, (size_t)names_length - offset);
    if (name_length == 0 || name_length + 1 > (size_t)names_length - offset) {
      errno = EINVAL;
      result = fail_operation("invalid_fixture_xattr_name");
      break;
    }
    ssize_t value_length = fgetxattr(source_fd, name, NULL, 0, 0, 0);
    if (value_length < 0) {
      result = fail_operation("get_fixture_xattr_length");
      break;
    }
    void *value = value_length == 0 ? NULL : malloc((size_t)value_length);
    if (value_length > 0 && value == NULL) {
      errno = ENOMEM;
      result = fail_operation("allocate_fixture_xattr_value");
      break;
    }
    if (value_length > 0 && fgetxattr(source_fd, name, value, (size_t)value_length, 0, 0) != value_length) {
      result = fail_operation("reread_fixture_xattr_value");
    }
    if (result == 0 && fsetxattr(target_fd, name, value, (size_t)value_length, 0, 0) != 0) {
      result = fail_operation("set_fixture_xattr_value");
    }
    free(value);
    offset += name_length + 1;
  }
  if (result == 0 && fsync(target_fd) != 0) result = fail_operation("fixture_xattrs_fsync");
  free(names);
  close(source_fd);
  close(target_fd);
  return result;
}

static int replace_file_contents(int parent_fd, const char *name, const char *contents) {
  if (!exact_name(name)) { errno = EINVAL; return fail_operation("fixture_name"); }
  int fd = openat(parent_fd, name, O_WRONLY | O_NOFOLLOW);
  if (fd < 0) return fail_operation("open_mutation_target");
  if (ftruncate(fd, 0) != 0) { int saved = errno; close(fd); errno = saved; return fail_operation("truncate_mutation_target"); }
  int result = write_all(fd, (const unsigned char *)contents, strlen(contents));
  if (result == 0 && fsync(fd) != 0) result = fail_operation("mutation_file_fsync");
  int saved = errno;
  close(fd);
  errno = saved;
  return result;
}

static int replace_with_regular_file(int parent_fd, const char *name, const char *contents, mode_t mode) {
  if (!exact_name(name)) { errno = EINVAL; return fail_operation("fixture_name"); }
  if (unlinkat(parent_fd, name, 0) != 0) return fail_operation("replace_regular_unlink");
  return create_exact_file(parent_fd, name, contents, mode);
}

static int replace_with_symlink(int parent_fd, const char *name, const char *target_name) {
  if (!exact_name(name) || !exact_name(target_name)) { errno = EINVAL; return fail_operation("fixture_symlink_name"); }
  if (unlinkat(parent_fd, name, 0) != 0) return fail_operation("replace_symlink_unlink");
  if (symlinkat(target_name, parent_fd, name) != 0) return fail_operation("create_bound_fixture_symlink");
  return 0;
}

static int hash_fd(int fd, char out[65], uint64_t *length_out) {
  CC_SHA256_CTX context;
  CC_SHA256_Init(&context);
  unsigned char buffer[16384];
  uint64_t length = 0;
  if (lseek(fd, 0, SEEK_SET) < 0) return fail_operation("fixture_seek");
  for (;;) {
    ssize_t count = read(fd, buffer, sizeof(buffer));
    if (count < 0) return fail_operation("fixture_read");
    if (count == 0) break;
    length += (uint64_t)count;
    CC_SHA256_Update(&context, buffer, (CC_LONG)count);
  }
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256_Final(digest, &context);
  static const char hex[] = "0123456789abcdef";
  for (size_t i = 0; i < 32; i++) { out[i * 2] = hex[digest[i] >> 4]; out[i * 2 + 1] = hex[digest[i] & 15]; }
  out[64] = '\0';
  *length_out = length;
  return 0;
}

static int hash_exact_regular_file(const char *path, char out[65], uint64_t *length_out) {
  char resolved[PATH_MAX];
  if (realpath(path, resolved) == NULL || strcmp(resolved, path) != 0) return fail_operation("bound_source_realpath");
  struct stat state;
  if (lstat(path, &state) != 0 || !S_ISREG(state.st_mode)) { errno = EINVAL; return fail_operation("bound_source_regular_file"); }
  int fd = open(path, O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return fail_operation("bound_source_open");
  int result = hash_fd(fd, out, length_out);
  int saved = errno;
  close(fd);
  errno = saved;
  return result;
}

static int capture_file_identity(const char *path, FileIdentity *identity) {
  char resolved[PATH_MAX];
  if (realpath(path, resolved) == NULL || strcmp(resolved, path) != 0) return fail_operation("bound_binary_realpath");
  struct stat by_path;
  if (lstat(path, &by_path) != 0 || !S_ISREG(by_path.st_mode) || (by_path.st_mode & 07777) != bound_executable_mode) {
    errno = EINVAL;
    return fail_operation("bound_binary_metadata");
  }
  int fd = open(path, O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return fail_operation("bound_binary_open");
  struct stat by_fd;
  if (fstat(fd, &by_fd) != 0 || !S_ISREG(by_fd.st_mode) || by_fd.st_dev != by_path.st_dev || by_fd.st_ino != by_path.st_ino ||
      (by_fd.st_mode & 07777) != bound_executable_mode) {
    int saved = errno == 0 ? EBUSY : errno;
    close(fd);
    errno = saved;
    return fail_operation("bound_binary_identity");
  }
  if (hash_fd(fd, identity->sha256, &identity->length) != 0) {
    int saved = errno;
    close(fd);
    errno = saved;
    return 2;
  }
  identity->identity.device = by_fd.st_dev;
  identity->identity.inode = by_fd.st_ino;
  identity->mode = (uint64_t)(by_fd.st_mode & 07777);
  close(fd);
  return 0;
}

static int file_identity_equal(const FileIdentity *left, const FileIdentity *right) {
  return left->identity.device == right->identity.device && left->identity.inode == right->identity.inode &&
         left->length == right->length && left->mode == right->mode && strcmp(left->sha256, right->sha256) == 0;
}

static int revalidate_file_identity(const char *path, const FileIdentity *expected) {
  FileIdentity actual;
  if (capture_file_identity(path, &actual) != 0 || !file_identity_equal(&actual, expected)) {
    errno = EBUSY;
    return fail_operation("bound_binary_revalidation");
  }
  return 0;
}

static int validate_writer_binding(const FileIdentity *identity) {
  if (identity->identity.device != writer_expected_device || identity->identity.inode != writer_expected_inode ||
      identity->length != writer_expected_length || identity->mode != (uint64_t)bound_executable_mode ||
      strcmp(identity->sha256, writer_expected_sha256) != 0) {
    errno = EBUSY;
    return fail_operation("writer_binary_binding");
  }
  return 0;
}

static void finish_digest(CC_SHA256_CTX *context, char out[65]) {
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256_Final(digest, context);
  static const char hex[] = "0123456789abcdef";
  for (size_t i = 0; i < 32; i++) { out[i * 2] = hex[digest[i] >> 4]; out[i * 2 + 1] = hex[digest[i] & 15]; }
  out[64] = '\0';
}

static void hash_u64(CC_SHA256_CTX *context, uint64_t value) {
  unsigned char bytes[8];
  for (size_t i = 0; i < 8; i++) bytes[7 - i] = (unsigned char)(value >> (i * 8));
  CC_SHA256_Update(context, bytes, (CC_LONG)sizeof(bytes));
}

static void marker_digest(const char *marker, char out[65]) {
  CC_SHA256_CTX context;
  CC_SHA256_Init(&context);
  CC_SHA256_Update(&context, marker, (CC_LONG)strlen(marker));
  finish_digest(&context, out);
}

static int hash_acl_fd(int fd, char out[65]) {
  acl_t acl = acl_get_fd(fd);
  if (acl == NULL) {
    if (errno == ENOATTR || errno == EINVAL || errno == ENOTSUP) { marker_digest("ACL_ABSENT_V1", out); return 0; }
    return fail_operation("get_bound_acl");
  }
  ssize_t text_length = 0;
  char *text = acl_to_text(acl, &text_length);
  if (text == NULL || text_length < 0 || text_length > INT32_MAX) {
    int saved = errno == 0 ? EINVAL : errno;
    acl_free(acl);
    errno = saved;
    return fail_operation("serialize_bound_acl");
  }
  CC_SHA256_CTX context;
  CC_SHA256_Init(&context);
  CC_SHA256_Update(&context, "ACL_PRESENT_V1", (CC_LONG)(sizeof("ACL_PRESENT_V1") - 1));
  hash_u64(&context, (uint64_t)text_length);
  CC_SHA256_Update(&context, text, (CC_LONG)text_length);
  acl_free(text);
  acl_free(acl);
  finish_digest(&context, out);
  return 0;
}

static int compare_names(const void *left, const void *right) {
  const char *const *left_name = (const char *const *)left;
  const char *const *right_name = (const char *const *)right;
  return strcmp(*left_name, *right_name);
}

static int hash_xattrs_fd(int fd, char out[65]) {
  ssize_t names_length = flistxattr(fd, NULL, 0, XATTR_NOFOLLOW);
  if (names_length < 0) {
    if (errno == ENOATTR || errno == ENOTSUP) { marker_digest("XATTR_ABSENT_V1", out); return 0; }
    return fail_operation("list_bound_xattrs");
  }
  if (names_length == 0) { marker_digest("XATTR_ABSENT_V1", out); return 0; }
  char *names = calloc(1, (size_t)names_length);
  if (names == NULL) { errno = ENOMEM; return fail_operation("allocate_xattr_names"); }
  ssize_t reread_length = flistxattr(fd, names, (size_t)names_length, XATTR_NOFOLLOW);
  if (reread_length != names_length) {
    int saved = errno == 0 ? EAGAIN : errno;
    free(names);
    errno = saved;
    return fail_operation("reread_bound_xattrs");
  }
  size_t name_count = 0;
  for (size_t offset = 0; offset < (size_t)names_length;) {
    size_t remaining = (size_t)names_length - offset;
    size_t name_length = strnlen(names + offset, remaining);
    if (name_length == 0 || name_length + 1 > remaining) {
      free(names);
      errno = EINVAL;
      return fail_operation("invalid_xattr_name_list");
    }
    name_count++;
    offset += name_length + 1;
  }
  char **name_list = calloc(name_count, sizeof(*name_list));
  if (name_list == NULL) {
    free(names);
    errno = ENOMEM;
    return fail_operation("allocate_xattr_name_list");
  }
  size_t name_index = 0;
  for (size_t offset = 0; offset < (size_t)names_length;) {
    name_list[name_index++] = names + offset;
    offset += strlen(names + offset) + 1;
  }
  qsort(name_list, name_count, sizeof(*name_list), compare_names);
  CC_SHA256_CTX context;
  CC_SHA256_Init(&context);
  CC_SHA256_Update(&context, "XATTR_PRESENT_V1", (CC_LONG)(sizeof("XATTR_PRESENT_V1") - 1));
  hash_u64(&context, (uint64_t)name_count);
  for (size_t i = 0; i < name_count; i++) {
    const char *name = name_list[i];
    size_t name_length = strlen(name);
    hash_u64(&context, (uint64_t)name_length);
    CC_SHA256_Update(&context, name, (CC_LONG)name_length);
    ssize_t value_length = fgetxattr(fd, name, NULL, 0, 0, 0);
    if (value_length < 0) {
      int saved = errno;
      free(name_list);
      free(names);
      errno = saved;
      return fail_operation("get_bound_xattr_length");
    }
    hash_u64(&context, (uint64_t)value_length);
    if (value_length > 0) {
      void *value = malloc((size_t)value_length);
      if (value == NULL) {
        free(name_list);
        free(names);
        errno = ENOMEM;
        return fail_operation("allocate_bound_xattr");
      }
      ssize_t reread_value_length = fgetxattr(fd, name, value, (size_t)value_length, 0, 0);
      if (reread_value_length != value_length) {
        int saved = errno == 0 ? EAGAIN : errno;
        free(value);
        free(name_list);
        free(names);
        errno = saved;
        return fail_operation("reread_bound_xattr");
      }
      CC_SHA256_Update(&context, value, (CC_LONG)value_length);
      free(value);
    }
  }
  free(name_list);
  free(names);
  finish_digest(&context, out);
  return 0;
}

static int read_record(int parent_fd, const char *name, char hash[65], MetadataRecord *record) {
  struct stat state;
  if (fstatat(parent_fd, name, &state, AT_SYMLINK_NOFOLLOW) != 0 || !S_ISREG(state.st_mode)) return fail_operation("fixture_state");
  int fd = openat(parent_fd, name, O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return fail_operation("fixture_open");
  if (fsync(fd) != 0) { int saved = errno; close(fd); errno = saved; return fail_operation("fixture_target_fsync"); }
  if (hash_fd(fd, hash, &record->length) != 0) { int saved = errno; close(fd); errno = saved; return 2; }
  record->mode = (uint64_t)(state.st_mode & 07777);
  record->uid = (uint64_t)state.st_uid;
  record->gid = (uint64_t)state.st_gid;
  record->flags = (uint64_t)state.st_flags;
  record->identity.device = state.st_dev;
  record->identity.inode = state.st_ino;
  if (hash_acl_fd(fd, record->acl_sha256) != 0 || hash_xattrs_fd(fd, record->xattr_sha256) != 0) {
    int saved = errno;
    close(fd);
    errno = saved;
    return 2;
  }
  close(fd);
  return 0;
}

static int records_equal(const char *actual_hash, const MetadataRecord *actual,
                         const char *expected_hash, const MetadataRecord *expected) {
  return strcmp(actual_hash, expected_hash) == 0 &&
         actual->identity.device == expected->identity.device && actual->identity.inode == expected->identity.inode &&
         actual->length == expected->length && actual->mode == expected->mode && actual->uid == expected->uid &&
         actual->gid == expected->gid && actual->flags == expected->flags &&
         strcmp(actual->acl_sha256, expected->acl_sha256) == 0 && strcmp(actual->xattr_sha256, expected->xattr_sha256) == 0;
}

static int verify_setup_state(int parent_fd, Identity parent, const char *candidate_hash, const MetadataRecord *candidate,
                              const char *preimage_hash, const MetadataRecord *preimage) {
  char target_hash[65], displaced_hash[65];
  MetadataRecord target, displaced;
  if (require_parent_identity(parent_fd, parent) != 0 ||
      read_record(parent_fd, "target", target_hash, &target) != 0 ||
      read_record(parent_fd, "displaced", displaced_hash, &displaced) != 0 ||
      !records_equal(target_hash, &target, candidate_hash, candidate) ||
      !records_equal(displaced_hash, &displaced, preimage_hash, preimage)) {
    errno = EBUSY;
    return fail_operation("setup_post_swap_validation");
  }
  return 0;
}

static int write_u64_be(int fd, uint64_t value) {
  unsigned char bytes[8];
  for (size_t i = 0; i < 8; i++) bytes[7 - i] = (unsigned char)(value >> (i * 8));
  return write_all(fd, bytes, sizeof(bytes));
}

static int write_u32_be(int fd, uint32_t value) {
  unsigned char bytes[4];
  for (size_t i = 0; i < 4; i++) bytes[3 - i] = (unsigned char)(value >> (i * 8));
  return write_all(fd, bytes, sizeof(bytes));
}

static int write_record(int fd, const MetadataRecord *record) {
  if (write_u64_be(fd, record->length) != 0 || write_u64_be(fd, record->mode) != 0 ||
      write_u64_be(fd, record->uid) != 0 || write_u64_be(fd, record->gid) != 0 ||
      write_u64_be(fd, record->flags) != 0 || write_all(fd, (const unsigned char *)record->acl_sha256, 64) != 0 ||
      write_all(fd, (const unsigned char *)record->xattr_sha256, 64) != 0) return 2;
  return 0;
}

static int write_metadata_manifest(int fd, Identity parent, const MetadataRecord *candidate, const MetadataRecord *preimage) {
  if (write_all(fd, (const unsigned char *)"PLCRMET1", 8) != 0 || write_u64_be(fd, (uint64_t)parent.device) != 0 ||
      write_u64_be(fd, (uint64_t)parent.inode) != 0 || write_record(fd, candidate) != 0 || write_record(fd, preimage) != 0) return 2;
  return 0;
}

static int write_fault_plan(int fd, FaultPlan plan) {
  if (write_all(fd, (const unsigned char *)"PLCFI001", 8) != 0 || write_u32_be(fd, plan.operation) != 0 ||
      write_u32_be(fd, plan.phase) != 0 || write_u32_be(fd, plan.ordinal) != 0 ||
      write_u32_be(fd, (uint32_t)plan.error_number) != 0) return 2;
  return 0;
}

static FaultPlan plan_for_scenario(const char *scenario) {
  if (strcmp(scenario, "target-file-fsync-failure") == 0) return (FaultPlan){ FAULT_FSYNC, PHASE_PRE_COMMIT, 1, EIO };
  if (strcmp(scenario, "unlink-failure-before-removal") == 0) return (FaultPlan){ FAULT_UNLINKAT, PHASE_PRE_COMMIT, 1, EACCES };
  if (strcmp(scenario, "rollback-failure") == 0) return (FaultPlan){ FAULT_RENAMEATX, PHASE_PRE_COMMIT, 1, EIO };
  if (strcmp(scenario, "parent-directory-fsync-failure") == 0) return (FaultPlan){ FAULT_FSYNC, PHASE_POST_COMMIT, 1, EIO };
  if (strcmp(scenario, "final-target-hash-failure") == 0) return (FaultPlan){ FAULT_READ, PHASE_POST_COMMIT, 1, EIO };
  if (strcmp(scenario, "final-target-metadata-failure") == 0) return (FaultPlan){ FAULT_FSTATAT, PHASE_POST_COMMIT, 1, EIO };
  if (strcmp(scenario, "displaced-absence-failure") == 0) return (FaultPlan){ FAULT_FSTATAT, PHASE_POST_COMMIT, 2, EIO };
  if (strcmp(scenario, "temporary-absence-failure") == 0) return (FaultPlan){ FAULT_FSTATAT, PHASE_POST_COMMIT, 2, EIO };
  return (FaultPlan){ FAULT_NONE, 0, 0, 0 };
}

static int apply_scenario_mutation(const char *scenario, int parent_fd, Identity parent) {
  if (require_parent_identity(parent_fd, parent) != 0) return 2;
  if (strcmp(scenario, "target-drift-after-post") == 0) {
    return replace_file_contents(parent_fd, "target", "PLANLOOP_FIXTURE_TARGET_DRIFT_V1\n");
  }
  if (strcmp(scenario, "displaced-preimage-drift") == 0) {
    return replace_file_contents(parent_fd, "displaced", "PLANLOOP_FIXTURE_PREIMAGE_DRIFT_V1\n");
  }
  if (strcmp(scenario, "target-symlink-replacement") == 0) {
    return replace_with_symlink(parent_fd, "target", "displaced");
  }
  if (strcmp(scenario, "displaced-symlink-replacement") == 0) {
    return replace_with_symlink(parent_fd, "displaced", "target");
  }
  if (strcmp(scenario, "no-clobber-revalidation") == 0) {
    return replace_with_regular_file(parent_fd, "target", "PLANLOOP_FIXTURE_NO_CLOBBER_V1\n", 0640);
  }
  if (strcmp(scenario, "rollback-failure") == 0) {
    return replace_file_contents(parent_fd, "target", "PLANLOOP_FIXTURE_ROLLBACK_DRIFT_V1\n");
  }
  return 0;
}

typedef struct {
  const char *scenario;
  const char *expected_result;
  int writer_status;
  char fixture_root[PATH_MAX];
  char precondition_result[16];
  char observed_result[64];
  char target_identity_after_result[128];
  char displaced_path_state[32];
  char target_hash_and_length_result[32];
  char target_metadata_result[32];
  char temporary_paths_result[32];
  char rollback_claim_allowed[6];
  int target_equals_candidate;
  int displaced_absent;
  int target_equals_preimage;
  int displaced_equals_candidate;
  int post_commit_rollback_forbidden;
  int filesystem_state_matches;
  int result_matches;
} ScenarioEvidence;

static const char *expected_result_contract(const char *scenario) {
  if (strcmp(scenario, "success") == 0) return "PASS_COMMIT_RETAIN";
  if (strcmp(scenario, "target-drift-after-post") == 0 || strcmp(scenario, "displaced-preimage-drift") == 0 ||
      strcmp(scenario, "target-file-fsync-failure") == 0 || strcmp(scenario, "unlink-failure-before-removal") == 0) {
    return "BLOCKED_PRECOMMIT_ROLLED_BACK_OR_BLOCKED_FAIL_CLOSED";
  }
  if (strcmp(scenario, "rollback-failure") == 0 || strcmp(scenario, "target-symlink-replacement") == 0 ||
      strcmp(scenario, "displaced-symlink-replacement") == 0 || strcmp(scenario, "no-clobber-revalidation") == 0) {
    return "BLOCKED_FAIL_CLOSED";
  }
  if (strcmp(scenario, "parent-directory-fsync-failure") == 0 || strcmp(scenario, "final-target-hash-failure") == 0 ||
      strcmp(scenario, "final-target-metadata-failure") == 0) return "BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN";
  if (strcmp(scenario, "displaced-absence-failure") == 0 || strcmp(scenario, "temporary-absence-failure") == 0) {
    return "BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT";
  }
  return "BLOCKED_FAIL_CLOSED";
}

static const char *classify_writer_output(const char *output) {
  if (strstr(output, "PASS_COMMIT_RETAIN") != NULL) return "PASS_COMMIT_RETAIN";
  if (strstr(output, "BLOCKED_PRECOMMIT_ROLLED_BACK") != NULL) return "BLOCKED_PRECOMMIT_ROLLED_BACK";
  if (strstr(output, "BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN") != NULL) return "BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN";
  if (strstr(output, "BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT") != NULL) return "BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT";
  if (strstr(output, "BLOCKED_FAIL_CLOSED") != NULL) return "BLOCKED_FAIL_CLOSED";
  return "UNKNOWN";
}

static int result_matches_contract(const char *scenario, const char *observed) {
  const char *expected = expected_result_contract(scenario);
  if (strcmp(expected, "BLOCKED_PRECOMMIT_ROLLED_BACK_OR_BLOCKED_FAIL_CLOSED") == 0) {
    return strcmp(observed, "BLOCKED_PRECOMMIT_ROLLED_BACK") == 0 || strcmp(observed, "BLOCKED_FAIL_CLOSED") == 0;
  }
  return strcmp(expected, observed) == 0;
}

static int collect_child_output(int fd, char *output, size_t capacity) {
  size_t offset = 0;
  for (;;) {
    if (offset + 1 >= capacity) { errno = EOVERFLOW; return fail_operation("writer_output_limit"); }
    ssize_t count = read(fd, output + offset, capacity - offset - 1);
    if (count < 0) return fail_operation("writer_output_read");
    if (count == 0) { output[offset] = '\0'; return 0; }
    offset += (size_t)count;
  }
}

static int run_writer(int parent_fd, FaultPlan plan, const char *candidate_hash, const MetadataRecord *candidate,
                      const char *preimage_hash, const MetadataRecord *preimage, Identity parent,
                      const FileIdentity *writer_identity, const FileIdentity *shim_identity, int *status_out,
                      char *output, size_t output_capacity) {
  if (require_parent_identity(parent_fd, parent) != 0 || revalidate_file_identity(writer_path, writer_identity) != 0 ||
      revalidate_file_identity(shim_path, shim_identity) != 0) return 2;
  int metadata_pipe[2];
  int fault_pipe[2];
  int output_pipe[2];
  if (pipe(metadata_pipe) != 0 || pipe(fault_pipe) != 0 || pipe(output_pipe) != 0) return fail_operation("controller_pipe");
  if (write_metadata_manifest(metadata_pipe[1], parent, candidate, preimage) != 0 || write_fault_plan(fault_pipe[1], plan) != 0) return 2;
  close(metadata_pipe[1]);
  close(fault_pipe[1]);
  char parent_text[32], candidate_dev[32], candidate_ino[32], preimage_dev[32], preimage_ino[32];
  snprintf(parent_text, sizeof(parent_text), "%d", parent_fd);
  snprintf(candidate_dev, sizeof(candidate_dev), "%ju", (uintmax_t)candidate->identity.device);
  snprintf(candidate_ino, sizeof(candidate_ino), "%ju", (uintmax_t)candidate->identity.inode);
  snprintf(preimage_dev, sizeof(preimage_dev), "%ju", (uintmax_t)preimage->identity.device);
  snprintf(preimage_ino, sizeof(preimage_ino), "%ju", (uintmax_t)preimage->identity.inode);
  char *const argv[] = { (char *)writer_path, (char *)"commit-retain", parent_text, (char *)"target", (char *)"displaced",
    (char *)candidate_hash, candidate_dev, candidate_ino, (char *)preimage_hash, preimage_dev, preimage_ino, NULL };
  char library_env[PATH_MAX + 32], home_env[PATH_MAX + 8], tmp_env[PATH_MAX + 8];
  snprintf(library_env, sizeof(library_env), "DYLD_INSERT_LIBRARIES=%s", shim_path);
  snprintf(home_env, sizeof(home_env), "HOME=%s", controller_home);
  snprintf(tmp_env, sizeof(tmp_env), "TMPDIR=%s", controller_tmp_root);
  char *const envp[] = {
    (char *)"LC_ALL=C", (char *)"LANG=C", home_env,
    (char *)"PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin", tmp_env, library_env, NULL
  };
  posix_spawn_file_actions_t actions;
  int action_result = posix_spawn_file_actions_init(&actions);
  if (action_result != 0) { errno = action_result; return fail_operation("writer_spawn_actions"); }
  action_result = posix_spawn_file_actions_adddup2(&actions, metadata_pipe[0], 3);
  if (action_result == 0) action_result = posix_spawn_file_actions_adddup2(&actions, fault_pipe[0], 4);
  if (action_result == 0) action_result = posix_spawn_file_actions_adddup2(&actions, output_pipe[1], STDOUT_FILENO);
  if (action_result == 0) action_result = posix_spawn_file_actions_adddup2(&actions, output_pipe[1], STDERR_FILENO);
  if (action_result == 0) action_result = posix_spawn_file_actions_addclose(&actions, output_pipe[0]);
  if (action_result != 0) {
    posix_spawn_file_actions_destroy(&actions);
    errno = action_result;
    return fail_operation("writer_spawn_actions");
  }
  pid_t child = 0;
  int spawn_result = posix_spawn(&child, writer_path, &actions, NULL, argv, envp);
  posix_spawn_file_actions_destroy(&actions);
  close(metadata_pipe[0]);
  close(fault_pipe[0]);
  close(output_pipe[1]);
  if (spawn_result != 0) { close(output_pipe[0]); errno = spawn_result; return fail_operation("writer_spawn"); }
  int status = 0;
  if (waitpid(child, &status, 0) != child) { close(output_pipe[0]); return fail_operation("writer_wait"); }
  int output_result = collect_child_output(output_pipe[0], output, output_capacity);
  close(output_pipe[0]);
  if (output_result != 0) return 2;
  *status_out = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
  return 0;
}

static int describe_entry(int parent_fd, const char *name, char *state_out, size_t state_capacity,
                          MetadataRecord *record_out, char hash_out[65], int *record_valid_out) {
  struct stat state;
  *record_valid_out = 0;
  if (fstatat(parent_fd, name, &state, AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) { snprintf(state_out, state_capacity, "ABSENT"); return 0; }
    return fail_operation("post_result_path_observation");
  }
  if (S_ISLNK(state.st_mode)) { snprintf(state_out, state_capacity, "SYMLINK:%ju:%ju", (uintmax_t)state.st_dev, (uintmax_t)state.st_ino); return 0; }
  if (!S_ISREG(state.st_mode)) { snprintf(state_out, state_capacity, "NON_REGULAR"); return 0; }
  snprintf(state_out, state_capacity, "REGULAR:%ju:%ju", (uintmax_t)state.st_dev, (uintmax_t)state.st_ino);
  if (read_record(parent_fd, name, hash_out, record_out) == 0) *record_valid_out = 1;
  return 0;
}

static int populate_scenario_evidence(const char *scenario, int writer_status, const char *output, int parent_fd,
                                      const MetadataRecord *candidate, const char *candidate_hash,
                                      const MetadataRecord *preimage, const char *preimage_hash, ScenarioEvidence *evidence) {
  memset(evidence, 0, sizeof(*evidence));
  evidence->scenario = scenario;
  evidence->expected_result = expected_result_contract(scenario);
  evidence->writer_status = writer_status;
  snprintf(evidence->observed_result, sizeof(evidence->observed_result), "%s", classify_writer_output(output));
  MetadataRecord target, displaced;
  char target_hash[65] = { 0 }, displaced_hash[65] = { 0 };
  int target_valid = 0, displaced_valid = 0;
  if (describe_entry(parent_fd, "target", evidence->target_identity_after_result, sizeof(evidence->target_identity_after_result),
                     &target, target_hash, &target_valid) != 0 ||
      describe_entry(parent_fd, "displaced", evidence->displaced_path_state, sizeof(evidence->displaced_path_state),
                     &displaced, displaced_hash, &displaced_valid) != 0) return 2;
  snprintf(evidence->target_hash_and_length_result, sizeof(evidence->target_hash_and_length_result), "%s", target_valid ? "PASS" : "BLOCKED");
  snprintf(evidence->target_metadata_result, sizeof(evidence->target_metadata_result), "%s", target_valid ? "PASS" : "BLOCKED");
  snprintf(evidence->temporary_paths_result, sizeof(evidence->temporary_paths_result), "%s",
           strncmp(evidence->displaced_path_state, "ABSENT", 6) == 0 ? "ABSENT" : "PRESENT");
  evidence->target_equals_candidate = target_valid && records_equal(target_hash, &target, candidate_hash, candidate);
  evidence->displaced_absent = strncmp(evidence->displaced_path_state, "ABSENT", 6) == 0;
  evidence->target_equals_preimage = target_valid && records_equal(target_hash, &target, preimage_hash, preimage);
  evidence->displaced_equals_candidate = displaced_valid && records_equal(displaced_hash, &displaced, candidate_hash, candidate);
  int rollback_allowed = strcmp(evidence->observed_result, "BLOCKED_PRECOMMIT_ROLLED_BACK") == 0 && target_valid && displaced_valid &&
    evidence->target_equals_preimage && evidence->displaced_equals_candidate;
  snprintf(evidence->rollback_claim_allowed, sizeof(evidence->rollback_claim_allowed), "%s", rollback_allowed ? "true" : "false");
  int post_commit_scenario = strcmp(scenario, "parent-directory-fsync-failure") == 0 || strcmp(scenario, "final-target-hash-failure") == 0 ||
    strcmp(scenario, "final-target-metadata-failure") == 0 || strcmp(scenario, "displaced-absence-failure") == 0 ||
    strcmp(scenario, "temporary-absence-failure") == 0;
  if (strcmp(scenario, "success") == 0) {
    evidence->filesystem_state_matches = evidence->target_equals_candidate && evidence->displaced_absent;
  } else if (post_commit_scenario) {
    evidence->post_commit_rollback_forbidden = !rollback_allowed;
    evidence->filesystem_state_matches = evidence->target_equals_candidate && evidence->displaced_absent && evidence->post_commit_rollback_forbidden;
  } else if (strcmp(evidence->observed_result, "BLOCKED_PRECOMMIT_ROLLED_BACK") == 0) {
    evidence->filesystem_state_matches = evidence->target_equals_preimage && evidence->displaced_equals_candidate && rollback_allowed;
  } else {
    evidence->filesystem_state_matches = !(evidence->target_equals_candidate && evidence->displaced_absent);
  }
  evidence->result_matches = result_matches_contract(scenario, evidence->observed_result) && evidence->filesystem_state_matches;
  return 0;
}

static int write_matrix_evidence(const ScenarioEvidence *records, size_t count, int all_passed) {
  char path[PATH_MAX];
  if (snprintf(path, sizeof(path), "%s/scenario-results.json", evidence_base) >= (int)sizeof(path)) { errno = ENAMETOOLONG; return fail_operation("scenario_results_path"); }
  FILE *evidence = fopen(path, "wbx");
  if (evidence == NULL) return fail_operation("scenario_results_create");
  fprintf(evidence, "{\"result\":\"%s\",\"all_required_scenarios_present\":%s,\"all_required_scenarios_passed\":%s,\"scenarios\":[",
          all_passed ? "PASS" : "BLOCKED_FAIL_CLOSED", count == sizeof(scenario_names) / sizeof(scenario_names[0]) ? "true" : "false", all_passed ? "true" : "false");
  for (size_t i = 0; i < count; i++) {
    const ScenarioEvidence *item = &records[i];
    fprintf(evidence, "%s{\"scenario_id\":\"%s\",\"fixture_root\":\"%s\",\"precondition_result\":\"%s\",\"expected_result\":\"%s\",\"writer_exit_status\":%d,\"observed_result\":\"%s\",\"target_identity_after_result\":\"%s\",\"displaced_path_state\":\"%s\",\"target_hash_and_length_result\":\"%s\",\"target_metadata_result\":\"%s\",\"temporary_paths_result\":\"%s\",\"rollback_claim_allowed\":%s,\"target_equals_candidate\":%s,\"displaced_absent\":%s,\"target_equals_preimage\":%s,\"displaced_equals_candidate\":%s,\"post_commit_rollback_forbidden\":%s,\"filesystem_state_matches\":%s,\"result_matches\":%s}",
            i == 0 ? "" : ",", item->scenario, item->fixture_root, item->precondition_result, item->expected_result, item->writer_status, item->observed_result,
            item->target_identity_after_result, item->displaced_path_state, item->target_hash_and_length_result,
            item->target_metadata_result, item->temporary_paths_result, item->rollback_claim_allowed,
            item->target_equals_candidate ? "true" : "false", item->displaced_absent ? "true" : "false",
            item->target_equals_preimage ? "true" : "false", item->displaced_equals_candidate ? "true" : "false",
            item->post_commit_rollback_forbidden ? "true" : "false", item->filesystem_state_matches ? "true" : "false",
            item->result_matches ? "true" : "false");
  }
  fprintf(evidence, "]}\n");
  if (fflush(evidence) != 0 || fsync(fileno(evidence)) != 0) {
    int saved = errno;
    fclose(evidence);
    errno = saved;
    return fail_operation("scenario_results_fsync");
  }
  if (fclose(evidence) != 0) return fail_operation("scenario_results_close");
  int evidence_fd = open(evidence_base, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (evidence_fd < 0) return fail_operation("scenario_results_directory_open");
  int result = fsync(evidence_fd);
  int saved = errno;
  close(evidence_fd);
  errno = saved;
  if (result != 0) return fail_operation("scenario_results_directory_fsync");
  return 0;
}

static int write_evidence_file(const char *path, const char *contents) {
  FILE *evidence = fopen(path, "wbx");
  if (evidence == NULL) return fail_operation("evidence_file_create");
  size_t length = strlen(contents);
  if (write_all(fileno(evidence), (const unsigned char *)contents, length) != 0) {
    int saved = errno;
    fclose(evidence);
    errno = saved;
    return 2;
  }
  if (fflush(evidence) != 0 || fsync(fileno(evidence)) != 0) {
    int saved = errno;
    fclose(evidence);
    errno = saved;
    return fail_operation("evidence_file_fsync");
  }
  if (fclose(evidence) != 0) return fail_operation("evidence_file_close");
  int directory_fd = open(evidence_base, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (directory_fd < 0) return fail_operation("evidence_directory_open");
  int directory_result = fsync(directory_fd);
  int saved = errno;
  close(directory_fd);
  errno = saved;
  if (directory_result != 0) return fail_operation("evidence_directory_fsync");
  return 0;
}

static int write_fixture_manifest(const FileIdentity *writer_identity, const FileIdentity *shim_identity,
                                  const char *controller_source_sha256, uint64_t controller_source_length,
                                  const char *fault_source_sha256, uint64_t fault_source_length) {
  char path[PATH_MAX], contents[4096];
  if (snprintf(path, sizeof(path), "%s/fixture-proof-manifest.json", evidence_base) >= (int)sizeof(path) ||
      snprintf(contents, sizeof(contents),
        "{\"gate_sha256\":\"%s\",\"build_envelope_sha256\":\"%s\",\"controller_source_sha256\":\"%s\",\"controller_source_byte_length\":%ju,\"fault_injection_source_sha256\":\"%s\",\"fault_injection_source_byte_length\":%ju,\"writer_source_sha256\":\"%s\",\"post_build_attestation_sha256\":\"%s\",\"binary_sha256\":\"%s\",\"binary_device\":%ju,\"binary_inode\":%ju,\"binary_mode\":%ju,\"fault_injection_binary_sha256\":\"%s\",\"fault_injection_binary_device\":%ju,\"fault_injection_binary_inode\":%ju,\"fault_injection_binary_mode\":%ju,\"fixture_root\":\"%s\",\"scenario_count\":%zu}\n",
        gate_sha256, build_envelope_sha256, controller_source_sha256, (uintmax_t)controller_source_length,
        fault_source_sha256, (uintmax_t)fault_source_length, writer_source_sha256, writer_attestation_sha256,
        writer_identity->sha256, (uintmax_t)writer_identity->identity.device, (uintmax_t)writer_identity->identity.inode,
        (uintmax_t)writer_identity->mode, shim_identity->sha256, (uintmax_t)shim_identity->identity.device,
        (uintmax_t)shim_identity->identity.inode, (uintmax_t)shim_identity->mode, fixture_base,
        sizeof(scenario_names) / sizeof(scenario_names[0])) >= (int)sizeof(contents)) {
    errno = ENAMETOOLONG;
    return fail_operation("fixture_manifest_buffer");
  }
  return write_evidence_file(path, contents);
}

static int write_static_source_review(const char *controller_source_sha256, const char *fault_source_sha256,
                                      const char *controller_review_sha256, const char *fault_review_sha256) {
  char path[PATH_MAX], contents[2048];
  if (snprintf(path, sizeof(path), "%s/static-source-review.json", evidence_base) >= (int)sizeof(path) ||
      snprintf(contents, sizeof(contents),
        "{\"controller_source_sha256\":\"%s\",\"fault_injection_source_sha256\":\"%s\",\"controller_static_review_sha256\":\"%s\",\"fault_injection_static_review_sha256\":\"%s\",\"static_review_authority\":\"BOUND_BUILD_ATTESTATION\",\"required_result\":\"PASS\",\"generic_rename\":false,\"shell_fallback\":false,\"arbitrary_path\":false,\"production_path\":false}\n",
        controller_source_sha256, fault_source_sha256, controller_review_sha256, fault_review_sha256) >= (int)sizeof(contents)) {
    errno = ENAMETOOLONG;
    return fail_operation("static_review_buffer");
  }
  return write_evidence_file(path, contents);
}

static int write_fixture_closeout(size_t count, int all_passed) {
  char path[PATH_MAX], contents[1024];
  if (snprintf(path, sizeof(path), "%s/fixture-proof-closeout.json", evidence_base) >= (int)sizeof(path) ||
      snprintf(contents, sizeof(contents),
        "{\"result\":\"%s\",\"all_required_scenarios_present\":%s,\"all_required_scenarios_passed\":%s,\"scenario_count\":%zu,\"binding_package_modified\":false,\"phase_1_execution_authorized\":false,\"b1_rerun_authorized\":false,\"git_stage_commit_push\":false,\"post_commit_rollback_claims_forbidden\":true}\n",
        all_passed ? "PASS" : "BLOCKED_FAIL_CLOSED", count == sizeof(scenario_names) / sizeof(scenario_names[0]) ? "true" : "false",
        all_passed ? "true" : "false", count) >= (int)sizeof(contents)) {
    errno = ENAMETOOLONG;
    return fail_operation("fixture_closeout_buffer");
  }
  return write_evidence_file(path, contents);
}

static int run_scenario(const char *scenario, size_t scenario_number, const FileIdentity *writer_identity,
                        const FileIdentity *shim_identity, ScenarioEvidence *evidence) {
  char fixtures_parent[PATH_MAX], scenario_root[PATH_MAX];
  if (snprintf(fixtures_parent, sizeof(fixtures_parent), "%s/fixtures", fixture_base) >= (int)sizeof(fixtures_parent) ||
      snprintf(scenario_root, sizeof(scenario_root), "%s/%02zu-%s", fixtures_parent, scenario_number, scenario) >= (int)sizeof(scenario_root)) {
    errno = ENAMETOOLONG;
    return fail_operation("bound_fixture_path_length");
  }
  if (require_absent(scenario_root) != 0) return 2;
  if (mkdir_exact(scenario_root) != 0) return 2;
  int opened_parent_fd = open(scenario_root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (opened_parent_fd < 0) return fail_operation("fixture_parent_open");
  int parent_fd = fcntl(opened_parent_fd, F_DUPFD, 5);
  int parent_saved_errno = parent_fd < 0 ? errno : 0;
  close(opened_parent_fd);
  if (parent_fd < 0) { errno = parent_saved_errno; return fail_operation("fixture_parent_fd_dup"); }
  struct stat parent_state;
  if (fstat(parent_fd, &parent_state) != 0 || !S_ISDIR(parent_state.st_mode)) return fail_operation("fixture_parent_stat");
  Identity parent = { parent_state.st_dev, parent_state.st_ino };
  if (require_parent_identity(parent_fd, parent) != 0 ||
      create_exact_file(parent_fd, "target", "PLANLOOP_FIXTURE_PREIMAGE_V1\n", 0640) != 0 ||
      create_exact_file(parent_fd, "displaced", "PLANLOOP_FIXTURE_CANDIDATE_V1\n", 0640) != 0 ||
      set_fixture_xattr(parent_fd, "target") != 0 || copy_acl_opaque(parent_fd, "target", "displaced") != 0 ||
      copy_xattrs_opaque(parent_fd, "target", "displaced") != 0) {
    close(parent_fd);
    return 2;
  }
  char candidate_hash[65], preimage_hash[65];
  MetadataRecord candidate, preimage;
  if (require_parent_identity(parent_fd, parent) != 0 ||
      read_record(parent_fd, "displaced", candidate_hash, &candidate) != 0 ||
      read_record(parent_fd, "target", preimage_hash, &preimage) != 0 ||
      require_parent_identity(parent_fd, parent) != 0 ||
      renameatx_np(parent_fd, "target", parent_fd, "displaced", RENAME_SWAP) != 0 ||
      verify_setup_state(parent_fd, parent, candidate_hash, &candidate, preimage_hash, &preimage) != 0 ||
      apply_scenario_mutation(scenario, parent_fd, parent) != 0) {
    close(parent_fd);
    return 2;
  }
  FaultPlan plan = plan_for_scenario(scenario);
  char output[4096];
  int writer_status = -1;
  if (run_writer(parent_fd, plan, candidate_hash, &candidate, preimage_hash, &preimage, parent, writer_identity, shim_identity,
                 &writer_status, output, sizeof(output)) != 0 ||
      populate_scenario_evidence(scenario, writer_status, output, parent_fd, &candidate, candidate_hash, &preimage, preimage_hash, evidence) != 0) {
    close(parent_fd);
    return 2;
  }
  snprintf(evidence->fixture_root, sizeof(evidence->fixture_root), "%s", scenario_root);
  snprintf(evidence->precondition_result, sizeof(evidence->precondition_result), "PASS");
  close(parent_fd);
  return 0;
}

int main(int argc, char **argv) {
  if (argc != 1) { fprintf(stderr, "usage: fixture-proof-controller\n"); return 64; }
  char fixtures_parent[PATH_MAX], manifest_path[PATH_MAX], static_review_path[PATH_MAX], closeout_path[PATH_MAX], scenario_results_path[PATH_MAX];
  if (snprintf(fixtures_parent, sizeof(fixtures_parent), "%s/fixtures", fixture_base) >= (int)sizeof(fixtures_parent) ||
      snprintf(manifest_path, sizeof(manifest_path), "%s/fixture-proof-manifest.json", evidence_base) >= (int)sizeof(manifest_path) ||
      snprintf(static_review_path, sizeof(static_review_path), "%s/static-source-review.json", evidence_base) >= (int)sizeof(static_review_path) ||
      snprintf(closeout_path, sizeof(closeout_path), "%s/fixture-proof-closeout.json", evidence_base) >= (int)sizeof(closeout_path) ||
      snprintf(scenario_results_path, sizeof(scenario_results_path), "%s/scenario-results.json", evidence_base) >= (int)sizeof(scenario_results_path)) {
    errno = ENAMETOOLONG;
    return fail_operation("bound_matrix_path_length");
  }
  if (require_absent(fixture_base) != 0 || require_absent(fixtures_parent) != 0 || require_absent(evidence_base) != 0 ||
      require_absent(manifest_path) != 0 || require_absent(static_review_path) != 0 || require_absent(closeout_path) != 0 ||
      require_absent(scenario_results_path) != 0) return 2;
  char controller_source_sha256[65], fault_source_sha256[65], controller_review_sha256[65], fault_review_sha256[65];
  uint64_t controller_source_length = 0, fault_source_length = 0, ignored_length = 0;
  if (hash_exact_regular_file(controller_source_path, controller_source_sha256, &controller_source_length) != 0 ||
      hash_exact_regular_file(fault_source_path, fault_source_sha256, &fault_source_length) != 0 ||
      hash_exact_regular_file(controller_static_review_path, controller_review_sha256, &ignored_length) != 0 ||
      hash_exact_regular_file(fault_static_review_path, fault_review_sha256, &ignored_length) != 0) return 2;
  FileIdentity writer_identity, shim_identity;
  if (capture_file_identity(writer_path, &writer_identity) != 0 || validate_writer_binding(&writer_identity) != 0 ||
      capture_file_identity(shim_path, &shim_identity) != 0) return 2;
  if (mkdir_exact(fixture_base) != 0 || mkdir_exact(fixtures_parent) != 0 || mkdir_exact(evidence_base) != 0) return 2;
  if (write_fixture_manifest(&writer_identity, &shim_identity, controller_source_sha256, controller_source_length,
                             fault_source_sha256, fault_source_length) != 0 ||
      write_static_source_review(controller_source_sha256, fault_source_sha256, controller_review_sha256, fault_review_sha256) != 0) return 2;
  ScenarioEvidence records[sizeof(scenario_names) / sizeof(scenario_names[0])];
  size_t count = 0;
  int controller_result = 0;
  for (size_t i = 0; i < sizeof(scenario_names) / sizeof(scenario_names[0]); i++) {
    if (run_scenario(scenario_names[i], i, &writer_identity, &shim_identity, &records[count]) != 0) { controller_result = 2; break; }
    count++;
  }
  int all_passed = controller_result == 0 && count == sizeof(scenario_names) / sizeof(scenario_names[0]);
  for (size_t i = 0; i < count; i++) if (!records[i].result_matches) all_passed = 0;
  if (write_matrix_evidence(records, count, all_passed) != 0) return 2;
  if (write_fixture_closeout(count, all_passed) != 0) return 2;
  return all_passed ? 0 : 2;
}
```

## Embedded fault-injection component authority

The fault component is a separate proof-only dynamic library. It is not
loaded by the controller build and is not accepted from an environment path
unless its exact build identity and exact `DYLD_INSERT_LIBRARIES` value are
bound by the execution authorization.

```yaml
fault_injection_component:
  authority: EMBEDDED_EXACT_BYTES
  encoding: UTF8_LITERAL_CODE_BLOCK_CONTENT_WITH_FENCE_ADJACENT_LEADING_LF
  normalization: forbidden
  byte_length: 4394
  sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a
  materialized_before_authorization: false
  dynamic_interposition:
    exact_library_realpath: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/bin/fault-injection-shim.dylib
    exact_sha256_required_before_load: true
    unbound_interposer: forbidden
    writer_binary_mutation: forbidden
```

```c
#define _DARWIN_C_SOURCE 1
#include <dlfcn.h>
#include <errno.h>
#include <stdint.h>
#include <sys/syscall.h>
#include <sys/stdio.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

enum { FAULT_NONE = 0, FAULT_FSYNC = 1, FAULT_UNLINKAT = 2, FAULT_RENAMEATX = 3, FAULT_FSTATAT = 4, FAULT_READ = 5 };
enum { PHASE_PRE_COMMIT = 1, PHASE_POST_COMMIT = 2 };
typedef struct { uint32_t operation; uint32_t phase; uint32_t ordinal; int32_t error_number; } FaultPlan;
static FaultPlan plan;
static uint32_t counts[6];
static int loaded;
static int commit_seen;

static uint32_t read_u32_be(const unsigned char *bytes) {
  return ((uint32_t)bytes[0] << 24) | ((uint32_t)bytes[1] << 16) | ((uint32_t)bytes[2] << 8) | (uint32_t)bytes[3];
}

static void load_plan(void) {
  if (loaded) return;
  loaded = 1;
  unsigned char wire[24];
  ssize_t count = (ssize_t)syscall(SYS_read, 4, wire, sizeof(wire));
  if (count != (ssize_t)sizeof(wire) || wire[0] != 'P' || wire[1] != 'L' || wire[2] != 'C' || wire[3] != 'F' ||
      wire[4] != 'I' || wire[5] != '0' || wire[6] != '0' || wire[7] != '1') { plan.operation = FAULT_NONE; return; }
  plan.operation = read_u32_be(wire + 8);
  plan.phase = read_u32_be(wire + 12);
  plan.ordinal = read_u32_be(wire + 16);
  plan.error_number = (int32_t)read_u32_be(wire + 20);
}

static int should_fail(uint32_t operation) {
  load_plan();
  uint32_t current_phase = commit_seen ? PHASE_POST_COMMIT : PHASE_PRE_COMMIT;
  if (operation >= 6 || plan.operation != operation || plan.phase != current_phase) return 0;
  uint32_t count = ++counts[operation];
  if (count != plan.ordinal) return 0;
  errno = plan.error_number == 0 ? EIO : plan.error_number;
  return 1;
}

int fixture_fault_fsync(int fd) {
  if (should_fail(FAULT_FSYNC)) return -1;
  static int (*real_fsync)(int);
  if (real_fsync == NULL) real_fsync = (int (*)(int))dlsym(RTLD_NEXT, "fsync");
  return real_fsync(fd);
}

ssize_t fixture_fault_read(int fd, void *buffer, size_t length) {
  if (should_fail(FAULT_READ)) return -1;
  static ssize_t (*real_read)(int, void *, size_t);
  if (real_read == NULL) real_read = (ssize_t (*)(int, void *, size_t))dlsym(RTLD_NEXT, "read");
  return real_read(fd, buffer, length);
}

int fixture_fault_unlinkat(int fd, const char *name, int flags) {
  if (should_fail(FAULT_UNLINKAT)) return -1;
  static int (*real_unlinkat)(int, const char *, int);
  if (real_unlinkat == NULL) real_unlinkat = (int (*)(int, const char *, int))dlsym(RTLD_NEXT, "unlinkat");
  int result = real_unlinkat(fd, name, flags);
  if (result == 0 && flags == 0) commit_seen = 1;
  return result;
}

int fixture_fault_fstatat(int fd, const char *name, struct stat *state, int flags) {
  if (should_fail(FAULT_FSTATAT)) return -1;
  static int (*real_fstatat)(int, const char *, struct stat *, int);
  if (real_fstatat == NULL) real_fstatat = (int (*)(int, const char *, struct stat *, int))dlsym(RTLD_NEXT, "fstatat");
  return real_fstatat(fd, name, state, flags);
}

int fixture_fault_renameatx_np(int from_fd, const char *from, int to_fd, const char *to, unsigned int flags) {
  if (should_fail(FAULT_RENAMEATX)) return -1;
  static int (*real_renameatx_np)(int, const char *, int, const char *, unsigned int);
  if (real_renameatx_np == NULL) real_renameatx_np = (int (*)(int, const char *, int, const char *, unsigned int))dlsym(RTLD_NEXT, "renameatx_np");
  return real_renameatx_np(from_fd, from, to_fd, to, flags);
}

__attribute__((used)) static struct { const void *replacement; const void *original; }
interpose_fsync __attribute__((section("__DATA,__interpose"))) = { fixture_fault_fsync, fsync };
__attribute__((used)) static struct { const void *replacement; const void *original; }
interpose_read __attribute__((section("__DATA,__interpose"))) = { fixture_fault_read, read };
__attribute__((used)) static struct { const void *replacement; const void *original; }
interpose_unlinkat __attribute__((section("__DATA,__interpose"))) = { fixture_fault_unlinkat, unlinkat };
__attribute__((used)) static struct { const void *replacement; const void *original; }
interpose_fstatat __attribute__((section("__DATA,__interpose"))) = { fixture_fault_fstatat, fstatat };
__attribute__((used)) static struct { const void *replacement; const void *original; }
interpose_renameatx_np __attribute__((section("__DATA,__interpose"))) = { fixture_fault_renameatx_np, renameatx_np };
```

The plan wire format is fixed: eight ASCII bytes `PLCFI001`, followed by
four big-endian unsigned 32-bit values `operation`, `phase`, `ordinal`, and
`error_number` (24 bytes total). The shim reads the plan only from inherited
FD 4 and counts operations separately before and after the successful
`unlinkat` commit point. No fault mode may be selected by an unrecorded
environment variable, timing race, or caller-supplied arbitrary path.

## Toolchain and exact build commands

```yaml
toolchain:
  compiler_realpath: /usr/bin/clang
  compiler_sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
  compiler_version: Apple clang version 21.0.0 (clang-2100.3.20.102)
  sdk_path: /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
  sdk_version: 27.0
  architecture: arm64
  header_closure:
    sys/stdio.h: a8078ae1cba1a46a66d0de6fe7f13bbc969cdb7e78fc2d4b9a5c5cdaaf16126b
    sys/acl.h: 9511f84f0abe1e108e10979900d4fea8567534aef78f0984f7050c49f6c29ff7
    sys/xattr.h: 60e1518429a9df2501dbec28b09642cc3a67cf1508bef0c6d8e9c1de3e1ef408
    CommonCrypto/CommonDigest.h: 83a9705bbc8d44f27ee61801064ee99288496a038d623f152aa30db6819e9ca6
    sys/stat.h: 1546ce7485287bec0d15a643ef5d5f882d21272f2f089fed71c36457e609b92a
    sys/types.h: 82111e1f1d0262bee191b4679842e5ff51de57310ce4da9f48d39af0d8e10284
    sys/wait.h: b77f7dd6f592eba8b0d51c15c7b975472fdad50c12ea296f74f062cbf98dcbf7
    sys/socket.h: 14405cbcbbdf72944e0425f95e5f3627b534f25eefd0e93ba9544a31c9f85cd7
    sys/syscall.h: 82f226f3d33f8afbef34c60e00c178b71ba3aef0e31626e25b36fdf431c2df54
    spawn.h: 2d90f16beec60b2080553613234f004b58f384003feaa5eb809fe5e91b42b884
    dlfcn.h: 01b3575f40973f5549655b9d44fb845b67c663fa201bdb1f3a0b0266e5ec046b

  controller_build_argv:
    - /usr/bin/clang
    - -std=c11
    - -Wall
    - -Wextra
    - -Werror
    - -Wno-deprecated-declarations
    - -O2
    - -isysroot
    - /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
    - -mmacosx-version-min=13.0
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/src/fixture-proof-controller.c
    - -o
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/bin/fixture-proof-controller

  fault_injection_build_argv:
    - /usr/bin/clang
    - -dynamiclib
    - -std=c11
    - -Wall
    - -Wextra
    - -Werror
    - -Wno-deprecated-declarations
    - -O2
    - -isysroot
    - /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
    - -mmacosx-version-min=13.0
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/src/fault-injection-shim.c
    - -o
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/bin/fault-injection-shim.dylib

  build_environment:
    LC_ALL: C
    LANG: C
    HOME: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712
    PATH: /usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin
    TMPDIR: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/build

  live_revalidation:
    compiler_realpath: required
    compiler_device_inode: required
    compiler_sha256: required
    SDK_header_closure: required
    architecture: required
    timing:
      - before_controller_build_root_creation
      - immediately_before_each_build
```

All paths above are exact absolute paths bound in this document and are not
caller-controlled values. No binary hash or byte length is declared before
the separate controller build.

## Fixture and evidence ownership contract

The controller may operate only under the exact roots already bound by the
fixture-proof envelope. It must retain the fixture parent directory FD from
creation through setup swap, writer invocation, fault injection, post-result
validation, evidence fsync, and cleanup.

```yaml
fixture_roots:
  source_envelope: fe6addb9daa0e0bbfcaf5715c2e03a3513bce0bebc17986bfc3ca611da123eb0
  exact_absent_paths: required
  no_reuse_of_prior_safe_mutation_root: true
  exact_scenario_roots:
    success: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/00-success
    target_drift_after_post: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/01-target-drift-after-post
    displaced_preimage_drift: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/02-displaced-preimage-drift
    target_symlink_replacement: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/03-target-symlink-replacement
    displaced_symlink_replacement: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/04-displaced-symlink-replacement
    no_clobber_revalidation: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/05-no-clobber-revalidation
    target_file_fsync_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/06-target-file-fsync-failure
    unlink_failure_before_removal: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/07-unlink-failure-before-removal
    rollback_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/08-rollback-failure
    parent_directory_fsync_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/09-parent-directory-fsync-failure
    final_target_hash_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/10-final-target-hash-failure
    final_target_metadata_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/11-final-target-metadata-failure
    displaced_absence_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/12-displaced-absence-failure
    temporary_absence_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/13-temporary-absence-failure

evidence_paths:
  controller_manifest: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/evidence/controller-build-manifest.json
  controller_static_review: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/evidence/controller-static-review.json
  fault_injection_static_review: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/evidence/fault-injection-static-review.json
  build_attestation: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260712/evidence/controller-build-attestation.json
  fixture_proof_manifest: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/fixture-proof-manifest.json
  fixture_static_source_review: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/static-source-review.json
  scenario_results: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/scenario-results.json
  fixture_proof_closeout: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/fixture-proof-closeout.json
  all_absent_before_authorization: required

allowed_controller_actions:
  - create_only_bound_fixture_roots
  - retain_bound_parent_directory_fds
  - create_exact_synthetic_candidate_and_preimage
  - perform_setup_RENAME_SWAP_only_inside_fixture_root
  - deliver_exact_FD3_metadata_manifest
  - deliver_exact_FD4_fault_plan
  - invoke_exact_bound_writer_binary
  - collect_schema_conforming_results
  - fsync_and_close_bound_evidence
  - cleanup_only_bound_fixture_and_controller_paths

forbidden_controller_actions:
  - generic_procedure_dispatch
  - Execution_Companion_transport
  - arbitrary_repo_execution
  - arbitrary_path_input
  - binding_package_access_or_mutation
  - config_or_auth_access_or_mutation
  - Phase_1_execution
  - Codex_or_MCP_invocation
  - B1_rerun
  - Git_stage_commit_push
  - old_fixture_binary_reuse_as_commit_retain_writer

matrix_execution:
  invocation: exact_no_argument_entrypoint
  scenario_count: 14
  shared_base_created_once: true
  per_scenario_root: exact_bound_matrix_path
  parent_fd_closed_before_next_scenario: required
  aggregate_evidence:
    - /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/fixture-proof-manifest.json
    - /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/static-source-review.json
    - /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/scenario-results.json
    - /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/fixture-proof-closeout.json
  scenario_stdout_and_stderr: captured_in_bounded_memory_and_classified
  raw_writer_output_persistence: forbidden

evidence_acceptance_authority:
  all_passed_source: filesystem_state_predicates_and_semantic_result
  success_requires:
    - target_equals_candidate
    - displaced_absent
  exact_rollback_requires:
    - target_equals_preimage
    - displaced_equals_candidate
    - rollback_claim_allowed
  post_commit_failure_requires:
    - target_equals_candidate
    - displaced_absent
    - post_commit_rollback_forbidden
  scenario_fields:
    - observed_result
    - target_identity_after_result
    - displaced_path_state
    - target_hash_and_length_result
    - target_metadata_result
    - temporary_paths_result
    - rollback_claim_allowed
    - filesystem_state_matches

synthetic_metadata_fixture:
  xattr:
    name: com.planloop.fixture
    value: PLANLOOP_FIXTURE_XATTR_V1
    source: bound_preimage_target
    transfer: transient_opaque_copy_to_candidate
    verification: independent_digest_and_presence
  ACL:
    source: bound_preimage_target
    transfer: transient_opaque_copy_to_candidate
    verification: independent_digest
  raw_metadata_logging: forbidden
  raw_metadata_evidence: forbidden
```

## Deterministic fault-injection matrix

The controller must bind one exact `FaultPlan` per scenario. A plan that does
not identify an operation and ordinal, or that cannot be reproduced from the
same controller source and writer source closure, is unsupported and blocks
the entire proof.

```yaml
fault_injection:
  deterministic: required
  independently_bound: required
  writer_binary_mutation: forbidden
  unbound_dynamic_interposer: forbidden
  timing_race_only: forbidden
  static_expectation_only: forbidden

required_faults:
  target_file_fsync_failure:
    operation: FAULT_FSYNC
    phase: PRE_COMMIT
    ordinal: 1
    expected_result: BLOCKED_PRECOMMIT_ROLLED_BACK_OR_BLOCKED_FAIL_CLOSED
  unlink_failure_before_removal:
    operation: FAULT_UNLINKAT
    phase: PRE_COMMIT
    ordinal: 1
    expected_result: BLOCKED_PRECOMMIT_ROLLED_BACK_OR_BLOCKED_FAIL_CLOSED
  rollback_failure:
    operation: FAULT_RENAMEATX
    phase: PRE_COMMIT
    ordinal: 1
    expected_result: BLOCKED_FAIL_CLOSED
  parent_directory_fsync_failure:
    operation: FAULT_FSYNC
    phase: POST_COMMIT
    ordinal: 1
    expected_result: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
  final_target_hash_failure:
    operation: FAULT_READ
    phase: POST_COMMIT
    ordinal: 1
    expected_result: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
  final_target_metadata_failure:
    operation: FAULT_FSTATAT
    phase: POST_COMMIT
    ordinal: 1
    expected_result: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
  displaced_absence_failure:
    operation: FAULT_FSTATAT
    phase: POST_COMMIT
    ordinal: 2
    expected_result: BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT
  temporary_absence_failure:
    operation: FAULT_FSTATAT
    phase: POST_COMMIT
    ordinal: 2
    expected_result: BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT

unsupported_scenario:
  result: BLOCKED_FAIL_CLOSED
  capability_PASS: forbidden
  fixture_retry: forbidden
```

The source-fixed plan values above must be revalidated from both embedded
source blocks before any fixture root is created. They may not be guessed from
timing, supplied through an unbound environment variable, or altered per run.

For every scenario, the controller must classify the writer's bounded combined
stdout/stderr into one of the declared semantic results and independently
record target identity, displaced-path state, target hash/length result,
target metadata result, temporary-path result, and whether an exact rollback
claim is allowed. An exit status without the semantic output classification is
not a proof result.

## Build acceptance and transition

This definition does not authorize controller build. A separate execution
authorization must bind the final envelope bytes, both embedded source
digests, compiler/SDK closure, exact build paths, and absence of every build
and evidence path.

```yaml
on_build_pass:
  result: PASS_FIXTURE_PROOF_CONTROLLER_BUILD_COMPLETED
  controller_binary: exact_new_identity
  fault_injection_binary: exact_new_identity
  fixture_execution_authorized: false
  binding_package_rebuild_retry_authorized: false
  phase_1_execution_authorized: false
  b1_rerun_authorized: false
  git_stage_commit_push: false

on_build_blocked:
  result: BLOCKED_FAIL_CLOSED
  controller_binary: NOT_ACCEPTED
  fault_injection_binary: NOT_ACCEPTED
  fixture_execution_authorized: false
  binding_package_rebuild_retry_authorized: false
  binding_package_preimage_unchanged: required

unsupported_fault_or_proof:
  result: BLOCKED_FAIL_CLOSED
  capability_PASS: forbidden
  fixture_execution_authorized: false
```

## Creation-lane closeout

```yaml
creation_lane:
  allowed_file:
    - docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-fixture-proof-controller-build-authorization-envelope.md
  direct_validation:
    valid_utf8: required
    carriage_return_bytes: forbidden
    final_newline: exactly_one
    trailing_whitespace: forbidden
    markdown_fences_balanced: required
    controller_source_digest:
      byte_length: 51775
      sha256: 392051be57aaf80fc10c96a45addb1e99296a1f304fd0d6cbad1b2c7b5f670e8
    fault_injection_source_digest:
      byte_length: 4394
      sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a
    envelope_byte_length: exact
    envelope_sha256: externally_recorded
  controller_source_materialized: false
  fault_injection_source_materialized: false
  controller_binary_built: false
  fault_injection_binary_built: false
  fixture_roots_created: false
  fixture_proof_executed: false
  evidence_created: false
  binding_package_modified: false
  phase_1_executed: false
  b1_rerun: false
  git_stage_commit_push: false
```
