import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { FirstUserEligibilityProjection } from "../src/firstUserEligibilityService.js";
import type { PlatformBootstrapRuntime } from "../src/platformBootstrapService.js";
import { createHash } from "node:crypto";

const projection: FirstUserEligibilityProjection = {
  schemaVersion: 1,
  scope: "FIRST_USER_BOOTSTRAP_ELIGIBILITY",
  classification: "EMPTY_ELIGIBLE_GRAPH",
  target: { organizationId: "00000000-0000-4000-8000-000000000201", organizationSlug: "foodiebro", workspaceSlug: "main" },
  components: {
    organization: "ABSENT",
    workspace: "ABSENT",
    providerBinding: "ABSENT",
    platformGuard: "ABSENT",
    bootstrapAudit: "ABSENT",
    user: "ABSENT",
    membership: "ABSENT",
  },
  globalRowCardinality: { organizations: "NONE", workspaces: "NONE", providerBindings: "NONE", users: "NONE", memberships: "NONE" },
  reasonCodes: ["CANONICAL_GRAPH_EMPTY", "FIRST_USER_TARGET_CONFIGURED"],
  writesPerformed: 0,
};

const operationId = "00000000-0000-4000-8000-000000000201";
const operatorKey = "pre-graph-operator-key";

function platformBootstrap(): PlatformBootstrapRuntime {
  return {
    config: {
      enabled: true,
      operationId,
      operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    },
    prisma: {} as PlatformBootstrapRuntime["prisma"],
    jwks: {} as PlatformBootstrapRuntime["jwks"],
    subjectHashSecret: "test-subject-hash-secret-32-bytes",
  };
}

describe("operator first-user eligibility readback", () => {
  it("reuses the existing operator verifier and exposes only bounded classification", async () => {
    const operator = vi.fn().mockResolvedValue({
      subject: "redacted-operator",
      normalizedIssuer: "https://issuer.example.test",
      organizationId: "redacted-org",
      providerBindingId: null,
      authoritySource: "CONFIGURED_TRUST_ROOT",
    });
    const reader = { read: vi.fn().mockResolvedValue(projection) };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
      providerBindingReconciliationOperator: operator,
      firstUserEligibility: reader,
    });
    try {
      const response = await app.inject({ method: "GET", url: "/v1/operator/first-user/eligibility", headers: { authorization: "Bearer ephemeral" } });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual(projection);
      expect(operator).toHaveBeenCalledOnce();
      expect(reader.read).toHaveBeenCalledOnce();
      expect(response.body).not.toMatch(/redacted-operator|issuer\.example|Bearer|secret|passwordHash/iu);
    } finally {
      await app.close();
    }
  });

  it("fails closed when the operator verifier rejects the readback", async () => {
    const operator = vi.fn().mockRejectedValue(new Error("not authorized"));
    const reader = { read: vi.fn().mockResolvedValue(projection) };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
      providerBindingReconciliationOperator: operator,
      firstUserEligibility: reader,
    });
    try {
      const response = await app.inject({ method: "GET", url: "/v1/operator/first-user/eligibility" });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "FIRST_USER_ELIGIBILITY_READBACK_REJECTED" });
      expect(reader.read).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("supports the existing purpose-bound operator custody factor before a canonical graph exists", async () => {
    const reader = { read: vi.fn().mockResolvedValue(projection) };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
      platformBootstrap: platformBootstrap(),
      firstUserEligibility: reader,
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/v1/operator/first-user/eligibility",
        headers: {
          "x-planloop-operator-key": operatorKey,
          "x-planloop-operator-operation-id": operationId,
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual(projection);
      expect(reader.read).toHaveBeenCalledOnce();
      expect(response.body).not.toMatch(/operator-key|secret|passwordHash|Bearer/iu);
    } finally {
      await app.close();
    }
  });

  it("rejects a pre-graph factor without touching the reader", async () => {
    const reader = { read: vi.fn().mockResolvedValue(projection) };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
      platformBootstrap: platformBootstrap(),
      firstUserEligibility: reader,
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/v1/operator/first-user/eligibility",
        headers: {
          "x-planloop-operator-key": "wrong",
          "x-planloop-operator-operation-id": operationId,
        },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "OPERATOR_KEY_INVALID" });
      expect(reader.read).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
