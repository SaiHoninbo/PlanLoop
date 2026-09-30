import { afterAll, describe, expect, it } from "vitest";
import { createHash, createSecretKey, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SignJWT } from "jose";
import { PrismaClient } from "@prisma/client";
import { buildCloudApp } from "../src/app.js";
import { createControlSession, InMemoryControlPlaneStore, setActiveGoal } from "../src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { declareRepositoryForDevice } from "../src/repoLocalAuthorityService.js";
import { PrismaDesktopConcurrencyStore } from "../src/stores/prismaDesktopConcurrencyStore.js";
import { cleanupPrismaFixture, createPrismaFixture } from "./helpers/prismaFixtures.js";
import { HttpControlPlaneClient } from "../../../components/planloop-mcp/src/controlPlaneClient.js";
import { parseConfig } from "../../../components/planloop-mcp/src/config.js";
import { createReadonlyApp } from "../../../components/planloop-mcp/src/index.js";
import { computeMappingFingerprint } from "../../../components/planloop-mcp/src/localRootApprovals.js";
import { createPolicyContext } from "../../../components/planloop-mcp/src/policy.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;

type RpcPayload = { result?: Record<string, unknown>; error?: unknown };

async function rpc(response: Response): Promise<RpcPayload> {
  const raw = await response.text();
  try { return JSON.parse(raw) as RpcPayload; }
  catch {
    const line = raw.split(/\r?\n/).filter(candidate => candidate.startsWith("data:")).at(-1);
    if (!line) throw new Error(`MCP response did not contain JSON: ${raw}`);
    return JSON.parse(line.slice(5).trim()) as RpcPayload;
  }
}

async function postMcp(url: string, assertion: string, input: {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  headerAlias?: string;
}): Promise<{ response: Response; payload: RpcPayload }> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "cf-access-jwt-assertion": assertion,
      ...(input.headerAlias ? { "x-planloop-repository-alias": input.headerAlias } : {}),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: input.id, method: "tools/call", params: { name: input.name, arguments: input.arguments } }),
  });
  return { response, payload: await rpc(response) };
}

describe.skipIf(!databaseUrl)("disposable public multi-repository MCP chain", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("runs discovery, explicit exchange, introspection, and three request-scoped reads", async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    const fixture = await createPrismaFixture(prisma);
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-public-three-repo-"));
    const deviceId = randomUUID();
    const endpointIdentity = "endpoint_identity_public_e2e";
    const secret = createSecretKey(Buffer.from("planloop-public-mcp-e2e-secret-32-bytes"));
    const cloudflareProvider: ProviderCandidate = {
      id: randomUUID(),
      organizationId: fixture.organizationId,
      normalizedIssuer: "https://team.cloudflareaccess.com",
      canonicalAudience: "planloop-public-mcp-e2e",
      resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
      tenantClaimName: null,
      canonicalTenantClaimValue: null,
      jwksUri: "https://team.cloudflareaccess.com/.well-known/jwks.json",
      allowedAlgorithms: ["HS256"],
      enabled: true,
      verificationKey: secret,
    };
    const assertion = await new SignJWT({ sub: fixture.subject, type: "app" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(cloudflareProvider.normalizedIssuer)
      .setAudience(cloudflareProvider.canonicalAudience)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    const devices = new InMemoryDeviceStore();
    const controlPlane = new InMemoryControlPlaneStore();
    let cloud: ReturnType<typeof buildCloudApp> | undefined;
    let mcpServer: import("node:http").Server | undefined;
    try {
      await prisma.device.create({ data: {
        id: deviceId,
        organizationId: fixture.organizationId,
        workspaceId: fixture.workspaceId,
        membershipId: fixture.membershipId,
        publicKeyPem: "public-e2e-device",
        publicKeyHash: createHash("sha256").update(deviceId).digest("hex"),
        status: "ACTIVE",
        desktopLeaseExpiresAt: new Date(Date.now() + 300_000),
      } });
      await devices.saveDevice({ id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, publicKeyPem: "public-e2e-device", status: "ACTIVE", lastHeartbeatAt: null });
      await devices.registerEndpointAtomically({ deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, endpointIdentity });
      controlPlane.addMembership(fixture.membershipId);

      const specifications = [
        { alias: "planloop", content: "planloop-public-e2e\n" },
        { alias: "desktop_control", content: "desktop-control-public-e2e\n" },
        { alias: "idin_pm", content: "idin-pm-public-e2e\n" },
      ];
      const declarations: Array<{ alias: string; content: string; root: string; repositoryId: string; pathHash: string; locationRevision: number }> = [];
      let expectedRegistryRevision = 1;
      for (const specification of specifications) {
        const root = path.join(tempDir, specification.alias);
        await fs.mkdir(root);
        await fs.writeFile(path.join(root, "IDENTITY.txt"), specification.content, "utf8");
        const canonicalRoot = await fs.realpath(root);
        const pathHash = createHash("sha256").update(canonicalRoot).digest("hex");
        const declared = await declareRepositoryForDevice(prisma, {
          organizationId: fixture.organizationId,
          workspaceId: fixture.workspaceId,
          membershipId: fixture.membershipId,
          deviceId,
          logicalKey: `https://example.invalid/${specification.alias}`,
          displayName: specification.alias,
          canonicalAlias: specification.alias,
          synonyms: [],
          normalizedRemoteIdentity: `https://example.invalid/${specification.alias}`,
          defaultBranch: "main",
          canonicalRepoPathHash: pathHash,
          expectedRegistryRevision,
          actorUserId: fixture.userId,
        });
        expectedRegistryRevision = declared.registryRevision;
        declarations.push({ ...specification, root: canonicalRoot, repositoryId: declared.logicalRepositoryId, pathHash, locationRevision: declared.locationRevision });
      }

      for (const declared of declarations) {
        controlPlane.addRepository({ id: declared.repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: declared.alias, displayName: declared.alias, normalizedRemoteIdentity: null, status: "ACTIVE" });
        controlPlane.addDeviceRepositoryDeclaration(fixture.membershipId, declared.repositoryId, fixture.workspaceId, deviceId, {
          canonicalAlias: declared.alias,
          canonicalRepoPathHash: declared.pathHash,
          locationRevision: declared.locationRevision,
          registryRevision: expectedRegistryRevision,
        });
      }

      const session = await createControlSession(
        { ...fixture.identity, membershipId: fixture.membershipId, membershipActive: true },
        { workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, projectRef: "public_multi_repo_e2e" },
        controlPlane,
        devices,
      );
      await setActiveGoal(session.id, "public-multi-repo-goal", controlPlane);

      const mappings = declarations.map(declared => {
        const stats = statSync(declared.root, { bigint: true });
        return {
          deviceId,
          workspaceId: fixture.workspaceId,
          logicalRepoId: declared.repositoryId,
          alias: declared.alias,
          absolutePath: declared.root,
          status: "ACTIVE" as const,
          updatedAt: "2026-08-09T00:00:00.000Z",
          canonicalRepoPathHash: declared.pathHash,
          locationRevision: declared.locationRevision,
          registryRevision: expectedRegistryRevision,
          filesystemDeviceId: stats.dev.toString(),
          filesystemInode: stats.ino.toString(),
        };
      });
      const mappingsFile = path.join(tempDir, "device-repo-mappings.json");
      const approvalsFile = path.join(tempDir, "local-root-approvals.json");
      await fs.writeFile(mappingsFile, `${JSON.stringify({ schemaVersion: 1, mappings })}\n`, "utf8");
      await fs.writeFile(approvalsFile, `${JSON.stringify({ schemaVersion: 1, approvals: mappings.map(mapping => ({
        deviceId: mapping.deviceId,
        workspaceId: mapping.workspaceId,
        logicalRepoId: mapping.logicalRepoId,
        alias: mapping.alias,
        mappingFingerprint: computeMappingFingerprint(mapping),
        mappingUpdatedAt: mapping.updatedAt,
        approvedAt: "2026-08-09T00:00:01.000Z",
        approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
        approvalStatus: "APPROVED",
      })) })}\n`, "utf8");

      cloud = buildCloudApp({
        providerStore: new InMemoryProviderCandidateStore([cloudflareProvider]),
        deviceStore: devices,
        controlPlaneStore: controlPlane,
        desktopConcurrencyStore: new PrismaDesktopConcurrencyStore(prisma),
        repoLocalAuthorityPrisma: prisma,
        resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: fixture.membershipId, userId: fixture.userId }),
      });
      const cloudAddress = await cloud.listen({ host: "127.0.0.1", port: 0 });
      const cloudUrl = cloudAddress;
      const config = parseConfig([
        "--root", declarations[0].root,
        "--cloudflare-access-exchange",
        "--endpoint-identity", endpointIdentity,
        "--device-repo-mappings-file", mappingsFile,
        "--local-root-approvals-file", approvalsFile,
        "--control-plane-url", "https://cloud.example",
      ]);
      const app = createReadonlyApp(await createPolicyContext(config), { controlPlaneClient: new HttpControlPlaneClient(cloudUrl) });
      const startedServer = await new Promise<import("node:http").Server>(resolve => {
        const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      });
      mcpServer = startedServer;
      const address = startedServer.address();
      expect(address && typeof address !== "string").toBeTruthy();
      const mcpUrl = `http://127.0.0.1:${(address as import("node:net").AddressInfo).port}/mcp`;

      const listed = await postMcp(mcpUrl, assertion, { id: "list", name: "list_repositories", arguments: {} });
      expect(listed.response.status).toBe(200);
      const listedRepositories = (listed.payload.result?.structuredContent as {
        repositories?: Array<Record<string, unknown>>;
      } | undefined)?.repositories ?? [];
      const planLoopRepository = listedRepositories.find(repository => repository.repository_alias === "planloop");
      expect(planLoopRepository).toMatchObject({
        repository_alias: "planloop",
        logical_repository_id: declarations.find(declared => declared.alias === "planloop")?.repositoryId,
        status: "ACTIVE",
        workspace_id: fixture.workspaceId,
        device_id: deviceId,
        display_name: "planloop",
        synonyms: [],
      });
      expect(JSON.stringify(listed.payload)).toContain("desktop_control");
      expect(JSON.stringify(listed.payload)).not.toContain(tempDir);

      const resolved = await postMcp(mcpUrl, assertion, { id: "resolve", name: "resolve_repository", arguments: { query: "idin_pm" } });
      expect(resolved.response.status).toBe(200);
      expect(JSON.stringify(resolved.payload)).toContain("idin_pm");

      const missing = await postMcp(mcpUrl, assertion, { id: "missing", name: "read_file", arguments: { relative_path: "IDENTITY.txt" } });
      expect(missing.response.status).toBe(403);
      expect(missing.payload).toEqual({ error: "REPOSITORY_SELECTION_REQUIRED" });

      const unknown = await postMcp(mcpUrl, assertion, { id: "unknown", name: "read_file", headerAlias: "missing_repo", arguments: { repository_alias: "missing_repo", relative_path: "IDENTITY.txt" } });
      expect(unknown.response.status).toBe(401);
      expect(JSON.stringify(unknown.payload)).toContain("REPOSITORY_ALIAS_NOT_FOUND");

      const mismatch = await postMcp(mcpUrl, assertion, { id: "mismatch", name: "read_file", headerAlias: "planloop", arguments: { repository_alias: "idin_pm", relative_path: "IDENTITY.txt" } });
      expect(mismatch.response.status).toBe(400);
      expect(JSON.stringify(mismatch.payload)).toContain("REPOSITORY_ALIAS_MISMATCH");

      for (const declared of declarations) {
        const read = await postMcp(mcpUrl, assertion, { id: `read-${declared.alias}`, name: "read_file", headerAlias: declared.alias, arguments: { repository_alias: declared.alias, relative_path: "IDENTITY.txt" } });
        expect(read.response.status, JSON.stringify(read.payload)).toBe(200);
        expect(JSON.stringify(read.payload)).toContain(declared.content.trim());
      }

      const desktop = declarations.find(declared => declared.alias === "desktop_control")!;
      const moved = `${desktop.root}-replaced`;
      await fs.rename(desktop.root, moved);
      await fs.mkdir(desktop.root);
      await fs.writeFile(path.join(desktop.root, "IDENTITY.txt"), "substituted-checkout\n", "utf8");
      const substituted = await postMcp(mcpUrl, assertion, { id: "substituted", name: "read_file", headerAlias: desktop.alias, arguments: { repository_alias: desktop.alias, relative_path: "IDENTITY.txt" } });
      expect(substituted.response.status).toBe(403);
      expect(JSON.stringify(substituted.payload)).toContain("REPOSITORY_AUTHORITY_MISMATCH");
    } finally {
      if (mcpServer) await new Promise<void>(resolve => mcpServer!.close(() => resolve()));
      if (cloud) await cloud.close();
      await fs.rm(tempDir, { recursive: true, force: true });
      await cleanupPrismaFixture(prisma, fixture);
    }
  }, 60_000);
});
