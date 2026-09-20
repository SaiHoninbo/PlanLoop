import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createReadonlyApp } from "../src/index.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { resolvePluginMcpOAuth } from "../src/pluginAuth.js";

test("Plugin runtime publishes external issuer metadata and bearer challenge", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-plugin-runtime-"));
  try {
    const config = parseConfig([
      "--root", root,
      "--port", "8888",
      "--controlled",
      "--control-plane-url", "https://cloud.example",
      "--endpoint-identity", "endpoint_identity_123456",
    ]);
    const pluginMcpOAuth = resolvePluginMcpOAuth(
      { host: config.host, port: config.port },
      {
        MCP_PLUGIN_AUTH_MODE: "human_bearer",
        MCP_PUBLIC_ORIGIN: "https://mcp.example.test",
        MCP_PLUGIN_OAUTH_ISSUER: "https://login.example.test",
        MCP_PLUGIN_OAUTH_SCOPES: "openid profile",
      },
    );
    assert.ok(pluginMcpOAuth);
    const app = createReadonlyApp(
      await createPolicyContext({ ...config, pluginMcpOAuth }),
    );
    const server = await new Promise<import("node:http").Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const metadata = await fetch(`http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource/mcp`);
      assert.equal(metadata.status, 200);
      assert.deepEqual(await metadata.json(), {
        resource: "https://mcp.example.test/mcp",
        authorization_servers: ["https://login.example.test"],
        scopes_supported: ["openid", "profile"],
        bearer_methods_supported: ["header"],
      });

      const missing = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      assert.equal(missing.status, 401);
      assert.equal(missing.headers.get("www-authenticate"), 'Bearer realm="planloop-plugin", resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
