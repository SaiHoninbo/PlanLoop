import { describe, expect, it } from "vitest";
import {
  createApprovedDeploymentIdentityV1,
  createRuntimeDeploymentIdentityV1,
  deploymentIdentityV1Digest,
  parseApprovedDeploymentIdentityV1,
  parseDeploymentIdentityV1,
  parseRuntimeDeploymentIdentityV1,
  type DeploymentIdentityV1,
} from "../src/deploymentIdentityV1.js";

const identity: DeploymentIdentityV1 = {
  providerId: "railway",
  projectId: "project-1",
  projectName: "PlanLoop-Cloud",
  environmentId: "production-1",
  environmentName: "production",
  serviceId: "cloud-1",
  serviceName: "planloop-cloud",
  deploymentId: "deployment-1",
  commitSha: "A".repeat(40),
  branch: "main",
};
const digest = (character: string) => character.repeat(64);

describe("Deployment Identity V1", () => {
  it("canonicalizes provider and commit casing and produces a stable identity digest", () => {
    const parsed = parseDeploymentIdentityV1(identity);
    expect(parsed.providerId).toBe("RAILWAY");
    expect(parsed.commitSha).toBe("a".repeat(40));
    expect(deploymentIdentityV1Digest(identity)).toBe(deploymentIdentityV1Digest({ ...identity, providerId: "RAILWAY", commitSha: "a".repeat(40) }));
    expect(deploymentIdentityV1Digest({ ...identity, deploymentId: "deployment-2" })).not.toBe(deploymentIdentityV1Digest(identity));
  });

  it("rejects missing fields, unknown fields, unsafe branches, and malformed commits", () => {
    expect(() => parseDeploymentIdentityV1({ ...identity, deploymentId: undefined })).toThrow();
    expect(() => parseDeploymentIdentityV1({ ...identity, unexpected: true })).toThrow();
    expect(() => parseDeploymentIdentityV1({ ...identity, commitSha: "not-a-sha" })).toThrow();
    expect(() => parseDeploymentIdentityV1({ ...identity, branch: "../main" })).toThrow();
  });

  it("fails closed for missing runtime identity and validates its digest", () => {
    expect(parseRuntimeDeploymentIdentityV1(createRuntimeDeploymentIdentityV1(null))).toMatchObject({ status: "UNPROVEN", identity: null, identityDigest: null });
    const proven = createRuntimeDeploymentIdentityV1(identity);
    expect(parseRuntimeDeploymentIdentityV1(proven)).toEqual(proven);
    expect(() => parseRuntimeDeploymentIdentityV1({ ...proven, identityDigest: digest("f") })).toThrow();
    expect(() => parseRuntimeDeploymentIdentityV1({ ...proven, status: "UNPROVEN" })).toThrow();
  });

  it("requires exact actual and approved identities and validates approval scope digests", () => {
    const approved = createApprovedDeploymentIdentityV1({
      approvalId: "00000000-0000-4000-8000-000000000001",
      organizationId: "00000000-0000-4000-8000-000000000002",
      workspaceId: "00000000-0000-4000-8000-000000000003",
      approvedByUserId: "00000000-0000-4000-8000-000000000004",
      approvedAt: "2026-10-09T00:00:00.000Z",
      identity,
      sourceCustodyRecordDigest: digest("b"),
    });
    expect(parseApprovedDeploymentIdentityV1(approved)).toEqual(approved);
    const actual = createRuntimeDeploymentIdentityV1(identity);
    expect(actual.identityDigest).toBe(approved.identityDigest);
    expect(createRuntimeDeploymentIdentityV1({ ...identity, deploymentId: "another-deployment" }).identityDigest).not.toBe(approved.identityDigest);
    expect(() => parseApprovedDeploymentIdentityV1({ ...approved, workspaceId: "not-a-uuid" })).toThrow();
    expect(() => parseApprovedDeploymentIdentityV1({ ...approved, sourceCustodyRecordDigest: digest("x") })).toThrow();
  });
});
