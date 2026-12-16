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

  it("creates separate audiences for Cloud and Native MCP without writing credential values", () => {
    expect(workflow).toContain("target: [CLOUD, NATIVE_MCP]");
    expect(workflow).toContain("planloop.deployment-custody.${target.toLowerCase()}");
    expect(workflow).toContain("RAILWAY_PROJECT_READ_TOKEN");
    expect(workflow).toContain("x-github-api-token");
    expect(workflow).not.toMatch(/echo .*TOKEN|core\.info\(.*TOKEN/u);
  });
});
