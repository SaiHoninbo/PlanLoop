import { describe, expect, it } from "vitest";
import {
  InMemoryDeploymentCustodyStore,
  recordDeploymentCustody,
  readDeploymentCustody,
} from "../src/deploymentCustodyService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const sourceCommit = "a".repeat(40);
const sourceTree = "b".repeat(40);
const digest = "c".repeat(64);

function input(overrides: Record<string, unknown> = {}) {
  return {
    organizationId,
    idempotencyKey: "deployment-custody-1",
    deploymentId: "6ab2e0931402ed954d3fe55c",
    environment: "production",
    service: "planloop-cloud",
    sourceCommit,
    sourceTree,
    sourceDiffDigest: null,
    buildContextDigest: null,
    imageDigest: null,
    runtimeManifestDigest: null,
    recordedAt: "2026-09-23T00:00:00.000Z",
    ...overrides,
  } as any;
}

describe("deployment custody service", () => {
  it("is idempotent and supports monotonic evidence completion", async () => {
    const store = new InMemoryDeploymentCustodyStore();
    const partial = await recordDeploymentCustody(store, input());
    expect(partial.classification).toBe("PARTIAL");
    const duplicate = await recordDeploymentCustody(store, input());
    expect(duplicate).toEqual(partial);
    const complete = await recordDeploymentCustody(store, input({
      idempotencyKey: "deployment-custody-2",
      sourceDiffDigest: digest,
      buildContextDigest: digest,
      imageDigest: `sha256:${digest}`,
      runtimeManifestDigest: digest,
      recordedAt: "2026-09-23T00:01:00.000Z",
    }));
    expect(complete.classification).toBe("COMPLETE");
    expect(complete.sourceCommit).toBe(sourceCommit);
    expect(complete.imageDigest).toBe(`sha256:${digest}`);
  });

  it("supports reverse lookup by source commit without guessing deployment identity", async () => {
    const store = new InMemoryDeploymentCustodyStore();
    await recordDeploymentCustody(store, input());
    const bySource = await readDeploymentCustody(store, { organizationId, sourceCommit });
    expect(bySource?.deploymentId).toBe("6ab2e0931402ed954d3fe55c");
    expect(await readDeploymentCustody(store, { organizationId, sourceCommit: "d".repeat(40) })).toBeNull();
  });

  it("rejects conflicting immutable identity and idempotency reuse", async () => {
    const store = new InMemoryDeploymentCustodyStore();
    await recordDeploymentCustody(store, input());
    await expect(recordDeploymentCustody(store, input({ service: "other-service", idempotencyKey: "deployment-custody-2" }))).rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_IDENTITY_CONFLICT" });
    await expect(recordDeploymentCustody(store, input({ sourceTree: "d".repeat(40) }))).rejects.toMatchObject({ code: "DEPLOYMENT_CUSTODY_IDEMPOTENCY_CONFLICT" });
  });
});
