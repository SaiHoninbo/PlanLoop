import { describe, expect, it } from "vitest";
import { isGoalAuthorityRole } from "../src/goalBindingService.js";

describe("V4 Goal authority role boundary", () => {
  it("accepts only frozen workspace owner and workspace administrator roles", () => {
    expect(isGoalAuthorityRole("workspace_owner")).toBe(true);
    expect(isGoalAuthorityRole("workspace_admin")).toBe(true);
    expect(isGoalAuthorityRole("admin")).toBe(false);
    expect(isGoalAuthorityRole("member")).toBe(false);
  });
});
