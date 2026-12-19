import crypto from "node:crypto";
import path from "node:path";
import { execFileSync } from "node:child_process";

const fail = message => { throw new Error(message); };

export function normalizeSmbSource(value) {
  if (typeof value !== "string" || /[\u0000-\u0020\u007f?#]/u.test(value)) fail("SMB source confirmation format is invalid.");
  const match = value.match(/^smb:\/\/([^/@:]+)\/([^/]+)\/?$/iu);
  if (!match) fail("SMB source confirmation must be smb://HOST/SHARE.");
  return `smb://${match[1].toLowerCase()}/${match[2]}`;
}

function decodeMountEscapes(value) {
  return value.replace(/\\([0-7]{3})/gu, (_match, octal) => String.fromCharCode(Number.parseInt(octal, 8)));
}

export function findSmbMountIdentity(rootPath, mountOutput) {
  const resolvedRoot = path.resolve(rootPath);
  const mounts = String(mountOutput ?? "").split(/\r?\n/u).flatMap(line => {
    const separator = line.lastIndexOf(" on ");
    if (separator <= 0) return [];
    const source = decodeMountEscapes(line.slice(0, separator).trim());
    const rest = line.slice(separator + 4);
    const optionStart = rest.lastIndexOf(" (");
    if (optionStart < 0 || !rest.endsWith(")")) return [];
    const mountPoint = decodeMountEscapes(rest.slice(0, optionStart));
    const options = rest.slice(optionStart + 2, -1).split(",").map(option => option.trim());
    return [{ source, mountPoint, options }];
  }).filter(item => resolvedRoot === item.mountPoint || resolvedRoot.startsWith(`${item.mountPoint.replace(/\/$/u, "")}/`))
    .sort((left, right) => right.mountPoint.length - left.mountPoint.length);

  const mount = mounts[0];
  if (!mount || !mount.options.includes("smbfs")) return undefined;
  const source = mount.source.replace(/^\/\/[^/@]+@/u, "//");
  const match = source.match(/^\/\/([^/]+)\/([^/]+)$/u);
  if (!match) fail("Could not identify the mounted SMB server/share.");
  return {
    mount_point: mount.mountPoint,
    identity: normalizeSmbSource(`smb://${match[1]}/${match[2]}`),
  };
}

export function currentSmbMountIdentity(rootPath) {
  let output;
  try {
    output = execFileSync("/sbin/mount", [], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    const observationError = new Error("Could not read the current mount table.");
    if (typeof error?.code === "string") observationError.code = error.code;
    if (typeof error?.signal === "string") observationError.signal = error.signal;
    if (Number.isInteger(error?.status)) observationError.status = error.status;
    throw observationError;
  }
  return findSmbMountIdentity(rootPath, output);
}

export function stableSmbGitIdentityDigests({ gitDir, gitCommonDir }) {
  const absolutePathDigest = value => {
    if (value === undefined) return null;
    if (typeof value !== "string" || !path.isAbsolute(value)) fail("Stable SMB Git identity path is invalid.");
    return crypto.createHash("sha256").update(path.resolve(value), "utf8").digest("hex");
  };
  return {
    git_dir_digest: absolutePathDigest(gitDir),
    git_common_dir_digest: absolutePathDigest(gitCommonDir),
  };
}

export function stableSmbRootIdentityDigest({ canonicalPath, canonicalPathDigest, rootType, smbSource, filesystemInode, remote, gitDir, gitCommonDir }) {
  if (typeof canonicalPath !== "string" || !path.isAbsolute(canonicalPath) || path.resolve(canonicalPath) !== canonicalPath ||
      typeof canonicalPathDigest !== "string" || !/^[a-f0-9]{64}$/iu.test(canonicalPathDigest) ||
      !["repository", "evidence", "directory"].includes(rootType) ||
      typeof filesystemInode !== "string" || !/^\d+$/u.test(filesystemInode)) {
    fail("Stable SMB Root identity material is incomplete.");
  }
  const { git_dir_digest: gitDirDigest, git_common_dir_digest: gitCommonDirDigest } = stableSmbGitIdentityDigests({ gitDir, gitCommonDir });
  if (rootType === "repository" && (!gitDirDigest || !gitCommonDirDigest)) {
    fail("Stable SMB Repository identity requires both Git directory and common directory.");
  }
  if (rootType === "evidence" && (gitDirDigest || gitCommonDirDigest || remote)) {
    fail("Stable SMB Evidence identity cannot carry Repository identity.");
  }
  if (rootType === "directory" && (gitDirDigest || gitCommonDirDigest || remote)) {
    fail("Stable SMB Directory identity cannot carry Repository identity.");
  }
  return crypto.createHash("sha256").update(JSON.stringify({
    canonical_path: canonicalPath,
    canonical_path_digest: canonicalPathDigest,
    root_type: rootType,
    smb_source: normalizeSmbSource(smbSource),
    filesystem_inode: filesystemInode,
    remote: remote || null,
    git_dir_digest: gitDirDigest,
    git_common_dir_digest: gitCommonDirDigest,
  }), "utf8").digest("hex");
}
