import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { createLegacyProtocolAdapter, MODERN_PROTOCOL_VERSION, LEGACY_PROTOCOL_VERSION } from "../src/protocolAdapter.js";
import { createPolicyContext } from "../src/policy.js";
import { fingerprintToolSurface, FROZEN_TOOL_NAMES } from "../src/toolSurface.js";

type RawResponse = {
  status: number;
  headers: Headers;
  body: string;
};

async function postJson(
  baseUrl: string,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Promise<RawResponse> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  });
  return { status: response.status, headers: response.headers, body: await response.text() };
}

async function postRaw(
  baseUrl: string,
  payload: Record<string, unknown>,
  headers: Record<string, string | string[]>,
): Promise<RawResponse> {
  const url = new URL(`${baseUrl}/mcp`);
  const body = JSON.stringify(payload);
  return await new Promise((resolve, reject) => {
    const request = http.request(
      url,
      {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...headers,
        },
      },
      response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => chunks.push(Buffer.from(chunk)));
        response.once("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: new Headers(response.headers as Record<string, string>),
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.once("error", reject);
    request.end(body);
  });
}

function jsonRpcEvents(body: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice("data:".length).trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        events.push(parsed as Record<string, unknown>);
      }
    } catch {
      // The transport is allowed to return non-JSON text for a malformed request.
    }
  }
  return events;
}

async function withApp<T>(
  run: (baseUrl: string) => Promise<T>,
  modernRuntimeEnabled = false,
): Promise<T> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-mcp-protocol-"));
  const config = parseConfig(["--root", root, "--port", "18887"]);
  const context = await createPolicyContext(config);
  const app = createReadonlyApp(context, { modernRuntimeEnabled });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await run(baseUrl);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
}

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
};

function modernRequest(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: { ...params, _meta: MODERN_META },
  };
}

test("legacy adapter keeps modern runtime gated and creates stateless transports", () => {
  const adapter = createLegacyProtocolAdapter();
  assert.equal(adapter.id, "legacy-2025-v1-sdk");
  assert.equal(adapter.productionDefault, true);
  assert.equal(adapter.modernRuntimeEnabled, false);
  assert.deepEqual(adapter.classify(undefined), {
    era: "legacy-2025",
    supported: true,
    reason: "legacy-default",
  });
  assert.deepEqual(adapter.classify(LEGACY_PROTOCOL_VERSION), {
    era: "legacy-2025",
    supported: true,
    reason: "legacy-header",
  });
  assert.deepEqual(adapter.classify(MODERN_PROTOCOL_VERSION), {
    era: "modern-2026",
    supported: false,
    reason: "modern-runtime-gated",
  });
  assert.notEqual(adapter.createTransport(), adapter.createTransport());
});

test("notification is accepted without a JSON-RPC response object", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(baseUrl, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    const events = jsonRpcEvents(response.body);
    assert.ok(response.status >= 200 && response.status < 300);
    assert.equal(events.length, 0);
    assert.equal(/\"(result|error|id)\"\s*:/.test(response.body), false);
  });
});

test("pre-initialize direct tools requests are observed and pinned against the stateless flow", async () => {
  await withApp(async baseUrl => {
    const preList = await postJson(baseUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    const preCall = await postJson(baseUrl, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_dir", arguments: { relative_path: "." } },
    });
    const initialized = await postJson(baseUrl, {
      jsonrpc: "2.0",
      id: 3,
      method: "initialize",
      params: {
        protocolVersion: LEGACY_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "compatibility-test", version: "1.0.0" },
      },
    });
    const postList = await postJson(baseUrl, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/list",
      params: {},
    });
    const postCall = await postJson(baseUrl, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "list_dir", arguments: { relative_path: "." } },
    });

    assert.equal(initialized.status, 200);
    assert.ok(initialized.body.includes(LEGACY_PROTOCOL_VERSION));
    assert.equal(preList.status, postList.status);
    assert.equal(preCall.status, postCall.status);
    assert.deepEqual(
      jsonRpcEvents(preList.body).map(event => ({ hasResult: "result" in event, hasError: "error" in event })),
      jsonRpcEvents(postList.body).map(event => ({ hasResult: "result" in event, hasError: "error" in event })),
    );
    assert.deepEqual(
      jsonRpcEvents(preCall.body).map(event => ({ hasResult: "result" in event, hasError: "error" in event })),
      jsonRpcEvents(postCall.body).map(event => ({ hasResult: "result" in event, hasError: "error" in event })),
    );
  });
});

test("concurrent legacy requests remain independently transport-scoped", async () => {
  await withApp(async baseUrl => {
    const responses = await Promise.all([
      postJson(baseUrl, { jsonrpc: "2.0", id: 11, method: "initialize", params: { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "a", version: "1" } } }),
      postJson(baseUrl, { jsonrpc: "2.0", id: 12, method: "initialize", params: { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "b", version: "1" } } }),
    ]);
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    assert.ok(responses.every(response => response.body.includes(LEGACY_PROTOCOL_VERSION)));
    assert.ok(responses.every(response => !response.headers.has("mcp-session-id")));
  });
});

for (const protocolVersion of ["2025-03-26", "2025-06-18"] as const) {
  test(`published legacy protocol header ${protocolVersion} remains compatible`, async () => {
    await withApp(async baseUrl => {
      const response = await postJson(
        baseUrl,
        {
          jsonrpc: "2.0",
          id: 13,
          method: "initialize",
          params: {
            protocolVersion,
            capabilities: {},
            clientInfo: { name: "legacy-compatibility-test", version: "1.0.0" },
          },
        },
        { "mcp-protocol-version": protocolVersion },
      );
      assert.equal(response.status, 200);
      assert.ok(response.body.includes(protocolVersion));

      const list = await postJson(
        baseUrl,
        { jsonrpc: "2.0", id: 14, method: "tools/list", params: {} },
        { "mcp-protocol-version": protocolVersion },
      );
      assert.equal(list.status, 200);
      assert.ok(jsonRpcEvents(list.body).some(event => {
        const tools = (event.result as { tools?: Array<{ name?: string }> } | undefined)?.tools;
        return tools?.some(tool => tool.name === "list_dir") === true;
      }));
    });
  });
}

test("modern requests fail closed when the explicit runtime gate is disabled", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      modernRequest(21, "server/discover"),
      {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "server/discover",
      },
    );
    assert.equal(response.status, 400);
    assert.match(response.body, /Modern MCP 2026-07-28 runtime is disabled/);
    assert.equal(response.body.includes(LEGACY_PROTOCOL_VERSION), false);
  });
});

test("modern server/discover and tools requests use the v2 per-request lane", async () => {
  await withApp(async baseUrl => {
    const discover = await postJson(
      baseUrl,
      modernRequest(22, "server/discover"),
      {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "server/discover",
      },
    );
    assert.equal(discover.status, 200);
    const discoverBody = JSON.parse(discover.body) as { result?: { supportedVersions?: string[] } };
    assert.deepEqual(discoverBody.result?.supportedVersions, [MODERN_PROTOCOL_VERSION]);

    const list = await postJson(
      baseUrl,
      modernRequest(23, "tools/list"),
      {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "tools/list",
      },
    );
    assert.equal(list.status, 200);
    const listBody = JSON.parse(list.body) as { result?: { tools?: Array<{ name: string }> } };
    assert.ok(listBody.result?.tools?.some(tool => tool.name === "list_dir"));

    const semanticCall = await postJson(
      baseUrl,
      modernRequest(231, "tools/call", {
        name: "planloop_context_get",
        arguments: {},
      }),
      {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "tools/call",
        "mcp-name": "planloop_context_get",
      },
    );
    assert.equal(semanticCall.status, 200);
    const semanticBody = JSON.parse(semanticCall.body) as { result?: { structuredContent?: { tool?: string; path_scope?: string } } };
    assert.equal(semanticBody.result?.structuredContent?.tool, "planloop_context_get");
    assert.equal(semanticBody.result?.structuredContent?.path_scope, "semantic");

    const call = await postJson(
      baseUrl,
      modernRequest(24, "tools/call", {
        name: "list_dir",
        arguments: { relative_path: "." },
      }),
      {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "tools/call",
        "mcp-name": "list_dir",
      },
    );
    assert.equal(call.status, 200);
    const callBody = JSON.parse(call.body) as { result?: { content?: unknown[] } };
    assert.ok(Array.isArray(callBody.result?.content));
  }, true);
});

test("legacy and modern tools/list expose the same frozen readonly contract", async () => {
  await withApp(async baseUrl => {
    const legacy = await postJson(baseUrl, {
      jsonrpc: "2.0",
      id: 60,
      method: "tools/list",
      params: {},
    });
    const legacyEvents = jsonRpcEvents(legacy.body);
    const legacyTools = (legacyEvents[0]?.result as { tools?: Array<{ name?: string; title?: string; annotations?: Record<string, unknown>; description?: string; inputSchema?: { properties?: Record<string, { title?: string; description?: string }> } }> } | undefined)?.tools ?? [];
    const legacyNames = legacyTools
      ?.map(tool => tool.name).filter((name): name is string => Boolean(name)) ?? [];

    const modern = await postJson(
      baseUrl,
      modernRequest(61, "tools/list"),
      {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "tools/list",
      },
    );
    const modernPayload = JSON.parse(modern.body) as { result?: { tools?: Array<{ name?: string; title?: string; annotations?: Record<string, unknown>; description?: string; inputSchema?: { properties?: Record<string, { title?: string; description?: string }> } }> } };
    const modernTools = modernPayload.result?.tools ?? [];
    const modernNames = modernTools
      ?.map(tool => tool.name).filter((name): name is string => Boolean(name)) ?? [];
    assert.equal(legacy.status, 200);
    assert.equal(modern.status, 200);
    assert.equal(FROZEN_TOOL_NAMES.length, 20);
    assert.ok(FROZEN_TOOL_NAMES.includes("planloop_engineering_work_status_get"));
    const legacyFingerprint = fingerprintToolSurface(legacyEvents[0]);
    const modernFingerprint = fingerprintToolSurface(modernPayload);
    assert.equal(modernFingerprint.digest, legacyFingerprint.digest);
    assert.deepEqual(modernFingerprint.perToolDigest, legacyFingerprint.perToolDigest);
    assert.equal(legacyNames.length, FROZEN_TOOL_NAMES.length);
    assert.equal(new Set(legacyNames).size, FROZEN_TOOL_NAMES.length);
    assert.deepEqual(new Set(modernNames), new Set(legacyNames));
    const statusResponse = await fetch(`${baseUrl}/status`);
    assert.equal(statusResponse.status, 200);
    const statusPayload = await statusResponse.json() as {
      tool_surface?: {
        descriptor_fingerprint?: { digest?: string; tool_count?: number; tool_names?: string[] };
        human_metadata_fingerprint?: { algorithm?: string; digest?: string };
        tools?: Array<{ name: string; title: string; description: string; when_to_use: string; input?: { properties: Array<{ name: string; title?: string; description?: string }> } }>;
        readonly_annotations?: Record<string, unknown>;
      };
    };
    assert.equal(statusPayload.tool_surface?.descriptor_fingerprint?.digest, legacyFingerprint.digest);
    assert.equal(statusPayload.tool_surface?.descriptor_fingerprint?.tool_count, FROZEN_TOOL_NAMES.length);
    assert.deepEqual(statusPayload.tool_surface?.descriptor_fingerprint?.tool_names, FROZEN_TOOL_NAMES);
    assert.equal(statusPayload.tool_surface?.human_metadata_fingerprint?.algorithm, "PLANLOOP_MCP_HUMAN_TOOL_SURFACE_METADATA_V1");
    assert.equal(statusPayload.tool_surface?.tools?.length, FROZEN_TOOL_NAMES.length);
    const workStatusTool = modernTools.find(tool => tool.name === "planloop_engineering_work_status_get");
    assert.ok(workStatusTool);
    assert.match(workStatusTool.description ?? "", /acc2_history_before_sequence/u);
    assert.ok(Object.hasOwn(workStatusTool.inputSchema?.properties ?? {}, "acc2_history_before_sequence"));
    const contextTool = modernTools.find(tool => tool.name === "planloop_context_get");
    const legacyContextTool = legacyTools.find(tool => tool.name === "planloop_context_get");
    assert.ok(contextTool && legacyContextTool);
    assert.match(contextTool.description ?? "", /cloud_acc2_shadow_attempt_history_v1/u);
    assert.match(contextTool.description ?? "", /NOT_PROVEN/u);
    assert.equal(contextTool.description, legacyContextTool.description);
    assert.deepEqual(statusPayload.tool_surface?.readonly_annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    for (const tools of [legacyTools, modernTools]) {
      assert.equal(tools.length, FROZEN_TOOL_NAMES.length);
      for (const tool of tools) {
        assert.deepEqual(tool.annotations, {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
        assert.match(tool.description ?? "", /When to use:/);
        assert.equal(typeof tool.title, "string");
        assert.ok(tool.inputSchema);
        for (const field of Object.values(tool.inputSchema?.properties ?? {})) {
          assert.equal(typeof field.title, "string");
          assert.equal(typeof field.description, "string");
        }
      }
    }
  }, true);
});

test("modern header and body mismatch is rejected without legacy downgrade", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      modernRequest(25, "tools/list"),
      {
        "mcp-protocol-version": LEGACY_PROTOCOL_VERSION,
        "mcp-method": "tools/list",
      },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32020);
  }, true);
});

test("unknown protocol version header fails closed before legacy transport", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      { jsonrpc: "2.0", id: 41, method: "tools/list", params: {} },
      { "mcp-protocol-version": "2099-01-01" },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32022);
    assert.equal(response.body.includes('"result"'), false);
  });
});

test("malformed protocol version header fails closed before legacy transport", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      { jsonrpc: "2.0", id: 42, method: "tools/list", params: {} },
      { "mcp-protocol-version": "not-a-version" },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32602);
    assert.equal(response.body.includes('"result"'), false);
  });
});

test("duplicate protocol version headers fail closed before legacy transport", async () => {
  await withApp(async baseUrl => {
    const response = await postRaw(
      baseUrl,
      { jsonrpc: "2.0", id: 43, method: "tools/list", params: {} },
      { "MCP-Protocol-Version": [MODERN_PROTOCOL_VERSION, MODERN_PROTOCOL_VERSION] },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32602);
    assert.equal(response.body.includes('"result"'), false);
  });
});

test("comma-joined protocol version header fails closed before legacy transport", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      { jsonrpc: "2.0", id: 44, method: "tools/list", params: {} },
      { "mcp-protocol-version": `${MODERN_PROTOCOL_VERSION}, ${MODERN_PROTOCOL_VERSION}` },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32602);
    assert.equal(response.body.includes('"result"'), false);
  });
});

test("unknown modern envelope version returns HTTP 400 instead of generic 500", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      {
        jsonrpc: "2.0",
        id: 45,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2099-01-01",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      },
      { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.notEqual(body.error?.code, -32603);
    assert.ok(body.error?.code === -32022 || body.error?.code === -32602);
  }, true);
});

test("modern header without envelope metadata returns HTTP 400", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      { jsonrpc: "2.0", id: 46, method: "tools/list", params: {} },
      { "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "tools/list" },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32602);
    assert.notEqual(body.error?.code, -32603);
  }, true);
});

test("modern envelope missing required client metadata returns HTTP 400", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      {
        jsonrpc: "2.0",
        id: 47,
        method: "tools/list",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION },
        },
      },
      { "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "tools/list" },
    );
    assert.equal(response.status, 400);
    const body = JSON.parse(response.body) as { error?: { code?: number } };
    assert.equal(body.error?.code, -32602);
    assert.notEqual(body.error?.code, -32603);
  }, true);
});

test("invalid modern session state fails closed with a client error", async () => {
  await withApp(async baseUrl => {
    const response = await postJson(
      baseUrl,
      modernRequest(48, "tools/list"),
      {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "tools/list",
        "mcp-session-id": "stale-session",
      },
    );
    assert.ok(response.status >= 400 && response.status < 500);
    assert.notEqual(response.status, 500);
  }, true);
});

test("authority context missing fails closed before protocol dispatch", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-mcp-authority-context-"));
  const config = parseConfig([
    "--root", root,
    "--controlled",
    "--control-plane-url", "https://cloud.example",
  ]);
  // Intentionally remove the constructed client endpoint so this test reaches
  // the explicit missing-authority branch rather than an auth-header parser.
  config.controlPlaneUrl = undefined;
  const context = await createPolicyContext(config);
  const app = createReadonlyApp(context);
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    // No control-plane client means the authority context is absent.  The
    // route must reject before protocol classification or filesystem binding.
    const response = await postJson(
      `http://127.0.0.1:${address.port}`,
      { jsonrpc: "2.0", id: 49, method: "tools/call", params: { name: "list_dir", arguments: { relative_path: "." } } },
    );
    assert.equal(response.status, 503);
    assert.match(response.body, /CONTROL_PLANE_UNAVAILABLE/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("unauthorized tool-call request fails closed before filesystem dispatch", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-mcp-authority-negative-"));
  const config = parseConfig([
    "--root", root,
    "--controlled",
    "--control-plane-url", "https://cloud.example",
  ]);
  const context = await createPolicyContext(config);
  const app = createReadonlyApp(context, {
    controlPlaneClient: {
      introspectCapability: async () => {
        throw new Error("must not be called for malformed capability");
      },
    },
  });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const response = await postJson(
      `http://127.0.0.1:${address.port}`,
      { jsonrpc: "2.0", id: 50, method: "tools/call", params: { name: "list_dir", arguments: { relative_path: "." } } },
      { authorization: "Bearer malformed" },
    );
    assert.equal(response.status, 401);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("concurrent modern requests remain independently request-scoped", async () => {
  await withApp(async baseUrl => {
    const responses = await Promise.all([
      postJson(baseUrl, modernRequest(31, "tools/list"), {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "tools/list",
      }),
      postJson(baseUrl, modernRequest(32, "tools/call", {
        name: "list_dir",
        arguments: { relative_path: "." },
      }), {
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-method": "tools/call",
        "mcp-name": "list_dir",
      }),
    ]);
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    assert.ok(responses.every(response => response.body.includes('"jsonrpc":"2.0"')));
  }, true);
});
