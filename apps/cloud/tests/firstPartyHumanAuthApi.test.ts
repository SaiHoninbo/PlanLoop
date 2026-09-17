import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

describe("first-party human auth HTTP boundary", () => {
  it("accepts the OAuth form media type before applying the feature gate", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
    });

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/auth/human/token",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "grant_type=authorization_code&client_id=planloop-desktop",
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "HUMAN_AUTH_DISABLED" });
    } finally {
      await app.close();
    }
  });
});
