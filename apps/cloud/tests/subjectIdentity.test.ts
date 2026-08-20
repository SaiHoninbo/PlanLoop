import { describe, expect, it } from "vitest";
import { deriveSubjectHash } from "../src/subjectIdentity.js";

const secret = "12345678901234567890123456789012";

describe("provider-scoped subject identity", () => {
  it("derives stable base64url HMAC identity from normalized issuer and subject", () => {
    const first = deriveSubjectHash("https://IDP.example/", "user-1", secret);
    const second = deriveSubjectHash("https://idp.example", "user-1", secret);

    expect(first).toBe(second);
    expect(first).not.toContain("=");
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("does not collide across issuer or subject", () => {
    const issuerA = deriveSubjectHash("https://idp-a.example", "user-1", secret);
    const issuerB = deriveSubjectHash("https://idp-b.example", "user-1", secret);
    const subjectB = deriveSubjectHash("https://idp-a.example", "user-2", secret);

    expect(new Set([issuerA, issuerB, subjectB]).size).toBe(3);
  });

  it("fails closed for ambiguous dual-secret matches", async () => {
    const module = await import("../src/subjectIdentity.js");
    const currentHash = deriveSubjectHash("https://idp.example", "user-1", secret);
    const previousHash = deriveSubjectHash("https://idp.example", "user-1", `${secret}-previous`);
    expect(module.classifySubjectHashMatches({ currentHash, previousHash, matches: [{ id: "new", subjectHash: currentHash }, { id: "old", subjectHash: previousHash }] })).toEqual({ status: "AMBIGUOUS" });
    expect(module.classifySubjectHashMatches({ currentHash, previousHash, matches: [{ id: "same", subjectHash: currentHash }, { id: "same", subjectHash: previousHash }] })).toEqual({ status: "SAME_USER_DUAL_MATCH", userId: "same" });
    expect(module.planSubjectHashRehash({ currentHash, previousHash, matches: [{ id: "same", subjectHash: currentHash }, { id: "same", subjectHash: previousHash }] })).toEqual({ status: "AMBIGUOUS" });
  });
});
