import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

function app() {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership: async () => ({ membershipActive: false, role: "" }),
  });
}

describe("repo-local authority API boundary", () => {
  it("fails closed when repository persistence is not wired", async () => {
    const server = app();
    const response = await server.inject({ method: "GET", url: "/v1/repositories/discovery?workspaceId=00000000-0000-4000-8000-000000000002&deviceId=00000000-0000-4000-8000-000000000004" });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });
});
