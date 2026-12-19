import { execFileSync } from "node:child_process";
import fs from "node:fs";

export const SYSTEM_DATA_VOLUME_PATH = "/System/Volumes/Data";
const APFS_VOLUME_UUID = /^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/u;

export interface SystemDataVolumeIdentity {
  filesystem_device: string;
  filesystem_volume_uuid: string;
}

function plistStringValue(plist: string, key: string): string | undefined {
  const marker = `<key>${key}</key>`;
  const index = plist.indexOf(marker);
  if (index < 0 || index !== plist.lastIndexOf(marker)) return undefined;
  return plist.slice(index + marker.length).match(/^\s*<string>([^<&]+)<\/string>/u)?.[1];
}

export function parseSystemDataVolumePlist(
  plist: string,
  filesystemDevice: string,
): SystemDataVolumeIdentity | undefined {
  const mountPoint = plistStringValue(plist, "MountPoint");
  const filesystemType = plistStringValue(plist, "FilesystemType")?.toLowerCase();
  const volumeUuid = plistStringValue(plist, "VolumeUUID")?.toUpperCase();
  if (
    mountPoint !== SYSTEM_DATA_VOLUME_PATH ||
    filesystemType !== "apfs" ||
    !volumeUuid ||
    !APFS_VOLUME_UUID.test(volumeUuid) ||
    !/^[1-9][0-9]*$/u.test(filesystemDevice)
  ) {
    return undefined;
  }
  return { filesystem_device: filesystemDevice, filesystem_volume_uuid: volumeUuid };
}

export function currentSystemDataVolumeIdentitySync(): SystemDataVolumeIdentity | undefined {
  if (process.platform !== "darwin") return undefined;
  try {
    const before = fs.lstatSync(SYSTEM_DATA_VOLUME_PATH, { bigint: true });
    if (!before.isDirectory()) return undefined;
    const plist = execFileSync("/usr/sbin/diskutil", ["info", "-plist", SYSTEM_DATA_VOLUME_PATH], {
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 256 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const after = fs.lstatSync(SYSTEM_DATA_VOLUME_PATH, { bigint: true });
    if (!after.isDirectory() || after.dev !== before.dev || after.ino !== before.ino) return undefined;
    return parseSystemDataVolumePlist(plist, after.dev.toString());
  } catch {
    return undefined;
  }
}
