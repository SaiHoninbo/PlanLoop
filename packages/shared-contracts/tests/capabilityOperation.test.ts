import { describe, expect, it } from "vitest";
import {
  CAPABILITY_OPERATION_REQUIREMENTS,
  requiredCapabilitiesForOperation,
  requiredCapabilityForOperation,
} from "../src/capabilityOperation.js";

describe("capability operation registry", () => {
  it("maps every frozen readonly MCP operation explicitly", () => {
    const readonly = Object.entries(CAPABILITY_OPERATION_REQUIREMENTS)
      .filter(([operation]) => operation.startsWith("mcp."));
    expect(readonly.length).toBe(20);
    expect(new Set(readonly.map(([, capability]) => capability))).toEqual(new Set(["LOCAL_REPO_READONLY"]));
  });

  it("does not infer authority for unknown operations", () => {
    expect(requiredCapabilityForOperation("mcp.unknown_tool")).toBeNull();
    expect(requiredCapabilityForOperation("runtime.unmapped_operation")).toBeNull();
  });

  it("maps PM Goal lifecycle operations to the existing Cloud sync capability", () => {
    const operations = [
      "pm.planloop_engineering_intent_goal_version_create",
      "pm.planloop_engineering_intent_goal_version_activate",
      "pm.planloop_engineering_intent_goal_link",
    ];

    for (const operation of operations) {
      expect(requiredCapabilitiesForOperation(operation)).toEqual(["CLOUD_SYNC"]);
      expect(requiredCapabilityForOperation(operation)).toBe("CLOUD_SYNC");
    }
  });

  it("keeps capability classes explicit", () => {
    expect(requiredCapabilityForOperation("runtime.source_mutation")).toBe("LOCAL_SOURCE_WRITE");
    expect(requiredCapabilityForOperation("runtime.test_build")).toBe("TEST_BUILD");
    expect(requiredCapabilityForOperation("runtime.git_lifecycle")).toBe("GIT_LIFECYCLE");
    expect(requiredCapabilityForOperation("runtime.external_mcp_connector")).toBe("EXTERNAL_MCP_CONNECTORS");
    expect(requiredCapabilitiesForOperation("runtime.auto_repair")).toEqual(["AUTO_REPAIR", "LOCAL_SOURCE_WRITE", "TEST_BUILD"]);
  });
});
