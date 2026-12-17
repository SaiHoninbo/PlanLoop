import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testsDir = dirname(fileURLToPath(import.meta.url));
const workflow = readFileSync(join(testsDir, "../../../.github/workflows/record-deployment-custody.yml"), "utf8");

describe("production deployment custody workflow", () => {
  it("is restricted to successful production deployment statuses and a protected target environment", () => {
    expect(workflow).toContain("deployment_status:");
    expect(workflow).toContain("github.event.deployment.environment == 'production'");
    expect(workflow).toContain("github.event.deployment_status.state == 'success'");
    expect(workflow).toContain("environment: planloop-deployment-custody-production");
    expect(workflow).toContain("id-token: write");
    expect(workflow).toContain("actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0");
  });

  it("selects exactly one target from the Railway service identity before requesting OIDC", () => {
    expect(workflow).toContain("PLANLOOP_CLOUD_RAILWAY_SERVICE_ID");
    expect(workflow).toContain("PLANLOOP_NATIVE_MCP_RAILWAY_SERVICE_ID");
    expect(workflow).toContain("const payload = deployment.payload");
    expect(workflow).toContain('typeof payload.serviceId === "string"');
    expect(workflow).toContain("planloop.deployment-custody.${target.toLowerCase()}");
    expect(workflow).not.toContain("target: [CLOUD, NATIVE_MCP]");
  });

  it("logs bounded non-secret deployment event identifiers for live payload readback", () => {
    expect(workflow).toContain("deploymentId=${deploymentId}");
    expect(workflow).toContain("deploymentStatusId=${deploymentStatusId}");
    expect(workflow).toContain("deploymentCreatorId=${deploymentCreatorId}");
    expect(workflow).toContain("statusCreatorId=${statusCreatorId}");
    expect(workflow).toContain("commit=${commitSha}");
    expect(workflow).toContain("payload.environmentId");
    expect(workflow.indexOf('if (environmentId === "missing")')).toBeLessThan(workflow.indexOf("core.getIDToken(audience)"));
  });

  it("uses read-only credentials and does not write credential values to logs", () => {
    expect(workflow).toContain("RAILWAY_PROJECT_READ_TOKEN");
    expect(workflow).toContain("x-github-api-token");
    expect(workflow).not.toMatch(/echo .*TOKEN|core\.info\(.*TOKEN/u);
  });
});
