import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const goalId = "33333333-3333-4333-8333-333333333333";
const workspaceId = "22222222-2222-4222-8222-222222222222";

describe("VCLT PM readback HTTP boundary", () => {
  it("fails closed when lifecycle persistence is unavailable", async () => {
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", userId: "55555555-5555-4555-8555-555555555555" }),
    });
    const response = await server.inject({ method: "GET", url: `/v1/goals/${goalId}/vclt?workspaceId=${workspaceId}` });
    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });
});
