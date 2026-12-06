import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { statSync } from "node:fs";
import type { Server as HttpServer } from "node:http";
import type { FastifyInstance } from "fastify";
import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";
import {
  bindRepository,
  createControlSession,
  InMemoryControlPlaneStore,
  issueReadonlyCapability,
  revokeReadonlyCapability,
  setActiveGoal,
} from "../../../apps/cloud/src/controlPlaneService.js";
import { buildCloudApp } from "../../../apps/cloud/src/app.js";
import { InMemoryDeviceStore } from "../../../apps/cloud/src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../../../apps/cloud/src/providerBinding.js";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import {
  createControlledPolicyContext,
  createPolicyContext,
  PolicyError,
} from "../src/policy.js";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";

const REQUIRED_ENV_NAMES = [
  "PLANLOOP_CROSS_LANE_CLOUD_URL",
  "PLANLOOP_CROSS_LANE_CAPABILITY",
  "PLANLOOP_CROSS_LANE_SESSION_ID",
  "PLANLOOP_CROSS_LANE_DEVICE_ID",
  "PLANLOOP_CROSS_LANE_WORKSPACE_ID",
  "PLANLOOP_CROSS_LANE_REPOSITORY_ID",
  "PLANLOOP_CROSS_LANE_ACTIVE_GOAL_REF",
  "PLANLOOP_CROSS_LANE_AUTHORITY_REVISION",
  "PLANLOOP_CROSS_LANE_REPOSITORY_ROOT",
  "PLANLOOP_CROSS_LANE_CANONICAL_REPO_PATH_HASH",
  "PLANLOOP_CROSS_LANE_LOCATION_REVISION",
  "PLANLOOP_CROSS_LANE_REGISTRY_REVISION",
] as const;

type RequiredCrossLaneEnv = {
  [Key in (typeof REQUIRED_ENV_NAMES)[number]]: string;
};

type JsonRpcPayload = {
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
  [key: string]: unknown;
};

function readRequiredEnv():
  | { ok: true; value: RequiredCrossLaneEnv }
  | { ok: false; missing: string[] } {
  const missing = REQUIRED_ENV_NAMES.filter(name => {
    const value = process.env[name];
    return typeof value !== "string" || value.trim() === "";
  });

  if (missing.length > 0) {
    return { ok: false, missing: [...missing] };
  }

  return {
    ok: true,
    value: Object.fromEntries(
      REQUIRED_ENV_NAMES.map(name => [name, process.env[name]!.trim()]),
    ) as RequiredCrossLaneEnv,
  };
}

const requiredEnv = readRequiredEnv();
const orchestrationSkipReason = requiredEnv.ok
  ? false
  : `orchestration prerequisite missing: ${requiredEnv.missing.join(", ")}`;

function jsonHeaders(capability?: string): Record<string, string> {
  return {
    ...(capability ? { authorization: `Bearer ${capability}` } : {}),
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };
}

async function parseMcpPayload(response: Response): Promise<JsonRpcPayload> {
  const raw = await response.text();

  try {
    return JSON.parse(raw) as JsonRpcPayload;
  } catch {
    const dataLines = raw
      .split(/\r?\n/)
      .filter(line => line.startsWith("data:"))
      .map(line => line.slice("data:".length).trim())
      .filter(Boolean);
    const lastDataLine = dataLines.at(-1);
    assert.ok(lastDataLine, `MCP response was not JSON or SSE data: ${raw}`);
    return JSON.parse(lastDataLine) as JsonRpcPayload;
  }
}

async function postMcp(
  mcpUrl: string,
  body: Record<string, unknown>,
  capability?: string,
): Promise<{ response: Response; payload: JsonRpcPayload }> {
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: jsonHeaders(capability),
    body: JSON.stringify(body),
  });
  return { response, payload: await parseMcpPayload(response) };
}

async function listenHttp(app: {
  listen: (
    port: number,
    host: string,
    callback: () => void,
  ) => HttpServer;
}): Promise<HttpServer> {
  return await new Promise<HttpServer>((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.once("error", reject);
  });
}

async function closeHttp(server: HttpServer): Promise<void> {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function markReadyFile(): Promise<void> {
  const readyFile = process.env.PLANLOOP_CROSS_LANE_READY_FILE?.trim();
  if (!readyFile) return;
  await fs.writeFile(readyFile, "mcp-ready\n", { encoding: "utf8", mode: 0o600 });
}

async function writeBoundRepository(
  parent: string,
  mappingIdentity: {
    deviceId: string;
    workspaceId: string;
    repositoryId: string;
  },
  existingRoot?: string,
): Promise<{ root: string; mappingFile: string; approvalsFile: string }> {
  const root = existingRoot ?? path.join(parent, "bound-repository");
  const mappingFile = path.join(parent, "device-repo-mappings.json");
  const approvalsFile = path.join(parent, "local-root-approvals.json");
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(
    path.join(root, "README.md"),
    "cross-lane-bound\n",
    "utf8",
  );
  const updatedAt = new Date().toISOString();
  const canonicalPath = await fs.realpath(root);
  const filesystemIdentity = await fs.stat(canonicalPath, { bigint: true });
  const mapping = {
    deviceId: mappingIdentity.deviceId,
    workspaceId: mappingIdentity.workspaceId,
    logicalRepoId: mappingIdentity.repositoryId,
    alias: "bound",
    absolutePath: root,
    canonicalRepoPathHash: createHash("sha256").update(canonicalPath).digest("hex"),
    locationRevision: 1,
    registryRevision: 1,
    filesystemDeviceId: filesystemIdentity.dev.toString(),
    filesystemInode: filesystemIdentity.ino.toString(),
    status: "ACTIVE" as const,
    updatedAt,
  };
  await fs.writeFile(mappingFile, `${JSON.stringify({ schemaVersion: 1, mappings: [mapping] }, null, 2)}\n`, "utf8");
  await fs.writeFile(approvalsFile, `${JSON.stringify({
    schemaVersion: 1,
    approvals: [{
      deviceId: mapping.deviceId,
      workspaceId: mapping.workspaceId,
      logicalRepoId: mapping.logicalRepoId,
      alias: mapping.alias,
      mappingFingerprint: computeMappingFingerprint(mapping),
      mappingUpdatedAt: updatedAt,
      approvedAt: updatedAt,
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    }],
  }, null, 2)}\n`, "utf8");
  return { root, mappingFile, approvalsFile };
}

function mcpUrl(server: HttpServer): string {
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}/mcp`;
}

function httpUrl(server: HttpServer): string {
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

function authorityExpectation(env: RequiredCrossLaneEnv) {
  const authorityRevision = Number(env.PLANLOOP_CROSS_LANE_AUTHORITY_REVISION);
  assert.ok(Number.isInteger(authorityRevision));
  return {
    sessionId: env.PLANLOOP_CROSS_LANE_SESSION_ID,
    deviceId: env.PLANLOOP_CROSS_LANE_DEVICE_ID,
    workspaceId: env.PLANLOOP_CROSS_LANE_WORKSPACE_ID,
    repositoryId: env.PLANLOOP_CROSS_LANE_REPOSITORY_ID,
    activeGoalRef: env.PLANLOOP_CROSS_LANE_ACTIVE_GOAL_REF,
    authorityRevision,
    canonicalAlias: "bound",
    canonicalRepoPathHash: env.PLANLOOP_CROSS_LANE_CANONICAL_REPO_PATH_HASH,
    locationRevision: Number(env.PLANLOOP_CROSS_LANE_LOCATION_REVISION),
    registryRevision: Number(env.PLANLOOP_CROSS_LANE_REGISTRY_REVISION),
  };
}

function assertAuthorityFields(
  authority: ControlAuthoritySnapshot,
  env: RequiredCrossLaneEnv,
): void {
  assert.deepEqual(
    {
      sessionId: authority.sessionId,
      deviceId: authority.deviceId,
      workspaceId: authority.workspaceId,
      repositoryId: authority.repositoryId,
      activeGoalRef: authority.activeGoalRef,
      authorityRevision: authority.authorityRevision,
      canonicalAlias: authority.canonicalAlias,
      canonicalRepoPathHash: authority.canonicalRepoPathHash,
      locationRevision: authority.locationRevision,
      registryRevision: authority.registryRevision,
    },
    authorityExpectation(env),
  );
  assert.equal(authority.snapshotVersion, 1);
  assert.deepEqual(authority.scope, ["readonly_filesystem"]);
  assert.ok(Date.parse(authority.expiresAt) > Date.now());
}

class DeviceAwareControlPlaneStore extends InMemoryControlPlaneStore {
  constructor(private readonly devices: InMemoryDeviceStore) {
    super();
  }

  override async isDeviceActive(
    deviceId: string,
    workspaceId: string,
  ): Promise<boolean> {
    const device = await this.devices.getDevice(deviceId);
    return device?.workspaceId === workspaceId && device.status === "ACTIVE";
  }
}

async function createDeviceAwareNegativeFixture(parent: string): Promise<{
  mcpServer: HttpServer;
  cloud: FastifyInstance;
  revokedToken: string;
  expiredToken: string;
  inactiveToken: string;
  devices: InMemoryDeviceStore;
}> {
  const identity = {
    deviceId: "negative-device",
    workspaceId: "negative-workspace",
    repositoryId: "negative-repository",
    membershipId: "negative-membership",
  };
  const { root, mappingFile } = await writeBoundRepository(parent, identity);
  const devices = new InMemoryDeviceStore();
  await devices.saveDevice({
    id: identity.deviceId,
    organizationId: "negative-organization",
    workspaceId: identity.workspaceId,
    membershipId: identity.membershipId,
    publicKeyPem: "test-only-pem",
    status: "ACTIVE",
    lastHeartbeatAt: null,
  });
  const store = new DeviceAwareControlPlaneStore(devices);
  store.addMembership(identity.membershipId);
  store.addRepository({
    id: identity.repositoryId,
    organizationId: "negative-organization",
    workspaceId: identity.workspaceId,
    logicalKey: "negative-repository",
    displayName: "Negative Fixture Repository",
    normalizedRemoteIdentity: null,
    status: "ACTIVE",
  });
  store.addMembershipRepositoryAssignment(
    identity.membershipId,
    identity.repositoryId,
  );
  store.addDeviceRepositoryDeclaration(
    identity.membershipId,
    identity.repositoryId,
    identity.workspaceId,
    identity.deviceId,
  );

  const human = {
    subject: "negative-user",
    normalizedIssuer: "https://negative-idp.example",
    organizationId: "negative-organization",
    membershipId: identity.membershipId,
    membershipActive: true,
    providerBindingId: "negative-binding",
    tenantClaimValue: null,
    claims: {},
  };
  const now = Date.now();
  const session = await createControlSession(
    human,
    {
      workspaceId: identity.workspaceId,
      deviceId: identity.deviceId,
      membershipId: identity.membershipId,
      projectRef: "negative-project-ref",
    },
    store,
    devices,
    now,
  );
  await bindRepository(session.id, identity.repositoryId, store, now);
  await setActiveGoal(session.id, "negative-goal", store, now);

  const revoked = await issueReadonlyCapability(
    session.id,
    { ttlSeconds: 60 },
    store,
    now,
  );
  await revokeReadonlyCapability(revoked.capabilityId, store, now + 1);

  const expired = await issueReadonlyCapability(
    session.id,
    { ttlSeconds: 1 },
    store,
    now - 10_000,
  );
  const inactive = await issueReadonlyCapability(
    session.id,
    { ttlSeconds: 60 },
    store,
    now,
  );

  const cloud = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: devices,
    controlPlaneStore: store,
    resolveMembership: async () => ({
      membershipActive: true,
      role: "workspace_owner",
    }),
  });
  const cloudServer = await cloud.listen({ host: "127.0.0.1", port: 0 });
  const config = parseConfig([
    "--root",
    root,
    "--controlled",
    "--device-repo-mappings-file",
    mappingFile,
    "--control-plane-url",
    typeof cloudServer === "string"
      ? cloudServer
      : `http://127.0.0.1:${cloudServer.port}`,
  ]);
  const context = await createPolicyContext(config);
  const mcp = createReadonlyApp(context);
  const mcpServer = await listenHttp(mcp);
  await devices.saveDevice({
    ...(await devices.getDevice(identity.deviceId))!,
    status: "INACTIVE",
  });

  return {
    mcpServer,
    cloud,
    revokedToken: revoked.token,
    expiredToken: expired.token,
    inactiveToken: inactive.token,
    devices,
  };
}

test("one controlled MCP endpoint reads three declared repositories one capability-bound request at a time", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-three-repo-e2e-"));
  const devices = new InMemoryDeviceStore();
  const store = new DeviceAwareControlPlaneStore(devices);
  let cloud: FastifyInstance | undefined;
  let mcpServer: HttpServer | undefined;
  try {
    const identity = {
      organizationId: "three-repo-organization",
      workspaceId: "three-repo-workspace",
      membershipId: "three-repo-membership",
      deviceId: "three-repo-device",
    };
    const repositories = [
      { id: "three-repo-planloop", alias: "planloop", content: "planloop-e2e\n" },
      { id: "three-repo-desktop", alias: "desktop_control", content: "desktop-control-e2e\n" },
      { id: "three-repo-idin", alias: "idin_pm", content: "idin-pm-e2e\n" },
    ];
    const mappings: Array<Record<string, unknown>> = [];
    for (const [index, repository] of repositories.entries()) {
      const root = path.join(tempDir, repository.alias);
      await fs.mkdir(root);
      await fs.writeFile(path.join(root, "IDENTITY.txt"), repository.content, "utf8");
      const canonicalRoot = await fs.realpath(root);
      const canonicalRepoPathHash = createHash("sha256").update(canonicalRoot).digest("hex");
      const rootStats = statSync(canonicalRoot, { bigint: true });
      mappings.push({
        deviceId: identity.deviceId,
        workspaceId: identity.workspaceId,
        logicalRepoId: repository.id,
        alias: repository.alias,
        absolutePath: root,
        canonicalRepoPathHash,
        locationRevision: index + 1,
        registryRevision: 7,
        filesystemDeviceId: rootStats.dev.toString(),
        filesystemInode: rootStats.ino.toString(),
        status: "ACTIVE",
        updatedAt: "2026-08-09T00:00:00.000Z",
      });
      store.addRepository({
        id: repository.id,
        organizationId: identity.organizationId,
        workspaceId: identity.workspaceId,
        logicalKey: repository.alias,
        displayName: repository.alias,
        normalizedRemoteIdentity: `https://example.invalid/${repository.alias}`,
        status: "ACTIVE",
      });
      store.addDeviceRepositoryDeclaration(
        identity.membershipId,
        repository.id,
        identity.workspaceId,
        identity.deviceId,
        {
          canonicalAlias: repository.alias,
          canonicalRepoPathHash,
          locationRevision: index + 1,
          registryRevision: 7,
        },
      );
    }
    const mappingsFile = path.join(tempDir, "device-repo-mappings.json");
    const approvalsFile = path.join(tempDir, "local-root-approvals.json");
    await fs.writeFile(mappingsFile, `${JSON.stringify({ schemaVersion: 1, mappings }, null, 2)}\n`, "utf8");
    await fs.writeFile(approvalsFile, `${JSON.stringify({
      schemaVersion: 1,
      approvals: mappings.map(mapping => ({
        deviceId: mapping.deviceId,
        workspaceId: mapping.workspaceId,
        logicalRepoId: mapping.logicalRepoId,
        alias: mapping.alias,
        mappingFingerprint: computeMappingFingerprint(mapping as never),
        mappingUpdatedAt: mapping.updatedAt,
        approvedAt: "2026-08-09T00:00:01.000Z",
        approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
        approvalStatus: "APPROVED",
      })),
    }, null, 2)}\n`, "utf8");

    await devices.saveDevice({
      id: identity.deviceId,
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      membershipId: identity.membershipId,
      publicKeyPem: "three-repo-test-key",
      status: "ACTIVE",
      lastHeartbeatAt: null,
    });
    store.addMembership(identity.membershipId);
    const human = {
      subject: "three-repo-user",
      normalizedIssuer: "https://idp.example",
      organizationId: identity.organizationId,
      membershipId: identity.membershipId,
      membershipActive: true,
      providerBindingId: "three-repo-binding",
      tenantClaimValue: null,
      claims: {},
    };
    const now = Date.now();
    const session = await createControlSession(human, {
      workspaceId: identity.workspaceId,
      deviceId: identity.deviceId,
      membershipId: identity.membershipId,
      projectRef: "project_ref-01",
    }, store, devices, now);
    await setActiveGoal(session.id, "three-repo-goal", store, now);

    cloud = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: devices,
      controlPlaneStore: store,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: identity.membershipId }),
    });
    const cloudAddress = await cloud.listen({ host: "127.0.0.1", port: 0 });
    const config = parseConfig([
      "--root",
      String(mappings[0]?.absolutePath),
      "--controlled",
      "--device-repo-mappings-file",
      mappingsFile,
      "--local-root-approvals-file",
      approvalsFile,
      "--control-plane-url",
      cloudAddress,
    ]);
    mcpServer = await listenHttp(createReadonlyApp(await createPolicyContext(config)));
    const endpoint = mcpUrl(mcpServer);
    let previousCapability: string | undefined;

    for (const repository of repositories) {
      await bindRepository(session.id, repository.id, store, Date.now());
      const capability = await issueReadonlyCapability(session.id, { ttlSeconds: 60 }, store, Date.now());
      if (previousCapability) {
        const replay = await postMcp(endpoint, { jsonrpc: "2.0", id: `replay-${repository.alias}`, method: "tools/list", params: {} }, previousCapability);
        assert.equal(replay.response.status, 401);
        assert.deepEqual(replay.payload, { error: "CAPABILITY_STALE" });
      }
      const crossRepository = await postMcp(endpoint, {
        jsonrpc: "2.0",
        id: `cross-${repository.alias}`,
        method: "tools/call",
        params: { name: "read_file", arguments: { repository_alias: repository.alias === "planloop" ? "idin_pm" : "planloop", relative_path: "IDENTITY.txt" } },
      }, capability.token);
      assert.equal(crossRepository.response.status, 200);
      assert.equal(crossRepository.payload.result?.isError, true);
      assert.match(JSON.stringify(crossRepository.payload.result), /REPOSITORY_ALIAS_MISMATCH/);

      const read = await postMcp(endpoint, {
        jsonrpc: "2.0",
        id: `read-${repository.alias}`,
        method: "tools/call",
        params: { name: "read_file", arguments: { repository_alias: repository.alias, relative_path: "IDENTITY.txt" } },
      }, capability.token);
      assert.equal(read.response.status, 200);
      assert.notEqual(read.payload.result?.isError, true);
      assert.match(JSON.stringify(read.payload.result), new RegExp(repository.content.trim()));
      previousCapability = capability.token;
    }
  } finally {
    if (mcpServer) await closeHttp(mcpServer);
    if (cloud) await cloud.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test(
  "controlled Cloud authority converges into a real MCP readonly call and fails closed",
  { skip: orchestrationSkipReason },
  async () => {
    assert.equal(requiredEnv.ok, true);
    if (!requiredEnv.ok) return;
    const env = requiredEnv.value;
    const identity = authorityExpectation(env);
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "planloop-cross-lane-e2e-"),
    );
    const servers: HttpServer[] = [];
    let negativeCloud: FastifyInstance | undefined;

    try {
      const bound = await writeBoundRepository(tempDir, {
        deviceId: identity.deviceId,
        workspaceId: identity.workspaceId,
        repositoryId: identity.repositoryId,
      }, env.PLANLOOP_CROSS_LANE_REPOSITORY_ROOT);
      const config = parseConfig([
        "--root",
        bound.root,
        "--controlled",
        "--device-repo-mappings-file",
        bound.mappingFile,
        "--local-root-approvals-file",
        bound.approvalsFile,
        "--control-plane-url",
        env.PLANLOOP_CROSS_LANE_CLOUD_URL,
      ]);
      const baseContext = await createPolicyContext(config);
      const controlPlaneClient = new HttpControlPlaneClient(
        env.PLANLOOP_CROSS_LANE_CLOUD_URL,
        5_000,
      );
      const authority = await controlPlaneClient.introspectCapability(
        env.PLANLOOP_CROSS_LANE_CAPABILITY,
      );

      assertAuthorityFields(authority, env);
      const boundContext = await createControlledPolicyContext(
        config,
        authority,
      );
      assert.equal(boundContext.serverMode, "controlled_readonly");
      assert.equal(boundContext.roots.length, 1);
      assert.equal(boundContext.rootPath, await fs.realpath(bound.root));
      assert.equal(boundContext.roots[0]?.alias, "bound");
      assert.deepEqual(boundContext.authority, authority);

      const mcp = createReadonlyApp(baseContext);
      const mcpServer = await listenHttp(mcp);
      servers.push(mcpServer);
      await markReadyFile();
      const endpoint = mcpUrl(mcpServer);

      const missing = await postMcp(
        endpoint,
        { jsonrpc: "2.0", id: "missing", method: "tools/list", params: {} },
      );
      assert.equal(missing.response.status, 401);
      assert.deepEqual(missing.payload, { error: "CAPABILITY_REQUIRED" });

      const malformed = await postMcp(
        endpoint,
        { jsonrpc: "2.0", id: "malformed", method: "tools/list", params: {} },
        "short",
      );
      assert.equal(malformed.response.status, 401);
      assert.deepEqual(malformed.payload, {
        error: "INVALID_CAPABILITY_HEADER",
      });

      const invalid = await postMcp(
        endpoint,
        { jsonrpc: "2.0", id: "invalid", method: "tools/list", params: {} },
        "invalid-capability-token-1234567890",
      );
      assert.equal(invalid.response.status, 401);
      assert.deepEqual(invalid.payload, { error: "CAPABILITY_INVALID" });

      const initialize = await postMcp(
        endpoint,
        {
          jsonrpc: "2.0",
          id: "initialize",
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: {
              name: "planloop-cross-lane-e2e",
              version: "1.0.0",
            },
          },
        },
        env.PLANLOOP_CROSS_LANE_CAPABILITY,
      );
      assert.equal(initialize.response.status, 200);
      assert.ok(initialize.payload.result);

      const list = await postMcp(
        endpoint,
        { jsonrpc: "2.0", id: "list", method: "tools/list", params: {} },
        env.PLANLOOP_CROSS_LANE_CAPABILITY,
      );
      assert.equal(list.response.status, 200);
      const tools = list.payload.result?.tools;
      assert.ok(Array.isArray(tools));
      assert.deepEqual(
        (tools as Array<{ name?: unknown }>).map(tool => tool.name).sort(),
        [
          "list_dir",
          "read_file",
          "read_files",
          "review_skills_list",
          "review_skills_resolve",
          "review_skills_validate",
          "search_text",
          "list_repositories",
          "resolve_repository",
          "planloop_context_get",
          "planloop_engineering_work_status_get",
          "planloop_genesis_admission_intent_prepare",
          "planloop_runs_list",
          "planloop_run_get",
          "planloop_review_packet_get",
          "planloop_goal_state_get",
          "planloop_project_state_get",
          "planloop_implementation_gap_get",
          "planloop_source_change_summary_get",
          "repo_git_snapshot_get",
        ].sort(),
      );

      const call = await postMcp(
        endpoint,
        {
          jsonrpc: "2.0",
          id: "call",
          method: "tools/call",
          params: {
            name: "read_file",
            arguments: { repository_alias: "bound", relative_path: "README.md" },
          },
        },
        env.PLANLOOP_CROSS_LANE_CAPABILITY,
      );
      assert.equal(call.response.status, 200);
      assert.ok(call.payload.result);
      assert.notEqual(call.payload.result?.isError, true);
      const content = call.payload.result?.content;
      assert.ok(Array.isArray(content));
      assert.match(
        (content as Array<{ text?: unknown }>)
          .map(item => (typeof item.text === "string" ? item.text : ""))
          .join("\n"),
        /cross-lane-bound/,
      );

      const wrongMappingRoot = path.join(tempDir, "wrong-mapping-repository");
      const wrongMappingFile = path.join(tempDir, "wrong-mappings.json");
      await fs.mkdir(wrongMappingRoot);
      await fs.writeFile(
        path.join(wrongMappingRoot, "README.md"),
        "must-not-bind\n",
        "utf8",
      );
      await fs.writeFile(
        wrongMappingFile,
        `${JSON.stringify(
          {
            schemaVersion: 1,
            mappings: [
              {
                deviceId: identity.deviceId,
                workspaceId: identity.workspaceId,
                logicalRepoId: "wrong-repository",
                alias: "wrong",
                absolutePath: wrongMappingRoot,
                status: "ACTIVE",
                updatedAt: new Date().toISOString(),
              },
            ],
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      const wrongConfig = parseConfig([
        "--root",
        wrongMappingRoot,
        "--controlled",
        "--device-repo-mappings-file",
        wrongMappingFile,
        "--control-plane-url",
        env.PLANLOOP_CROSS_LANE_CLOUD_URL,
      ]);
      const wrongContext = await createPolicyContext(wrongConfig);
      const wrongMcpServer = await listenHttp(createReadonlyApp(wrongContext));
      servers.push(wrongMcpServer);
      const wrongMapping = await postMcp(
        mcpUrl(wrongMcpServer),
        { jsonrpc: "2.0", id: "wrong-mapping", method: "tools/list", params: {} },
        env.PLANLOOP_CROSS_LANE_CAPABILITY,
      );
      assert.ok(wrongMapping.response.status >= 400);
      assert.doesNotMatch(JSON.stringify(wrongMapping.payload), /list_dir/);

      const disabledConfig = parseConfig(["--root", bound.root]);
      const disabledContext = await createPolicyContext(disabledConfig);
      assert.equal(disabledContext.serverMode, "readonly");
      await assert.rejects(
        () => createControlledPolicyContext(disabledConfig, authority),
        error =>
          error instanceof PolicyError &&
          error.code === "CONTROLLED_MODE_REQUIRED",
      );
      const legacyMcpServer = await listenHttp(createReadonlyApp(disabledContext));
      servers.push(legacyMcpServer);
      const legacyStatus = await fetch(`${httpUrl(legacyMcpServer)}/status`);
      assert.equal(legacyStatus.status, 200);
      const legacyStatusBody = (await legacyStatus.json()) as {
        mode?: string;
      };
      assert.equal(legacyStatusBody.mode, "readonly");
      const legacyCall = await postMcp(
        `${httpUrl(legacyMcpServer)}/mcp`,
        { jsonrpc: "2.0", id: "legacy", method: "tools/list", params: {} },
        env.PLANLOOP_CROSS_LANE_CAPABILITY,
      );
      assert.equal(legacyCall.response.status, 200);
      assert.equal(legacyStatusBody.mode, "readonly");

      const negative = await createDeviceAwareNegativeFixture(tempDir);
      negativeCloud = negative.cloud;
      servers.push(negative.mcpServer);
      const negativeEndpoint = mcpUrl(negative.mcpServer);
      for (const [label, token, expectedCode] of [
        ["revoked", negative.revokedToken, "CAPABILITY_REVOKED"],
        ["expired", negative.expiredToken, "CAPABILITY_EXPIRED"],
        ["inactive-device", negative.inactiveToken, "DEVICE_NOT_ACTIVE"],
      ] as const) {
        const rejected = await postMcp(
          negativeEndpoint,
          { jsonrpc: "2.0", id: label, method: "tools/list", params: {} },
          token,
        );
        assert.equal(rejected.response.status, 401, label);
        assert.deepEqual(rejected.payload, { error: expectedCode });
      }
    } finally {
      for (const server of servers.reverse()) {
        await closeHttp(server);
      }
      if (negativeCloud) {
        await negativeCloud.close();
      }
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  },
);
