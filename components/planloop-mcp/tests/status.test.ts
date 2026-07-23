import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { createControlledPolicyContext, createPolicyContext } from "../src/policy.js";
import { buildHealthPayload, buildStatusPayload } from "../src/status.js";
import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";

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
    assert.equal(payload.transport.mcp_path, "/mcp");
    assert.equal(payload.limits.max_file_bytes, 256 * 1024);
    assert.equal(payload.limits.max_output_bytes, 64 * 1024);
    assert.equal(payload.limits.max_search_results, 50);
    assert.equal(payload.limits.max_query_length, 256);
    assert.equal(payload.audit.deny_pattern_count > 0, true);
    assert.equal(payload.audit.root_exists, true);
    assert.equal(payload.audit.root_is_directory, true);
    assert.equal(payload.audit.root_realpath_resolved, true);
  });
});

test("controlled status reports bounded mode metadata without authority or path disclosure", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-controlled-status-"));
  const rootPath = path.join(parent, "bound-repo");
  const mappingsPath = path.join(parent, "mappings.json");
  await fs.mkdir(rootPath);
  await fs.writeFile(
    mappingsPath,
    `${JSON.stringify({
      schemaVersion: 1,
      mappings: [{
        deviceId: "device-1",
        workspaceId: "workspace-1",
        logicalRepoId: "repo-1",
        alias: "planloop",
        absolutePath: rootPath,
        status: "ACTIVE",
        updatedAt: "2026-07-19T00:00:00.000Z",
      }],
    })}\n`,
    "utf8",
  );

  try {
    const config = parseConfig([
      "--root",
      path.join(parent, "legacy-root"),
      "--controlled",
      "--device-repo-mappings-file",
      mappingsPath,
      "--control-plane-url",
      "https://cloud.example",
    ]);
    const authority: ControlAuthoritySnapshot = {
      snapshotVersion: 1,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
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
    assert.equal(payload.audit.root_exists, true);
    assert.equal(payload.audit.root_is_directory, true);
    assert.equal(payload.audit.root_realpath_resolved, true);
    assert.deepEqual(Object.keys(payload).sort(), [
      "active_profile",
      "audit",
      "limits",
      "mode",
      "server",
      "status",
      "transport",
    ]);
    assert.equal("authority" in payload, false);
    assert.equal("repositoryId" in payload, false);
    assert.equal("root_realpath" in payload, false);
    assert.equal(JSON.stringify(payload).includes(rootPath), false);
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
      assert.match(consoleHtml, /Local only/);
      assert.match(consoleHtml, /Metadata only/);
      assert.match(consoleHtml, /No execution authority/i);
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
