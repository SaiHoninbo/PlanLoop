import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { currentSystemDataVolumeIdentitySync, parseSystemDataVolumePlist } from "../src/apfsVolumeIdentity.js";
import { isDangerousRootCandidate, parseConfig } from "../src/config.js";

test("parseConfig assigns the default single active profile", () => {
  const config = parseConfig([]);

  assert.equal(config.profileName, "default");
  assert.equal(config.rootLabel, "MCP_TEST");
});

test("parseConfig preserves the public bind guard", () => {
  assert.throws(
    () => parseConfig(["--host", "0.0.0.0"]),
    /Refusing to bind to 0\.0\.0\.0 without --unsafe-allow-public-bind\./,
  );
});

test("parseConfig preserves dangerous root protection", () => {
  assert.throws(
    () => parseConfig(["--root", "/"]),
    /Refusing to use dangerous root path:/,
  );
});

test("parseConfig rejects /private without an explicit directory scope", () => {
  const previous = {
    roots: process.env.MCP_ROOTS,
    rootsFile: process.env.MCP_ROOTS_FILE,
    targetsFile: process.env.MCP_PROJECT_TARGETS_FILE,
  };
  delete process.env.MCP_ROOTS;
  delete process.env.MCP_ROOTS_FILE;
  delete process.env.MCP_PROJECT_TARGETS_FILE;
  try {
    assert.throws(
      () => parseConfig(["--root-map", "private=/private"]),
      /Refusing to use dangerous root path:/,
    );
  } finally {
    if (previous.roots === undefined) delete process.env.MCP_ROOTS;
    else process.env.MCP_ROOTS = previous.roots;
    if (previous.rootsFile === undefined) delete process.env.MCP_ROOTS_FILE;
    else process.env.MCP_ROOTS_FILE = previous.rootsFile;
    if (previous.targetsFile === undefined) delete process.env.MCP_PROJECT_TARGETS_FILE;
    else process.env.MCP_PROJECT_TARGETS_FILE = previous.targetsFile;
  }
});

test("APFS identity parser requires the exact Data volume mount and a valid UUID", () => {
  const plist = "<plist><dict><key>MountPoint</key><string>/System/Volumes/Data</string><key>FilesystemType</key><string>apfs</string><key>VolumeUUID</key><string>01234567-89AB-CDEF-0123-456789ABCDEF</string></dict></plist>";
  assert.deepEqual(parseSystemDataVolumePlist(plist, "16777232"), {
    filesystem_device: "16777232",
    filesystem_volume_uuid: "01234567-89AB-CDEF-0123-456789ABCDEF",
  });
  assert.equal(parseSystemDataVolumePlist(plist, "0"), undefined);
  assert.equal(parseSystemDataVolumePlist(plist.replace("/System/Volumes/Data", "/Volumes/Other"), "16777232"), undefined);
});

test("parseConfig accepts /private only for its current explicit APFS directory scope on 8787", async t => {
  if (process.platform !== "darwin") {
    t.skip("the explicit /private scope is bound to the macOS APFS Data volume");
    return;
  }
  const volumeIdentity = currentSystemDataVolumeIdentitySync();
  if (!volumeIdentity) {
    t.skip("the current APFS Data volume identity is unavailable");
    return;
  }
  const previous = {
    roots: process.env.MCP_ROOTS,
    rootsFile: process.env.MCP_ROOTS_FILE,
    targetsFile: process.env.MCP_PROJECT_TARGETS_FILE,
  };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-private-root-scope-"));
  const rootsFile = path.join(directory, "mcp-roots.conf");
  const targetsFile = path.join(directory, "mcp-project-targets.json");
  const privateStat = await fs.stat("/private", { bigint: true });
  const pathDigest = createHash("sha256").update("/private", "utf8").digest("hex");
  const target = {
    project_identity: `path:${pathDigest}`,
    display_name: "Private",
    selected_parent: "/",
    alias: "private",
    kind: "directory",
    status: "ACTIVE",
    canonical_path: "/private",
    canonical_path_digest: pathDigest,
    scan_depth: 1,
    scan_status: "SCANNED",
    classification_basis: "explicit_directory_scope",
    identity: {
      filesystem_device: volumeIdentity.filesystem_device,
      filesystem_inode: privateStat.ino.toString(),
      filesystem_volume_uuid: volumeIdentity.filesystem_volume_uuid,
    },
    reason: "EXPLICIT_DIRECTORY_SCOPE",
  };
  const writeTargets = async (value: typeof target) => {
    await fs.writeFile(targetsFile, JSON.stringify({ schemaVersion: 1, targets: [value] }), { mode: 0o600 });
    await fs.chmod(targetsFile, 0o600);
  };
  delete process.env.MCP_PROJECT_TARGETS_FILE;
  process.env.MCP_ROOTS_FILE = rootsFile;
  process.env.MCP_ROOTS = "private=/private";
  try {
    await writeTargets(target);
    assert.equal(parseConfig([]).roots[0]?.path, "/private");
    assert.throws(() => parseConfig(["--port", "8888"]), /Refusing to use dangerous root path:/);
    await writeTargets({
      ...target,
      identity: { ...target.identity, filesystem_volume_uuid: "00000000-0000-0000-0000-000000000000" },
    });
    assert.throws(() => parseConfig([]), /Refusing to use dangerous root path:/);
    process.env.MCP_ROOTS = "private=/private/.";
    await writeTargets(target);
    assert.throws(() => parseConfig([]), /Refusing to use dangerous root path:/);
  } finally {
    if (previous.roots === undefined) delete process.env.MCP_ROOTS;
    else process.env.MCP_ROOTS = previous.roots;
    if (previous.rootsFile === undefined) delete process.env.MCP_ROOTS_FILE;
    else process.env.MCP_ROOTS_FILE = previous.rootsFile;
    if (previous.targetsFile === undefined) delete process.env.MCP_PROJECT_TARGETS_FILE;
    else process.env.MCP_PROJECT_TARGETS_FILE = previous.targetsFile;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("dangerous root basename protection is case insensitive", () => {
  assert.equal(isDangerousRootCandidate("/tmp/Downloads"), true);
  assert.equal(isDangerousRootCandidate("/tmp/downloads"), true);
  assert.equal(isDangerousRootCandidate("/tmp/DOWNLOADS"), true);
});

test("parseConfig supports multi-root mappings", () => {
  const config = parseConfig([
    "--root-map",
    "planloop=/tmp/planloop",
    "--root-map",
    "pixiu=/tmp/pixiu",
  ]);

  assert.equal(config.roots.length, 2);
  assert.equal(config.rootLabel, "MULTI_ROOT");
  assert.deepEqual(
    config.roots.map(root => [root.alias, root.path]),
    [
      ["planloop", "/tmp/planloop"],
      ["pixiu", "/tmp/pixiu"],
    ],
  );
});

test("parseConfig rejects duplicate root aliases", () => {
  assert.throws(
    () =>
      parseConfig([
        "--root-map",
        "repo=/tmp/one",
        "--root-map",
        "repo=/tmp/two",
      ]),
    /Duplicate root alias: repo/,
  );
});

test("parseConfig rejects invalid root aliases", () => {
  assert.throws(
    () => parseConfig(["--root-map", "invalid alias=/tmp/repo"]),
    /Invalid root alias:/,
  );
});

test("parseConfig rejects duplicate canonical root paths and dangerous symlink targets", async () => {
  assert.throws(
    () => parseConfig(["--root-map", "one=/tmp/duplicate", "--root-map", "two=/tmp/duplicate"]),
    /Duplicate root path:/,
  );
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-config-dangerous-"));
  try {
    const link = path.join(parent, "private-link");
    await fs.symlink("/private", link);
    assert.throws(() => parseConfig(["--root-map", `link=${link}`]), /Refusing to use dangerous root path:/);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("parseConfig reads roots and allowed hosts from the environment", () => {
  const previousRoots = process.env.MCP_ROOTS;
  const previousAllowedHosts = process.env.MCP_ALLOWED_HOSTS;
  process.env.MCP_ROOTS = "one=/tmp/one,two=/tmp/two";
  process.env.MCP_ALLOWED_HOSTS = "mcp.example.test, second.example.test ";

  try {
    const config = parseConfig([]);

    assert.deepEqual(
      config.roots.map(root => root.alias),
      ["one", "two"],
    );
    assert.deepEqual(config.allowedHosts, [
      "mcp.example.test",
      "second.example.test",
    ]);
  } finally {
    if (previousRoots === undefined) {
      delete process.env.MCP_ROOTS;
    } else {
      process.env.MCP_ROOTS = previousRoots;
    }
    if (previousAllowedHosts === undefined) {
      delete process.env.MCP_ALLOWED_HOSTS;
    } else {
      process.env.MCP_ALLOWED_HOSTS = previousAllowedHosts;
    }
  }
});

test("parseConfig accepts an explicit local root approvals file", () => {
  const config = parseConfig([
    "--local-root-approvals-file",
    "/tmp/local-root-approvals.json",
  ]);

  assert.equal(config.localRootApprovalsFile, "/tmp/local-root-approvals.json");
});

test("parseConfig accepts explicit Cloudflare Access mode for the local 8787 origin", () => {
  const keys = [
    "MCP_LOCAL_AUTH_MODE",
    "MCP_LOCAL_AUTH_TOKEN",
    "MCP_LOCAL_AUTH_TOKEN_FILE",
    "MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN",
    "MCP_CLOUDFLARE_ACCESS_AUDIENCE",
    "MCP_PUBLIC_ORIGIN",
    "MCP_OAUTH_SCOPES",
  ];
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  process.env.MCP_LOCAL_AUTH_MODE = "cloudflare_access";
  delete process.env.MCP_LOCAL_AUTH_TOKEN;
  delete process.env.MCP_LOCAL_AUTH_TOKEN_FILE;
  process.env.MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN = "https://team.cloudflareaccess.com";
  process.env.MCP_CLOUDFLARE_ACCESS_AUDIENCE = "mcp-audience-tag";
  process.env.MCP_PUBLIC_ORIGIN = "https://mcp.foodiebro.tech";
  process.env.MCP_OAUTH_SCOPES = "openid profile";

  try {
    const config = parseConfig([]);
    assert.equal(config.localAuthMode, "cloudflare_access");
    assert.deepEqual(config.cloudflareAccessAuth, {
      teamDomain: "https://team.cloudflareaccess.com",
      audience: "mcp-audience-tag",
      publicOrigin: "https://mcp.foodiebro.tech",
      oauthScopes: ["openid", "profile"],
    });
    assert.throws(
      () => parseConfig(["--port", "8888"]),
      /Local mcp-local authentication is only valid on port 8787/,
    );
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("parseConfig rejects a Cloudflare audience longer than 64 characters", () => {
  const keys = [
    "MCP_LOCAL_AUTH_MODE",
    "MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN",
    "MCP_CLOUDFLARE_ACCESS_AUDIENCE",
    "MCP_PUBLIC_ORIGIN",
  ];
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  process.env.MCP_LOCAL_AUTH_MODE = "cloudflare_access";
  process.env.MCP_CLOUDFLARE_ACCESS_TEAM_DOMAIN = "https://team.cloudflareaccess.com";
  process.env.MCP_CLOUDFLARE_ACCESS_AUDIENCE = "a".repeat(65);
  process.env.MCP_PUBLIC_ORIGIN = "https://mcp.foodiebro.tech";

  try {
    assert.throws(
      () => parseConfig([]),
      /MCP_CLOUDFLARE_ACCESS_AUDIENCE must be a bounded audience tag/,
    );
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("parseConfig accepts an owner-only 8787 local auth token file", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-local-auth-"));
  const tokenFile = path.join(parent, "token");
  const token = "a".repeat(48);
  await fs.writeFile(tokenFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    assert.throws(
      () => parseConfig(["--local-auth-token-file"]),
      /Missing value for --local-auth-token-file/,
    );
    const config = parseConfig(["--local-auth-token-file", tokenFile]);
    assert.equal(config.localAuthToken, token);
    assert.throws(
      () => parseConfig(["--port", "8888", "--local-auth-token-file", tokenFile]),
      /only valid on port 8787/,
    );
    await fs.chmod(tokenFile, 0o644);
    assert.throws(
      () => parseConfig(["--local-auth-token-file", tokenFile]),
      /must be owner-only/,
    );
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});
