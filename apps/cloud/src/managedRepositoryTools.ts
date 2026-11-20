import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  evaluateCapabilityPolicyV2,
  isManagedRepositoryTool,
  MANAGED_REPOSITORY_CAPABILITY_HEADER,
  type ManagedRepositoryTool,
} from "@planloop/shared-contracts";
import { deriveCloudflareManagedTransportRoute, type CloudflareManagedTransportBindingStore } from "./cloudflareManagedTransportProvider.js";
import { introspectReadonlyCapability, issueReadonlyCapability, revokeReadonlyCapability, type ControlPlaneStore } from "./controlPlaneService.js";
import { CloudDomainError } from "./errors.js";
import { resolveDeclaredRepositoryAlias } from "./repoLocalAuthorityService.js";

const RESPONSE_BYTES_LIMIT = 2 * 1024 * 1024;

export interface ManagedRepositoryTransport {
  bindings: CloudflareManagedTransportBindingStore;
  managedBaseDomain: string;
  access: { clientId: string; clientSecret: string };
  fetch?: typeof fetch;
}

export interface ManagedRepositoryToolRequest {
  workspaceId: string;
  repositoryAlias: string;
  tool: ManagedRepositoryTool;
  arguments: Record<string, unknown>;
}

type ManagedRepositoryToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

async function readToolResult(response: Response, requestId: string): Promise<ManagedRepositoryToolResult> {
  if (!response.ok || !response.body) {
    throw new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "the managed Desktop endpoint did not accept the request", 503);
  }
  const contentType = response.headers.get("content-type")?.split(";")[0].trim();
  if (contentType !== "application/json" && contentType !== "text/event-stream") {
    throw new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "the managed Desktop endpoint did not return an MCP response", 503);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let wire = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > RESPONSE_BYTES_LIMIT) {
        throw new CloudDomainError("MANAGED_REPOSITORY_RESPONSE_TOO_LARGE", "the read-only response exceeds its bound", 502);
      }
      wire += decoder.decode(value, { stream: true });
    }
    wire += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const messages = contentType === "application/json"
    ? [wire]
    : wire.split(/\r?\n/u).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim());
  const envelopes = messages.map(message => JSON.parse(message) as unknown)
    .filter(envelope => record(envelope) && envelope.id === requestId);
  const result = envelopes.length === 1 && record(envelopes[0]) ? envelopes[0].result : undefined;
  if (!record(result) || !Array.isArray(result.content)
      || !result.content.every(item => record(item) && item.type === "text" && typeof item.text === "string")
      || (result.structuredContent !== undefined && !record(result.structuredContent))) {
    throw new CloudDomainError("MANAGED_REPOSITORY_RESPONSE_INVALID", "the Desktop MCP result could not be verified", 502);
  }
  return {
    content: result.content.map(item => ({ type: "text", text: item.text })),
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    ...(result.isError === true ? { isError: true } : {}),
  };
}

/** Resolve an already-authorized Desktop and reuse its short-lived read-only lease. */
export async function callManagedRepositoryTool(
  prisma: PrismaClient,
  store: ControlPlaneStore,
  transport: ManagedRepositoryTransport,
  authority: { organizationId: string; workspaceId: string; membershipId: string },
  request: ManagedRepositoryToolRequest,
): Promise<ManagedRepositoryToolResult> {
  if (!isManagedRepositoryTool(request.tool) || "source_scope" in request.arguments || "repository_alias" in request.arguments
      || authority.workspaceId !== request.workspaceId) {
    throw new CloudDomainError("MANAGED_REPOSITORY_TOOL_INVALID", "the tool must use the exact bound repository", 400);
  }
  const now = Date.now();
  const sessions = await prisma.controlSession.findMany({
    where: {
      ...authority, status: "ACTIVE", activeGoalRef: { not: null }, currentGoalRepoBindingId: { not: null },
      repository: { is: { status: "ACTIVE", repositoryAliases: { some: { normalizedAlias: request.repositoryAlias } } } },
      device: { status: "ACTIVE", revokedAt: null, desktopLeaseExpiresAt: { gt: new Date(now) },
        endpointRegistration: { is: { status: "ACTIVE", revokedAt: null } } },
    },
    select: {
      id: true, deviceId: true, repositoryId: true, authorityRevision: true, activeGoalRef: true,
      currentGoalRepoBinding: { select: { sessionId: true, repositoryId: true, authorityRevision: true } },
      device: { select: { endpointRegistration: { select: { endpointIdentity: true } } } },
    },
    take: 2,
    orderBy: { id: "asc" },
  });
  if (sessions.length !== 1) {
    throw new CloudDomainError("MANAGED_REPOSITORY_SESSION_UNAVAILABLE", "one active Desktop and Goal repository binding is required", 409);
  }
  const session = sessions[0];
  const endpointIdentity = session.device.endpointRegistration?.endpointIdentity;
  const goalBinding = session.currentGoalRepoBinding;
  if (!endpointIdentity || !goalBinding || goalBinding.sessionId !== session.id || goalBinding.repositoryId !== session.repositoryId
      || goalBinding.authorityRevision !== session.authorityRevision) {
    throw new CloudDomainError("MANAGED_REPOSITORY_AUTHORITY_STALE", "the Desktop session binding is not current", 409);
  }
  const selection = await resolveDeclaredRepositoryAlias(prisma, {
    workspaceId: authority.workspaceId, membershipId: authority.membershipId, deviceId: session.deviceId,
    alias: request.repositoryAlias, now,
  });
  if (selection.repositoryId !== session.repositoryId) {
    throw new CloudDomainError("MANAGED_REPOSITORY_AUTHORITY_STALE", "the selected repository differs from the bound Goal", 409);
  }
  const endpointScope = { organizationId: authority.organizationId, deviceId: session.deviceId, endpointIdentity };
  const binding = await transport.bindings.find(endpointScope);
  const route = deriveCloudflareManagedTransportRoute(endpointScope, transport.managedBaseDomain);
  if (!binding || binding.state !== "ACTIVE" || binding.publicHostname !== route.publicHostname
      || binding.organizationId !== endpointScope.organizationId || binding.deviceId !== endpointScope.deviceId
      || binding.endpointIdentity !== endpointScope.endpointIdentity) {
    throw new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "the active Desktop has no verified managed Tunnel", 503);
  }
  const policy = await store.readCapabilityPolicyV2ForSession?.(session.id, now);
  if (!policy || !session.repositoryId || !session.activeGoalRef || !evaluateCapabilityPolicyV2(policy, {
    capabilityId: "LOCAL_REPO_READONLY", workspaceId: authority.workspaceId, sessionId: session.id,
    deviceId: session.deviceId, repositoryId: session.repositoryId, goalRef: session.activeGoalRef,
    authorityRevision: session.authorityRevision,
  }, now).allowed) {
    throw new CloudDomainError("MANAGED_REPOSITORY_READ_DENIED", "the current Cloud policy does not grant repository reads", 403);
  }

  const capability = await issueReadonlyCapability(session.id, { ttlSeconds: 60 }, store, now);
  try {
    const current = await introspectReadonlyCapability(capability.token, store);
    if (current.sessionId !== session.id || current.workspaceId !== authority.workspaceId || current.deviceId !== session.deviceId
        || current.repositoryId !== selection.repositoryId || current.canonicalAlias !== selection.canonicalAlias
        || current.locationRevision !== selection.locationRevision || current.registryRevision !== selection.registryRevision
        || current.authorityRevision !== session.authorityRevision) {
      throw new CloudDomainError("MANAGED_REPOSITORY_AUTHORITY_STALE", "the session authority changed before tool dispatch", 409);
    }
    const id = randomUUID();
    const response = await (transport.fetch ?? fetch)(`https://${route.publicHostname}/mcp`, {
      method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15_000),
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        [MANAGED_REPOSITORY_CAPABILITY_HEADER]: capability.token,
        "cf-access-client-id": transport.access.clientId,
        "cf-access-client-secret": transport.access.clientSecret,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: {
        name: request.tool, arguments: { ...request.arguments, repository_alias: current.canonicalAlias },
      } }),
    });
    return await readToolResult(response, id);
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    throw new CloudDomainError("MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE", "the managed Desktop could not complete the read", 503);
  } finally {
    await revokeReadonlyCapability(capability.capabilityId, store).catch(() => {});
  }
}

