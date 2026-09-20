import { describe, expect, it } from "vitest";
import { changePlanLoopPassword, createOrReplacePlanLoopPasswordCredential, hashPlanLoopPassword, InMemoryPasswordCredentialLifecycleStore, InMemoryPasswordCredentialStore, verifyPlanLoopPassword, type PasswordCredentialRecord } from "../src/passwordAuthService.js";

describe("PlanLoop password credential factor", () => {
  it("uses a versioned scrypt encoding and verifies without exposing the password", async () => {
    const encoded = await hashPlanLoopPassword("correct horse battery staple");
    expect(encoded).toMatch(/^scrypt-v1\$N=16384,r=8,p=1\$/u);
    expect(encoded).not.toContain("correct horse battery staple");
    await expect(verifyPlanLoopPassword("correct horse battery staple", encoded)).resolves.toBe(true);
    await expect(verifyPlanLoopPassword("wrong password", encoded)).resolves.toBe(false);
  }, 15_000);

  it("rejects weak credentials before hashing", async () => {
    await expect(hashPlanLoopPassword("short")).rejects.toMatchObject({ code: "PASSWORD_AUTH_INPUT_INVALID" });
  });

  it("keeps lockout state bounded and resets failures after a successful login", async () => {
    const record: PasswordCredentialRecord = {
      userId: "user-1",
      passwordHash: "scrypt-v1$N=16384,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      failedAttempts: 0,
      lockedUntil: null,
      mustChangePassword: false,
      active: true,
      passwordChangedAt: null,
    };
    const store = new InMemoryPasswordCredentialStore({ "user-1": record });
    await store.recordFailure({ userId: "user-1", now: 1_000, maxAttempts: 2, lockSeconds: 60 });
    const locked = await store.recordFailure({ userId: "user-1", now: 2_000, maxAttempts: 2, lockSeconds: 60 });
    expect(locked.lockedUntil).toBe(62_000);
    const reset = await store.recordSuccessfulLogin({ userId: "user-1", now: 3_000 });
    expect(reset).toMatchObject({ failedAttempts: 0, lockedUntil: null });
  });

  it("supports bounded activation and password change without creating a second credential authority", async () => {
    const store = new InMemoryPasswordCredentialLifecycleStore();
    const runtime = { config: { enabled: true as const }, store };
    const provisioned = await createOrReplacePlanLoopPasswordCredential(runtime, { userId: "user-activation", password: "temporary password 123", mustChangePassword: true });
    expect(provisioned).toMatchObject({ userId: "user-activation", mustChangePassword: true, active: true });
    const changed = await changePlanLoopPassword(runtime, { userId: "user-activation", currentPassword: "temporary password 123", newPassword: "new permanent password 123" });
    expect(changed).toMatchObject({ userId: "user-activation", mustChangePassword: false, failedAttempts: 0, lockedUntil: null });
    await expect(verifyPlanLoopPassword("new permanent password 123", changed.passwordHash)).resolves.toBe(true);
  });
});
