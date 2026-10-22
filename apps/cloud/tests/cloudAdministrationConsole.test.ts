import { describe, expect, it } from "vitest";
import { createCloudAdministrationPage } from "../src/cloudAdministrationConsole.js";

describe("Cloud administration capability analytics provenance", () => {
  it("labels Cloud-observed totals separately from unverified runtime reports", () => {
    const { html } = createCloudAdministrationPage();

    expect(html).toContain("Cloud-observed uses");
    expect(html).toContain("Runtime-reported uses (unverified)");
    expect(html).toContain("runtime-reported counts are unverified telemetry");
  });
});
