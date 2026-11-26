import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MANAGED_RUNTIME_PORT, parseConfig } from "../src/config.js";
import { assertPublicRuntimeAdmission, createReadonlyApp } from "../src/index.js";
import { createControlledPolicyContext, createPolicyContext } from "../src/policy.js";
import { buildHealthPayload, buildStatusPayload } from "../src/status.js";
import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";

async function withPolicyContext<T>(
  configArgs: string[],
  run: (input: {
    cleanup: () => Promise<void>;
    rootPath: string;
    policyContext: Awaited<ReturnType<typeof createPolicyContext>>;
  }) => Promise<T>,
): Promise<T> {
  const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-status-"));
  await fs.writeFile(path.join(rootPath, "hello.txt"), "hello\n", "utf8");

  const config = parseConfig(["--root", rootPath, ...configArgs]);
  const policyContext = await createPolicyContext(config);

  try {
    return await run({
      rootPath,
      policyContext,
      cleanup: async () => {
        await fs.rm(rootPath, { recursive: true, force: true });
      },
    });
  } finally {
    await fs.rm(rootPath, { recursive: true, force: true });
  }
}

async function requestWithHostHeader(input: {
  host: string;
  port: number;
  path: string;
  hostHeader: string;
}): Promise<{ statusCode: number; contentType: string; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: input.host,
        port: input.port,
        path: input.path,
        method: "GET",
        headers: {
          Host: input.hostHeader,
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            contentType: String(res.headers["content-type"] ?? ""),
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );

    req.on("error", reject);
    req.end();
  });
}

test("status payload includes the required single-profile audit keys", async () => {
  await withPolicyContext([], async ({ policyContext }) => {
    const payload = buildStatusPayload(policyContext);

    assert.equal(payload.status, "ok");
    assert.equal(payload.mode, "readonly");
    assert.equal(payload.active_profile.name, "default");
    assert.equal(payload.active_profile.root_label, "MCP_TEST");
    assert.equal(payload.active_profile.root_count, 1);
    assert.equal(payload.transport.mcp_path, "/mcp");
    assert.equal(["ripgrep", "filesystem_fallback"].includes(payload.runtime.search_engine), true);
    assert.equal(payload.limits.max_file_bytes, 256 * 1024);
    assert.equal(payload.limits.max_output_bytes, 64 * 1024);
    assert.equal(payload.limits.max_search_results, 50);
    assert.equal(payload.limits.max_query_length, 256);
    assert.equal(payload.audit.deny_pattern_count > 0, true);
    assert.equal(payload.audit.root_exists, true);
    assert.equal(payload.audit.root_is_directory, true);
    assert.equal(payload.audit.root_realpath_resolved, true);
    assert.equal(payload.runtime_diagnosis.d11_algorithm, "PLANLOOP_MCP_D11_DIAGNOSTICS_V1");
    assert.equal(payload.runtime_diagnosis.host_observation, "NOT_OBSERVABLE");
    assert.equal(payload.runtime_diagnosis.project_targets_state, "ABSENT");
  });
});

test("status classifies legacy 8787 without treating it as formal", async () => {
  await withPolicyContext([], async ({ policyContext }) => {
    const payload = buildStatusPayload(policyContext);
    assert.equal(payload.runtime.formal_runtime.classification, "LEGACY_DIAGNOSTIC");
    assert.equal(payload.runtime.formal_runtime.formalEligible, false);
    assert.equal(payload.runtime.formal_runtime.fallbackAllowed, false);
  });
});

test("status keeps an incomplete managed 8888 lane fail-closed", async () => {
  await withPolicyContext(["--port", "8888", "--controlled", "--control-plane-url", "https://cloud.example"], async ({ policyContext }) => {
    const payload = buildStatusPayload(policyContext);
    assert.equal(payload.runtime.formal_runtime.classification, "NOT_PROVEN");
    assert.equal(payload.runtime.formal_runtime.formalEligible, false);
    assert.equal(payload.runtime.formal_runtime.observedPort, 8888);
  });
});

test("status diagnosis preserves fail-closed invalid project target state", async () => {
  const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-status-invalid-targets-"));
  const metadataPath = path.join(rootPath, "targets.json");
  await fs.writeFile(metadataPath, "not-json\n", "utf8");
  try {
    const context = await createPolicyContext(parseConfig([
      "--root", rootPath,
      "--project-targets-file", metadataPath,
    ]));
    const payload = buildStatusPayload(context);
    assert.equal(payload.runtime_diagnosis.project_targets_state, "INVALID");
    assert.equal(payload.runtime_diagnosis.repository_discovery_available, false);
    assert.ok(payload.runtime_diagnosis.diagnosis_codes.includes("PROJECT_TARGETS_INVALID"));
    assert.equal(JSON.stringify(payload).includes(rootPath), false);
  } finally {
    await fs.rm(rootPath, { recursive: true, force: true });
  }
});

test("process entrypoint reserves 8888 for managed access exchange while preserving disposable legacy 8787", () => {
  const previousProvenance = process.env.MCP_REQUIRE_REPO_PROVENANCE;
  const previousRoots = process.env.MCP_ROOTS;
  try {
    delete process.env.MCP_REQUIRE_REPO_PROVENANCE;
    const rejectedArguments = [
      ["--root", "/private/tmp/legacy-root", "--port", String(MANAGED_RUNTIME_PORT)],
      ["--root-map", "first=/private/tmp/first", "--port", String(MANAGED_RUNTIME_PORT)],
      ["--root-map", "first=/private/tmp/first", "--root-map", "second=/private/tmp/second", "--port", String(MANAGED_RUNTIME_PORT)],
      ["--root", "/private/tmp/legacy-root", "--controlled", "--control-plane-url", "https://cloud.example", "--port", String(MANAGED_RUNTIME_PORT)],
    ];
    for (const arguments_ of rejectedArguments) {
      assert.throws(
        () => assertPublicRuntimeAdmission(parseConfig(arguments_)),
        new RegExp(`Port ${MANAGED_RUNTIME_PORT} is reserved`),
      );
    }
    process.env.MCP_ROOTS = "first=/private/tmp/first,second=/private/tmp/second";
    assert.doesNotThrow(() => assertPublicRuntimeAdmission(parseConfig([])));
    delete process.env.MCP_ROOTS;

    assert.doesNotThrow(() => assertPublicRuntimeAdmission(parseConfig([
      "--root",
      "/private/tmp/legacy-root",
      "--port",
      "8787",
    ])));
    assert.throws(
      () => assertPublicRuntimeAdmission(parseConfig([
        "--root-map", "planloop=/private/tmp/planloop-bootstrap",
        "--cloudflare-access-exchange",
        "--endpoint-identity", "endpoint_identity_123456",
        "--control-plane-url", "https://cloud.example",
        "--device-repo-mappings-file", "/private/tmp/device-repo-mappings.json",
        "--local-root-approvals-file", "/private/tmp/local-root-approvals.json",
        "--port", "8787",
      ])),
      /Port 8787 is reserved for the temporary loopback mcp-local runtime/,
    );

    process.env.MCP_REQUIRE_REPO_PROVENANCE = "true";
    const managedArguments = [
      "--cloudflare-access-exchange",
      "--endpoint-identity",
      "endpoint_identity_123456",
      "--control-plane-url",
      "https://cloud.example",
      "--device-repo-mappings-file",
      "/private/tmp/device-repo-mappings.json",
      "--local-root-approvals-file",
      "/private/tmp/local-root-approvals.json",
      "--port",
      String(MANAGED_RUNTIME_PORT),
    ];
    const managedBootstrapRejections = [
      ["--root", "/private/tmp/planloop-bootstrap", ...managedArguments],
      [...managedArguments],
      ["--root-map", "desktop_control=/private/tmp/desktop-control", ...managedArguments],
      [
        "--root-map", "planloop=/private/tmp/planloop-bootstrap",
        "--root-map", "desktop_control=/private/tmp/desktop-control",
        ...managedArguments,
      ],
    ];
    for (const arguments_ of managedBootstrapRejections) {
      assert.throws(
        () => assertPublicRuntimeAdmission(parseConfig(arguments_)),
        new RegExp(`Port ${MANAGED_RUNTIME_PORT} is reserved`),
      );
    }
    process.env.MCP_ROOTS = "planloop=/private/tmp/planloop-bootstrap,desktop_control=/private/tmp/desktop-control";
    assert.throws(
      () => assertPublicRuntimeAdmission(parseConfig(managedArguments)),
      new RegExp(`Port ${MANAGED_RUNTIME_PORT} is reserved`),
    );
    delete process.env.MCP_ROOTS;

    const admitted = parseConfig([
      "--root-map",
      "planloop=/private/tmp/planloop-bootstrap",
      ...managedArguments,
    ]);
    assert.doesNotThrow(() => assertPublicRuntimeAdmission(admitted));
    assert.equal(admitted.roots.length, 1);
    assert.equal(admitted.roots[0]?.alias, "planloop");
    assert.equal(admitted.rootLabel, "PLANLOOP");
  } finally {
    if (previousProvenance === undefined) delete process.env.MCP_REQUIRE_REPO_PROVENANCE;
    else process.env.MCP_REQUIRE_REPO_PROVENANCE = previousProvenance;
    if (previousRoots === undefined) delete process.env.MCP_ROOTS;
    else process.env.MCP_ROOTS = previousRoots;
  }
});

test("direct process entrypoint rejects arbitrary bootstrap roots with fully valid managed artifacts", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-public-entrypoint-"));
  const planloopRoot = path.join(parent, "planloop");
  const attackerRoot = path.join(parent, "attacker-checkout");
  const symlinkRoot = path.join(parent, "planloop-symlink");
  const mappingsPath = path.join(parent, "mappings.json");
  const approvalsPath = path.join(parent, "approvals.json");
  await fs.mkdir(planloopRoot);
  await fs.mkdir(attackerRoot);
  await fs.symlink(planloopRoot, symlinkRoot);
  const canonicalPlanloopRoot = await fs.realpath(planloopRoot);
  const rootStats = statSync(canonicalPlanloopRoot, { bigint: true });
  const mapping = {
    deviceId: "device-public-entrypoint",
    workspaceId: "workspace-public-entrypoint",
    logicalRepoId: "repo-public-entrypoint",
    alias: "planloop",
    absolutePath: canonicalPlanloopRoot,
    canonicalRepoPathHash: createHash("sha256").update(canonicalPlanloopRoot).digest("hex"),
    locationRevision: 1,
    registryRevision: 1,
    filesystemDeviceId: rootStats.dev.toString(),
    filesystemInode: rootStats.ino.toString(),
    status: "ACTIVE",
    updatedAt: "2026-08-09T00:00:00.000Z",
  };
  await fs.writeFile(mappingsPath, `${JSON.stringify({ schemaVersion: 1, mappings: [mapping] })}\n`, "utf8");
  await fs.writeFile(approvalsPath, `${JSON.stringify({ schemaVersion: 1, approvals: [{
    deviceId: mapping.deviceId,
    workspaceId: mapping.workspaceId,
    logicalRepoId: mapping.logicalRepoId,
    alias: mapping.alias,
    mappingFingerprint: computeMappingFingerprint(mapping),
    mappingUpdatedAt: mapping.updatedAt,
    approvedAt: "2026-08-09T00:00:01.000Z",
    approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
    approvalStatus: "APPROVED",
  }] })}\n`, "utf8");

  const managedArguments = [
    "--cloudflare-access-exchange",
    "--endpoint-identity", "endpoint_identity_123456",
    "--control-plane-url", "https://cloud.example",
    "--device-repo-mappings-file", mappingsPath,
    "--local-root-approvals-file", approvalsPath,
    "--port", String(MANAGED_RUNTIME_PORT),
  ];
  const rejectedBootstraps = [
    ["--root", attackerRoot],
    [],
    ["--root-map", `desktop_control=${attackerRoot}`],
    ["--root-map", `planloop=${attackerRoot}`],
    [
      "--root-map", `planloop=${canonicalPlanloopRoot}`,
      "--root-map", `desktop_control=${attackerRoot}`,
    ],
    ["--root-map", `planloop=${symlinkRoot}`],
  ];
  const entrypoint = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const compiledEntrypoint = path.join(path.dirname(path.dirname(entrypoint)), "dist/index.js");
  const entrypointArguments = existsSync(compiledEntrypoint)
    ? [compiledEntrypoint]
    : ["--import", "tsx", entrypoint];
  try {
    for (const bootstrapArguments of rejectedBootstraps) {
      const child = spawnSync(
        process.execPath,
        [...entrypointArguments, ...bootstrapArguments, ...managedArguments],
        {
          cwd: path.dirname(path.dirname(entrypoint)),
          encoding: "utf8",
          env: { ...process.env, MCP_REQUIRE_REPO_PROVENANCE: "true" },
          // This fixture launches six isolated tsx processes. Keep the
          // rejection assertions strict while giving process startup enough
          // wall-clock budget on cold/isolated package runs.
          timeout: 60_000,
        },
      );
      assert.equal(child.error, undefined);
      assert.equal(child.status, 1);
      assert.match(
        `${child.stderr}\n${child.stdout}`,
        new RegExp(`Port ${MANAGED_RUNTIME_PORT} is reserved|MANAGED_REPOSITORY_AUTHORITY_INVALID`),
      );
      assert.doesNotMatch(`${child.stderr}\n${child.stdout}`, /listening on/);
    }
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("controlled status reports bounded mode metadata without authority or path disclosure", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-controlled-status-"));
  const rootPath = path.join(parent, "bound-repo");
  const mappingsPath = path.join(parent, "mappings.json");
  const approvalsPath = path.join(parent, "approvals.json");
  await fs.mkdir(rootPath);
  const rootStats = statSync(realpathSync(rootPath), { bigint: true });
  const mapping = {
    deviceId: "device-1",
    workspaceId: "workspace-1",
    logicalRepoId: "repo-1",
    alias: "planloop",
    absolutePath: rootPath,
    canonicalRepoPathHash: createHash("sha256").update(realpathSync(rootPath)).digest("hex"),
    locationRevision: 1,
    registryRevision: 1,
    filesystemDeviceId: rootStats.dev.toString(),
    filesystemInode: rootStats.ino.toString(),
    status: "ACTIVE",
    updatedAt: "2026-07-19T00:00:00.000Z",
  };
  await fs.writeFile(
    mappingsPath,
    `${JSON.stringify({ schemaVersion: 1, mappings: [mapping] })}\n`,
    "utf8",
  );
  await fs.writeFile(approvalsPath, `${JSON.stringify({ schemaVersion: 1, approvals: [{
    deviceId: mapping.deviceId,
    workspaceId: mapping.workspaceId,
    logicalRepoId: mapping.logicalRepoId,
    alias: mapping.alias,
    mappingFingerprint: computeMappingFingerprint(mapping),
    mappingUpdatedAt: mapping.updatedAt,
    approvedAt: "2026-07-19T00:00:01.000Z",
    approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
    approvalStatus: "APPROVED",
  }] })}\n`, "utf8");

  try {
    const config = parseConfig([
      "--root",
      path.join(parent, "legacy-root"),
      "--controlled",
      "--device-repo-mappings-file",
      mappingsPath,
      "--local-root-approvals-file",
      approvalsPath,
      "--control-plane-url",
      "https://cloud.example",
    ]);
    const authority: ControlAuthoritySnapshot = {
      snapshotVersion: 1,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      canonicalAlias: "planloop",
      canonicalRepoPathHash: createHash("sha256").update(realpathSync(rootPath)).digest("hex"),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: "goal-1",
      authorityRevision: 1,
      scope: ["readonly_filesystem"],
      expiresAt: "2099-07-19T00:05:00.000Z",
    };
    const context = await createControlledPolicyContext(config, authority);
    const payload = buildStatusPayload(context);

    assert.equal(payload.status, "ok");
    assert.equal(payload.mode, "controlled_readonly");
    assert.equal(payload.active_profile.name, "default");
    assert.equal(payload.active_profile.root_label, "BOUND_REPOSITORY");
    assert.equal(payload.active_profile.root_count, 1);
    assert.equal(payload.audit.root_exists, true);
    assert.equal(payload.audit.root_is_directory, true);
    assert.equal(payload.audit.root_realpath_resolved, true);
    assert.deepEqual(Object.keys(payload).sort(), [
      "active_profile",
      "audit",
      "limits",
      "mode",
      "runtime",
      "runtime_diagnosis",
      "server",
      "status",
      "tool_surface",
      "transport",
    ]);
    assert.equal("authority" in payload, false);
    assert.equal("repositoryId" in payload, false);
    assert.equal("root_realpath" in payload, false);
    assert.equal(JSON.stringify(payload).includes(rootPath), false);
    assert.equal(payload.runtime_diagnosis.repository_discovery_available, true);
    assert.equal(payload.runtime_diagnosis.host_observation, "NOT_OBSERVABLE");
    assert.equal(JSON.stringify(payload).includes("secret"), false);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("health payload preserves the existing compatibility fields", async () => {
  await withPolicyContext([], async ({ policyContext }) => {
    const payload = buildHealthPayload(policyContext);

    assert.deepEqual(payload, {
      status: "ok",
      mode: "readonly",
      root_label: "MCP_TEST",
    });
  });
});

test("public controlled mode disables operator console routes even with a spoofed localhost Host header", async () => {
  await withPolicyContext([], async ({ policyContext }) => {
    policyContext.config.accessExchangeMode = true;
    policyContext.config.controlledMode = true;
    const app = createReadonlyApp(policyContext);
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      for (const route of ["/", "/console", "/console/runs", "/console/gates", "/console/artifacts", "/console/evidence", "/console/decision-debt"]) {
        const result = await requestWithHostHeader({ host: "127.0.0.1", port: address.port, path: route, hostHeader: "localhost" });
        assert.equal(result.statusCode, 404, route);
      }
      assert.equal((await fetch(`http://127.0.0.1:${address.port}/health`)).status, 200);
      assert.equal((await fetch(`http://127.0.0.1:${address.port}/status`)).status, 200);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("http app exposes compatible /health and extended /status endpoints", async () => {
  await withPolicyContext(["--allowed-host", "console.example.test"], async ({ policyContext, rootPath }) => {
    const app = createReadonlyApp(policyContext);
    const server = await new Promise<import("node:http").Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Server did not provide a TCP address.");
      }

      const baseUrl = `http://127.0.0.1:${address.port}`;

      const healthResponse = await fetch(`${baseUrl}/health`);
      assert.equal(healthResponse.status, 200);
      assert.deepEqual(await healthResponse.json(), {
        status: "ok",
        mode: "readonly",
        root_label: "MCP_TEST",
      });

      const consoleResponse = await fetch(`${baseUrl}/`);
      assert.equal(consoleResponse.status, 200);
      assert.match(consoleResponse.headers.get("content-type") ?? "", /text\/html/);
      const consoleHtml = await consoleResponse.text();

      assert.match(consoleHtml, /Readonly Operator Console/);
      assert.match(
        consoleHtml,
        /localhost-only, metadata-only operator surface for reviewing current readonly server context/i,
      );
      assert.match(consoleHtml, /Status Summary/);
      assert.match(consoleHtml, /Route Map/);
      assert.match(consoleHtml, /MCP path/);
      assert.match(consoleHtml, /\/status/);
      assert.match(consoleHtml, /\/console/);
      assert.match(consoleHtml, /Canonical route/i);
      assert.match(consoleHtml, /Compatibility route/i);
      assert.match(consoleHtml, /Level 0 personal local console/);
      assert.match(consoleHtml, /Localhost-only review surface/i);
      assert.match(consoleHtml, /Safety Boundary/);
      assert.match(consoleHtml, /Next Gate Guidance/);
      assert.match(consoleHtml, /Transport and Limits/);
      assert.match(consoleHtml, /Tool Surface/);
      assert.match(consoleHtml, /PLANLOOP_MCP_TOOL_SURFACE_V1/);
      assert.match(consoleHtml, /Tool count/);
      assert.match(consoleHtml, /Local only/);
      assert.match(consoleHtml, /Metadata only/);
      assert.match(consoleHtml, /No Writer or execution authority/i);
      assert.match(consoleHtml, /No approval authority/i);
      assert.match(consoleHtml, /No root management controls/i);
      assert.equal(consoleHtml.includes(rootPath), false);
      assert.equal(consoleHtml.includes("hello.txt"), false);
      assert.equal(consoleHtml.includes("root_realpath"), false);
      assert.equal(consoleHtml.includes("BEGIN PRIVATE KEY"), false);

      const canonicalConsoleResponse = await fetch(`${baseUrl}/console`);
      assert.equal(canonicalConsoleResponse.status, 200);
      assert.match(canonicalConsoleResponse.headers.get("content-type") ?? "", /text\/html/);
      const canonicalConsoleHtml = await canonicalConsoleResponse.text();
      assert.match(canonicalConsoleHtml, /Readonly Operator Console/);
      assert.equal(canonicalConsoleHtml.includes(rootPath), false);

      const nonLocalRootResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port: address.port,
        path: "/",
        hostHeader: "console.example.test",
      });
      assert.equal(nonLocalRootResponse.statusCode, 404);

      const nonLocalConsoleResponse = await requestWithHostHeader({
        host: "127.0.0.1",
        port: address.port,
        path: "/console",
        hostHeader: "console.example.test",
      });
      assert.equal(nonLocalConsoleResponse.statusCode, 404);

      const statusResponse = await fetch(`${baseUrl}/status`);
      assert.equal(statusResponse.status, 200);
      const statusPayload = await statusResponse.json();

      assert.equal(statusPayload.active_profile.name, "default");
      assert.equal(statusPayload.server.name, "readonly-filesystem-mcp");
      assert.equal(statusPayload.transport.mcp_path, "/mcp");
      assert.equal(statusPayload.audit.root_realpath_resolved, true);
      assert.equal(typeof statusPayload.server.version, "string");

      assert.equal("git" in statusPayload, false);
      assert.equal("executor" in statusPayload, false);
      assert.equal("orchestrator" in statusPayload, false);
      assert.equal("write_capability" in statusPayload, false);
      assert.equal("profiles" in statusPayload, false);
      assert.equal("root_realpath" in statusPayload, false);
      assert.equal("secret" in statusPayload, false);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});

test("configured 8787 local auth protects every route except minimal health", async () => {
  await withPolicyContext([], async ({ policyContext }) => {
    const token = "b".repeat(48);
    policyContext.config.localAuthToken = token;
    const app = createReadonlyApp(policyContext);
    const server = await new Promise<import("node:http").Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });

    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;

      assert.equal((await fetch(`${baseUrl}/health`)).status, 200);

      const unauthenticated = await fetch(`${baseUrl}/status`);
      assert.equal(unauthenticated.status, 401);
      assert.equal(unauthenticated.headers.get("www-authenticate"), 'Bearer realm="mcp-local"');
      assert.deepEqual(await unauthenticated.json(), { error: "LOCAL_AUTH_REQUIRED" });

      const wrongToken = await fetch(`${baseUrl}/status`, {
        headers: { authorization: `Bearer ${"c".repeat(48)}` },
      });
      assert.equal(wrongToken.status, 401);

      const authenticated = await fetch(`${baseUrl}/status`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(authenticated.status, 200);
      const authenticatedPayload = await authenticated.json() as Record<string, unknown>;
      assert.equal(JSON.stringify(authenticatedPayload).includes(token), false);

      const rootRoute = await fetch(`${baseUrl}/`);
      assert.equal(rootRoute.status, 401);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("configured 8787 Cloudflare Access mode exposes metadata and rejects unsigned requests", async () => {
  await withPolicyContext([], async ({ policyContext }) => {
    policyContext.config.localAuthMode = "cloudflare_access";
    policyContext.config.cloudflareAccessAuth = {
      teamDomain: "https://team.cloudflareaccess.test",
      audience: "mcp-audience-tag",
      publicOrigin: "https://mcp.foodiebro.tech",
      oauthScopes: ["openid", "profile"],
    };
    const app = createReadonlyApp(policyContext);
    const server = await new Promise<import("node:http").Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });

    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;

      assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
      const metadata = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
      assert.equal(metadata.status, 200);
      assert.deepEqual(await metadata.json(), {
        resource: "https://mcp.foodiebro.tech/mcp",
        authorization_servers: ["https://mcp.foodiebro.tech"],
        scopes_supported: ["openid", "profile"],
        bearer_methods_supported: ["header"],
      });

      const unauthenticated = await fetch(`${baseUrl}/status`);
      assert.equal(unauthenticated.status, 401);
      assert.equal(
        unauthenticated.headers.get("www-authenticate"),
        'Bearer resource_metadata="https://mcp.foodiebro.tech/.well-known/oauth-protected-resource/mcp"',
      );
      assert.deepEqual(await unauthenticated.json(), { error: "LOCAL_AUTH_REQUIRED" });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("console displays safe device repo mapping summary without expanding /status", async () => {
  await withPolicyContext(["--allowed-host", "console.example.test"], async ({ policyContext, rootPath }) => {
    const mappingRepoPath = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-mapping-repo-"));
    const mappingsPath = path.join(rootPath, "device-repo-mappings.json");
    await fs.writeFile(
      mappingsPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          mappings: [
            {
              deviceId: "device-a",
              workspaceId: "workspace-a",
              logicalRepoId: "repo-a",
              alias: "planloop",
              absolutePath: mappingRepoPath,
              status: "ACTIVE",
              updatedAt: "2026-07-10T12:00:00.000Z",
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    policyContext.config.deviceRepoMappingsFile = mappingsPath;

    const app = createReadonlyApp(policyContext);
    const server = await new Promise<import("node:http").Server>(resolve => {
      const httpServer = app.listen(0, "127.0.0.1", () => resolve(httpServer));
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Server did not provide a TCP address.");
      }

      const baseUrl = `http://127.0.0.1:${address.port}`;
      const consoleResponse = await fetch(`${baseUrl}/console`);
      assert.equal(consoleResponse.status, 200);
      const consoleHtml = await consoleResponse.text();

      assert.match(consoleHtml, /Local Device Repo Mappings/);
      assert.match(consoleHtml, /logical repo: repo-a/);
      assert.match(consoleHtml, /workspace: workspace-a/);
      assert.match(consoleHtml, /device: device-a/);
      assert.match(consoleHtml, /effective status: ACTIVE/);
      assert.equal(consoleHtml.includes(mappingRepoPath), false);
      assert.equal(consoleHtml.includes(mappingsPath), false);

      const statusResponse = await fetch(`${baseUrl}/status`);
      assert.equal(statusResponse.status, 200);
      const statusPayload = await statusResponse.json();
      assert.equal("device_repo_mappings" in statusPayload, false);
      assert.equal("mapping_file" in statusPayload, false);
      assert.equal(statusPayload.active_profile.name, "default");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
      await fs.rm(mappingRepoPath, { recursive: true, force: true });
    }
  });
});
