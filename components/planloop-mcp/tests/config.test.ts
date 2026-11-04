import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
  assert.throws(
    () => parseConfig(["--root-map", "tmp=/private/tmp"]),
    /Refusing to use dangerous root path:/,
  );
  assert.equal(isDangerousRootCandidate("/private/tmp"), true);
  assert.equal(isDangerousRootCandidate("/private/tmp/planloop-candidate"), false);
  assert.equal(isDangerousRootCandidate(os.homedir()), true);
  assert.equal(isDangerousRootCandidate(path.join(os.homedir(), ".codex")), true);
  assert.equal(isDangerousRootCandidate(path.join(os.homedir(), ".codex", "worktrees")), false);
  assert.equal(isDangerousRootCandidate(path.join(os.homedir(), ".codex", "visualizations")), false);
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
