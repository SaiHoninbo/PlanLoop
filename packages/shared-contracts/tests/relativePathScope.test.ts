import { describe, expect, it } from "vitest";
import { isRelativePathWithinAllowedPath } from "../src/relativePathScope.js";

describe("isRelativePathWithinAllowedPath", () => {
  it.each([
    ["src", "src", true],
    ["src/login.ts", "src", true],
    ["src/auth/login.ts", "src", true],
    ["src-other/login.ts", "src", false],
    ["src", "src/login.ts", false],
    ["README.md", "src", false],
  ])("matches exact paths and descendants only: %s within %s", (requested, allowed, expected) => {
    expect(isRelativePathWithinAllowedPath(requested, allowed)).toBe(expected);
  });
});
