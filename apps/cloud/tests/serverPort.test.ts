import { describe, expect, it } from "vitest";
import { resolveCloudListenPort } from "../src/server.js";

describe("PlanLoop Cloud deployment port", () => {
  it("requires the deployment runtime to provide PORT", () => {
    expect(() => resolveCloudListenPort({})).toThrowError(
      "PlanLoop Cloud requires an explicit PORT from the deployment environment.",
    );
    expect(() => resolveCloudListenPort({ PORT: "   " })).toThrowError(
      "PlanLoop Cloud requires an explicit PORT from the deployment environment.",
    );
  });

  it.each(["0", "65536", "-1", "8080.0", "cloud"])("rejects invalid PORT %s", (PORT) => {
    expect(() => resolveCloudListenPort({ PORT })).toThrowError(
      "PlanLoop Cloud PORT must be a decimal integer between 1 and 65535.",
    );
  });

  it.each(["1", "443", "8443", "  49152  "])("accepts a valid deployment PORT %s", (PORT) => {
    expect(resolveCloudListenPort({ PORT })).toBe(Number(PORT));
  });
});
