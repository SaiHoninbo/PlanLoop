import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { registerRepositorySelectionTools } from "../src/tools/repositorySelection.js";

type Handler = (input: Record<string, unknown>) => Promise<{ structuredContent: Record<string, any>; isError?: boolean }>;

function captureHandlers(context: Awaited<ReturnType<typeof createPolicyContext>>): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const server = {
    registerTool(name: string, _definition: unknown, callback: Handler) {
      handlers.set(name, callback);
    },
  };
  registerRepositorySelectionTools(server as never, context);
  return handlers;
}

test("repository selection tools expose safe metadata and resolve an explicit alias", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-repository-selection-"));
  const mappings = path.join(root, "mappings.json");
  await fs.writeFile(path.join(root, "README.md"), "safe\n", "utf8");
  await fs.writeFile(mappings, JSON.stringify({ schemaVersion: 1, mappings: [
    { deviceId: "device-1", workspaceId: "workspace-1", logicalRepoId: "repo-1", alias: "old-idin-pm_adminboss", absolutePath: root, status: "ACTIVE", updatedAt: "2026-08-08T00:00:00.000Z" },
    { deviceId: "device-1", workspaceId: "workspace-1", logicalRepoId: "repo-2", alias: "planloop", absolutePath: root, status: "ACTIVE", updatedAt: "2026-08-08T00:00:00.000Z" },
    { deviceId: "device-1", workspaceId: "workspace-1", logicalRepoId: "repo-3", alias: "idin_pm", absolutePath: root, status: "ACTIVE", updatedAt: "2026-08-08T00:00:00.000Z" },
  ] }), "utf8");

  try {
    const context = await createPolicyContext(parseConfig(["--root", root, "--device-repo-mappings-file", mappings]));
    context.discoveryExchange = {
      authority: { authorityVersion: 1, authorityKind: "WORKSPACE_REPO_DISCOVERY", authorityId: "authority-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectionDigest: "a".repeat(64), scope: ["repository:list", "repository:resolve"], authorityRevision: 1, issuedAt: "2026-08-08T00:00:00.000Z", expiresAt: "2099-08-08T00:00:00.000Z" },
      projection: { projectionVersion: 1, workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", registryRevision: 1, projectionDigest: "a".repeat(64), issuedAt: "2026-08-08T00:00:00.000Z", expiresAt: "2099-08-08T00:00:00.000Z", repositories: [
        { logicalRepositoryId: "repo-1", canonicalAlias: "old-idin-pm_adminboss", synonyms: ["桌控", "ambiguous"], displayName: "桌控", normalizedRemoteIdentity: "https://example.invalid/desktop", defaultBranch: "main", location: { workspaceId: "workspace-1", deviceId: "device-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: "b".repeat(64), locationRevision: 1 } },
        { logicalRepositoryId: "repo-2", canonicalAlias: "planloop", synonyms: ["ambiguous"], displayName: "PlanLoop", normalizedRemoteIdentity: "https://example.invalid/planloop", defaultBranch: "main", location: { workspaceId: "workspace-1", deviceId: "device-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000006", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: "c".repeat(64), locationRevision: 1 } },
        { logicalRepositoryId: "repo-3", canonicalAlias: "idin_pm", synonyms: ["idin"], displayName: "iDin PM", normalizedRemoteIdentity: "https://example.invalid/idin-pm", defaultBranch: "main", location: { workspaceId: "workspace-1", deviceId: "device-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000007", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: "d".repeat(64), locationRevision: 1 } },
      ] },
    };
    const handlers = captureHandlers(context);
    const listed = await handlers.get("list_repositories")!({});
    assert.equal(listed.isError, undefined);
    assert.deepEqual(
      listed.structuredContent.repositories.map((repository: { repository_alias: string }) => repository.repository_alias),
      ["idin_pm", "old-idin-pm_adminboss", "planloop"],
    );
    assert.equal(JSON.stringify(listed.structuredContent).includes(root), false);

    const resolved = await handlers.get("resolve_repository")!({ query: "unknown-repository" });
    assert.equal(resolved.isError, true);
    assert.equal(resolved.structuredContent.errors[0]?.code, "REPOSITORY_ALIAS_NOT_FOUND");

    const exact = await handlers.get("resolve_repository")!({ query: "old-idin-pm_adminboss" });
    assert.equal(exact.isError, undefined);
    assert.equal(exact.structuredContent.selected_repository.repository_alias, "old-idin-pm_adminboss");
    const localized = await handlers.get("resolve_repository")!({ query: "桌控" });
    assert.equal(localized.structuredContent.selected_repository.repository_alias, "old-idin-pm_adminboss");
    const idin = await handlers.get("resolve_repository")!({ query: "idin" });
    assert.equal(idin.structuredContent.selected_repository.repository_alias, "idin_pm");

    const ambiguous = await handlers.get("resolve_repository")!({ query: "ambiguous" });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.structuredContent.errors[0]?.code, "REPOSITORY_ALIAS_AMBIGUOUS");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("explicit source scopes resolve only configured local aliases and fail closed for remote", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-repository-source-scope-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const handlers = captureHandlers(context);
    const local = await handlers.get("resolve_repository")!({ query: "planloop", source_scope: "LOCAL_ONLY" });
    assert.equal(local.isError, undefined);
    assert.equal(local.structuredContent.selected_repository.repository_alias, "planloop");
    assert.equal(local.structuredContent.selected_repository.logical_repository_id, undefined);
    assert.equal(local.structuredContent.source_authority.resolution, "EXACT");

    const dual = await handlers.get("resolve_repository")!({ query: "planloop", source_scope: "LOCAL_AND_REMOTE" });
    assert.equal(dual.isError, undefined);
    assert.equal(dual.structuredContent.source_authority.resolution, "PARTIAL");
    assert.equal(dual.structuredContent.source_authority.requested_sources_satisfied, false);

    const remote = await handlers.get("resolve_repository")!({ query: "planloop", source_scope: "REMOTE_ONLY" });
    assert.equal(remote.isError, true);
    assert.equal(remote.structuredContent.errors[0]?.code, "REMOTE_PROVIDER_UNAVAILABLE");
    assert.equal(remote.structuredContent.source_authority.resolved_source, "UNRESOLVED");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("local repository selection rejects configured non-Git directories", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-repository-non-git-"));
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const handlers = captureHandlers(context);
    const listed = await handlers.get("list_repositories")!({ source_scope: "LOCAL_ONLY" });
    assert.deepEqual(listed.structuredContent.repositories, []);
    const resolved = await handlers.get("resolve_repository")!({ query: "planloop", source_scope: "LOCAL_ONLY" });
    assert.equal(resolved.isError, true);
    assert.equal(resolved.structuredContent.errors[0]?.code, "REPOSITORY_ALIAS_NOT_FOUND");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("invalid project metadata fails closed without removing direct filesystem authority", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-invalid-project-targets-"));
  const metadata = path.join(root, "mcp-project-targets.json");
  try {
    await fs.writeFile(metadata, "not-json\n", "utf8");
    const context = await createPolicyContext(parseConfig([
      "--root-map", `legacy=${root}`,
      "--project-targets-file", metadata,
    ]));
    assert.equal(context.projectTargetsState, "INVALID");
    const handlers = captureHandlers(context);
    const listed = await handlers.get("list_repositories")!({ source_scope: "LOCAL_ONLY" });
    assert.equal(listed.isError, true);
    assert.deepEqual(listed.structuredContent.repositories, []);
    assert.equal(listed.structuredContent.errors[0]?.code, "PROJECT_TARGETS_INVALID");
    assert.equal(JSON.stringify(listed.structuredContent).includes(root), false);
    assert.equal(context.roots[0]?.alias, "legacy");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
