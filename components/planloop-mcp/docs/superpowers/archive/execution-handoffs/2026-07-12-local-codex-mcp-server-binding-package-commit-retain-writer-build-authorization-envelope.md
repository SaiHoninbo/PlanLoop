# COMMIT_RETAIN_WRITER_BUILD_AUTHORIZATION_ENVELOPE

## Envelope state

```yaml
artifact: COMMIT_RETAIN_WRITER_BUILD_AUTHORIZATION_ENVELOPE
formal_state: BUILD_AUTHORIZATION_ENVELOPE_DEFINED_NOT_AUTHORIZED
build_authorization_issued: false
binary_built: false
post_build_attestation_created: false
fixture_proof_authorized: false
binding_package_rebuild_retry_authorized: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
git_stage_commit_push: false
```

This envelope authorizes no build until a separate explicit execution
authorization is issued. It authorizes no fixture operation, commit/retain
operation, binding-package mutation, Phase 1, B1, Codex/MCP invocation, or
Git action.

## Immutable gate-definition binding

```yaml
gate_definition:
  path: docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-implementation-gate.md
  byte_length: 11224
  sha256: 71aad81fe836fcdb7c3e57fd6fc3ae59f0db51a8e0317d5ffa42cfbb65c1d44c
  mutation_forbidden: true
```

The gate-definition hash is an input to this envelope. This envelope's own
SHA-256 is recorded externally by the creation-lane closeout and is not stored
inside the envelope itself.

## Source authority

The source authority is the exact UTF-8 byte sequence between the `c` fence
markers below, including its final LF and excluding the Markdown fence
markers. No parser, formatter, YAML reserialization, line-ending conversion,
whitespace conversion, or external source fallback is permitted.

```yaml
source:
  authority: EMBEDDED_EXACT_BYTES
  encoding: UTF8_LITERAL_CODE_BLOCK_CONTENT_EXCLUDING_MARKERS
  normalization: forbidden
  byte_length: 20479
  sha256: 9398ea767b5c17bcf8df383339e14a759febb8e48922087b35e1c1351308112a
  materialized_before_build_authorization: false
```

superseded:
  source_sha256: 1ab7ccdfa3e94680d87c48e7efe72076cd638df6cb8ec44d9f6a2f286e7437a8
  envelope_sha256: 2547c3d170961c66d3ee775f7006662fb8c3e5c0330c7167ca405974b5e185f3

```c
#define _DARWIN_C_SOURCE 1
#include <CommonCrypto/CommonDigest.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/stdio.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/xattr.h>
#include <unistd.h>

typedef struct { dev_t device; ino_t inode; } Identity;
typedef struct {
  uintmax_t length;
  mode_t mode;
  uid_t uid;
  gid_t gid;
  uint32_t flags;
  char acl_sha256[65];
  char xattr_sha256[65];
} MetadataExpectation;
typedef struct {
  Identity identity;
  char sha256[65];
  MetadataExpectation metadata;
} EntryExpectation;

static int fail(const char *operation) {
  fprintf(stderr, "FAIL %s: %s\n", operation, strerror(errno));
  return 1;
}

static void hex_digest(const unsigned char *digest, char out[65]) {
  static const char hex[] = "0123456789abcdef";
  for (size_t i = 0; i < 32; i++) {
    out[i * 2] = hex[digest[i] >> 4];
    out[i * 2 + 1] = hex[digest[i] & 15];
  }
  out[64] = '\0';
}

static void hash_u64(CC_SHA256_CTX *context, uint64_t value) {
  unsigned char bytes[8];
  for (size_t i = 0; i < 8; i++) bytes[7 - i] = (unsigned char)(value >> (i * 8));
  CC_SHA256_Update(context, bytes, (CC_LONG)sizeof(bytes));
}

static int finish_hash(CC_SHA256_CTX *context, char out[65]) {
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256_Final(digest, context);
  hex_digest(digest, out);
  return 0;
}

static int hash_literal(const char *literal, char out[65]) {
  CC_SHA256_CTX context;
  CC_SHA256_Init(&context);
  CC_SHA256_Update(&context, literal, (CC_LONG)strlen(literal));
  return finish_hash(&context, out);
}

static int hash_fd(int fd, char out[65], uintmax_t *length_out) {
  if (fsync(fd) != 0) return fail("target_file_fsync");
  if (lseek(fd, 0, SEEK_SET) < 0) return fail("seek_bound_entry");
  CC_SHA256_CTX context;
  CC_SHA256_Init(&context);
  unsigned char buffer[16384];
  uintmax_t length = 0;
  for (;;) {
    ssize_t count = read(fd, buffer, sizeof(buffer));
    if (count < 0) return fail("read_bound_entry");
    if (count == 0) break;
    if ((uintmax_t)count > UINTMAX_MAX - length) { errno = EOVERFLOW; return fail("entry_length_overflow"); }
    length += (uintmax_t)count;
    CC_SHA256_Update(&context, buffer, (CC_LONG)count);
  }
  *length_out = length;
  finish_hash(&context, out);
  return 0;
}

static int hash_acl_fd(int fd, char out[65]) {
  acl_t acl = acl_get_fd(fd);
  if (acl == NULL) {
    if (errno == ENOATTR || errno == EINVAL || errno == ENOTSUP) return hash_literal("ACL_ABSENT_V1", out);
    return fail("get_bound_acl");
  }
  ssize_t text_length = 0;
  char *text = acl_to_text(acl, &text_length);
  if (text == NULL || text_length < 0 || text_length > INT32_MAX) {
    int saved = errno == 0 ? EINVAL : errno;
    acl_free(acl);
    errno = saved;
    return fail("serialize_bound_acl");
  }
  CC_SHA256_CTX context;
  CC_SHA256_Init(&context);
  CC_SHA256_Update(&context, "ACL_PRESENT_V1", (CC_LONG)(sizeof("ACL_PRESENT_V1") - 1));
  hash_u64(&context, (uint64_t)text_length);
  CC_SHA256_Update(&context, text, (CC_LONG)text_length);
  acl_free(text);
  acl_free(acl);
  return finish_hash(&context, out);
}

static int compare_names(const void *left, const void *right) {
  const char *const *left_name = (const char *const *)left;
  const char *const *right_name = (const char *const *)right;
  return strcmp(*left_name, *right_name);
}

static int hash_xattrs_fd(int fd, char out[65]) {
  ssize_t names_length = flistxattr(fd, NULL, 0, XATTR_NOFOLLOW);
  if (names_length < 0) {
    if (errno == ENOATTR || errno == ENOTSUP) return hash_literal("XATTR_ABSENT_V1", out);
    return fail("list_bound_xattrs");
  }
  if (names_length == 0) return hash_literal("XATTR_ABSENT_V1", out);
  char *names = calloc(1, (size_t)names_length);
  if (names == NULL) { errno = ENOMEM; return fail("allocate_xattr_names"); }
  ssize_t reread_length = flistxattr(fd, names, (size_t)names_length, XATTR_NOFOLLOW);
  if (reread_length != names_length) {
    int saved = errno == 0 ? EAGAIN : errno;
    free(names);
    errno = saved;
    return fail("reread_bound_xattrs");
  }
  size_t name_count = 0;
  for (size_t offset = 0; offset < (size_t)names_length;) {
    size_t remaining = (size_t)names_length - offset;
    size_t name_length = strnlen(names + offset, remaining);
    if (name_length == 0 || name_length + 1 > remaining) {
      free(names);
      errno = EINVAL;
      return fail("invalid_xattr_name_list");
    }
    name_count++;
    offset += name_length + 1;
  }
  char **name_list = calloc(name_count, sizeof(*name_list));
  if (name_list == NULL) {
    free(names);
    errno = ENOMEM;
    return fail("allocate_xattr_name_list");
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
      return fail("get_bound_xattr_length");
    }
    hash_u64(&context, (uint64_t)value_length);
    if (value_length > 0) {
      void *value = malloc((size_t)value_length);
      if (value == NULL) {
        free(name_list);
        free(names);
        errno = ENOMEM;
        return fail("allocate_bound_xattr");
      }
      ssize_t reread_value_length = fgetxattr(fd, name, value, (size_t)value_length, 0, 0);
      if (reread_value_length != value_length) {
        int saved = errno == 0 ? EAGAIN : errno;
        free(value);
        free(name_list);
        free(names);
        errno = saved;
        return fail("reread_bound_xattr");
      }
      CC_SHA256_Update(&context, value, (CC_LONG)value_length);
      free(value);
    }
  }
  free(name_list);
  free(names);
  return finish_hash(&context, out);
}

static int valid_digest(const char *value) {
  if (strlen(value) != 64) { errno = EINVAL; return 0; }
  for (size_t i = 0; i < 64; i++) {
    const char c = value[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) { errno = EINVAL; return 0; }
  }
  return 1;
}

static int valid_name(const char *name) {
  if (name[0] == '\0' || strcmp(name, ".") == 0 || strcmp(name, "..") == 0 || strchr(name, '/') != NULL) {
    errno = EINVAL;
    return 0;
  }
  return 1;
}

static int verify_entry(int parent_fd, const char *name, const EntryExpectation *expected, char actual_hash[65]) {
  if (!valid_name(name)) return fail("bound_name");
  struct stat by_name;
  if (fstatat(parent_fd, name, &by_name, AT_SYMLINK_NOFOLLOW) != 0) return fail("fstatat_bound_entry");
  if (!S_ISREG(by_name.st_mode)) { errno = EINVAL; return fail("regular_file_required"); }
  if (by_name.st_dev != expected->identity.device || by_name.st_ino != expected->identity.inode) { errno = EBUSY; return fail("bound_identity_mismatch"); }
  if ((uintmax_t)by_name.st_size != expected->metadata.length) { errno = EIO; return fail("bound_length_mismatch"); }
  if ((by_name.st_mode & 07777) != expected->metadata.mode || by_name.st_uid != expected->metadata.uid ||
      by_name.st_gid != expected->metadata.gid || (uint32_t)by_name.st_flags != expected->metadata.flags) {
    errno = EIO;
    return fail("bound_metadata_mismatch");
  }
  int fd = openat(parent_fd, name, O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return fail("openat_bound_entry");
  struct stat by_fd;
  if (fstat(fd, &by_fd) != 0) { int saved = errno; close(fd); errno = saved; return fail("fstat_bound_fd"); }
  if (by_fd.st_dev != by_name.st_dev || by_fd.st_ino != by_name.st_ino || (uintmax_t)by_fd.st_size != expected->metadata.length) {
    close(fd);
    errno = EBUSY;
    return fail("fd_identity_or_length_mismatch");
  }
  if (fsync(fd) != 0) { int saved = errno; close(fd); errno = saved; return fail("target_file_fsync"); }
  uintmax_t actual_length = 0;
  int result = hash_fd(fd, actual_hash, &actual_length);
  int saved = errno;
  char actual_acl_hash[65];
  char actual_xattr_hash[65];
  if (result == 0) result = hash_acl_fd(fd, actual_acl_hash);
  if (result == 0) result = hash_xattrs_fd(fd, actual_xattr_hash);
  close(fd);
  errno = saved;
  if (result != 0) return result;
  if (actual_length != expected->metadata.length || strcmp(actual_hash, expected->sha256) != 0 ||
      strcmp(actual_acl_hash, expected->metadata.acl_sha256) != 0 ||
      strcmp(actual_xattr_hash, expected->metadata.xattr_sha256) != 0) {
    errno = EIO;
    return fail("bound_content_or_metadata_mismatch");
  }
  return 0;
}

static int verify_parent_identity(int parent_fd, Identity expected_parent) {
  struct stat parent_state;
  if (fstat(parent_fd, &parent_state) != 0 || !S_ISDIR(parent_state.st_mode) ||
      parent_state.st_dev != expected_parent.device || parent_state.st_ino != expected_parent.inode) return 0;
  return 1;
}

static int verify_identity_only(int parent_fd, const char *name, Identity expected_identity) {
  if (!valid_name(name)) return 0;
  struct stat by_name;
  if (fstatat(parent_fd, name, &by_name, AT_SYMLINK_NOFOLLOW) != 0 || !S_ISREG(by_name.st_mode) ||
      by_name.st_dev != expected_identity.device || by_name.st_ino != expected_identity.inode) return 0;
  int fd = openat(parent_fd, name, O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return 0;
  struct stat by_fd;
  int result = fstat(fd, &by_fd) == 0 && S_ISREG(by_fd.st_mode) &&
               by_fd.st_dev == expected_identity.device && by_fd.st_ino == expected_identity.inode;
  close(fd);
  return result;
}

static int rollback_before_commit(int parent_fd, const char *target_name, const char *displaced_name,
                                  Identity expected_parent, const EntryExpectation *candidate,
                                  const EntryExpectation *preimage) {
  if (!verify_parent_identity(parent_fd, expected_parent) ||
      !verify_identity_only(parent_fd, target_name, candidate->identity) ||
      !verify_identity_only(parent_fd, displaced_name, preimage->identity)) return 1;
  if (renameatx_np(parent_fd, target_name, parent_fd, displaced_name, RENAME_SWAP) != 0) return fail("rollback_RENAME_SWAP");
  if (fsync(parent_fd) != 0) return fail("rollback_parent_fsync");
  char actual_hash[65];
  if (verify_entry(parent_fd, target_name, preimage, actual_hash) != 0 ||
      verify_entry(parent_fd, displaced_name, candidate, actual_hash) != 0) return fail("rollback_verification");
  return 0;
}

static int rollback_or_block(int parent_fd, const char *target_name, const char *displaced_name,
                             Identity expected_parent, const EntryExpectation *candidate,
                             const EntryExpectation *preimage) {
  if (!verify_parent_identity(parent_fd, expected_parent) ||
      !verify_identity_only(parent_fd, target_name, candidate->identity) ||
      !verify_identity_only(parent_fd, displaced_name, preimage->identity)) {
    printf("BLOCKED_FAIL_CLOSED\n");
  } else if (rollback_before_commit(parent_fd, target_name, displaced_name, expected_parent, candidate, preimage) == 0) {
    printf("BLOCKED_PRECOMMIT_ROLLED_BACK\n");
  } else {
    printf("BLOCKED_FAIL_CLOSED\n");
  }
  return 2;
}

static int verify_temporary_paths_absent(int parent_fd, const char *displaced_name) {
  struct stat state;
  if (fstatat(parent_fd, displaced_name, &state, AT_SYMLINK_NOFOLLOW) == 0) {
    errno = EEXIST;
    return fail("temporary_path_present");
  }
  if (errno != ENOENT) return fail("temporary_path_absence_check");
  return 0;
}

static int commit_retain(int parent_fd, const char *target_name, const char *displaced_name,
                         Identity expected_parent, const EntryExpectation *candidate,
                         const EntryExpectation *preimage) {
  char actual_candidate_hash[65];
  char actual_preimage_hash[65];
  if (!verify_parent_identity(parent_fd, expected_parent)) {
    printf("BLOCKED_FAIL_CLOSED\n");
    return 2;
  }
  if (verify_entry(parent_fd, target_name, candidate, actual_candidate_hash) != 0 ||
      verify_entry(parent_fd, displaced_name, preimage, actual_preimage_hash) != 0) {
    return rollback_or_block(parent_fd, target_name, displaced_name, expected_parent, candidate, preimage);
  }
  if (!verify_parent_identity(parent_fd, expected_parent) ||
      !verify_identity_only(parent_fd, target_name, candidate->identity) ||
      !verify_identity_only(parent_fd, displaced_name, preimage->identity)) {
    return rollback_or_block(parent_fd, target_name, displaced_name, expected_parent, candidate, preimage);
  }
  if (unlinkat(parent_fd, displaced_name, 0) != 0) {
    return rollback_or_block(parent_fd, target_name, displaced_name, expected_parent, candidate, preimage);
  }
  if (!verify_parent_identity(parent_fd, expected_parent) || fsync(parent_fd) != 0) {
    printf("BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN\n");
    return 3;
  }
  if (verify_entry(parent_fd, target_name, candidate, actual_candidate_hash) != 0) {
    printf("BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN\n");
    return 3;
  }
  if (verify_temporary_paths_absent(parent_fd, displaced_name) != 0) {
    printf("BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT\n");
    return 3;
  }
  printf("PASS_COMMIT_RETAIN\n");
  return 0;
}

static int read_exact(int fd, void *buffer, size_t length) {
  unsigned char *bytes = (unsigned char *)buffer;
  size_t offset = 0;
  while (offset < length) {
    ssize_t count = read(fd, bytes + offset, length - offset);
    if (count < 0) return fail("read_metadata_manifest");
    if (count == 0) { errno = EPIPE; return fail("short_metadata_manifest"); }
    offset += (size_t)count;
  }
  return 0;
}

static int read_u64_be(int fd, uint64_t *value) {
  unsigned char bytes[8];
  if (read_exact(fd, bytes, sizeof(bytes)) != 0) return 1;
  uint64_t result = 0;
  for (size_t i = 0; i < sizeof(bytes); i++) result = (result << 8) | bytes[i];
  *value = result;
  return 0;
}

static int read_digest(int fd, char out[65]) {
  if (read_exact(fd, out, 64) != 0) return 1;
  out[64] = '\0';
  if (!valid_digest(out)) return fail("metadata_digest_encoding");
  return 0;
}

static int assign_metadata_value(uint64_t value, MetadataExpectation *metadata, size_t field) {
  if (field == 0) {
    metadata->length = (uintmax_t)value;
    if ((uint64_t)metadata->length != value) { errno = EOVERFLOW; return fail("metadata_length_range"); }
  }
  else if (field == 1) {
    metadata->mode = (mode_t)value;
    if ((uint64_t)metadata->mode != value) { errno = EOVERFLOW; return fail("metadata_mode_range"); }
  } else if (field == 2) {
    metadata->uid = (uid_t)value;
    if ((uint64_t)metadata->uid != value) { errno = EOVERFLOW; return fail("metadata_uid_range"); }
  } else if (field == 3) {
    metadata->gid = (gid_t)value;
    if ((uint64_t)metadata->gid != value) { errno = EOVERFLOW; return fail("metadata_gid_range"); }
  } else if (field == 4) {
    metadata->flags = (uint32_t)value;
    if ((uint64_t)metadata->flags != value) { errno = EOVERFLOW; return fail("metadata_flags_range"); }
  } else {
    errno = EINVAL;
    return fail("metadata_field");
  }
  return 0;
}

static int read_metadata_record(int fd, MetadataExpectation *metadata) {
  for (size_t field = 0; field < 5; field++) {
    uint64_t value = 0;
    if (read_u64_be(fd, &value) != 0 || assign_metadata_value(value, metadata, field) != 0) return 1;
  }
  if (read_digest(fd, metadata->acl_sha256) != 0 || read_digest(fd, metadata->xattr_sha256) != 0) return 1;
  return 0;
}

static int read_metadata_manifest(int metadata_fd, Identity *expected_parent,
                                  EntryExpectation *candidate, EntryExpectation *preimage) {
  unsigned char magic[8];
  if (read_exact(metadata_fd, magic, sizeof(magic)) != 0) return 1;
  if (memcmp(magic, "PLCRMET1", sizeof(magic)) != 0) { errno = EINVAL; return fail("metadata_manifest_magic"); }
  uint64_t parent_device = 0;
  uint64_t parent_inode = 0;
  if (read_u64_be(metadata_fd, &parent_device) != 0 || read_u64_be(metadata_fd, &parent_inode) != 0) return 1;
  expected_parent->device = (dev_t)parent_device;
  expected_parent->inode = (ino_t)parent_inode;
  if ((uint64_t)expected_parent->device != parent_device || (uint64_t)expected_parent->inode != parent_inode) {
    errno = EOVERFLOW;
    return fail("parent_identity_range");
  }
  if (read_metadata_record(metadata_fd, &candidate->metadata) != 0 ||
      read_metadata_record(metadata_fd, &preimage->metadata) != 0) return 1;
  unsigned char extra;
  errno = 0;
  ssize_t count = read(metadata_fd, &extra, 1);
  if (count != 0) { errno = EINVAL; return fail("metadata_manifest_trailing_bytes"); }
  if (errno != 0 && errno != EAGAIN) return fail("metadata_manifest_eof");
  return 0;
}

static int parse_uintmax_decimal(const char *text, uintmax_t *value) {
  if (text[0] == '\0' || text[0] == '-') { errno = EINVAL; return fail("unsigned_argument"); }
  char *end = NULL;
  errno = 0;
  uintmax_t parsed = strtoumax(text, &end, 10);
  if (errno == ERANGE || end == text || *end != '\0') { errno = errno == ERANGE ? ERANGE : EINVAL; return fail("unsigned_argument"); }
  *value = parsed;
  return 0;
}

static int parse_identity(const char *device_text, const char *inode_text, Identity *identity) {
  uintmax_t device = 0;
  uintmax_t inode = 0;
  if (parse_uintmax_decimal(device_text, &device) != 0 || parse_uintmax_decimal(inode_text, &inode) != 0) return 1;
  identity->device = (dev_t)device;
  identity->inode = (ino_t)inode;
  if ((uintmax_t)identity->device != device || (uintmax_t)identity->inode != inode) {
    errno = EOVERFLOW;
    return fail("identity_range");
  }
  return 0;
}

static int parse_digest(const char *value, char out[65]) {
  if (!valid_digest(value)) return fail("digest_argument");
  memcpy(out, value, 65);
  return 0;
}

int main(int argc, char **argv) {
  if (argc != 11 || strcmp(argv[1], "commit-retain") != 0) {
    fprintf(stderr, "usage: commit-retain <parent_fd> <target> <displaced> <candidate_sha256> <candidate_dev> <candidate_ino> <preimage_sha256> <preimage_dev> <preimage_ino>\n");
    return 64;
  }
  char *fd_end = NULL;
  errno = 0;
  long parent_fd = strtol(argv[2], &fd_end, 10);
  if (errno == ERANGE || argv[2][0] == '-' || fd_end == argv[2] || *fd_end || parent_fd < 0 || parent_fd > INT_MAX) {
    errno = errno == ERANGE ? ERANGE : EINVAL;
    return fail("parent_fd_argument");
  }
  if (parent_fd == 3 || fcntl(3, F_GETFD) < 0) { errno = EINVAL; return fail("metadata_manifest_fd"); }
  struct stat parent_state;
  if (fstat((int)parent_fd, &parent_state) != 0 || !S_ISDIR(parent_state.st_mode)) { errno = ENOTDIR; return fail("parent_directory_fd"); }
  if (!valid_name(argv[3]) || !valid_name(argv[4])) return fail("bound_name");
  EntryExpectation candidate;
  EntryExpectation preimage;
  memset(&candidate, 0, sizeof(candidate));
  memset(&preimage, 0, sizeof(preimage));
  Identity expected_parent;
  if (parse_digest(argv[5], candidate.sha256) != 0 || parse_identity(argv[6], argv[7], &candidate.identity) != 0 ||
      parse_digest(argv[8], preimage.sha256) != 0 || parse_identity(argv[9], argv[10], &preimage.identity) != 0) return 64;
  if (read_metadata_manifest(3, &expected_parent, &candidate, &preimage) != 0) return 64;
  if (!verify_parent_identity((int)parent_fd, expected_parent)) {
    printf("BLOCKED_FAIL_CLOSED\n");
    return 2;
  }
  if (strcmp(candidate.metadata.acl_sha256, preimage.metadata.acl_sha256) != 0 ||
      strcmp(candidate.metadata.xattr_sha256, preimage.metadata.xattr_sha256) != 0 ||
      candidate.metadata.mode != preimage.metadata.mode || candidate.metadata.uid != preimage.metadata.uid ||
      candidate.metadata.gid != preimage.metadata.gid || candidate.metadata.flags != preimage.metadata.flags) {
    errno = EIO;
    return fail("candidate_metadata_policy");
  }
  return commit_retain((int)parent_fd, argv[3], argv[4], expected_parent, &candidate, &preimage);
}
```

The source above is not materialized or compiled during envelope creation.
The source byte length and SHA-256 fields are finalized from this exact block
before the envelope's direct validation completes.

```yaml
writer_argv_contract:
  argc: 11
  argv[1]: commit-retain
  parent_directory_fd: argv[2]
  target_name: argv[3]
  displaced_name: argv[4]
  candidate_hash: argv[5]
  candidate_device: argv[6]
  candidate_inode: argv[7]
  preimage_hash: argv[8]
  preimage_device: argv[9]
  preimage_inode: argv[10]
  path_inputs: bound_basename_only
  slash_or_dot_path: rejected

metadata_manifest_transport:
  fd: 3
  source: SAME_BOUND_CONTROLLER_PROCESS
  wire_magic: PLCRMET1
  encoding: exact_binary_big_endian
  parent_directory_identity:
    device: exact
    inode: exact
    checked_before_any_target_or_displaced_operation: required
  records:
    - parent_directory_device
    - parent_directory_inode
    - candidate_byte_length
    - candidate_mode
    - candidate_uid
    - candidate_gid
    - candidate_file_flags
    - candidate_acl_sha256
    - candidate_xattr_manifest_sha256
    - preimage_byte_length
    - preimage_mode
    - preimage_uid
    - preimage_gid
    - preimage_file_flags
    - preimage_acl_sha256
    - preimage_xattr_manifest_sha256
  trailing_bytes: forbidden
  stdin_payload: forbidden
  environment_payload: forbidden
  arbitrary_metadata_path: forbidden
```

## Toolchain and exact disposable paths

```yaml
toolchain:
  compiler_realpath: /usr/bin/clang
  compiler_sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
  compiler_device: 16777231
  compiler_inode: 1152921500312571500
  compiler_version: Apple clang version 21.0.0 (clang-2100.3.20.102)
  SDK_path: /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
  SDK_version: 27.0
  SDK_header_closure:
    sys/stdio.h: a8078ae1cba1a46a66d0de6fe7f13bbc969cdb7e78fc2d4b9a5c5cdaaf16126b
    sys/acl.h: 9511f84f0abe1e108e10979900d4fea8567534aef78f0984f7050c49f6c29ff7
    sys/xattr.h: 60e1518429a9df2501dbec28b09642cc3a67cf1508bef0c6d8e9c1de3e1ef408
    CommonCrypto/CommonDigest.h: 83a9705bbc8d44f27ee61801064ee99288496a038d623f152aa30db6819e9ca6
  architecture: arm64
  build_argv:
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
    - <source_path>
    - -o
    - <binary_path>
  build_environment:
    LC_ALL: C
    LANG: C
    HOME: <implementation_root>
    PATH: /usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin
    TMPDIR: <implementation_root>/build

toolchain_revalidation:
  clang_realpath: required
  clang_device_inode: required
  clang_sha256: required
  timing:
    - before_envelope_correction_closeout
    - immediately_before_build

disposable_paths:
  implementation_root: /private/tmp/planloop-commit-retain-writer-build.20260712
  source_path: /private/tmp/planloop-commit-retain-writer-build.20260712/src/commit-retain-writer.c
  binary_path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  evidence_root: /private/tmp/planloop-commit-retain-writer-build.20260712/evidence
  implementation_root_must_be_absent_before_authorization: true
  fixture_roots: exact_values_in_later_fixture_authorization
```

The compiler, SDK, architecture, environment, and paths above are inputs to
the later build authorization. No binary hash or binary byte length is
declared by this build envelope before compilation.

## Authorized build operations

```yaml
authorized_only_after_separate_execution_authorization:
  - verify_gate_definition_path_bytes_and_sha256
  - verify_envelope_embedded_source_bytes_and_sha256
  - verify_compiler_realpath_device_inode_and_sha256
  - verify_implementation_root_absent
  - create_implementation_root
  - materialize_source_to_exact_source_path
  - verify_materialized_source_bytes_and_sha256
  - invoke_exact_bound_compiler
  - read_binary_bytes
  - calculate_binary_byte_length
  - calculate_binary_sha256
  - create_immutable_post_build_attestation

forbidden:
  - fixture_creation
  - fixture_proof
  - commit_retain_operation
  - binding_package_access_or_mutation
  - config_or_auth_mutation
  - Phase_1
  - Codex_or_MCP_invocation
  - B1
  - git_stage_commit_push
```

## Artifact hashing and transition

```yaml
artifact_hashing:
  envelope_must_not_embed_its_own_sha256: true
  envelope_sha256_recorded_externally: true
  post_build_attestation_binds_envelope_sha256: true
  binary_hash_before_build: forbidden
  binary_byte_length_before_build: forbidden

success:
  result: PASS_COMMIT_RETAIN_WRITER_BUILD_COMPLETED
  fixture_proof_authorized: false
  binding_package_rebuild_retry_authorized: false

failure:
  result: BLOCKED_FAIL_CLOSED
  binary: NOT_ACCEPTED
  fixture_proof_authorized: false
  binding_package_rebuild_retry_authorized: false
```

The next artifact after a successful build is an immutable post-build
attestation. It binds this envelope's external SHA-256, the exact source and
toolchain closure, and the freshly read binary realpath, regular-file status,
byte length, SHA-256, device, inode, and mode. Only a later fixture-proof
authorization envelope may bind that attestation and authorize fixture proof.

## Creation-lane closeout

```yaml
creation_lane:
  allowed_file:
    - docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-build-authorization-envelope.md
  direct_validation:
    valid_utf8: required
    carriage_return_bytes: forbidden
    final_newline: exactly_one
    trailing_whitespace: forbidden
    markdown_fences_balanced: required
    byte_length: exact
    sha256: externally_recorded
  helper_source_materialized: false
  compiled: false
  binary_created: false
  fixture_created: false
  package_modified: false
  config_auth_modified: false
  phase_1_executed: false
  b1_rerun: false
  git_stage_commit_push: false
```
